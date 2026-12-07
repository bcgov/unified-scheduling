import type { LoanOutCalendarUser } from '@/api-access/generated/models';
import type { CalendarModuleContribution } from '@/modules/calendar/registry/calendarRegistryTypes';
import { useLoanOutSchedulingUsers } from '@/modules/loanout/api/loanOutApi';
import { useCalendarAlertStore, type CalendarAlert } from '@/modules/calendar/calendarAlertStore';
import { DateTime } from 'luxon';
import type { LeaveCalendarEvent } from '@/modules/leave/api/leaveApi';
import {
  mapLeaveCalendarOccurrence,
  type CalendarSchedulingEventsData,
  type CalendarSchedulingUserResource,
} from './calendarSchedulingEventsContribution';
import type { CalendarSchedulingEvent } from '../calendarSchedulingData';
import { formatUserName } from '@/utils/user';
import { canViewLoanOut } from '../calendarSchedulingPermissions';
import {
  isSchedulingMatrixView,
  loadSchedulingLeaveOccurrences,
  resolveSchedulingCalendarLocationTimeZone,
} from '../calendarSchedulingLeave';
import { isSchedulingCancelled, isSchedulingPublished } from '../schedulingLifecycle';

export const schedulingLoanOutContributionId = 'scheduling.loanout';
const borrowedLeaveAlert: CalendarAlert = {
  id: 'scheduling.loanout.leave-unavailable',
  severity: 'error',
  message: 'Leave for borrowed employees could not be loaded. Refresh to retry.',
  showInPrint: true,
};

export const calendarSchedulingLoanOutContribution: CalendarModuleContribution = {
  moduleId: 'loanout',
  contributionId: schedulingLoanOutContributionId,
  isAvailable: (runtimeContext) =>
    Boolean(runtimeContext.featureFlags.Scheduling?.enabled) && canViewLoanOut(runtimeContext),
  onDeactivate() {
    useCalendarAlertStore().clearAlert(borrowedLeaveAlert.id);
  },
  async load(context, options, runtimeContext) {
    runtimeContext ??= options?.runtimeContext;
    const signal = options?.signal;
    signal?.throwIfAborted();
    const timeZone = resolveSchedulingCalendarLocationTimeZone(context);
    const loanOutUsers = await loadLoanOutUsers(
      {
        startDate: context.startDate,
        endDate: getInclusiveEndDate(context.endDate),
        locationId: context.locationId,
        timeZoneId: timeZone,
      },
      signal,
    );
    signal?.throwIfAborted();
    const userFilter = Array.isArray(context.filters.userIds) ? context.filters.userIds : [];
    const selectedLoanOutUsers = userFilter.length
      ? loanOutUsers.filter((user) => userFilter.includes(user.id))
      : loanOutUsers;
    const resources = selectedLoanOutUsers.map(mapLoanOutUserToResource);
    const isMatrix = isSchedulingMatrixView(context.activeViewId);
    const isDefaultCalendar = context.activeViewId === 'calendar-default';
    let leave: LeaveCalendarEvent[] = [];
    if ((isMatrix || isDefaultCalendar) && runtimeContext && canViewLoanOut(runtimeContext)) {
      leave = await loadSchedulingLeaveOccurrences(context, resources, runtimeContext, borrowedLeaveAlert, signal);
    } else {
      useCalendarAlertStore().clearAlert(borrowedLeaveAlert.id);
    }
    signal?.throwIfAborted();
    return {
      moduleId: 'loanout',
      contributionId: schedulingLoanOutContributionId,
      events: isDefaultCalendar
        ? projectDefaultCalendarLeave(
            leave.filter(
              (event) =>
                !event.cancelledAt &&
                !isSchedulingCancelled(event.statusTypeCode) &&
                (runtimeContext?.presentationMode !== 'print' || isSchedulingPublished(event.statusTypeCode)),
            ),
            resources,
            DateTime.fromISO(context.startDate, { zone: timeZone }).toMillis(),
            DateTime.fromISO(context.endDate, { zone: timeZone }).toMillis(),
          )
        : [],
      resources,
      data: {
        leaveEvents: isMatrix ? leave.map(mapLeaveCalendarOccurrence) : [],
      } satisfies CalendarSchedulingEventsData,
    };
  },
};

async function loadLoanOutUsers(
  request: {
    startDate: string;
    endDate: string;
    locationId?: number;
    timeZoneId: string;
  },
  signal?: AbortSignal,
): Promise<LoanOutCalendarUser[]> {
  const result = useLoanOutSchedulingUsers(request, signal);

  await result.execute();
  signal?.throwIfAborted();

  if (result.error.value) throw result.error.value;
  if (!result.data.value) throw new Error('Failed to load loan-out users.');
  return result.data.value;
}

function getInclusiveEndDate(exclusiveEndDate: string) {
  const inclusiveEndDate = DateTime.fromISO(exclusiveEndDate, { zone: 'utc' }).minus({ days: 1 }).toISODate();
  if (!inclusiveEndDate) {
    throw new Error('Failed to resolve the loan-out date range.');
  }
  return inclusiveEndDate;
}

function mapLoanOutUserToResource(user: LoanOutCalendarUser) {
  const title = formatUserName(user);
  const initials = `${user.firstName.trim().charAt(0)}${user.lastName.trim().charAt(0)}`.toUpperCase();

  return {
    id: user.id,
    type: 'user',
    sourceModule: 'loanout',
    homeLocationId: user.homeLocationId ?? undefined,
    label: title,
    title,
    subtitle: user.rank ?? undefined,
    meta: user.badgeNumber ? [{ value: user.badgeNumber }] : undefined,
    avatarText: initials || user.idirName.trim().slice(0, 2).toUpperCase() || undefined,
    loanOutMetaData: validateLoanOutMetaData(user),
  };
}

function validateLoanOutMetaData(user: LoanOutCalendarUser) {
  return (user.loanOutMetaData ?? []).map((metadata) => {
    if (!metadata.startAtUtc || !DateTime.fromISO(metadata.startAtUtc, { setZone: true }).isValid) {
      throw new Error(`Loan-out metadata for user ${user.id} is missing a valid start time.`);
    }

    if (metadata.endAtUtc) {
      const endAt = DateTime.fromISO(metadata.endAtUtc, { setZone: true });
      if (!endAt.isValid || endAt.toMillis() < DateTime.fromISO(metadata.startAtUtc).toMillis()) {
        throw new Error(`Loan-out metadata for user ${user.id} has an invalid end time.`);
      }
    }

    return metadata;
  });
}

// FullCalendar still shows clipped loan-out entries alongside location-scoped Scheduling events.
function projectDefaultCalendarLeave(
  events: LeaveCalendarEvent[],
  borrowed: CalendarSchedulingUserResource[],
  rangeStart: number,
  rangeEnd: number,
): CalendarSchedulingEvent[] {
  const result: CalendarSchedulingEvent[] = [];
  for (const event of events) {
    const projections = new Map<string, { start: number; end: number; users: string[] }>();
    const start = Math.max(Date.parse(event.start), rangeStart);
    const end = Math.min(Date.parse(event.end ?? event.start), rangeEnd);
    for (const userId of event.userIds ?? []) {
      const windows = borrowed.find((user) => user.id === userId)?.loanOutMetaData ?? [];
      const overlaps = windows
        .flatMap((window) => {
          if (!window.startAtUtc || !window.endAtUtc) return [];
          const overlapStart = Math.max(start, Date.parse(window.startAtUtc));
          const overlapEnd = Math.min(end, Date.parse(window.endAtUtc));
          return overlapEnd > overlapStart ? [{ start: overlapStart, end: overlapEnd }] : [];
        })
        .sort((left, right) => left.start - right.start);
      const intervals: typeof overlaps = [];
      for (const overlap of overlaps) {
        const last = intervals.at(-1);
        if (last && overlap.start <= last.end) last.end = Math.max(last.end, overlap.end);
        else intervals.push(overlap);
      }
      for (const interval of intervals) {
        const key = `${interval.start}:${interval.end}`;
        const projection = projections.get(key) ?? { ...interval, users: [] };
        if (!projection.users.includes(userId)) projection.users.push(userId);
        projections.set(key, projection);
      }
    }
    for (const [key, projection] of projections) {
      const mapped = mapLeaveCalendarOccurrence({
        ...event,
        id: `${event.id}.location.${key}`,
        start: new Date(projection.start).toISOString(),
        end: new Date(projection.end).toISOString(),
        userIds: projection.users,
      });
      result.push({
        ...mapped,
        isReadOnly: true,
        metadata: {
          ...mapped.metadata,
          originalLeaveOccurrence: { id: event.id, start: event.start, end: event.end ?? undefined },
        },
      });
    }
  }
  return result;
}
