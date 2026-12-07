import type { CalendarQueryContext, CalendarRuntimeContext } from '@/modules/calendar/calendarTypes';
import { useCalendarAlertStore, type CalendarAlert } from '@/modules/calendar/calendarAlertStore';
import { getLeaveCalendarEvents, type LeaveCalendarEvent } from '@/modules/leave/api/leaveApi';
import { useLocationsStore } from '@/stores/LocationsStore';
import { DateTime } from 'luxon';
import { canViewLeave } from './calendarSchedulingPermissions';
import { resolveSchedulingTimeZoneFromFilters, resolveSchedulingTimeZoneId } from './schedulingTimeZone';

export function isSchedulingMatrixView(viewId: string | undefined) {
  return viewId === 'calendar.matrix-schedule' || viewId === 'calendar.matrix-assignment';
}

export function resolveSchedulingCalendarLocationTimeZone(context: CalendarQueryContext) {
  const locationTimeZone =
    context.locationId == null ? undefined : useLocationsStore().entitiesMap[context.locationId]?.timezone;
  return resolveSchedulingTimeZoneId(locationTimeZone, resolveSchedulingTimeZoneFromFilters(context.filters));
}

export async function loadSchedulingLeaveOccurrences(
  context: CalendarQueryContext,
  employees: readonly { id: string }[],
  runtime: CalendarRuntimeContext | undefined,
  alert: CalendarAlert,
  signal?: AbortSignal,
): Promise<LeaveCalendarEvent[]> {
  signal?.throwIfAborted();
  const alerts = useCalendarAlertStore();
  const userIds = new Set(employees.map((employee) => employee.id));
  // Leave retrieval requires the module to be configured. canViewLeave alone defaults an absent flag to enabled.
  if (!userIds.size || context.locationId == null || !runtime?.featureFlags.Leave || !canViewLeave(runtime)) {
    alerts.clearAlert(alert.id);
    return [];
  }

  try {
    const zone = resolveSchedulingCalendarLocationTimeZone(context);
    const startAtUtc = DateTime.fromISO(context.startDate, { zone }).toUTC().toISO();
    const endAtUtc = DateTime.fromISO(context.endDate, { zone }).toUTC().toISO();
    if (!startAtUtc || !endAtUtc) throw new Error('Invalid leave calendar date range.');

    const events = await getLeaveCalendarEvents({ startAtUtc, endAtUtc, userIds: [...userIds] }, signal);
    signal?.throwIfAborted();
    alerts.clearAlert(alert.id);
    return events.flatMap((event) => {
      const members = event.userIds?.filter((userId) => userIds.has(userId));
      return members?.length ? [{ ...event, userIds: members }] : [];
    });
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof Error && error.name === 'AbortError') throw error;
    alerts.setAlert(alert);
    return [];
  }
}
