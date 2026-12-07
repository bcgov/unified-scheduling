import type { UserResponse, WorkingHoursResult } from '@/api-access/generated/models';
import {
  addDays,
  CALENDAR_ALL_DAY_LABEL,
  formatCalendarEventTimeRange,
  parseLocalDateOnly,
  startOfWeek,
  toDateTime,
} from '@/utils/date';
import type { CalendarPeriod } from '@/modules/calendar/calendarStore';
import { CalendarActionId, CalendarContributionId } from '@/modules/calendar/calendarIdentifiers';
import { getCalendarConflictSeverity } from '@/modules/calendar/calendarConflictFormatting';
import {
  getCalendarConflictsForEvent,
  getCalendarConflictsForEventAndResource,
  resolveCalendarEventId,
  selectCalendarConflicts,
  selectCalendarRestrictedWarnings,
  getCalendarRestrictedWarningsForEvent,
  selectCalendarEvents,
  selectContribution,
} from '@/modules/calendar/calendarSelectors';
import type {
  CalendarConflict,
  CalendarDataResponse,
  CalendarEventBase,
  CalendarQueryContext,
  CalendarRuntimeContext,
} from '@/modules/calendar/calendarTypes';
import {
  CalendarMatrixActionType,
  type CalendarMatrixCell,
  type CalendarMatrixCellHeader,
  type CalendarMatrixConflictItem,
  type CalendarMatrixDay,
  type CalendarMatrixActionDisplay,
  type CalendarMatrixActionTone,
  type CalendarMatrixEventItem,
  type CalendarMatrixResource,
  type CalendarMatrixSidePanelItem,
  type CalendarMatrixViewModel,
} from '@/modules/calendar/components/matrix/calendarMatrixTypes';
import {
  isLeaveEvent,
  isLoanOutEvent,
  isCalendarSchedulingEvent,
  type CalendarAssignmentCapacitySlotState,
  type CalendarAssignmentPartialCoverageShift,
  type CalendarSchedulingEvent,
} from './calendarSchedulingData';
import {
  mapUserToCalendarSchedulingResource,
  type CalendarSchedulingEventsData,
  type CalendarSchedulingUserResource,
} from './contributions/calendarSchedulingEventsContribution';
import { useUsersStore } from '@/stores/Users';
import { schedulingLoanOutContributionId } from './contributions/calendarSchedulingLoanOutContribution';
import { canViewLeave, canViewLoanOut } from './calendarSchedulingPermissions';
import { useLocationsStore } from '@/stores/LocationsStore';
import {
  schedulingAssignmentResourcesContributionId,
  type CalendarSchedulingAssignmentResource,
} from './contributions/calendarSchedulingAssignmentResourcesContribution';
import { calendarSchedulingActionIds } from './calendarSchedulingActionIds';
import { trainingCalendarDetailActionId } from '@/modules/training/calendarTrainingIdentifiers';
import {
  calendarTrainingEventsContribution,
  isTrainingCalendarEvent,
  trainingCalendarContributionId,
  type TrainingCalendarEvent,
  type TrainingCalendarEventsData,
} from '@/modules/training/contributions/calendarTrainingEventsContribution';
import { getMissingAssignmentTypePrompt } from './assignmentDefinitionPrompt';
import { getAssignmentSchedulingPrompt } from './assignmentSchedulingPrompt';
import { getShiftSetupPrompt } from './shiftSetupPrompt';
import { getCalendarEventDateKey } from './calendarSchedulingDate';
import { canAssignAssignments, canCreateAssignments } from './calendarSchedulingPermissions';
import {
  calendarMatrixColorMap,
  calendarNonSchedulingEventColors,
  resolveSchedulingEventBorderStyle,
} from './calendarSchedulingColors';
import { mdiAlertCircle, mdiCalendarSync, mdiClockOutline, mdiDotsVertical } from '@mdi/js';
import { resolveShiftEntryId } from './calendarSchedulingShiftIds';
import { createWorkingHoursLookup, formatWorkingHoursMinutes } from './calendarSchedulingWorkingHours';
import { DateTime } from 'luxon';
import {
  defaultSchedulingTimeZoneId,
  resolveSchedulingTimeZoneFromFilters,
  resolveSchedulingTimeZoneId,
} from './schedulingTimeZone';
import { isSchedulingCancelled, isSchedulingPublished } from './schedulingLifecycle';
import { isLoanedOutOnDate } from '@/modules/loanout/loanOutAvailability';

const schedulingShiftContributionId = CalendarContributionId.SchedulingEvents;
const unassignedScheduleResourceId = 'scheduling.unassigned';

interface AssignmentMatrixResource extends CalendarMatrixResource {
  assignmentDefinitionId?: number;
  locationId?: number;
  categoryId?: number;
  categoryName?: string;
  subCategoryId?: number;
  subCategoryName?: string;
}

interface AssignmentSortValue {
  id: string;
  title: string;
  categoryName?: string;
  subCategoryName?: string;
}

function compareAssignmentSortValues(left: AssignmentSortValue, right: AssignmentSortValue) {
  return (
    compareAssignmentLabels(left.categoryName, right.categoryName) ||
    compareAssignmentLabels(left.subCategoryName, right.subCategoryName) ||
    compareAssignmentLabels(left.title, right.title) ||
    left.id.localeCompare(right.id)
  );
}

function compareAssignmentLabels(left?: string, right?: string) {
  const normalizedLeft = left?.trim();
  const normalizedRight = right?.trim();
  if (!normalizedLeft || !normalizedRight) {
    if (normalizedLeft) return -1;
    if (normalizedRight) return 1;
    return 0;
  }

  return normalizedLeft.localeCompare(normalizedRight, undefined, { sensitivity: 'base' });
}

export interface CalendarSchedulingMatrixPayload {
  events: CalendarSchedulingEvent[];
  conflicts: CalendarConflict[];
  conflictsAvailable: boolean;
}

export function buildCalendarSchedulingViewModel(
  response: CalendarDataResponse,
  context: CalendarQueryContext,
  period: CalendarPeriod,
  canViewAssignmentConflicts = true,
  runtimeContext?: CalendarRuntimeContext,
): CalendarMatrixViewModel {
  const timeZone = resolveMatrixTimeZone(context);
  if (period === 'month') {
    return {
      unsupportedMessage: 'Not supported',
      timeZone,
      days: [],
      primaryColumn: {
        label: 'TEAM',
        resources: [],
      },
      cells: [],
    };
  }

  const days = buildDays(context.startDate, period, timeZone);
  const schedulingEvents = selectSchedulingShiftEvents(response).filter(
    (event) => !event.exceptionReasonCodes?.includes('IsAway'),
  );

  const shiftEvents = schedulingEvents.filter(isShiftEvent);
  const assignmentEvents = schedulingEvents.filter(isAssignmentEvent);
  const holidayEvents = (selectContribution(response, CalendarContributionId.Events)?.events ?? []).filter(
    (event) => event.type === 'calendar.holiday' || event.eventTypeCode?.toLowerCase() === 'holiday',
  );
  const conflicts = selectCalendarConflicts(response);
  const loanOutEvents = schedulingEvents.filter(isLoanOutEvent);
  const leaveByUser = indexSchedulingCellLeave(response, runtimeContext);
  const trainingEvents = selectContribution(response, 'training.events')?.events ?? [];
  const userResources = selectSchedulingUserResources(response);
  const userResourcesById = new Map(userResources.map((user) => [user.id, user]));
  const homeLocationUserIds = new Set(
    (selectContribution(response, schedulingShiftContributionId)?.resources ?? [])
      .filter(isCalendarSchedulingUserResource)
      .map((user) => user.id),
  );
  const usersUnavailableForSchedulingAtHomeLocation = filterUsersNotInHomeLocation(
    schedulingEvents.filter((event) => !isLeaveEvent(event)),
    homeLocationUserIds,
    userResourcesById,
  );
  const selectedUserIds = Array.isArray(context.filters.userIds)
    ? context.filters.userIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
    : [];
  for (const user of usersUnavailableForSchedulingAtHomeLocation) {
    if (selectedUserIds.length > 0 && !selectedUserIds.includes(user.id)) continue;
    userResourcesById.set(user.id, user);
  }
  const locationUserIdsByDate = new Map(
    days.map((day) => {
      const date = DateTime.fromISO(day.date, { zone: timeZone }).toJSDate();
      const userIds = [...userResourcesById.keys()].filter((userId) =>
        isAvailableForSchedule(date, userId, context.locationId, timeZone, homeLocationUserIds),
      );
      return [day.date, new Set(userIds)];
    }),
  );

  const shiftPrompt = getShiftSetupPrompt(response, context);
  const assignmentPrompt =
    runtimeContext && canCreateAssignments(runtimeContext) && canAssignAssignments(runtimeContext)
      ? getAssignmentSchedulingPrompt(response, context)
      : undefined;
  const resources = buildUserResourceRows([...userResourcesById.values()], shiftPrompt);
  const workingHours = createWorkingHoursLookup(response);
  const scheduleResources = hasUnassignedScheduleEvents(shiftEvents, assignmentEvents, days, timeZone)
    ? [...resources, buildUnassignedResourceRow()]
    : resources;
  const cells: CalendarMatrixCell[] = [];
  for (const user of scheduleResources) {
    const isUnassignedRow = user.id === unassignedScheduleResourceId;
    const userLeave = [...(leaveByUser.get(user.id)?.values() ?? [])]
      .sort((left, right) => left.start.localeCompare(right.start) || left.title.localeCompare(right.title))
      .map((event) => ({ event, dayRange: getSchedulingLeaveDayRange(event, timeZone) }));
    for (const day of days) {
      const isLoanOutDay = isLoanedOutOnDate(user.loanOutMetaData, day.date, timeZone);
      const isAtLocation = locationUserIdsByDate.get(day.date)?.has(user.id) ?? false;
      const isUnavailable = !isUnassignedRow && !isAtLocation && !isLoanOutDay;
      const canShowLeave = !isUnassignedRow && !isUnavailable;
      const userLeaveHeaders = canShowLeave
        ? userLeave
            .filter(({ dayRange }) => isIntervalOnMatrixDate(dayRange, day.date, timeZone))
            .map(({ event }) => buildLeaveCellHeader(event, timeZone))
        : [];
      const userShiftEvents = isUnassignedRow
        ? shiftEvents.filter((event) => isUnassignedShiftEvent(event) && isEventOnMatrixDate(event, day.date, timeZone))
        : shiftEvents.filter(
            (event) => event.resourceIds?.includes(user.id) && isEventOnMatrixDate(event, day.date, timeZone),
          );
      const userAssignmentEvents = isUnassignedRow
        ? assignmentEvents.filter(
            (event) => isUnlinkedAssignmentEvent(event) && isEventOnMatrixDate(event, day.date, timeZone),
          )
        : assignmentEvents.filter(
            (event) =>
              isEventOnMatrixDate(event, day.date, timeZone) &&
              assignmentEventBelongsToUserScheduleCell(event, user.id, userShiftEvents),
          );
      const userLoanOutEvents = isUnassignedRow
        ? []
        : loanOutEvents.filter(
            (event) => event.metadata.userIds?.includes(user.id) && isEventOnMatrixDate(event, day.date, timeZone),
          );
      const userTrainingEvents =
        isUnassignedRow || isUnavailable
          ? []
          : trainingEvents.filter(
              (event) => event.resourceIds?.includes(user.id) && isIntervalOnMatrixDate(event, day.date, timeZone),
            );
      cells.push({
        resourceId: user.id,
        date: day.date,
        disabled: isUnavailable,
        showResourceAdd: userShiftEvents.length === 0,
        headers: [
          ...(isUnassignedRow
            ? []
            : holidayEvents
                .filter((event) => isEventOnMatrixDate(event, day.date, timeZone))
                .map<CalendarMatrixCellHeader>((event) => ({
                  id: event.id,
                  text: event.title,
                  allDay: event.allDay,
                  collapsible: true,
                  variant: 'outlined',
                  title: event.title,
                  color: calendarNonSchedulingEventColors.holiday,
                  actionId: CalendarActionId.EventDetail,
                  payload: event,
                }))),
          ...userLeaveHeaders,
          ...userLoanOutEvents.map((event) => buildLeaveCellHeader(event, timeZone)),
          ...userTrainingEvents.map<CalendarMatrixCellHeader>((event) => {
            const currentEventId = { sourceModule: event.sourceModule, eventId: event.id };
            const trainingConflicts = getCalendarConflictsForEventAndResource(currentEventId, user.id, conflicts)
              .filter((conflict) => {
                const start = getCalendarEventDateKey(conflict.overlapStart, timeZone);
                const end = getCalendarEventDateKey(
                  DateTime.fromISO(conflict.overlapEnd).minus({ milliseconds: 1 }).toISO(),
                  timeZone,
                );
                return start != null && end != null && start <= day.date && day.date <= end;
              })
              .map((conflict) => ({ conflict, currentEventId }));
            return {
              id: event.id,
              text: event.allDay
                ? event.title
                : `${event.title} ${formatCalendarEventTimeRange(event.start, event.end, { timeZone: event.timeZoneId ?? timeZone })}`,
              allDay: event.allDay,
              collapsible: true,
              variant: 'outlined',
              subtitle: event.allDay ? CALENDAR_ALL_DAY_LABEL : undefined,
              title: event.title,
              color: calendarNonSchedulingEventColors.training,
              actionId: trainingCalendarDetailActionId,
              conflicts: trainingConflicts,
              payload: event,
            };
          }),
          ...userShiftEvents.map((event) =>
            buildCellHeader(
              event,
              timeZone,
              getConflictsForShift(event, assignmentEvents, user.id, conflicts),
              getOvertimeResult(event, user.id, workingHours),
            ),
          ),
        ],
        groups: [
          {
            id: 'assignments',
            variant: 'primary',
            showColorBar: true,
            events: toScheduleMatrixEventItems(userAssignmentEvents, userShiftEvents, conflicts, user.id),
          },
        ],
      });
    }
  }

  return addConflictActions(
    {
      days,
      timeZone,
      payload: {
        events: schedulingEvents,
        conflicts: selectSchedulingConflicts(schedulingEvents, conflicts),
        conflictsAvailable: canViewAssignmentConflicts && hasCalendarConflictData(response),
      },
      primaryColumn: {
        label: 'TEAM',
        resources: scheduleResources,
      },
      cells,
      sidePanel: {
        label: 'ASSIGNMENTS',
        actionId: calendarSchedulingActionIds.addAssignment,
        actionLabel: 'Add Assignment',
        search: { placeholder: 'Search assignments...' },
        actionPrompt:
          getMissingAssignmentTypePrompt(response, context.locationId, context.startDate, timeZone) ?? assignmentPrompt,
        items: buildAssignmentSidePanelItems(response, assignmentPrompt),
      },
    },
    response,
    true,
  );
}

function buildUnassignedResourceRow(): CalendarMatrixResource {
  return {
    id: unassignedScheduleResourceId,
    type: 'unassigned',
    title: 'Unassigned',
    subtitle: 'unassigned shifts and/or assignments',
    avatarText: '?',
  };
}

function hasUnassignedScheduleEvents(
  shiftEvents: ReadonlyArray<CalendarEventBase>,
  assignmentEvents: ReadonlyArray<CalendarEventBase>,
  days: ReadonlyArray<CalendarMatrixDay>,
  timeZone: string,
) {
  return days.some((day) => {
    const hasUnassignedShift = shiftEvents.some(
      (event) => isUnassignedShiftEvent(event) && isEventOnMatrixDate(event, day.date, timeZone),
    );

    if (hasUnassignedShift) {
      return true;
    }

    return assignmentEvents.some(
      (event) => isUnlinkedAssignmentEvent(event) && isEventOnMatrixDate(event, day.date, timeZone),
    );
  });
}

export function buildCalendarAssignmentViewModel(
  response: CalendarDataResponse,
  context: CalendarQueryContext,
  period: CalendarPeriod,
  runtimeContext?: CalendarRuntimeContext,
): CalendarMatrixViewModel {
  const timeZone = resolveMatrixTimeZone(context);
  if (period === 'month') {
    return {
      unsupportedMessage: 'Not supported',
      timeZone,
      days: [],
      primaryColumn: {
        label: 'ASSIGNMENTS',
        resources: [],
      },
      cells: [],
    };
  }

  const days = buildDays(context.startDate, period, timeZone);
  const shiftPrompt = getShiftSetupPrompt(response, context);
  const assignmentPrompt = getAssignmentSchedulingPrompt(response, context, 'click');
  const resources = buildAssignmentResourceRows(response, assignmentPrompt);
  const schedulingEvents = selectSchedulingShiftEvents(response).filter(
    (event) => !event.exceptionReasonCodes?.includes('IsAway'),
  );
  const assignmentEvents = schedulingEvents.filter(isAssignmentEvent);
  const shiftEvents = schedulingEvents.filter(isShiftEvent);
  const conflicts = selectCalendarConflicts(response);
  const cells: CalendarMatrixCell[] = [];

  for (const assignment of resources) {
    for (const day of days) {
      const dayAssignmentEvents = assignmentEvents.filter(
        (event) =>
          isCalendarSchedulingEvent(event) &&
          assignmentEventBelongsToAssignmentResource(event, assignment, resources) &&
          isEventOnMatrixDate(event, day.date, timeZone),
      );
      const dayShiftEvents = shiftEvents.filter(
        (event) => !isSchedulingCancelled(event.statusTypeCode) && isEventOnMatrixDate(event, day.date, timeZone),
      );

      cells.push({
        resourceId: assignment.id,
        date: day.date,
        headers: [],
        payload: {
          shiftEvents: dayShiftEvents,
        },
        groups: [
          {
            id: 'assignments',
            variant: 'primary',
            showColorBar: true,
            events: toScheduleMatrixEventItems(dayAssignmentEvents, dayShiftEvents, conflicts),
          },
        ],
      });
    }
  }

  return addConflictActions(
    {
      days,
      timeZone,
      payload: {
        events: schedulingEvents,
        conflicts: selectSchedulingConflicts(schedulingEvents, conflicts),
        conflictsAvailable: hasCalendarConflictData(response),
      },
      primaryColumn: {
        label: 'ASSIGNMENTS',
        resources,
      },
      cells,
      sidePanel: {
        label: 'TEAM',
        actionId: calendarSchedulingActionIds.scheduleStaff,
        actionLabel: 'Schedule staff',
        actionPrompt: shiftPrompt,
        items: buildUserSidePanelItems(response, days, timeZone, context, runtimeContext, shiftPrompt),
        search: { placeholder: 'Search team...' },
      },
    },
    response,
    false,
  );
}

function addConflictActions(model: CalendarMatrixViewModel, response: CalendarDataResponse, resourceScoped: boolean) {
  const warnings = selectCalendarRestrictedWarnings(response);
  for (const cell of model.cells) {
    const resourceId = resourceScoped ? cell.resourceId : undefined;
    for (const header of cell.headers ?? []) {
      const event = header.payload;
      if (!event || typeof event !== 'object') continue;
      header.restrictedWarnings = getCalendarRestrictedWarningsForEvent(
        resolveCalendarEventId(event) ??
          ('sourceModule' in event &&
          typeof event.sourceModule === 'string' &&
          'id' in event &&
          typeof event.id === 'string'
            ? { sourceModule: event.sourceModule, eventId: event.id }
            : null),
        warnings,
        resourceId,
      );
      const tone = getCalendarConflictSeverity(
        header.conflicts?.map(({ conflict }) => conflict) ?? [],
        header.restrictedWarnings,
      );
      if (tone) {
        if (header.action?.actionId === calendarSchedulingActionIds.showOvertime) {
          header.action = buildCombinedHeaderAction(header.action, tone);
        } else {
          header.action = buildPulldownAction(tone);
        }
      }
    }
    for (const item of cell.groups.flatMap((group) => group.events)) {
      item.restrictedWarnings = getCalendarRestrictedWarningsForEvent(
        resolveCalendarEventId(item.event),
        warnings,
        resourceId,
      );
      const tone = getCalendarConflictSeverity(
        item.conflicts?.map(({ conflict }) => conflict) ?? [],
        item.restrictedWarnings,
      );
      if (tone) {
        item.display = { ...item.display, action: buildPulldownAction(tone) };
      }
    }
  }
  return model;
}

function hasCalendarConflictData(response: CalendarDataResponse) {
  const data = response.contributions['calendar.events']?.data;
  return typeof data === 'object' && data !== null && 'conflicts' in data && Array.isArray(data.conflicts);
}

function selectSchedulingConflicts(events: CalendarSchedulingEvent[], conflicts: CalendarConflict[]) {
  const relevantConflicts = events.flatMap((event) =>
    getCalendarConflictsForEvent(resolveCalendarEventId(event), conflicts),
  );
  return [...new Map(relevantConflicts.map((conflict) => [conflict.id, conflict])).values()];
}

function buildUserResourceRows(users: CalendarSchedulingUserResource[], prompt?: string): CalendarMatrixResource[] {
  return users.map((user) => ({
    id: user.id,
    type: user.type,
    sourceModule: user.sourceModule,
    title: user.title,
    draggable: true,
    subtitle: user.subtitle,
    meta: user.meta,
    avatarText: user.avatarText,
    loanOutMetaData: user.loanOutMetaData,
    action: {
      actionId: calendarSchedulingActionIds.addResource,
      label: '+',
      ariaLabel: `Add Resource Action For ${user.title}`,
      prompt,
    },
  }));
}

function selectSchedulingShiftEvents(response: CalendarDataResponse) {
  const contributions = Object.fromEntries(
    [schedulingShiftContributionId, schedulingLoanOutContributionId]
      .filter((id) => response.contributions[id])
      .map((id) => [id, response.contributions[id]!]),
  );
  return selectCalendarEvents({ contributions }).filter(isCalendarSchedulingEvent);
}

function selectSchedulingAssignmentEvents(response: CalendarDataResponse) {
  const shiftContribution = selectContribution(response, schedulingShiftContributionId);
  return (shiftContribution?.events.filter(isCalendarSchedulingEvent) ?? []).filter(isAssignmentEvent);
}

function isShiftEvent(event: CalendarEventBase) {
  return event.type === 'scheduling.shift' || event.eventTypeCode === 'shift';
}

function isAssignmentEvent(event: CalendarEventBase) {
  return event.type === 'scheduling.assignment' || event.eventTypeCode === 'assignment';
}

function assignmentEventBelongsToAssignmentResource(
  event: CalendarEventBase,
  resource: AssignmentMatrixResource,
  resources: ReadonlyArray<AssignmentMatrixResource>,
) {
  const resourceId = resource.id;

  if (event.resourceIds?.includes(resourceId)) {
    return true;
  }

  if (!isCalendarSchedulingEvent(event)) {
    return false;
  }

  if (event.metadata.assignmentId === resourceId) {
    return true;
  }

  const eventResourceId = resolveAssignmentEventResourceId(event);
  if (eventResourceId) {
    return eventResourceId === resourceId;
  }

  return resolveAssignmentEventResourceIdFromDefinitionFields(event, resources) === resourceId;
}

function resolveAssignmentEventResourceId(event: CalendarEventBase) {
  if (!isCalendarSchedulingEvent(event)) {
    return undefined;
  }

  if (event.metadata.assignmentId) {
    return event.metadata.assignmentId;
  }

  const parsed = Number(event.metadata.assignmentDefinitionId);
  return Number.isInteger(parsed) && parsed > 0 ? createAssignmentResourceId(parsed) : undefined;
}

function createAssignmentResourceId(assignmentDefinitionId: number) {
  return `assignment-definition-${assignmentDefinitionId}`;
}

function resolveAssignmentEventResourceIdFromDefinitionFields(
  event: CalendarEventBase,
  resources: ReadonlyArray<AssignmentMatrixResource>,
) {
  if (!isCalendarSchedulingEvent(event)) {
    return undefined;
  }

  const candidates = resources.filter((resource) => assignmentEventMatchesDefinitionFields(event, resource));
  return candidates.length === 1 ? candidates[0]?.id : undefined;
}

function assignmentEventMatchesDefinitionFields(event: CalendarSchedulingEvent, resource: AssignmentMatrixResource) {
  if (normalizeAssignmentText(event.title) !== normalizeAssignmentText(resource.title)) {
    return false;
  }

  if (!optionalValuesMatch(event.metadata.categoryId, resource.categoryId)) {
    return false;
  }

  if (!optionalValuesMatch(event.metadata.subCategoryId, resource.subCategoryId)) {
    return false;
  }

  if (!optionalTextValuesMatch(event.metadata.categoryName, resource.categoryName)) {
    return false;
  }

  return optionalTextValuesMatch(event.metadata.subCategoryName, resource.subCategoryName);
}

function normalizeAssignmentText(value?: string | null) {
  return value?.trim().toLocaleLowerCase() ?? '';
}

function optionalValuesMatch(left?: number, right?: number) {
  return left == null || right == null || left === right;
}

function optionalTextValuesMatch(left?: string, right?: string) {
  return !left || !right || normalizeAssignmentText(left) === normalizeAssignmentText(right);
}

function assignmentEventBelongsToUserScheduleCell(
  assignmentEvent: CalendarEventBase,
  userId: string,
  userShiftEvents: CalendarEventBase[],
) {
  if (!isCalendarSchedulingEvent(assignmentEvent)) {
    return false;
  }

  if (assignmentEvent.metadata.assignedUserIds?.length) {
    return assignmentEvent.metadata.assignedUserIds.includes(userId);
  }

  const linkedShiftEntryIds = new Set(assignmentEvent.metadata.assignedShiftIds ?? []);
  if (linkedShiftEntryIds.size === 0) {
    return false;
  }

  return userShiftEvents.some(
    (shiftEvent) =>
      isCalendarSchedulingEvent(shiftEvent) && linkedShiftEntryIds.has(String(shiftEvent.metadata.shiftEntryId)),
  );
}

function isUnassignedShiftEvent(event: CalendarEventBase) {
  if (!isCalendarSchedulingEvent(event)) {
    return !event.resourceIds?.length;
  }

  return !event.metadata.userIds?.length && !event.metadata.userId && !event.resourceIds?.length;
}

function isUnlinkedAssignmentEvent(event: CalendarEventBase) {
  if (!isCalendarSchedulingEvent(event)) {
    return false;
  }

  return (event.metadata.assignedShiftIds ?? []).length === 0;
}

function resolveLinkedShiftsForAssignment(assignmentEvent: CalendarEventBase, userShiftEvents: CalendarEventBase[]) {
  if (!isCalendarSchedulingEvent(assignmentEvent)) {
    return [];
  }

  const linkedShiftEntryIds = new Set(assignmentEvent.metadata.assignedShiftIds ?? []);
  if (linkedShiftEntryIds.size === 0) {
    return [];
  }

  return userShiftEvents.filter(
    (shiftEvent) =>
      isCalendarSchedulingEvent(shiftEvent) && linkedShiftEntryIds.has(String(shiftEvent.metadata.shiftEntryId)),
  );
}

function getConflictsForShift(
  shiftEvent: CalendarEventBase,
  assignmentEvents: ReadonlyArray<CalendarEventBase>,
  resourceId: string,
  conflicts: ReadonlyArray<CalendarConflict>,
) {
  const conflictsById = new Map<string, CalendarMatrixConflictItem>();
  const shiftEventId = resolveCalendarEventId(shiftEvent);
  if (shiftEventId != null) {
    for (const conflict of getCalendarConflictsForEventAndResource(shiftEventId, resourceId, conflicts)) {
      conflictsById.set(conflict.id, { conflict, currentEventId: shiftEventId });
    }
  }
  if (!isCalendarSchedulingEvent(shiftEvent) || shiftEvent.metadata.shiftEntryId == null) {
    return [...conflictsById.values()];
  }

  const shiftEntryId = String(shiftEvent.metadata.shiftEntryId);
  for (const event of assignmentEvents) {
    if (!isCalendarSchedulingEvent(event) || event.metadata.assignedShiftIds?.includes(shiftEntryId) !== true) {
      continue;
    }

    const currentEventId = resolveCalendarEventId(event);
    if (currentEventId == null) {
      continue;
    }

    for (const conflict of getCalendarConflictsForEventAndResource(currentEventId, resourceId, conflicts)) {
      if (!conflictsById.has(conflict.id)) {
        conflictsById.set(conflict.id, { conflict, currentEventId });
      }
    }
  }

  return [...conflictsById.values()];
}

export function isAvailableForSchedule(
  date: Date,
  user: string | (Pick<UserResponse, 'homeLocationId' | 'userLocations'> & { id?: string }) | undefined,
  locationId: number | undefined,
  timeZone = defaultSchedulingTimeZoneId,
  homeLocationUserIds: ReadonlySet<string> = new Set(),
): boolean {
  const storedUser = typeof user === 'string' ? useUsersStore().getUserById(user) : user;
  if (!storedUser || locationId == null) return false;

  const isLocationMember =
    homeLocationUserIds.has(typeof user === 'string' ? user : (user?.id ?? '')) ||
    storedUser.homeLocationId === locationId ||
    Boolean(storedUser.userLocations?.some((userLocation) => userLocation.locationId === locationId));

  if (!isLocationMember) return false;

  const userLocations = storedUser.userLocations ?? [];
  if (userLocations.length === 0) return true;
  const dateKey = getCalendarEventDateKey(date, timeZone);
  if (!dateKey) return false;
  if (
    userLocations.some((location) => {
      const startDate = getCalendarEventDateKey(location.effectiveFrom, timeZone);
      const endDate = getCalendarEventDateKey(location.effectiveUntil, timeZone);
      return (
        location.locationId === locationId &&
        (location.effectiveFrom == null || (startDate != null && startDate <= dateKey)) &&
        endDate != null &&
        dateKey < endDate
      );
    })
  )
    return true;

  return (
    storedUser.homeLocationId === locationId &&
    userLocations.every((location) => {
      const transferDate = getCalendarEventDateKey(location.effectiveUntil, timeZone);
      return transferDate != null && transferDate <= dateKey;
    })
  );
}

function filterUsersNotInHomeLocation(
  schedulingEvents: CalendarSchedulingEvent[],
  homeLocationUserIds: ReadonlySet<string>,
  userResourcesById: ReadonlyMap<string, CalendarSchedulingUserResource>,
): CalendarSchedulingUserResource[] {
  const eventUserIds = new Set(
    schedulingEvents.flatMap((event) => [
      ...(event.metadata.userIds ?? []),
      ...(event.metadata.userId ? [event.metadata.userId] : []),
      ...(event.metadata.assignedUserIds ?? []),
      // Assignment resource IDs.
      ...(isAssignmentEvent(event) ? [] : (event.resourceIds ?? [])),
    ]),
  );
  const usersStore = useUsersStore();
  return [...eventUserIds]
    .filter((userId) => !homeLocationUserIds.has(userId))
    .flatMap((userId) => {
      const existingResource = userResourcesById.get(userId);
      const user = usersStore.getUserById(userId);
      const resource = existingResource ?? (user ? mapUserToCalendarSchedulingResource(user, []) : undefined);
      if (!resource) return [];
      return [resource];
    });
}

function selectSchedulingUserResources(response: CalendarDataResponse): CalendarSchedulingUserResource[] {
  const resources = [schedulingShiftContributionId, schedulingLoanOutContributionId].flatMap(
    (id) => selectContribution(response, id)?.resources ?? [],
  );
  const users = new Map<string, CalendarSchedulingUserResource>();
  for (const resource of resources) {
    if (!isCalendarSchedulingUserResource(resource)) {
      continue;
    }

    const existing = users.get(resource.id);
    if (!existing) {
      users.set(resource.id, resource);
      continue;
    }

    if (resource.loanOutMetaData?.length) {
      users.set(resource.id, {
        ...existing,
        homeLocationId: existing.homeLocationId ?? resource.homeLocationId,
        loanOutMetaData: resource.loanOutMetaData,
      });
    }
  }
  return [...users.values()];
}

function selectSchedulingAssignmentResources(response: CalendarDataResponse): CalendarSchedulingAssignmentResource[] {
  const contribution = selectContribution(response, schedulingAssignmentResourcesContributionId);

  if (!contribution?.resources) {
    return [];
  }

  return contribution.resources.flatMap((resource) =>
    isCalendarSchedulingAssignmentResource(resource) ? [resource] : [],
  );
}

function isCalendarSchedulingUserResource(resource: {
  id: string;
  type: string;
}): resource is CalendarSchedulingUserResource {
  return 'title' in resource && typeof resource.title === 'string';
}

function isCalendarSchedulingAssignmentResource(resource: {
  id: string;
  type: string;
}): resource is CalendarSchedulingAssignmentResource {
  return resource.type === 'assignment' && 'title' in resource && typeof resource.title === 'string';
}

function buildAssignmentResourceRows(response: CalendarDataResponse, prompt?: string): AssignmentMatrixResource[] {
  const resources = selectSchedulingAssignmentResources(response).map((assignment) =>
    buildAssignmentResourceRow(
      {
        id: assignment.id,
        title: assignment.title,
        subtitle: assignment.subtitle,
        meta: assignment.meta,
        avatarText: assignment.avatarText,
        assignmentDefinitionId: assignment.assignmentDefinitionId,
        locationId: assignment.locationId,
        categoryId: assignment.categoryId,
        categoryName: assignment.categoryName,
        subCategoryId: assignment.subCategoryId,
        subCategoryName: assignment.subCategoryName,
      },
      prompt,
    ),
  );
  const resourceIds = new Set(resources.map((resource) => resource.id));

  for (const event of selectSchedulingAssignmentEvents(response)) {
    if (!isCalendarSchedulingEvent(event)) {
      continue;
    }

    const assignmentDefinitionId = Number(event.metadata.assignmentDefinitionId);
    if (!Number.isInteger(assignmentDefinitionId) || assignmentDefinitionId <= 0) {
      continue;
    }

    const id = event.metadata.assignmentId || `assignment-definition-${assignmentDefinitionId}`;
    if (resourceIds.has(id)) {
      continue;
    }

    resources.push(
      buildAssignmentResourceRow(
        {
          id,
          title: event.title || `Assignment ${assignmentDefinitionId}`,
          assignmentDefinitionId,
          locationId: event.locationId,
          categoryId: event.metadata.categoryId,
          categoryName: event.metadata.categoryName,
          subCategoryId: event.metadata.subCategoryId,
          subCategoryName: event.metadata.subCategoryName,
        },
        prompt,
      ),
    );
    resourceIds.add(id);
  }

  return resources.sort(compareAssignmentSortValues);
}

function buildAssignmentResourceRow(
  resource: {
    id: string;
    title: string;
    subtitle?: string;
    meta?: CalendarMatrixResource['meta'];
    avatarText?: string;
    assignmentDefinitionId?: number;
    locationId?: number;
    categoryId?: number;
    categoryName?: string;
    subCategoryId?: number;
    subCategoryName?: string;
  },
  prompt?: string,
): AssignmentMatrixResource {
  return {
    id: resource.id,
    type: 'assignment',
    title: resource.title,
    subtitle: resource.subtitle,
    meta: resource.meta,
    avatarText: resource.avatarText,
    assignmentDefinitionId: resource.assignmentDefinitionId,
    locationId: resource.locationId,
    categoryId: resource.categoryId,
    categoryName: resource.categoryName,
    subCategoryId: resource.subCategoryId,
    subCategoryName: resource.subCategoryName,
    action: {
      actionId: calendarSchedulingActionIds.addAssignmentResource,
      label: '+',
      ariaLabel: `Add Resource Action For ${resource.title}`,
      prompt,
    },
  };
}

function buildAssignmentSidePanelItems(response: CalendarDataResponse, prompt?: string): CalendarMatrixSidePanelItem[] {
  return [...selectSchedulingAssignmentResources(response)].sort(compareAssignmentSortValues).map((assignment) => ({
    id: assignment.id,
    type: assignment.type,
    title: assignment.title,
    subtitle: assignment.subtitle,
    searchText: [assignment.description, assignment.categoryName, assignment.subCategoryName].filter(Boolean).join(' '),
    meta: assignment.meta,
    avatarText: assignment.avatarText,
    draggable: true,
    prompt,
    payload: {
      title: assignment.title,
      description: assignment.description,
      subtitle: assignment.subtitle,
      assignmentDefinitionId: assignment.assignmentDefinitionId,
      locationId: assignment.locationId,
      defaultStartTime: assignment.defaultStartTime,
      defaultEndTime: assignment.defaultEndTime,
      capacity: assignment.capacity,
    },
  }));
}

function buildUserSidePanelItems(
  response: CalendarDataResponse,
  days: CalendarMatrixDay[],
  timeZone: string,
  context: CalendarQueryContext,
  runtimeContext?: CalendarRuntimeContext,
  prompt?: string,
): CalendarMatrixSidePanelItem[] {
  const users = selectSchedulingUserResources(response);
  const homeUserIds = new Set(
    selectContribution(response, schedulingShiftContributionId)?.resources?.map((user) => user.id),
  );
  const borrowedUserIds = new Set(
    users
      .filter(
        (user) =>
          user.loanOutMetaData?.length &&
          (user.homeLocationId != null ? user.homeLocationId !== context.locationId : !homeUserIds.has(user.id)),
      )
      .map((user) => user.id),
  );
  const loanOutEnabled = Boolean(runtimeContext && canViewLoanOut(runtimeContext));
  const schedulingEvents = selectSchedulingShiftEvents(response);
  const loanOutEvents = loanOutEnabled ? schedulingEvents.filter(isLoanOutEvent) : [];
  const trainingData = selectContribution(response, trainingCalendarContributionId)?.data as
    TrainingCalendarEventsData | undefined;
  const rangeStart = DateTime.fromISO(days[0]!.date, { zone: timeZone });
  const rangeEnd = DateTime.fromISO(days[days.length - 1]!.date, { zone: timeZone }).plus({ days: 1 });
  const leaveEvents = runtimeContext
    ? selectSidebarWarningEvents(selectSchedulingLeaveEvents(response, runtimeContext), rangeStart, rangeEnd, timeZone)
    : [];
  const trainingEvents =
    runtimeContext &&
    context.locationId != null &&
    calendarTrainingEventsContribution.isAvailable?.(runtimeContext, context)
      ? selectSidebarWarningEvents(
          [
            ...(trainingData?.warningEvents ?? []),
            ...(loanOutEnabled
              ? (selectContribution(response, trainingCalendarContributionId)?.events ?? [])
                  .filter(isTrainingCalendarEvent)
                  .filter((event) => borrowedUserIds.has(event.userId))
              : []),
          ].filter(isTrainingCalendarEvent),
          rangeStart,
          rangeEnd,
          timeZone,
        )
      : [];

  return users.map((user) => ({
    id: user.id,
    type: user.type,
    title: user.title,
    subtitle: user.subtitle,
    meta: user.meta,
    avatarText: user.avatarText,
    draggable: true,
    warningGroups: buildUserWarningGroups(
      leaveEvents,
      trainingEvents,
      loanOutEnabled ? selectUserLoanOutWarnings(user, loanOutEvents, rangeStart, rangeEnd, timeZone) : [],
      user,
      timeZone,
    ),
    prompt,
    payload: {
      userId: user.id,
      title: user.title,
      sourceModule: user.sourceModule,
      loanOutMetaData: user.loanOutMetaData,
    },
  }));
}

function selectSchedulingLeaveEvents(response: CalendarDataResponse, runtime?: CalendarRuntimeContext) {
  if (runtime && !canViewLeave(runtime)) return [];
  const contributionIds: string[] = [schedulingShiftContributionId];
  if (!runtime || canViewLoanOut(runtime)) contributionIds.push(schedulingLoanOutContributionId);
  return contributionIds
    .flatMap(
      (id) => (selectContribution(response, id)?.data as CalendarSchedulingEventsData | undefined)?.leaveEvents ?? [],
    )
    .filter(
      (event) =>
        !event.cancelledAt &&
        !isSchedulingCancelled(event.statusTypeCode) &&
        (runtime?.presentationMode !== 'print' || isSchedulingPublished(event.statusTypeCode)),
    );
}

function indexSchedulingCellLeave(response: CalendarDataResponse, runtime?: CalendarRuntimeContext) {
  const byUser = new Map<string, Map<string, CalendarSchedulingEvent>>();
  for (const event of selectSchedulingLeaveEvents(response, runtime)) {
    if (event.exceptionReasonCodes?.includes('IsAway')) continue;
    const occurrenceId = event.metadata.leaveEntryId ?? event.id;
    for (const userId of event.metadata.userIds ?? []) {
      const occurrences = byUser.get(userId) ?? new Map<string, CalendarSchedulingEvent>();
      if (!occurrences.has(occurrenceId)) occurrences.set(occurrenceId, event);
      byUser.set(userId, occurrences);
    }
  }
  return byUser;
}

function getSchedulingLeaveDayRange(event: CalendarSchedulingEvent, timeZone: string) {
  if (!event.allDay) return event;

  const zone = resolveSchedulingTimeZoneId(event.timeZoneId, timeZone);
  const start = event.metadata.leaveDate ?? getCalendarEventDateKey(event.start, zone);
  if (!start) return event;

  const lastDate = event.end ? DateTime.fromISO(event.end, { zone }).minus({ milliseconds: 1 }).toISODate() : null;
  return { start, end: addDays(lastDate && lastDate >= start ? lastDate : start, 1), allDay: true };
}

function sidebarWarningEventKey(event: CalendarEventBase) {
  if (!isCalendarSchedulingEvent(event) || !isLeaveEvent(event)) return event.id;
  return `leave.${event.metadata.leaveEntryId ?? event.id}`;
}

function loanOutOccurrenceKey(event: CalendarSchedulingEvent, timeZone: string) {
  const start = DateTime.fromISO(event.start, { zone: timeZone }).toMillis();
  const end = DateTime.fromISO(event.end ?? event.start, { zone: timeZone }).toMillis();
  return `${event.metadata.loanOutLocationId ?? event.id}:${start}:${end}`;
}

function selectUserLoanOutWarnings(
  user: CalendarSchedulingUserResource,
  events: CalendarSchedulingEvent[],
  rangeStart: DateTime,
  rangeEnd: DateTime,
  timeZone: string,
) {
  const metadataEvents = (user.loanOutMetaData ?? []).flatMap<CalendarSchedulingEvent>((metadata) =>
    metadata.startAtUtc
      ? [
          {
            id: `loanout.${user.id}.${metadata.startAtUtc}.${metadata.endAtUtc ?? ''}.${metadata.loanOutLocationId}`,
            type: 'scheduling.LoanOut',
            sourceModule: 'loanout',
            title: 'Loan Out',
            start: metadata.startAtUtc,
            end: metadata.endAtUtc ?? undefined,
            locationId: user.homeLocationId,
            metadata: { userIds: [user.id], loanOutLocationId: metadata.loanOutLocationId },
          },
        ]
      : [],
  );
  // Full occurrences override metadata, including cancellation; metadata has no occurrence ID.
  const occurrences = new Map(metadataEvents.map((event) => [loanOutOccurrenceKey(event, timeZone), event]));
  for (const event of events) {
    if (!event.metadata.userIds?.includes(user.id) && !event.resourceIds?.includes(user.id)) continue;
    occurrences.delete(loanOutOccurrenceKey(event, timeZone));
    occurrences.set(event.metadata.loanOutEntryId ?? event.id, event);
  }
  return selectSidebarWarningEvents([...occurrences.values()], rangeStart, rangeEnd, timeZone).map((event) => ({
    ...event,
    allDay: false,
  }));
}

function selectSidebarWarningEvents<T extends CalendarEventBase>(
  events: T[],
  rangeStart: DateTime,
  rangeEnd: DateTime,
  timeZone: string,
): T[] {
  return events
    .filter((event) => {
      if (isSchedulingCancelled(event.statusTypeCode) || event.cancelledAt) {
        return false;
      }

      const start = DateTime.fromISO(event.start, { zone: timeZone });
      const end = event.end
        ? DateTime.fromISO(event.end, { zone: timeZone })
        : event.allDay
          ? start.plus({ days: 1 })
          : start;
      // Calendar periods and event ends are exclusive; events without duration are instants.
      return (
        start.isValid &&
        end.isValid &&
        start < rangeEnd &&
        (end > rangeStart || (end.toMillis() === start.toMillis() && start >= rangeStart))
      );
    })
    .sort(
      (left, right) =>
        DateTime.fromISO(left.start, { zone: timeZone }).toMillis() -
          DateTime.fromISO(right.start, { zone: timeZone }).toMillis() || left.id.localeCompare(right.id),
    );
}

function buildUserWarningGroups(
  leaveEvents: CalendarSchedulingEvent[],
  trainingEvents: TrainingCalendarEvent[],
  loanOutEvents: CalendarSchedulingEvent[],
  user: CalendarSchedulingUserResource,
  timeZone: string,
) {
  const userId = user.id;
  const groups = [
    {
      id: 'leave',
      heading: 'Leave',
      events: leaveEvents.filter(
        (event) => event.metadata.userIds?.includes(userId) || event.resourceIds?.includes(userId),
      ),
    },
    {
      id: 'training',
      heading: 'Training',
      events: trainingEvents.filter((event) => event.userId === userId),
    },
    { id: 'loanout', heading: 'Loan Out', events: loanOutEvents },
  ]
    .filter((group) => group.events.length > 0)
    .map((group) => ({
      id: group.id,
      heading: group.heading,
      warnings: [...new Map(group.events.map((event) => [sidebarWarningEventKey(event), event])).values()].map(
        (event) => ({
          id: event.id,
          title:
            group.id === 'loanout' && isCalendarSchedulingEvent(event)
              ? loanOutWarningTitle(event, user.homeLocationId)
              : group.id === 'leave' && isCalendarSchedulingEvent(event)
                ? event.metadata.leaveTypeName || 'Leave'
                : event.title.replace(/^Training:\s*/i, ''),
          start: event.allDay ? getCalendarEventDateKey(event.start, event.timeZoneId ?? timeZone)! : event.start,
          end: event.allDay ? getCalendarEventDateKey(event.end, event.timeZoneId ?? timeZone) : event.end,
          allDay: event.allDay,
        }),
      ),
    }));

  return groups.length ? groups : undefined;
}

function loanOutWarningTitle(event: CalendarSchedulingEvent, homeLocationId?: number) {
  const locations = useLocationsStore().entitiesMap;
  const origin = locations[event.locationId ?? homeLocationId ?? '']?.name ?? 'Unknown location';
  const destination =
    locations[event.metadata.loanOutLocationId ?? '']?.name ??
    event.metadata.loanOutLocationName ??
    `Location ${event.metadata.loanOutLocationId ?? '-'}`;
  return `From: ${origin}; To: ${destination}`;
}

function buildCellHeader(
  event: CalendarEventBase,
  timeZone = defaultSchedulingTimeZoneId,
  conflicts: CalendarMatrixConflictItem[] = [],
  overtime?: WorkingHoursResult,
): CalendarMatrixCellHeader {
  return {
    id: event.id,
    text: event.allDay
      ? event.title
      : formatCalendarEventTimeRange(event.start, event.end, { timeZone: event.timeZoneId ?? timeZone }),
    subtitle: event.allDay ? CALENDAR_ALL_DAY_LABEL : undefined,
    title: event.title,
    status: event.statusTypeCode,
    borderStyle: resolveSchedulingEventBorderStyle(event),
    color: resolveCalendarSchedulingColor(event.color),
    info: eventBelongsToSeries(event)
      ? {
          icons: [
            {
              icon: mdiCalendarSync,
              ariaLabel: 'Part of a shift series',
              title: 'Part of a shift series',
            },
          ],
        }
      : undefined,
    actionId: calendarSchedulingActionIds.viewHeaderDetails,
    action: overtime?.overtimeMinutes ? buildOvertimeAction(overtime) : undefined,
    conflicts,
    payload: event,
  };
}

function eventBelongsToSeries(event: CalendarEventBase) {
  if (event.eventSeriesId != null) {
    return true;
  }

  return isCalendarSchedulingEvent(event) && event.metadata.shiftSeriesId != null;
}

export { getCalendarEventDateKey } from './calendarSchedulingDate';

function isEventOnMatrixDate(event: CalendarEventBase, date: string, timeZone: string) {
  return getCalendarEventDateKey(event.start, event.timeZoneId ?? timeZone) === date;
}
function isIntervalOnMatrixDate(
  event: Pick<CalendarEventBase, 'start' | 'end' | 'allDay'>,
  date: string,
  timeZone: string,
) {
  if (event.allDay && /^\d{4}-\d{2}-\d{2}$/.test(event.start)) {
    return event.start <= date && date < (event.end ?? addDays(event.start, 1));
  }

  const dayStart = DateTime.fromISO(date, { zone: timeZone }).startOf('day');
  const dayEnd = dayStart.plus({ days: 1 });
  const start = DateTime.fromISO(event.start, { setZone: true });
  const end = DateTime.fromISO(event.end ?? event.start, { setZone: true });
  return end > start ? start < dayEnd && end > dayStart : start >= dayStart && start < dayEnd;
}

function resolveMatrixTimeZone(context: CalendarQueryContext) {
  return resolveSchedulingTimeZoneFromFilters(context.filters);
}

function getConflictActionLabel(tone: CalendarMatrixActionTone) {
  return tone === 'error' ? 'View unresolved conflicts' : 'View overridden conflicts';
}

function buildPulldownAction(tone: CalendarMatrixActionTone): CalendarMatrixActionDisplay {
  const label = getConflictActionLabel(tone);
  return {
    actionId: calendarSchedulingActionIds.showConflict,
    icon: mdiAlertCircle,
    ariaLabel: label,
    tooltip: label,
    type: CalendarMatrixActionType.Button,
    tone,
  };
}

function buildOvertimeAction(result: WorkingHoursResult): CalendarMatrixActionDisplay {
  return {
    actionId: calendarSchedulingActionIds.showOvertime,
    icon: mdiClockOutline,
    ariaLabel: `Projected overtime: ${formatWorkingHoursMinutes(result.overtimeMinutes)}`,
    type: CalendarMatrixActionType.Button,
    payload: result,
  };
}

function buildCombinedHeaderAction(
  overtime: CalendarMatrixActionDisplay,
  tone: CalendarMatrixActionTone,
): CalendarMatrixActionDisplay {
  const conflictLabel = getConflictActionLabel(tone);
  const menuLabel = `${conflictLabel} and potential overtime`;
  return {
    actionId: 'scheduling.header-actions',
    icon: mdiDotsVertical,
    ariaLabel: menuLabel,
    tooltip: menuLabel,
    type: CalendarMatrixActionType.Menu,
    tone,
    menuItems: [
      { actionId: calendarSchedulingActionIds.showConflict, label: conflictLabel, tooltip: conflictLabel, tone },
      { actionId: overtime.actionId, label: 'View potential overtime', payload: overtime.payload },
    ],
  };
}

function getOvertimeResult(
  event: CalendarEventBase,
  userId: string,
  workingHours: ReturnType<typeof createWorkingHoursLookup>,
) {
  const shiftEntryId = resolveShiftEntryId(event);
  return shiftEntryId == null ? undefined : workingHours.get(shiftEntryId, userId);
}

function buildDays(startDate: string, period: CalendarPeriod, timeZone: string): CalendarMatrixDay[] {
  const firstDate = period === 'day' ? startDate : startOfWeek(startDate);
  const dayCount = resolveDayCount(period);
  const today = DateTime.now().setZone(timeZone).toISODate();

  return Array.from({ length: dayCount }, (_, dayIndex) => {
    const date = addDays(firstDate, dayIndex);

    return {
      date,
      label: formatDayLabel(date),
      isToday: date === today,
    };
  });
}

function resolveDayCount(period: CalendarPeriod) {
  switch (period) {
    case 'day':
      return 1;
    case 'week':
      return 7;
    case 'work-week':
      return 5;
    case 'month':
      return 0;
  }
}

function formatDayLabel(value: string) {
  return new Intl.DateTimeFormat('en-CA', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  }).format(parseLocalDateOnly(value));
}

function toScheduleMatrixEventItems(
  events: ReadonlyArray<CalendarEventBase>,
  userShiftEvents: ReadonlyArray<CalendarEventBase>,
  conflicts: ReadonlyArray<CalendarConflict>,
  resourceId?: string,
): CalendarMatrixEventItem[] {
  return events.flatMap<CalendarMatrixEventItem>((event) => {
    const linkedShifts = resolveLinkedShiftsForAssignment(event, [...userShiftEvents]);
    const activeLinkedShifts = linkedShifts.filter((shift) => !isSchedulingCancelled(shift.statusTypeCode));
    const displayLinkedShifts = activeLinkedShifts.length > 0 ? activeLinkedShifts : linkedShifts;

    if (linkedShifts.length > 0 && linkedShifts.every((shift) => isSchedulingCancelled(shift.statusTypeCode))) {
      return [];
    }

    const displayEvent = withAssignmentCapacitySlotStates(event, displayLinkedShifts);
    const eventId = resolveCalendarEventId(event);
    const eventConflicts = resourceId
      ? getCalendarConflictsForEventAndResource(eventId, resourceId, conflicts)
      : getCalendarConflictsForEvent(eventId, conflicts);
    const conflictItems =
      eventId == null ? [] : eventConflicts.map((conflict) => ({ conflict, currentEventId: eventId }));

    return [
      {
        event: displayEvent,
        display: {
          color: resolveCalendarSchedulingColor(event.color),
          borderStyle: resolveSchedulingEventBorderStyle(event),
          status: event.statusTypeCode,
          draggable: false,
        },
        conflicts: conflictItems,
      },
    ];
  });
}

function withAssignmentCapacitySlotStates(
  event: CalendarEventBase,
  linkedShifts: ReadonlyArray<CalendarEventBase> = [],
): CalendarEventBase {
  if (!isCalendarSchedulingEvent(event)) {
    return event;
  }

  const displayEvent: CalendarSchedulingEvent = {
    ...event,
    metadata: {
      ...event.metadata,
      capacitySlotStates: buildAssignmentCapacitySlotStates(event, linkedShifts),
      partialCoverageShifts: buildPartialCoverageShiftDetails(event, linkedShifts),
    },
  };

  return displayEvent;
}

function buildPartialCoverageShiftDetails(
  event: CalendarSchedulingEvent,
  linkedShifts: ReadonlyArray<CalendarEventBase>,
): CalendarAssignmentPartialCoverageShift[] {
  return linkedShifts
    .filter((linkedShift) => linkedShiftTimeDiffersFromAssignment(event, linkedShift))
    .map((linkedShift) => ({
      userIds: resolveLinkedAssignmentShiftUserIds(event, linkedShift),
      start: linkedShift.start,
      end: linkedShift.end,
      timeZoneId: linkedShift.timeZoneId,
    }))
    .filter((partialCoverageShift) => partialCoverageShift.userIds.length > 0);
}

function buildAssignmentCapacitySlotStates(
  event: CalendarSchedulingEvent,
  linkedShifts: ReadonlyArray<CalendarEventBase>,
): CalendarAssignmentCapacitySlotState[] {
  const capacity = Math.max(Number(event.metadata.capacity ?? 0), 0);
  const assignedCount = Math.max(Number(event.metadata.assignedCount ?? 0), 0);
  const filledCount = Math.min(assignedCount, capacity);
  const partialCount = Math.min(
    linkedShifts
      .filter((linkedShift) => linkedShiftTimeDiffersFromAssignment(event, linkedShift))
      .reduce((total, linkedShift) => total + resolveLinkedAssignmentShiftUserIds(event, linkedShift).length, 0),
    filledCount,
  );

  return Array.from({ length: capacity }, (_value, index) => {
    const slotNumber = index + 1;

    if (slotNumber <= partialCount) {
      return 'partial';
    }

    if (slotNumber <= filledCount) {
      return 'filled';
    }

    return 'empty';
  });
}

function linkedShiftTimeDiffersFromAssignment(assignmentEvent: CalendarEventBase, linkedShift: CalendarEventBase) {
  return !linkedShiftFullyCoversAssignment(assignmentEvent, linkedShift);
}

function linkedShiftFullyCoversAssignment(assignmentEvent: CalendarEventBase, linkedShift: CalendarEventBase) {
  if (!assignmentEvent.start || !assignmentEvent.end || !linkedShift.start || !linkedShift.end) {
    return false;
  }

  const assignmentStart = toDateTime(assignmentEvent.start);
  const assignmentEnd = toDateTime(assignmentEvent.end);
  const shiftStart = toDateTime(linkedShift.start);
  const shiftEnd = toDateTime(linkedShift.end);

  if (!assignmentStart.isValid || !assignmentEnd.isValid || !shiftStart.isValid || !shiftEnd.isValid) {
    return false;
  }

  return shiftStart.toMillis() <= assignmentStart.toMillis() && shiftEnd.toMillis() >= assignmentEnd.toMillis();
}

function resolveLinkedShiftUserIds(linkedShift: CalendarEventBase) {
  if (isCalendarSchedulingEvent(linkedShift)) {
    const userIds = linkedShift.metadata.userIds ?? [];
    if (userIds.length > 0) {
      return userIds;
    }
  }

  return linkedShift.resourceIds ?? [];
}

function resolveLinkedAssignmentShiftUserIds(assignmentEvent: CalendarSchedulingEvent, linkedShift: CalendarEventBase) {
  const assignedUserIds = new Set(assignmentEvent.metadata.assignedUserIds ?? []);

  if (assignedUserIds.size === 0) {
    return [];
  }

  return resolveLinkedShiftUserIds(linkedShift).filter((userId) => assignedUserIds.has(userId));
}

function resolveCalendarSchedulingColor(color?: string | null) {
  const normalized = color?.trim();

  if (!normalized) {
    return undefined;
  }

  return calendarMatrixColorMap[normalized as keyof typeof calendarMatrixColorMap] ?? normalized;
}

function buildLeaveCellHeader(
  event: CalendarEventBase,
  timeZone = defaultSchedulingTimeZoneId,
): CalendarMatrixCellHeader {
  const loanOut = isLoanOutEvent(event);
  const leaveTypeName = isCalendarSchedulingEvent(event)
    ? loanOut
      ? (event.metadata.loanOutLocationName ?? `Location ${event.metadata.loanOutLocationId}`)
      : event.metadata.leaveTypeName
    : undefined;
  const label = leaveTypeName || event.title || 'Leave';

  return {
    id: event.id,
    allDay: event.allDay,
    collapsible: true,
    variant: 'outlined',
    text: loanOut
      ? `Loan Out: ${label}`
      : event.allDay
        ? label
        : `${label} ${formatCalendarEventTimeRange(event.start, event.end, { timeZone: event.timeZoneId ?? timeZone })}`,
    subtitle: event.allDay ? CALENDAR_ALL_DAY_LABEL : undefined,
    title: `${loanOut ? 'Loan Out' : 'Leave'}: ${label}`,
    status: event.statusTypeCode,
    color: calendarNonSchedulingEventColors.leave,
    payload: event,
    actionId: loanOut ? calendarSchedulingActionIds.viewLoanOutDetails : calendarSchedulingActionIds.viewLeaveDetails,
    action: {
      actionId: loanOut ? calendarSchedulingActionIds.viewLoanOutDetails : calendarSchedulingActionIds.viewLeaveDetails,
      type: CalendarMatrixActionType.Button,
    },
  };
}
