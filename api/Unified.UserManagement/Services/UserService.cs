using System.Data;
using Mapster;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Unified.Common.Contracts;
using Unified.Common.Events;
using Unified.Common.Logging;
using Unified.Common.Time;
using Unified.Db;
using Unified.Db.Extensions;
using Unified.Db.Models.UserManagement;
using Unified.UserManagement.FeatureFlags;
using Unified.UserManagement.Guards;
using Unified.UserManagement.Models;
using Unified.UserManagement.Queries;

namespace Unified.UserManagement.Services;

public sealed class UserService(
    UnifiedDbContext DB,
    IOptions<UserManagementFeatureFlags> featureFlags,
    ILogger<UserService> logger,
    ITimeZoneService timeZoneService,
    IEventDispatcher eventDispatcher
) : IUserService
{
    private const int DefaultPageSize = 25;
    private const int MaxPageSize = 150;

    public async Task<IReadOnlyCollection<UserResponse>> GetAllAsync(
        UserQueryParams? queryParams = null,
        CancellationToken cancellationToken = default
    )
    {
        logger.LogDebug(
            "Retrieving users with search provided {HasSearch}, search length {SearchLength}, location {LocationId}, enabled {IsEnabled}",
            LogSanitizer.HasValue(queryParams?.Search),
            LogSanitizer.Length(queryParams?.Search),
            queryParams?.LocationId,
            queryParams?.IsEnabled
        );

        return await BuildFilteredQuery(queryParams).ProjectToType<UserResponse>().ToListAsync(cancellationToken);
    }

    public async Task<PagedUserResponse> GetPagedAsync(
        PagedUserQueryParams? queryParams = null,
        CancellationToken cancellationToken = default
    )
    {
        var page = queryParams?.Page is > 0 ? queryParams.Page.Value : 1;
        var pageSize = queryParams?.PageSize is > 0
            ? Math.Min(queryParams.PageSize.Value, MaxPageSize)
            : DefaultPageSize;

        logger.LogDebug(
            "Retrieving users page {Page} with page size {PageSize}, search provided {HasSearch}, location count {LocationCount}, enabled {IsEnabled}",
            page,
            pageSize,
            LogSanitizer.HasValue(queryParams?.Search),
            queryParams?.LocationId?.Count ?? 0,
            queryParams?.IsEnabled
        );

        await LocationGuard.EnsureValidAsync(DB, queryParams?.LocationId, cancellationToken);

        var query = BuildFilteredPagedQuery(queryParams);
        var totalCount = await query.CountAsync(cancellationToken);
        var data = await query
            .Skip((int)Math.Min(((long)page - 1) * pageSize, int.MaxValue))
            .Take(pageSize)
            .ProjectToType<UserResponse>()
            .ToListAsync(cancellationToken);

        return new PagedUserResponse
        {
            Page = page,
            PageSize = pageSize,
            TotalCount = totalCount,
            Data = data,
        };
    }

    private IQueryable<User> DefaultBuildFilteredQuery(string? search, bool? isEnabledFilter)
    {
        var query = DB.Users.AsNoTracking();

        if (search?.Trim() is { Length: > 0 } searchText)
        {
            var normalizedSearchText = searchText.ToLowerInvariant();
            var searchByBadgeNumber = featureFlags.Value.UserBadgeNumber is { Enabled: true };

            query = query.Where(user =>
                user.FirstName.ToLower().Contains(normalizedSearchText)
                || user.LastName.ToLower().Contains(normalizedSearchText)
                || (searchByBadgeNumber && (user.BadgeNumber ?? string.Empty).ToLower().Contains(normalizedSearchText))
            );
        }

        if (isEnabledFilter is bool isEnabled)
        {
            query = query.Where(x => x.IsEnabled == isEnabled);
        }

        return query;
    }

    private IQueryable<User> BuildFilteredPagedQuery(PagedUserQueryParams? queryParams)
    {
        var query = DefaultBuildFilteredQuery(queryParams?.Search, queryParams?.IsEnabled);

        if (queryParams?.LocationId is { Count: > 0 } locationIds)
        {
            query = query.Where(x => x.HomeLocationId != null && locationIds.Contains(x.HomeLocationId.Value));
        }

        return query
            .OrderBy(user =>
                DB.PositionTypes.Where(position => position.Code == user.Rank && position.Code != string.Empty)
                    .Select(position => (long?)position.DisplayOrder)
                    .FirstOrDefault()
                ?? long.MaxValue
            )
            .ThenBy(user => user.LastName)
            .ThenBy(user => user.FirstName)
            .ThenBy(user => user.Id);
    }

    private IQueryable<User> BuildFilteredQuery(UserQueryParams? queryParams)
    {
        var query = DefaultBuildFilteredQuery(queryParams?.Search, queryParams?.IsEnabled);

        if (queryParams?.LocationId is int locationId)
        {
            query = query.Where(x => x.HomeLocationId == locationId);
        }

        return query.OrderBy(x => x.LastName).ThenBy(x => x.FirstName);
    }

    public async Task<UserResponse?> GetByIdAsync(Guid id, CancellationToken cancellationToken = default)
    {
        return await DB
            .Users.AsNoTracking()
            .Where(x => x.Id == id)
            .ProjectToType<UserResponse>()
            .SingleOrDefaultAsync(cancellationToken);
    }

    public Task<UserNameResponse?> GetNameByIdAsync(Guid id, CancellationToken cancellationToken = default)
    {
        return DB
            .Users.AsNoTracking()
            .Where(user => user.Id == id)
            .Select(user => new UserNameResponse(user.FirstName, user.LastName))
            .SingleOrDefaultAsync(cancellationToken);
    }

    public async Task<UserResponse> CreateAsync(UserRequestDto request, CancellationToken cancellationToken = default)
    {
        await EnsureIdirNameIsUniqueAsync(request.IdirName, cancellationToken: cancellationToken);
        await LocationGuard.EnsureValidAsync(DB, [request.HomeLocationId], cancellationToken);
        await EnsureTrainingProfileExistsAsync(request.TrainingProfileId, cancellationToken);

        var userEntity = new User
        {
            Id = Guid.NewGuid(),
            IdirName = request.IdirName!,
            IsEnabled = request.IsEnabled,
            FirstName = request.FirstName!.Trim(),
            LastName = request.LastName!.Trim(),
            Email = request.Email!.Trim(),
            Gender = request.Gender,
            Rank = request.Rank?.Trim(),
            BadgeNumber = request.BadgeNumber?.Trim(),
            EmployeeNumber = request.EmployeeNumber.Trim(),
            HomeLocationId = request.HomeLocationId,
            TrainingProfileId = request.TrainingProfileId,
            PendingRegistration = true,
        };

        DB.Users.Add(userEntity);

        await using var transaction = await DB.Database.BeginTransactionAsync(cancellationToken);

        await DB.SaveChangesAsync(cancellationToken);
        await eventDispatcher.PublishAsync(
            new UserCreatedSignal(userEntity.Id, DateTimeOffset.UtcNow),
            cancellationToken
        );
        await DB.SaveChangesAsync(cancellationToken);

        await transaction.CommitAsync(cancellationToken);

        logger.LogInformation("Created user {UserId}", userEntity.Id);

        return userEntity.Adapt<UserResponse>();
    }

    public async Task<UserResponse?> UpdateAsync(
        Guid id,
        UserRequestDto request,
        CancellationToken cancellationToken = default
    )
    {
        var userEntity = await DB.Users.SingleOrDefaultAsync(x => x.Id == id, cancellationToken);

        if (userEntity is null)
        {
            logger.LogDebug("User {UserId} was not found for update", id);
            return null;
        }

        userEntity.IsEnabled = request.IsEnabled;
        userEntity.FirstName = request.FirstName!.Trim();
        userEntity.LastName = request.LastName!.Trim();
        userEntity.Email = request.Email!.Trim();
        if (!string.IsNullOrEmpty(request.IdirName))
        {
            await EnsureIdirNameIsUniqueAsync(request.IdirName, userEntity.Id, cancellationToken);
            userEntity.IdirName = request.IdirName;
        }

        await LocationGuard.EnsureValidAsync(DB, [request.HomeLocationId], cancellationToken);
        await EnsureTrainingProfileExistsAsync(request.TrainingProfileId, cancellationToken);

        userEntity.Gender = request.Gender;
        userEntity.Rank = request.Rank?.Trim();
        userEntity.BadgeNumber = request.BadgeNumber?.Trim();
        userEntity.EmployeeNumber = request.EmployeeNumber.Trim();
        var previousLocationId = userEntity.HomeLocationId;
        var homeLocationChanged = previousLocationId != request.HomeLocationId;
        await using var transaction =
            homeLocationChanged && DB.Database.CurrentTransaction is null
                ? await DB.Database.BeginTransactionAsync(IsolationLevel.Serializable, cancellationToken)
                : null;
        userEntity.HomeLocationId = request.HomeLocationId;
        userEntity.TrainingProfileId = request.TrainingProfileId;

        await DB.SaveChangesAsync(cancellationToken);
        await DB.Entry(userEntity).Collection(user => user.UserLocations).LoadAsync(cancellationToken);
        if (homeLocationChanged)
        {
            var changedAt = DateTimeOffset.UtcNow;
            if (previousLocationId is int locationId)
            {
                var effectiveFrom = userEntity
                    .UserLocations.Select(location => (DateTimeOffset?)location.EffectiveUntil)
                    .DefaultIfEmpty(null)
                    .Max();

                userEntity.UserLocations.Add(
                    new UserLocation
                    {
                        UserId = userEntity.Id,
                        User = userEntity,
                        LocationId = locationId,
                        EffectiveFrom = effectiveFrom,
                        EffectiveUntil = changedAt,
                    }
                );
            }
            logger.LogInformation("User {UserId} home location changed", userEntity.Id);
            await eventDispatcher.PublishAsync(
                new UserHomeLocationChangedSignal(userEntity.Id, changedAt),
                cancellationToken
            );
            await DB.SaveChangesAsync(cancellationToken);
        }

        if (transaction is not null)
            await transaction.CommitAsync(cancellationToken);

        logger.LogInformation("Updated user {UserId}", userEntity.Id);

        return userEntity.Adapt<UserResponse>();
    }

    private async Task EnsureIdirNameIsUniqueAsync(
        string? idirName,
        Guid? excludingUserId = null,
        CancellationToken cancellationToken = default
    )
    {
        var normalizedIdirUsername = UserIdirNameLookup.Normalize(idirName);
        if (normalizedIdirUsername is null)
        {
            return;
        }

        var exists = await DB.Users.GetUsersByIdirName(normalizedIdirUsername, excludingUserId, cancellationToken);

        if (exists)
        {
            throw new InvalidOperationException($"A user with IDIR name '{normalizedIdirUsername}' already exists.");
        }
    }

    private async Task EnsureTrainingProfileExistsAsync(
        int? trainingProfileId,
        CancellationToken cancellationToken = default
    )
    {
        if (trainingProfileId is null)
        {
            return;
        }

        var now = DateTimeOffset.UtcNow;

        var exists = await DB
            .TrainingProfileTypes.AsNoTracking()
            .AnyAsync(
                profile =>
                    profile.Id == trainingProfileId
                    && profile.EffectiveDate <= now
                    && (profile.ExpiryDate == null || profile.ExpiryDate > now),
                cancellationToken
            );

        if (!exists)
        {
            throw new InvalidOperationException(
                $"Training profile '{trainingProfileId}' was not found or is not active."
            );
        }
    }

    public async Task<IReadOnlyCollection<UserRoleResponseDto>> GetRolesAsync(
        Guid id,
        CancellationToken cancellationToken = default
    )
    {
        var user = await DB
            .Users.AsNoTracking()
            .Include(x => x.HomeLocation)
            .SingleOrDefaultAsync(x => x.Id == id, cancellationToken);

        if (user is null)
        {
            throw new KeyNotFoundException($"User {id} not found.");
        }

        var timezoneId = user.HomeLocation?.Timezone;

        var userRoles = await DB
            .UserRoles.AsNoTracking()
            .Where(x => x.UserId == id)
            .OrderByDescending(x => x.EffectiveDate)
            .ThenBy(x => x.RoleId)
            .ToListAsync(cancellationToken);

        return userRoles.Select(x => MapUserRoleResponse(x, timezoneId)).ToList();
    }

    public async Task<UserRoleResponseDto> AssignRoleAsync(
        Guid id,
        AssignUserRoleRequestDto request,
        CancellationToken cancellationToken = default
    )
    {
        logger.LogInformation(
            "Assigning role {RoleId} to user {UserId} with effective date {EffectiveDate} and expiry date {ExpiryDate}",
            request.RoleId,
            id,
            request.EffectiveDate,
            request.ExpiryDate
        );

        var user = await DB
            .Users.AsNoTracking()
            .Include(x => x.HomeLocation)
            .SingleOrDefaultAsync(x => x.Id == id, cancellationToken);

        if (user is null)
        {
            throw new KeyNotFoundException($"User {id} not found.");
        }

        var effectiveDateUtc = timeZoneService.FromDateStringToStartOfDayInTimeZone(
            request.EffectiveDate,
            user.HomeLocation?.Timezone
        );
        DateTimeOffset? expiryDateUtc = !string.IsNullOrEmpty(request.ExpiryDate)
            ? timeZoneService.FromDateStringToEndOfDayInTimeZone(request.ExpiryDate, user.HomeLocation?.Timezone)
            : null;

        var roleExists = await DB.Roles.WhereActive().AnyAsync(r => r.Id == request.RoleId, cancellationToken);
        if (!roleExists)
        {
            throw new KeyNotFoundException($"Role {request.RoleId} not found.");
        }

        var userRole = await DB.UserRoles.SingleOrDefaultAsync(
            ur => ur.UserId == id && ur.RoleId == request.RoleId,
            cancellationToken
        );

        UserRole assignedUserRole;

        if (userRole is null)
        {
            logger.LogDebug("Creating new user role for user {UserId} and role {RoleId}", id, request.RoleId);
            assignedUserRole = new UserRole
            {
                UserId = id,
                RoleId = request.RoleId,
                EffectiveDate = effectiveDateUtc,
                ExpiryDate = expiryDateUtc,
                ExpiryReason = null,
            };

            DB.UserRoles.Add(assignedUserRole);
        }
        else
        {
            logger.LogDebug(
                "Updating existing user role (ID {UserRoleId}) for user {UserId} and role {RoleId}",
                userRole.Id,
                id,
                request.RoleId
            );
            userRole.EffectiveDate = effectiveDateUtc;
            userRole.ExpiryDate = expiryDateUtc;
            userRole.ExpiryReason = null;

            assignedUserRole = userRole;
        }

        await DB.SaveChangesAsync(cancellationToken);

        logger.LogInformation("Assigned role {RoleId} to user {UserId}", request.RoleId, id);

        var timezoneId = user.HomeLocation?.Timezone;

        return MapUserRoleResponse(assignedUserRole, timezoneId);
    }

    public async Task<UserRoleResponseDto> ExpireRoleAsync(
        Guid id,
        ExpireUserRoleRequestDto request,
        CancellationToken cancellationToken = default
    )
    {
        var user = await DB
            .Users.AsNoTracking()
            .Include(x => x.HomeLocation)
            .SingleOrDefaultAsync(x => x.Id == id, cancellationToken);
        if (user is null)
        {
            throw new KeyNotFoundException($"User {id} not found.");
        }

        var userRole = await DB.UserRoles.SingleOrDefaultAsync(
            ur => ur.UserId == id && ur.RoleId == request.RoleId,
            cancellationToken
        );

        if (userRole is null)
        {
            throw new KeyNotFoundException($"Role assignment for user {id} and role {request.RoleId} not found.");
        }

        userRole.ExpiryDate = DateTimeOffset.UtcNow;
        userRole.ExpiryReason = request.ExpiryReason;

        await DB.SaveChangesAsync(cancellationToken);

        logger.LogInformation(
            "Expired role {RoleId} for user {UserId} with reason provided {HasExpiryReason}",
            request.RoleId,
            id,
            LogSanitizer.HasValue(request.ExpiryReason)
        );

        return MapUserRoleResponse(userRole, user.HomeLocation?.Timezone);
    }

    private UserRoleResponseDto MapUserRoleResponse(UserRole userRole, string? timezoneId)
    {
        return new UserRoleResponseDto
        {
            Id = userRole.Id,
            UserId = userRole.UserId,
            RoleId = userRole.RoleId,
            EffectiveDate = timeZoneService.ToTimeZone(userRole.EffectiveDate, timezoneId),
            ExpiryDate = userRole.ExpiryDate is { } expiryDate
                ? timeZoneService.ToTimeZone(expiryDate, timezoneId)
                : null,
            ExpiryReason = userRole.ExpiryReason,
        };
    }

    public async Task<byte[]?> GetPhotoAsync(Guid id, CancellationToken cancellationToken = default)
    {
        return await DB
            .Users.AsNoTracking()
            .Where(x => x.Id == id)
            .Select(x => x.Photo)
            .SingleOrDefaultAsync(cancellationToken);
    }

    public async Task<UserResponse?> UploadPhotoAsync(
        Guid id,
        byte[] photo,
        CancellationToken cancellationToken = default
    )
    {
        var user = await DB.Users.SingleOrDefaultAsync(x => x.Id == id, cancellationToken);
        if (user is null)
        {
            return null;
        }

        user.Photo = photo;
        user.LastPhotoUpdate = DateTimeOffset.UtcNow;

        await DB.SaveChangesAsync(cancellationToken);

        return user.Adapt<UserResponse>();
    }
}
