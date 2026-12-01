using System.Data;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Unified.Calendar.Conflicts;
using Unified.Calendar.Extensions;
using Unified.Calendar.Services;
using Unified.Common.Time;
using Unified.Db;
using Unified.Db.Models.Calendar;
using Unified.Db.Models.Leave;
using Unified.Leave.Conflicts;
using Unified.Leave.Constants;
using Unified.Leave.Factories;
using Unified.Leave.Mappings;
using Unified.Leave.Models;
using Unified.Leave.Models.Scheduling;

namespace Unified.Leave.Services;

public sealed class SchedulingLeaveSeriesService(
    ILogger<SchedulingLeaveSeriesService> logger,
    UnifiedDbContext db,
    SchedulingLeaveEventMapper schedulingLeaveEventMapper,
    ICalendarEventSeriesService<NormalizedLeaveSeriesRequest, LeaveSeries> calendarEventSeriesService,
    IEventSeriesMaterializationService materializer,
    LeaveSeriesMaterializationHandler materializationHandler,
    LeaveRequestNormalizer requestNormalizer,
    ICalendarConflictService conflictService,
    IRecurrenceExpander recurrenceExpander,
    ICalendarTimeZoneResolver timeZoneResolver,
    ITimeZoneService timeZoneService
) : ISchedulingLeaveSeriesService
{
    private static readonly RecurrenceValidationOptions RecurrenceOptions = new()
    {
        MaximumDuration = TimeSpan.FromDays(365),
        MaximumOccurrences = 400,
        RequireBoundedRule = true,
    };

    public async Task<SchedulingLeaveSeriesResponse> CreateLeaveSeriesAsync(
        SchedulingLeaveSeriesRequest input,
        CancellationToken cancellationToken = default
    )
    {
        await using var transaction = await db.Database.BeginTransactionAsync(
            IsolationLevel.Serializable,
            cancellationToken
        );
        var request = await requestNormalizer.NormalizeAsync(input, cancellationToken);
        var entity = await calendarEventSeriesService.BuildEventAsync(
            request,
            LeaveConstants.SourceModule,
            LeaveConstants.LeaveEventTypeCode,
            cancellationToken: cancellationToken
        );
        db.LeaveSeries.Add(entity);
        await materializer.MaterializeAsync(
            entity.EventSeries!,
            RecurrenceOptions,
            materializationHandler,
            new LeaveSeriesMaterializationContext
            {
                LeaveSeries = entity,
                UserIds = request.UserIds.Distinct().ToList(),
            },
            cancellationToken
        );
        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        logger.LogInformation("Created leave series {LeaveSeriesId}.", entity.Id);
        return await MapLeaveSeriesResponseAsync(entity, cancellationToken);
    }

    public async Task<SchedulingLeaveSeriesResponse?> GetLeaveSeriesByIdAsync(
        int id,
        CancellationToken cancellationToken = default
    )
    {
        logger.LogDebug("Retrieving leave series {LeaveSeriesId}.", id);
        var entity = await LoadLeaveSeriesAsync(id, tracked: false, cancellationToken);
        if (entity is null)
        {
            logger.LogInformation("Leave series {LeaveSeriesId} was not found.", id);
            return null;
        }
        return await MapLeaveSeriesResponseAsync(entity, cancellationToken);
    }

    public async Task<IReadOnlyList<SchedulingLeaveSeriesResponse>> GetLeaveSeriesByUserAsync(
        Guid userId,
        CancellationToken cancellationToken = default
    )
    {
        var entities = await db
            .LeaveSeries.AsNoTracking()
            .Include(series => series.EventSeries!)
                .ThenInclude(eventSeries => eventSeries.Events)
            .Include(series => series.Users)
            .Include(series => series.LeaveEntries)
            .Where(series => series.Users.Any(user => user.UserId == userId))
            .OrderByDescending(series => series.EventSeries!.StartAtUtc)
            .ToListAsync(cancellationToken);
        return await MapLeaveSeriesResponsesAsync(entities, cancellationToken);
    }

    public async Task<SchedulingLeaveSeriesResponse?> UpdateLeaveSeriesAsync(
        int id,
        SchedulingLeaveSeriesRequest input,
        CancellationToken cancellationToken = default
    )
    {
        logger.LogInformation("Updating leave series {LeaveSeriesId}.", id);
        await using var transaction = await db.Database.BeginTransactionAsync(
            IsolationLevel.Serializable,
            cancellationToken
        );
        var entity = await LoadLeaveSeriesAsync(id, tracked: true, cancellationToken);
        if (entity is null)
        {
            logger.LogInformation("Leave series {LeaveSeriesId} was not found for update.", id);
            return null;
        }
        var request = await requestNormalizer.NormalizeAsync(input, cancellationToken);
        var eventSeries = entity.EventSeries!;
        var existingEntries = entity.LeaveEntries.ToList();
        var oldValues = CaptureCopiedValues(eventSeries);
        var oldLeaveTypeId = entity.LeaveTypeId;
        var oldUserIds = entity.Users.Select(user => user.UserId).Distinct().Order().ToList();
        var recurrenceChanged = calendarEventSeriesService.HasRecurrenceChanged(entity, request);
        var previousSchedule =
            recurrenceChanged && eventSeries.LocationId != request.LocationId
                ? new EventSeries
                {
                    AllDay = eventSeries.AllDay,
                    RecurrenceRule = eventSeries.RecurrenceRule,
                    StartAtUtc = eventSeries.StartAtUtc,
                    EndAtUtc = eventSeries.EndAtUtc,
                    TimeZoneId = eventSeries.TimeZoneId,
                }
                : null;
        var newUserIds = request.UserIds.Distinct().ToList();
        var userIdsChanged = HasUserIdsChanged(oldUserIds, newUserIds);
        var removedSeriesUsers = entity.Users.Where(user => !newUserIds.Contains(user.UserId)).ToList();

        var updated = await calendarEventSeriesService.UpdateEventAsync(
            request,
            entity,
            LeaveConstants.SourceModule,
            LeaveConstants.LeaveEventTypeCode,
            cancellationToken: cancellationToken
        );
        if (updated is null)
            throw new InvalidOperationException("Failed to update leave series.");
        db.Entry(entity).Property(item => item.UpdatedOn).IsModified = true;
        db.Set<LeaveSeriesUser>().RemoveRange(removedSeriesUsers);
        var newValues = CaptureCopiedValues(eventSeries);
        if (recurrenceChanged)
        {
            await materializer.RegenerateDraftSeriesAsync(
                updated.EventSeries!,
                RecurrenceOptions,
                materializationHandler,
                new LeaveSeriesMaterializationContext
                {
                    LeaveSeries = updated,
                    UserIds = newUserIds,
                    ExistingEntries = existingEntries,
                    RestoreOccurrence = previousSchedule is null
                        ? null
                        : CreateOccurrenceRestorer(
                            previousSchedule,
                            eventSeries,
                            existingEntries,
                            oldValues,
                            newValues,
                            oldLeaveTypeId,
                            oldUserIds
                        ),
                },
                cancellationToken
            );
        }
        else
        {
            foreach (var entry in GetCurrentEntries(existingEntries))
            {
                ApplyCopiedFieldUpdatesPreservingOverrides(entry.Event!, oldValues, newValues);
                if (entry.LeaveTypeId == oldLeaveTypeId)
                    entry.LeaveTypeId = request.LeaveTypeId;
                if (!HasUserIdsChanged(entry.Users.Select(user => user.UserId).ToArray(), oldUserIds))
                {
                    if (userIdsChanged)
                        db.Entry(entry).Property(item => item.UpdatedOn).IsModified = true;
                    SyncEntryUsers(entry, newUserIds);
                }
            }
        }
        if (!recurrenceChanged)
        {
            db.ChangeTracker.DetectChanges();
            foreach (var entry in GetCurrentEntries(entity.LeaveEntries))
            {
                if (HasEventChanged(entry.Event!))
                    db.Entry(entry).Property(item => item.UpdatedOn).IsModified = true;
            }
        }
        ValidatePropagatedEntries(entity, GetCurrentEntries(entity.LeaveEntries));
        await db.SaveChangesAsync(cancellationToken);
        await conflictService.InvalidateResolvedOverridesAsync(
            existingEntries.Select(entry => LeaveConflictParticipantProvider.IdentityFor(entry.EventId)).ToList(),
            cancellationToken: cancellationToken
        );
        await transaction.CommitAsync(cancellationToken);
        logger.LogInformation("Updated leave series {LeaveSeriesId}.", id);
        return await MapLeaveSeriesResponseAsync(updated, cancellationToken);
    }

    private Func<LeaveEntry, bool>? CreateOccurrenceRestorer(
        EventSeries previous,
        EventSeries series,
        IReadOnlyCollection<LeaveEntry> existingEntries,
        LeaveEventCopiedValues oldValues,
        LeaveEventCopiedValues newValues,
        int oldLeaveTypeId,
        IReadOnlyCollection<Guid> oldUserIds
    )
    {
        if (series.AllDay != previous.AllDay || series.RecurrenceRule?.Trim() != previous.RecurrenceRule?.Trim())
            return null;

        var oldZone = timeZoneResolver.Resolve(previous.TimeZoneId);
        var newZone = timeZoneResolver.Resolve(series.TimeZoneId);
        if (series.ToLocalTimeRange(timeZoneService, newZone) != previous.ToLocalTimeRange(timeZoneService, oldZone))
            return null;

        // The UTC instants may change. The original local starts identify the slots that can retain overrides.
        var previousStarts = recurrenceExpander
            .ExpandAllBounded(previous, RecurrenceOptions.MaximumOccurrences)
            .Select(entry => timeZoneService.ToLocalUnspecified(entry.StartAtUtc, oldZone))
            .ToHashSet();
        var originals = existingEntries
            .Where(entry =>
                entry.Event is { SeriesStartAtUtc: not null } occurrence
                && occurrence.StatusTypeCode != CalendarEventStatusTypeCodes.Cancelled
            )
            .Select(entry =>
                (
                    Event: entry.Event!,
                    entry.LeaveTypeId,
                    UserIds: entry.Users.Select(user => user.UserId).Order().ToArray()
                )
            )
            .ToLookup(entry => timeZoneService.ToLocalUnspecified(entry.Event.SeriesStartAtUtc!.Value, oldZone));

        return entry =>
        {
            var occurrence = entry.Event!;
            var localStart = timeZoneService.ToLocalUnspecified(occurrence.StartAtUtc, newZone);
            var original = originals[localStart].FirstOrDefault();
            if (original.Event is not { } oldEvent)
                return !previousStarts.Contains(localStart);

            ApplyCopiedFieldUpdatesPreservingOverrides(occurrence, oldValues, newValues, oldEvent);
            if (original.LeaveTypeId != oldLeaveTypeId)
                entry.LeaveTypeId = original.LeaveTypeId;
            if (!original.UserIds.SequenceEqual(oldUserIds))
                LeaveEventFactory.SyncEntryUsers(entry, original.UserIds);

            occurrence.AllDay = oldEvent.AllDay;
            occurrence.ExceptionReasonCodes = oldEvent.ExceptionReasonCodes;
            if (oldEvent.LocationId != oldValues.LocationId || oldEvent.TimeZoneId != previous.TimeZoneId)
            {
                occurrence.StartAtUtc = oldEvent.StartAtUtc;
                occurrence.EndAtUtc = oldEvent.EndAtUtc;
                occurrence.TimeZoneId = oldEvent.TimeZoneId;
            }
            else
            {
                if (oldEvent.StartAtUtc != oldEvent.SeriesStartAtUtc)
                    occurrence.StartAtUtc = MoveToTimeZone(oldEvent.StartAtUtc, oldZone, newZone);
                if (oldEvent.EndAtUtc != oldEvent.SeriesEndAtUtc)
                    occurrence.EndAtUtc = oldEvent.EndAtUtc is { } end ? MoveToTimeZone(end, oldZone, newZone) : null;
            }

            CalendarEventExceptionHelper.UpdateExceptionFlag(occurrence);
            return true;
        };
    }

    private DateTimeOffset MoveToTimeZone(DateTimeOffset instant, TimeZoneInfo oldZone, TimeZoneInfo newZone) =>
        timeZoneService.ToUtcInstant(timeZoneService.ToLocalUnspecified(instant, oldZone), newZone);

    public async Task<bool> DeleteLeaveSeriesAsync(int id, CancellationToken cancellationToken = default)
    {
        logger.LogInformation("Deleting leave series {LeaveSeriesId}.", id);
        await using var transaction = await db.Database.BeginTransactionAsync(
            IsolationLevel.Serializable,
            cancellationToken
        );
        var entity = await LoadLeaveSeriesAsync(id, tracked: true, cancellationToken);
        if (entity is null)
        {
            logger.LogInformation("Leave series {LeaveSeriesId} was not found for delete.", id);
            return false;
        }
        var eventSeries = entity.EventSeries!;
        if (
            !calendarEventSeriesService.IsDeletable(
                entity,
                LeaveConstants.SourceModule,
                LeaveConstants.LeaveEventTypeCode
            )
        )
            throw new InvalidOperationException($"Leave series {id} can only be deleted while in draft status.");
        // Leave has no publish/cancel lifecycle: deleting a series removes all its occurrences.
        var entries = entity.LeaveEntries.ToList();
        var events = eventSeries.Events.Concat(entries.Select(entry => entry.Event!)).Distinct().ToList();
        db.Set<LeaveEntryUser>().RemoveRange(entries.SelectMany(entry => entry.Users));
        db.LeaveEntries.RemoveRange(entries);
        db.Events.RemoveRange(events);
        db.LeaveSeriesUsers.RemoveRange(entity.Users);
        db.LeaveSeries.Remove(entity);
        db.EventSeries.Remove(eventSeries);
        await db.SaveChangesAsync(cancellationToken);
        await conflictService.InvalidateResolvedOverridesAsync(
            events.Select(eventEntity => LeaveConflictParticipantProvider.IdentityFor(eventEntity.Id)).ToList(),
            cancellationToken: cancellationToken
        );
        await transaction.CommitAsync(cancellationToken);
        logger.LogInformation("Deleted leave series {LeaveSeriesId}.", id);
        return true;
    }

    private IReadOnlyCollection<LeaveEntry> GetCurrentEntries(IEnumerable<LeaveEntry> entries) =>
        entries.Where(entry => db.Entry(entry).State != EntityState.Deleted && entry.Event is not null).ToList();

    private bool HasEventChanged(Event eventEntity) => db.Entry(eventEntity).State == EntityState.Modified;

    private static bool HasUserIdsChanged(
        IReadOnlyCollection<Guid> previousUserIds,
        IReadOnlyCollection<Guid> userIds
    ) => !previousUserIds.ToHashSet().SetEquals(userIds);

    private void SyncEntryUsers(LeaveEntry entry, IReadOnlyCollection<Guid> userIds)
    {
        var requestedUserIds = userIds.Distinct().ToHashSet();
        db.Set<LeaveEntryUser>().RemoveRange(entry.Users.Where(user => !requestedUserIds.Contains(user.UserId)));
        LeaveEventFactory.SyncEntryUsers(entry, requestedUserIds.ToList());
    }

    private static void ValidatePropagatedEntries(LeaveSeries series, IEnumerable<LeaveEntry> entries)
    {
        foreach (var entry in entries)
        {
            if (entry.Users.Count == 0)
                throw new InvalidOperationException(
                    $"Leave series {series.Id} update would leave an entry without any users."
                );
        }
    }

    private Task<LeaveSeries?> LoadLeaveSeriesAsync(int id, bool tracked, CancellationToken cancellationToken)
    {
        var query = tracked ? db.LeaveSeries : db.LeaveSeries.AsNoTracking();
        return query
            .Include(series => series.EventSeries!)
                .ThenInclude(eventSeries => eventSeries.Events)
            .Include(series => series.Users)
            .Include(series => series.LeaveEntries)
                .ThenInclude(entry => entry.Event)
            .Include(series => series.LeaveEntries)
                .ThenInclude(entry => entry.Users)
            .SingleOrDefaultAsync(series => series.Id == id, cancellationToken);
    }

    private async Task<SchedulingLeaveSeriesResponse> MapLeaveSeriesResponseAsync(
        LeaveSeries series,
        CancellationToken cancellationToken
    ) => (await MapLeaveSeriesResponsesAsync([series], cancellationToken)).Single();

    private async Task<IReadOnlyList<SchedulingLeaveSeriesResponse>> MapLeaveSeriesResponsesAsync(
        IReadOnlyCollection<LeaveSeries> series,
        CancellationToken cancellationToken
    )
    {
        if (series.Count == 0)
            return [];

        // Query persisted occurrences so regenerated/deleted tracked entities cannot leak into responses.
        var seriesIds = series.Select(item => item.Id).ToList();
        var occurrences = await db
            .LeaveEntries.AsNoTracking()
            .Where(entry => entry.LeaveSeriesId.HasValue && seriesIds.Contains(entry.LeaveSeriesId.Value))
            .Where(entry => entry.Event != null)
            .OrderBy(entry => entry.Id)
            .Select(entry => new
            {
                SeriesId = entry.LeaveSeriesId!.Value,
                EntryId = entry.Id,
                entry.EventId,
            })
            .ToListAsync(cancellationToken);
        var bySeries = occurrences.ToLookup(entry => entry.SeriesId);

        return series
            .Select(item =>
            {
                var entries = bySeries[item.Id].ToList();
                return schedulingLeaveEventMapper.ToSchedulingLeaveSeriesResponse(
                    item,
                    entries.Select(entry => entry.EventId).ToList(),
                    entries.Select(entry => entry.EntryId).ToList()
                );
            })
            .ToList();
    }

    private static LeaveEventCopiedValues CaptureCopiedValues(EventSeries eventSeries)
    {
        ArgumentNullException.ThrowIfNull(eventSeries);

        return new LeaveEventCopiedValues(
            eventSeries.Title,
            eventSeries.Description,
            eventSeries.Notes,
            eventSeries.Color,
            eventSeries.LocationId
        );
    }

    private static void ApplyCopiedFieldUpdatesPreservingOverrides(
        Event eventEntity,
        LeaveEventCopiedValues oldValues,
        LeaveEventCopiedValues newValues,
        Event? previousOccurrence = null
    )
    {
        ArgumentNullException.ThrowIfNull(eventEntity);
        ArgumentNullException.ThrowIfNull(oldValues);
        ArgumentNullException.ThrowIfNull(newValues);

        var previous = previousOccurrence ?? eventEntity;
        eventEntity.Title = previous.Title == oldValues.Title ? newValues.Title : previous.Title;
        eventEntity.Description =
            previous.Description == oldValues.Description ? newValues.Description : previous.Description;
        eventEntity.Notes = previous.Notes == oldValues.Notes ? newValues.Notes : previous.Notes;
        eventEntity.Color = previous.Color == oldValues.Color ? newValues.Color : previous.Color;
        eventEntity.LocationId =
            previous.LocationId == oldValues.LocationId ? newValues.LocationId : previous.LocationId;
    }

    private sealed record LeaveEventCopiedValues(
        string Title,
        string? Description,
        string? Notes,
        string? Color,
        int? LocationId
    );
}
