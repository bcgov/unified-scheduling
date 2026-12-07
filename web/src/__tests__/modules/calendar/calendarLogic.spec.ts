import { calendarSchedulingActionIds } from '@/modules/scheduling/calendarSchedulingActionIds';
import { beforeEach, describe, expect, it } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

import {
  addDays,
  buildDateRangeForPeriod,
  formatCalendarDateOnly,
  formatLocalDateOnly,
  formatRangeLabel,
  localDateOnlyToUtcInstant,
  parseLocalDateOnly,
  shiftCalendarAnchor,
  startOfMonth,
  startOfWeek,
  toCalendarDateOnly,
} from '@/utils/date';
import {
  CalendarEventStatusTypeCode,
  CalendarEventType,
  CalendarEventTypeCode,
  type CalendarEventResponse,
} from '@/api-access/generated/models';
import {
  buildCalendarAssignmentViewModel,
  buildCalendarSchedulingViewModel,
  getCalendarEventDateKey,
  type CalendarSchedulingMatrixPayload,
} from '@/modules/scheduling/calendarSchedulingMappers';
import type { CalendarSchedulingUserResource } from '@/modules/scheduling/contributions/calendarSchedulingEventsContribution';
import type { CalendarSchedulingAssignmentResource } from '@/modules/scheduling/contributions/calendarSchedulingAssignmentResourcesContribution';
import type { CalendarSchedulingEvent } from '@/modules/scheduling/calendarSchedulingData';
import { selectCalendarEvents, selectContribution } from '@/modules/calendar/calendarSelectors';
import { mapApiCalendarEventToCalendarEventBase } from '@/modules/calendar/contributions/calendarEventMappers';
import { buildCalendarPeriodSelectOptions, DEFAULT_CALENDAR_PERIODS } from '@/modules/calendar/calendarPeriodOptions';
import { buildCalendarDefaultViewModel } from '@/modules/calendar/views/calendarViewModels';
import type {
  CalendarDataResponse,
  CalendarQueryContext,
  CalendarRuntimeContext,
} from '@/modules/calendar/calendarTypes';
import { mdiAlertCircle, mdiCalendarSync, mdiDotsVertical } from '@mdi/js';
import { useUsersStore } from '@/stores/Users';

beforeEach(() => setActivePinia(createPinia()));

describe('shared calendar date helpers', () => {
  it('builds ranges for every period and shifts anchors correctly', () => {
    expect(buildDateRangeForPeriod('2025-01-15', 'day')).toEqual({
      startDate: '2025-01-15',
      endDate: '2025-01-16',
    });

    expect(buildDateRangeForPeriod('2025-01-15', 'work-week')).toEqual({
      startDate: '2025-01-13',
      endDate: '2025-01-18',
    });

    expect(buildDateRangeForPeriod('2025-01-15', 'week')).toEqual({
      startDate: '2025-01-13',
      endDate: '2025-01-20',
    });

    expect(buildDateRangeForPeriod('2025-01-15', 'month')).toEqual({
      startDate: '2025-01-01',
      endDate: '2025-02-01',
    });

    expect(shiftCalendarAnchor('2025-01-15', 'day', 'previous')).toBe('2025-01-14');
    expect(shiftCalendarAnchor('2025-01-15', 'week', 'next')).toBe('2025-01-22');
    expect(shiftCalendarAnchor('2025-01-15', 'work-week', 'next')).toBe('2025-01-22');
    expect(shiftCalendarAnchor('2025-01-31', 'month', 'next')).toBe('2025-02-28');
  });

  it('formats and parses calendar dates and labels', () => {
    expect(formatLocalDateOnly(parseLocalDateOnly('2025-01-15'))).toBe('2025-01-15');
    expect(startOfWeek('2025-01-19')).toBe('2025-01-13');
    expect(startOfMonth('2025-01-19')).toBe('2025-01-01');

    expect(formatRangeLabel('2025-01-01', '2025-02-01', 'month')).toContain('2025');
    expect(formatRangeLabel('2025-01-15', '2025-01-16', 'day')).toContain('January');
    expect(formatRangeLabel('2025-01-13', '2025-01-20', 'week')).toContain(' - ');

    expect(localDateOnlyToUtcInstant('2025-01-15')).toBe('2025-01-15T00:00:00.000Z');
    expect(toCalendarDateOnly('2025-01-15T12:30:00Z')).toBe('2025-01-15');
    expect(toCalendarDateOnly()).toBeUndefined();
    expect(formatCalendarDateOnly('2025-01-15')).toContain('2025');
    expect(addDays('2025-01-31', 1)).toBe('2025-02-01');
  });

  it('resolves event date keys safely for timezone-aware matrix grouping', () => {
    expect(getCalendarEventDateKey('2025-01-14T07:30:00Z', 'America/Vancouver')).toBe('2025-01-13');
    expect(getCalendarEventDateKey('2025-01-13T23:30:00-08:00', 'America/Vancouver')).toBe('2025-01-13');
    expect(getCalendarEventDateKey('2025-01-13T09:00:00', 'America/Vancouver')).toBe('2025-01-13');
    expect(getCalendarEventDateKey('invalid', 'America/Vancouver')).toBeUndefined();
    expect(getCalendarEventDateKey(undefined, 'America/Vancouver')).toBeUndefined();
  });
});

describe('calendar selectors and view models', () => {
  const response: CalendarDataResponse = {
    contributions: {
      one: {
        moduleId: 'calendar',
        contributionId: 'one',
        events: [
          { id: '2', type: 'calendar.general', sourceModule: 'calendar', title: 'Zulu', start: '2025-01-20' },
          { id: '1', type: 'calendar.general', sourceModule: 'calendar', title: 'Alpha', start: '2025-01-20' },
        ],
      },
      two: {
        moduleId: 'calendar',
        contributionId: 'two',
        events: [
          { id: '3', type: 'calendar.general', sourceModule: 'calendar', title: 'Earlier', start: '2025-01-10' },
        ],
      },
    },
  };

  const queryContext: CalendarQueryContext = {
    startDate: '2025-01-13',
    endDate: '2025-01-20',
    filters: {},
  };

  const runtimeContext: CalendarRuntimeContext = { featureFlags: {} };

  it('selects contributions and sorts flattened events by start then title', () => {
    expect(selectContribution(response, 'one')).toBe(response.contributions.one);
    expect(selectCalendarEvents(response).map((event) => event.id)).toEqual(['3', '1', '2']);
  });

  it.each([
    ['day', 'timeGridDay', true],
    ['week', 'timeGridWeek', true],
    ['work-week', 'timeGridWeek', false],
    ['month', 'dayGridMonth', true],
  ] as const)('builds the default view model for %s', (period, view, weekends) => {
    expect(buildCalendarDefaultViewModel(response, queryContext, runtimeContext, period)).toEqual({
      timeZone: 'America/Vancouver',
      view,
      initialDate: '2025-01-13',
      events: selectCalendarEvents(response),
      weekends,
    });
  });
});

describe('scheduling calendar view model', () => {
  it('anchors restricted warnings on visible shift headers without needing hidden assignments', () => {
    const shift: CalendarSchedulingEvent = {
      id: 'visible-shift',
      type: 'scheduling.shift',
      sourceModule: 'scheduling',
      title: 'Shift',
      start: '2025-01-13T16:00:00Z',
      end: '2025-01-14T00:00:00Z',
      resourceIds: ['user-1'],
      eventTypeCode: 'shift',
      metadata: { eventId: 10, shiftEntryId: '40', userIds: ['user-1'] },
    };
    const warning = { eventId: '10', sourceModule: 'scheduling', resourceId: 'user-1', message: 'Restricted conflict' };
    const response: CalendarDataResponse = {
      contributions: {
        'scheduling.events': {
          moduleId: 'scheduling',
          contributionId: 'scheduling.events',
          events: [shift],
          resources: [
            {
              id: 'user-1',
              type: 'user',
              sourceModule: 'scheduling',
              label: 'Alex',
              title: 'Alex',
            } as CalendarSchedulingUserResource,
          ],
        },
        'calendar.events': {
          moduleId: 'calendar',
          contributionId: 'calendar.events',
          events: [],
          data: { conflicts: [], restrictedWarnings: [warning] },
        },
      },
    };
    const model = buildCalendarSchedulingViewModel(
      response,
      { startDate: '2025-01-13', endDate: '2025-01-20', filters: {} },
      'week',
      false,
    );
    const header = model.cells.flatMap((cell) => cell.headers ?? []).find((item) => item.id === shift.id);
    expect(header?.restrictedWarnings).toEqual([warning]);
    expect(header?.action).toMatchObject({
      ariaLabel: 'View unresolved conflicts',
      tooltip: 'View unresolved conflicts',
      tone: 'error',
    });
    expect(header?.conflicts).toEqual([]);
  });
  it.each([buildCalendarSchedulingViewModel, buildCalendarAssignmentViewModel])(
    'excludes home IsAway markers from distribution warnings while retaining destination shifts (%#)',
    (buildViewModel) => {
      const homeAway: CalendarSchedulingEvent = {
        id: 'home-away',
        type: 'scheduling.shift',
        sourceModule: 'scheduling',
        title: 'Home away marker',
        start: '2025-01-13T17:00:00Z',
        end: '2025-01-14T01:00:00Z',
        locationId: 7,
        statusTypeCode: 'Draft',
        isException: true,
        exceptionReasonCodes: ['IsAway'],
        resourceIds: ['borrowed'],
        metadata: { eventId: 1, shiftEntryId: '1', userIds: ['borrowed'] },
      };
      const destinationDraft: CalendarSchedulingEvent = {
        ...homeAway,
        id: 'destination-draft',
        title: 'Destination draft shift',
        locationId: 8,
        isException: false,
        exceptionReasonCodes: [],
        metadata: { eventId: 2, shiftEntryId: '2', userIds: ['borrowed'] },
      };
      const destinationPublished: CalendarSchedulingEvent = {
        ...destinationDraft,
        id: 'destination-published',
        title: 'Destination published shift',
        statusTypeCode: 'Published',
        metadata: { eventId: 3, shiftEntryId: '3', userIds: ['borrowed'] },
      };
      const assignment: CalendarSchedulingEvent = {
        ...destinationPublished,
        id: 'destination-assignment',
        type: 'scheduling.assignment',
        title: 'Destination assignment',
        statusTypeCode: 'Active',
        metadata: {
          eventId: 4,
          assignmentEntryId: '4',
          assignmentDefinitionId: '20',
          assignedShiftIds: ['1', '3'],
          assignedUserIds: ['borrowed'],
          capacity: 1,
        },
      };
      const conflictEntry = (eventId: string) => ({
        eventId,
        sourceModule: 'scheduling',
        title: 'Shift',
        start: homeAway.start,
        end: homeAway.end!,
        sourceEntityId: null,
        timeZoneId: null,
      });
      const conflict = {
        id: 'excluded-home-conflict',
        title: 'Shift ↔ Shift',
        reportOnEntry: true,
        reportOnOverlaps: true,
        resourceId: 'borrowed',
        entry: conflictEntry('1'),
        overlaps: conflictEntry('99'),
        overlapStart: homeAway.start,
        overlapEnd: homeAway.end!,
        isOverridden: false,
      };
      const validConflict = {
        ...conflict,
        id: 'destination-conflict',
        entry: conflictEntry('3'),
        overlaps: conflictEntry('4'),
      };
      const response: CalendarDataResponse = {
        contributions: {
          'scheduling.events': {
            moduleId: 'scheduling',
            contributionId: 'scheduling.events',
            events: [homeAway, destinationDraft, destinationPublished, assignment],
            resources: [],
          },
          'scheduling.loanout': {
            moduleId: 'loanout',
            contributionId: 'scheduling.loanout',
            events: [],
            resources: [{ id: 'borrowed', type: 'user', sourceModule: 'loanout', label: 'Borrowed' }],
          },
          'scheduling.assignment-resources': {
            moduleId: 'scheduling',
            contributionId: 'scheduling.assignment-resources',
            events: [],
            resources: [createAssignmentResource('assignment-definition-20', 'Destination assignment')],
          },
          'calendar.events': {
            moduleId: 'calendar',
            contributionId: 'calendar.events',
            events: [],
            data: { conflicts: [conflict, validConflict] },
          },
        },
      };
      const model = buildViewModel(
        response,
        { locationId: 8, startDate: '2025-01-13', endDate: '2025-01-20', filters: { timeZoneId: 'America/Vancouver' } },
        'week',
      );
      const payload = model.payload as CalendarSchedulingMatrixPayload;
      expect(payload.events.filter((event) => event.statusTypeCode === 'Draft').map((event) => event.id)).toEqual([
        'destination-draft',
      ]);
      expect(payload.events.map((event) => event.id).sort()).toEqual([
        'destination-assignment',
        'destination-draft',
        'destination-published',
      ]);
      expect(payload.conflicts.map((item) => item.id)).toEqual(['destination-conflict']);
      const linkedShifts = model.cells.flatMap(
        (cell) => (cell.payload as { shiftEvents?: CalendarSchedulingEvent[] } | undefined)?.shiftEvents ?? [],
      );
      expect(linkedShifts.some((event) => event.id === 'home-away')).toBe(false);
      if (buildViewModel === buildCalendarAssignmentViewModel) {
        expect(linkedShifts.some((event) => event.id === 'destination-published')).toBe(true);
      }
      const displayedConflicts = model.cells.flatMap((cell) => [
        ...(cell.headers ?? []).flatMap((header) => header.conflicts ?? []),
        ...cell.groups.flatMap((group) => group.events.flatMap((item) => item.conflicts ?? [])),
      ]);
      expect(displayedConflicts.some((item) => item.conflict.id === conflict.id)).toBe(false);
    },
  );

  it('enables sidebar search with assignment fields selected by Scheduling', () => {
    const response: CalendarDataResponse = {
      contributions: {
        'scheduling.assignment-resources': {
          moduleId: 'scheduling',
          contributionId: 'scheduling.assignment-resources',
          events: [],
          resources: [
            {
              ...createAssignmentResource('assignment-1', 'Court', 'Security', 'Coverage'),
              description: 'Main entrance',
            } as CalendarSchedulingAssignmentResource,
          ],
        },
        'scheduling.events': {
          moduleId: 'scheduling',
          contributionId: 'scheduling.events',
          events: [],
          resources: [
            {
              id: 'user-1',
              type: 'user',
              sourceModule: 'scheduling',
              label: 'Ada',
              title: 'Ada',
              subtitle: 'Deputy',
            } as CalendarSchedulingUserResource,
          ],
        },
      },
    };
    const context = { startDate: '2025-01-13', endDate: '2025-01-20', filters: {} };
    const schedule = buildCalendarSchedulingViewModel(response, context, 'week');
    const assignment = buildCalendarAssignmentViewModel(response, context, 'week');

    expect(schedule.sidePanel?.search).toEqual({ placeholder: 'Search assignments...' });
    expect(schedule.sidePanel?.items[0]).toMatchObject({
      title: 'Court',
      searchText: 'Main entrance Security Coverage',
      draggable: true,
      payload: { description: 'Main entrance' },
    });
    expect(assignment.sidePanel?.search).toEqual({ placeholder: 'Search team...' });
    expect(assignment.sidePanel?.items[0]).toMatchObject({
      id: 'user-1',
      type: 'user',
      title: 'Ada',
      subtitle: 'Deputy',
      draggable: true,
      payload: { userId: 'user-1', title: 'Ada' },
    });
  });

  it('shows projected overtime on shift headers without adding shift conflict actions', () => {
    const shiftEvents: CalendarSchedulingEvent[] = [
      {
        id: 'shift-conflict',
        type: 'scheduling.shift',
        sourceModule: 'calendar-scheduling',
        title: 'Conflict shift',
        start: '2025-01-13T09:00:00',
        end: '2025-01-13T17:00:00',
        resourceIds: ['user-1'],
        metadata: { eventId: 101, shiftEntryId: '41', userIds: ['user-1'] },
      },
      {
        id: 'shift-normal',
        type: 'scheduling.shift',
        sourceModule: 'calendar-scheduling',
        title: 'Normal shift',
        start: '2025-01-14T09:00:00',
        end: '2025-01-14T17:00:00',
        resourceIds: ['user-1'],
        metadata: { eventId: 102, shiftEntryId: '42', userIds: ['user-1'], shiftSeriesId: 100 },
      },
    ];

    const viewModel = buildCalendarSchedulingViewModel(
      {
        contributions: {
          'calendar.events': {
            moduleId: 'calendar',
            contributionId: 'calendar.events',
            events: [],
            data: {
              conflicts: [
                {
                  id: '101:201:user-1',
                  resourceId: 'user-1',
                  entry: {
                    eventId: '101',
                    eventTypeCode: 'shift',
                    sourceModule: 'scheduling',
                    title: 'Conflict shift',
                    start: '2025-01-13T09:00:00Z',
                    end: '2025-01-13T17:00:00Z',
                    sourceEntityId: null,
                    timeZoneId: null,
                  },
                  overlaps: {
                    eventId: '201',
                    eventTypeCode: 'assignment',
                    sourceModule: 'scheduling',
                    title: 'Assignment',
                    start: '2025-01-13T10:00:00Z',
                    end: '2025-01-13T12:00:00Z',
                    sourceEntityId: null,
                    timeZoneId: null,
                  },
                  overlapStart: '2025-01-13T10:00:00Z',
                  overlapEnd: '2025-01-13T12:00:00Z',
                  isOverridden: false,
                  reportOnEntry: false,
                  reportOnOverlaps: false,
                },
              ],
            },
          },
          'scheduling.events': {
            moduleId: 'scheduling',
            contributionId: 'scheduling.events',
            events: shiftEvents,
            resources: [
              {
                id: 'user-1',
                type: 'user',
                sourceModule: 'scheduling',
                label: 'Alex Alpha',
                title: 'Alex Alpha',
              },
            ] as CalendarSchedulingUserResource[],
          },
          'scheduling.working-hours': {
            moduleId: 'scheduling',
            contributionId: 'scheduling.working-hours',
            events: [],
            data: {
              results: [
                {
                  shiftEntryId: 41,
                  userId: 'user-1',
                  date: '2025-01-13',
                  paidShiftMinutes: 480,
                  lunchAvailableMinutes: 60,
                  workedLunchMinutes: 30,
                  paidOutsideShiftMinutes: 0,
                  creditedMinutes: 510,
                  overtimeMinutes: 30,
                },
                {
                  shiftEntryId: 42,
                  userId: 'user-1',
                  date: '2025-01-14',
                  paidShiftMinutes: 420,
                  lunchAvailableMinutes: 60,
                  workedLunchMinutes: 0,
                  paidOutsideShiftMinutes: 0,
                  creditedMinutes: 420,
                  overtimeMinutes: 0,
                },
              ],
            },
          },
        },
      },
      { startDate: '2025-01-13', endDate: '2025-01-20', filters: {} },
      'week',
    );

    const headers = viewModel.cells.flatMap((cell) => cell.headers ?? []);

    expect(headers.find((header) => header.id === 'shift-conflict')?.action).toMatchObject({
      actionId: calendarSchedulingActionIds.showOvertime,
      ariaLabel: 'Projected overtime: 30m',
    });
    expect(headers.find((header) => header.id === 'shift-normal')?.action).toBeUndefined();
    expect(headers.find((header) => header.id === 'shift-normal')?.info?.icons).toContainEqual({
      icon: mdiCalendarSync,
      ariaLabel: 'Part of a shift series',
      title: 'Part of a shift series',
    });
  });

  it('shows each leave event only in its matching user and date cell', () => {
    useUsersStore().allUsers = ['user-1', 'user-2'].map((id) => ({
      id,
      homeLocationId: 1,
      idirName: id,
      firstName: id,
      lastName: 'User',
      email: '',
      employeeNumber: '',
      isEnabled: true,
      gender: 'Male',
    }));
    const leaveEvent: CalendarSchedulingEvent = {
      id: 'scheduling.leave-entry.1',
      type: 'scheduling.leave',
      sourceModule: 'leave',
      title: 'Special',
      start: '2025-01-14T16:00:00Z',
      end: '2025-01-14T17:00:00Z',
      timeZoneId: 'America/Vancouver',
      metadata: { leaveEntryId: '1', userIds: ['user-1'] },
    };

    const viewModel = buildCalendarSchedulingViewModel(
      {
        contributions: {
          'scheduling.events': {
            moduleId: 'scheduling',
            contributionId: 'scheduling.events',
            events: [],
            data: { leaveEvents: [leaveEvent] },
            resources: [
              {
                id: 'user-1',
                type: 'user',
                sourceModule: 'scheduling',
                label: 'User 1',
                title: 'User 1',
              },
              {
                id: 'user-2',
                type: 'user',
                sourceModule: 'scheduling',
                label: 'User 2',
                title: 'User 2',
              },
            ] as CalendarSchedulingUserResource[],
          },
        },
      },
      {
        startDate: '2025-01-13',
        endDate: '2025-01-20',
        locationId: 1,
        filters: { timeZone: 'America/Vancouver' },
      },
      'week',
    );

    expect(
      viewModel.cells.find((cell) => cell.resourceId === 'user-1' && cell.date === '2025-01-14')?.headers,
    ).toHaveLength(1);
    expect(
      viewModel.cells
        .filter((cell) => cell.resourceId === 'user-1' && cell.date !== '2025-01-14')
        .flatMap((cell) => cell.headers),
    ).toHaveLength(0);
    expect(viewModel.cells.flatMap((cell) => (cell.resourceId === 'user-2' ? cell.headers : []))).toHaveLength(0);
  });

  it('orders assignment rows and side-panel templates by work area, subcategory, name, and id', () => {
    const assignmentResources = [
      createAssignmentResource('missing', 'No metadata'),
      createAssignmentResource('work-b', 'Alpha', 'Work B', 'Subcategory A'),
      createAssignmentResource('sub-b', 'Alpha', 'Work A', 'Subcategory B'),
      createAssignmentResource('same-b', 'alpha', 'Work A', 'Subcategory A'),
      createAssignmentResource('same-a', 'Alpha', 'Work A', 'Subcategory A'),
      createAssignmentResource('named-last', 'Beta', 'Work A', 'Subcategory A'),
    ];
    const fallbackEvent: CalendarSchedulingEvent = {
      id: 'fallback-event',
      type: 'scheduling.assignment',
      sourceModule: 'scheduling',
      title: 'Aaron',
      start: '2025-01-13T17:00:00Z',
      metadata: {
        assignmentDefinitionId: '99',
        categoryName: 'Work A',
        subCategoryName: 'Subcategory A',
      },
    };
    const users = [
      { id: 'user-z', type: 'user', sourceModule: 'scheduling', label: 'Zed', title: 'Zed' },
      { id: 'user-a', type: 'user', sourceModule: 'scheduling', label: 'Amy', title: 'Amy' },
    ] as CalendarSchedulingUserResource[];
    const response: CalendarDataResponse = {
      contributions: {
        'scheduling.events': {
          moduleId: 'scheduling',
          contributionId: 'scheduling.events',
          events: [fallbackEvent],
          resources: users,
        },
        'scheduling.assignment-resources': {
          moduleId: 'scheduling',
          contributionId: 'scheduling.assignment-resources',
          events: [],
          resources: assignmentResources,
        },
      },
    };
    const context = { startDate: '2025-01-13', endDate: '2025-01-20', filters: {} };

    const assignmentModel = buildCalendarAssignmentViewModel(response, context, 'week');
    const scheduleModel = buildCalendarSchedulingViewModel(response, context, 'week');

    expect(assignmentModel.primaryColumn.resources.map((resource) => resource.id)).toEqual([
      'assignment-definition-99',
      'same-a',
      'same-b',
      'named-last',
      'sub-b',
      'work-b',
      'missing',
    ]);
    expect(scheduleModel.sidePanel?.items.map((item) => item.id)).toEqual([
      'same-a',
      'same-b',
      'named-last',
      'sub-b',
      'work-b',
      'missing',
    ]);
    expect(scheduleModel.primaryColumn.resources.map((resource) => resource.id)).toEqual([
      'user-z',
      'user-a',
      'scheduling.unassigned',
    ]);
  });

  it.each([
    [false, 'error', 'View unresolved conflicts'],
    [true, 'warning', 'View overridden conflicts'],
  ] as const)(
    'aggregates assignment conflicts across employees when the second override is %s',
    (secondOverridden, tone, label) => {
      const assignmentEvent: CalendarSchedulingEvent = {
        id: 'scheduling.assignment-entry.90',
        type: 'scheduling.assignment',
        sourceModule: 'scheduling',
        title: 'Court Room Monitor',
        start: '2025-01-13T17:00:00Z',
        end: '2025-01-13T18:00:00Z',
        metadata: {
          eventId: 900,
          assignmentEntryId: '90',
          assignmentDefinitionId: '20',
        },
      };
      const viewModel = buildCalendarAssignmentViewModel(
        {
          contributions: {
            'calendar.events': {
              moduleId: 'calendar',
              contributionId: 'calendar.events',
              events: [],
              data: {
                conflicts: [
                  { resourceId: 'user-1', isOverridden: true },
                  { resourceId: 'user-2', isOverridden: secondOverridden },
                ].map(({ resourceId, isOverridden }) => ({
                  id: `900:901:${resourceId}`,
                  title: 'Assignment ↔ Assignment',
                  resourceId,
                  entry: {
                    eventId: '900',
                    sourceModule: 'scheduling',
                    title: 'Court Room Monitor',
                    start: '2025-01-13T17:00:00Z',
                    end: '2025-01-13T18:00:00Z',
                    sourceEntityId: null,
                    timeZoneId: null,
                  },
                  overlaps: {
                    eventId: '901',
                    sourceModule: 'scheduling',
                    title: 'Other assignment',
                    start: '2025-01-13T17:30:00Z',
                    end: '2025-01-13T18:30:00Z',
                    sourceEntityId: null,
                    timeZoneId: null,
                  },
                  overlapStart: '2025-01-13T17:30:00Z',
                  overlapEnd: '2025-01-13T18:00:00Z',
                  isOverridden,
                  reportOnEntry: true,
                  reportOnOverlaps: true,
                })),
              },
            },
            'scheduling.events': {
              moduleId: 'scheduling',
              contributionId: 'scheduling.events',
              events: [assignmentEvent],
              resources: [],
            },
            'scheduling.assignment-resources': {
              moduleId: 'scheduling',
              contributionId: 'scheduling.assignment-resources',
              events: [],
              resources: [
                {
                  id: 'assignment-definition-20',
                  type: 'assignment',
                  sourceModule: 'scheduling',
                  label: 'Court Room Monitor',
                  title: 'Court Room Monitor',
                  assignmentDefinitionId: 20,
                },
              ] as CalendarSchedulingAssignmentResource[],
            },
          },
        },
        { startDate: '2025-01-13', endDate: '2025-01-20', filters: {} },
        'week',
      );

      const item = viewModel.cells.find(
        (cell) => cell.resourceId === 'assignment-definition-20' && cell.date === '2025-01-13',
      )?.groups[0]?.events[0];

      expect(item?.conflicts).toHaveLength(2);
      expect(item?.display?.action).toMatchObject({ ariaLabel: label, tooltip: label, tone });
    },
  );

  it('enriches a shift-contribution assignment with its definition before cross-user drop matching', () => {
    const assignmentEvent: CalendarSchedulingEvent = {
      id: 'scheduling.assignment-entry.90',
      type: 'scheduling.assignment',
      sourceModule: 'scheduling',
      title: 'Court Room Monitor',
      start: '2025-01-13T17:00:00Z',
      end: '2025-01-13T18:00:00Z',
      metadata: {
        assignmentEntryId: '90',
        assignedUserIds: ['user-2'],
        assignedShiftIds: ['44'],
      },
    };
    const users = [
      {
        id: 'user-1',
        type: 'user',
        sourceModule: 'scheduling',
        label: 'Target User',
        title: 'Target User',
      },
      {
        id: 'user-2',
        type: 'user',
        sourceModule: 'scheduling',
        label: 'Other User',
        title: 'Other User',
      },
    ] as CalendarSchedulingUserResource[];

    const viewModel = buildCalendarSchedulingViewModel(
      {
        contributions: {
          'scheduling.events': {
            moduleId: 'scheduling',
            contributionId: 'scheduling.events',
            events: [assignmentEvent],
            resources: users,
          },
          'scheduling.assignment-resources': {
            moduleId: 'scheduling',
            contributionId: 'scheduling.assignment-resources',
            events: [],
            resources: [
              {
                id: 'assignment-definition-20',
                type: 'assignment',
                sourceModule: 'scheduling',
                label: 'Court Room Monitor',
                title: 'Court Room Monitor',
                assignmentDefinitionId: 20,
              },
            ] as CalendarSchedulingAssignmentResource[],
          },
        },
      },
      {
        startDate: '2025-01-13',
        endDate: '2025-01-20',
        filters: { timeZone: 'America/Vancouver' },
      },
      'week',
    );

    const targetCell = viewModel.cells.find((cell) => cell.resourceId === 'user-1' && cell.date === '2025-01-13');
    const otherUserCell = viewModel.cells.find((cell) => cell.resourceId === 'user-2' && cell.date === '2025-01-13');

    expect(targetCell?.headers).toEqual([]);
    expect(targetCell?.groups[0]?.events).toEqual([]);
    expect(otherUserCell?.groups[0]?.events.map((item) => item.event.id)).toEqual(['scheduling.assignment-entry.90']);
  });

  it('uses the assignment status for every user row when linked shift statuses differ', () => {
    const assignmentEvent: CalendarSchedulingEvent = {
      id: 'scheduling.assignment-entry.90',
      type: 'scheduling.assignment',
      sourceModule: 'scheduling',
      title: 'Court Room Monitor',
      start: '2025-01-13T17:00:00Z',
      end: '2025-01-13T18:00:00Z',
      statusTypeCode: CalendarEventStatusTypeCode.Active,
      metadata: {
        assignmentEntryId: '90',
        assignedUserIds: ['user-1', 'user-2'],
        assignedShiftIds: ['41', '42'],
      },
    };
    const shiftEvents: CalendarSchedulingEvent[] = [
      {
        id: 'scheduling.shift-entry.41',
        type: 'scheduling.shift',
        sourceModule: 'scheduling',
        title: 'Published shift',
        start: '2025-01-13T09:00:00Z',
        end: '2025-01-14T01:00:00Z',
        statusTypeCode: CalendarEventStatusTypeCode.Active,
        resourceIds: ['user-1'],
        metadata: { shiftEntryId: '41', userIds: ['user-1'] },
      },
      {
        id: 'scheduling.shift-entry.42',
        type: 'scheduling.shift',
        sourceModule: 'scheduling',
        title: 'Draft shift',
        start: '2025-01-13T09:00:00Z',
        end: '2025-01-14T01:00:00Z',
        statusTypeCode: CalendarEventStatusTypeCode.Draft,
        resourceIds: ['user-2'],
        metadata: { shiftEntryId: '42', userIds: ['user-2'] },
      },
    ];
    const users = ['user-1', 'user-2'].map((id) => ({
      id,
      type: 'user',
      sourceModule: 'scheduling',
      label: id,
      title: id,
    })) as CalendarSchedulingUserResource[];

    const viewModel = buildCalendarSchedulingViewModel(
      {
        contributions: {
          'scheduling.events': {
            moduleId: 'scheduling',
            contributionId: 'scheduling.events',
            events: [...shiftEvents, assignmentEvent],
            resources: users,
          },
        },
      },
      {
        startDate: '2025-01-13',
        endDate: '2025-01-20',
        filters: { timeZone: 'America/Vancouver' },
      },
      'week',
    );

    const assignmentStatuses = viewModel.cells
      .filter((cell) => ['user-1', 'user-2'].includes(cell.resourceId) && cell.date === '2025-01-13')
      .map((cell) => cell.groups[0]?.events[0]?.display?.status);

    expect(assignmentStatuses).toEqual([CalendarEventStatusTypeCode.Active, CalendarEventStatusTypeCode.Active]);
  });

  it('uses scheduling.events as the assignment view event source without duplication', () => {
    const assignmentEvent: CalendarSchedulingEvent = {
      id: 'scheduling.assignment-entry.90',
      type: 'scheduling.assignment',
      sourceModule: 'scheduling',
      title: 'Court Room Monitor',
      start: '2025-01-13T17:00:00Z',
      metadata: {
        assignmentDefinitionId: '20',
        assignmentEntryId: '90',
      },
    };
    const model = buildCalendarAssignmentViewModel(
      {
        contributions: {
          'scheduling.events': {
            moduleId: 'scheduling',
            contributionId: 'scheduling.events',
            events: [assignmentEvent],
            resources: [],
          },
          'scheduling.assignment-resources': {
            moduleId: 'scheduling',
            contributionId: 'scheduling.assignment-resources',
            events: [],
            resources: [
              {
                id: 'assignment-definition-20',
                type: 'assignment',
                sourceModule: 'scheduling',
                label: 'Court Room Monitor',
                title: 'Court Room Monitor',
                assignmentDefinitionId: 20,
              },
            ] as CalendarSchedulingAssignmentResource[],
          },
        },
      },
      {
        startDate: '2025-01-13',
        endDate: '2025-01-20',
        filters: { timeZoneId: 'America/Vancouver' },
      },
      'week',
    );

    const events = model.cells.flatMap((cell) => cell.groups.flatMap((group) => group.events));
    expect(events.map((item) => item.event.id)).toEqual(['scheduling.assignment-entry.90']);
  });

  it.each([
    [[], false, 0, undefined],
    [[false], false, 0, 'error'],
    [[true], false, 0, 'warning'],
    [[true, false], false, 0, 'error'],
    [[], true, 0, 'error'],
    [[], false, 30, undefined],
    [[false], false, 30, 'error'],
    [[true], false, 30, 'warning'],
    [[true], true, 30, 'error'],
  ] as const)(
    'applies the header tone for override statuses %j, restricted %s and overtime %s',
    (overrides, restricted, overtimeMinutes, tone) => {
      const result = {
        shiftEntryId: 41,
        userId: 'user-1',
        date: '2025-01-13',
        paidShiftMinutes: 420,
        lunchAvailableMinutes: 60,
        workedLunchMinutes: 0,
        paidOutsideShiftMinutes: overtimeMinutes,
        workedMinutes: 420 + overtimeMinutes,
        paidLeaveMinutes: 0,
        unpaidLeaveMinutes: 0,
        creditedMinutes: 420 + overtimeMinutes,
        overtimeMinutes,
      };
      const shiftEvents: CalendarSchedulingEvent[] = [
        {
          id: 'shift-conflict',
          type: 'scheduling.shift',
          sourceModule: 'calendar-scheduling',
          title: 'Conflict shift',
          start: '2025-01-13T09:00:00',
          end: '2025-01-13T17:00:00',
          resourceIds: ['user-1', 'user-2'],
          metadata: { eventId: 101, shiftEntryId: '41', userIds: ['user-1', 'user-2'] },
        },
        {
          id: 'shift-normal',
          type: 'scheduling.shift',
          sourceModule: 'calendar-scheduling',
          title: 'Normal shift',
          start: '2025-01-14T09:00:00',
          end: '2025-01-14T17:00:00',
          resourceIds: ['user-1'],
          metadata: { eventId: 102, userIds: ['user-1'], shiftSeriesId: 100 },
        },
      ];
      const assignmentEvents: CalendarSchedulingEvent[] = [
        {
          id: 'assignment-conflict',
          type: 'scheduling.assignment',
          sourceModule: 'calendar-scheduling',
          title: 'Conflict assignment',
          start: '2025-01-13T10:00:00',
          end: '2025-01-13T12:00:00',
          metadata: {
            eventId: 201,
            assignedShiftIds: ['41'],
            assignedUserIds: ['user-1', 'user-2'],
          },
        },
      ];

      const conflictStatuses = [
        ...overrides.map((isOverridden, index) => ({ resourceId: 'user-1', isOverridden, index })),
        { resourceId: 'user-2', isOverridden: false, index: 0 },
      ];
      const viewModel = buildCalendarSchedulingViewModel(
        {
          contributions: {
            'calendar.events': {
              moduleId: 'calendar',
              contributionId: 'calendar.events',
              events: [],
              data: {
                conflicts: conflictStatuses.map(({ resourceId, isOverridden, index }) => ({
                  id: `201:${202 + index}:${resourceId}`,
                  resourceId,
                  entry: {
                    eventId: '201',
                    sourceModule: 'scheduling',
                    title: 'Conflict assignment',
                    start: '2025-01-13T10:00:00Z',
                    end: '2025-01-13T12:00:00Z',
                    sourceEntityId: null,
                    timeZoneId: null,
                  },
                  overlaps: {
                    eventId: String(202 + index),
                    sourceModule: 'scheduling',
                    title: 'Assignment',
                    start: '2025-01-13T10:00:00Z',
                    end: '2025-01-13T12:00:00Z',
                    sourceEntityId: null,
                    timeZoneId: null,
                  },
                  overlapStart: '2025-01-13T10:00:00Z',
                  overlapEnd: '2025-01-13T12:00:00Z',
                  isOverridden,
                  reportOnEntry: true,
                  reportOnOverlaps: true,
                })),
                restrictedWarnings: restricted
                  ? [
                      {
                        eventId: '101',
                        sourceModule: 'scheduling',
                        resourceId: 'user-1',
                        message: 'Restricted conflict',
                      },
                    ]
                  : [],
              },
            },
            'scheduling.working-hours': {
              moduleId: 'scheduling',
              contributionId: 'scheduling.working-hours',
              events: [],
              data: { results: [result] },
            },
            'scheduling.events': {
              moduleId: 'scheduling',
              contributionId: 'scheduling.events',
              events: [...shiftEvents, ...assignmentEvents],
              resources: [
                {
                  id: 'user-1',
                  type: 'user',
                  sourceModule: 'scheduling',
                  label: 'Alex Alpha',
                  title: 'Alex Alpha',
                },
                {
                  id: 'user-2',
                  type: 'user',
                  sourceModule: 'scheduling',
                  label: 'Zoe Beta',
                  title: 'Zoe Beta',
                },
              ] as CalendarSchedulingUserResource[],
            },
          },
        },
        { startDate: '2025-01-13', endDate: '2025-01-20', filters: {} },
        'week',
      );

      const headers = viewModel.cells
        .filter((cell) => cell.resourceId === 'user-1')
        .flatMap((cell) => cell.headers ?? []);

      const conflictHeader = headers.find((header) => header.id === 'shift-conflict');
      expect(conflictHeader?.actionId).toBe(calendarSchedulingActionIds.viewHeaderDetails);
      const label = tone === 'warning' ? 'View overridden conflicts' : 'View unresolved conflicts';
      if (tone && overtimeMinutes) {
        const menuLabel = `${label} and potential overtime`;
        expect(conflictHeader?.action).toMatchObject({
          type: 'menu',
          icon: mdiDotsVertical,
          ariaLabel: menuLabel,
          tooltip: menuLabel,
          tone,
        });
        expect(conflictHeader?.action?.menuItems).toEqual([
          { actionId: calendarSchedulingActionIds.showConflict, label, tooltip: label, tone },
          { actionId: calendarSchedulingActionIds.showOvertime, label: 'View potential overtime', payload: result },
        ]);
      } else if (tone) {
        expect(conflictHeader?.action).toMatchObject({
          actionId: calendarSchedulingActionIds.showConflict,
          icon: mdiAlertCircle,
          ariaLabel: label,
          tooltip: label,
          tone,
        });
      } else if (overtimeMinutes) {
        expect(conflictHeader?.action?.actionId).toBe(calendarSchedulingActionIds.showOvertime);
        expect(conflictHeader?.action?.tone).toBeUndefined();
        expect(conflictHeader?.action?.tooltip).toBeUndefined();
      } else {
        expect(conflictHeader?.action).toBeUndefined();
      }
      expect(conflictHeader?.conflicts).toHaveLength(overrides.length);
      const assignmentFor = (resourceId: string) =>
        viewModel.cells
          .find((cell) => cell.resourceId === resourceId && cell.date === '2025-01-13')
          ?.groups[0]?.events.find((item) => item.event.id === 'assignment-conflict');
      expect(assignmentFor('user-1')).toBeDefined();
      const assignmentTone = overrides.some((isOverridden) => !isOverridden)
        ? 'error'
        : overrides.length
          ? 'warning'
          : undefined;
      expect(assignmentFor('user-1')?.display?.action?.tone).toBe(assignmentTone);
      expect(assignmentFor('user-2')?.display?.action?.tone).toBe('error');
      expect(headers.find((header) => header.id === 'shift-normal')?.action).toBeUndefined();
      expect(headers.find((header) => header.id === 'shift-normal')?.info?.icons).toContainEqual({
        icon: mdiCalendarSync,
        ariaLabel: 'Part of a shift series',
        title: 'Part of a shift series',
      });
    },
  );

  it('shows a holiday conflict on the assignment and its linked shift header for the affected user', () => {
    const shiftEvents: CalendarSchedulingEvent[] = [
      {
        id: 'shift-conflict',
        type: 'scheduling.shift',
        sourceModule: 'calendar-scheduling',
        title: 'Conflict shift',
        start: '2025-07-01T09:00:00',
        end: '2025-07-01T17:00:00',
        resourceIds: ['user-1'],
        metadata: { eventId: 101, shiftEntryId: '41', userIds: ['user-1'] },
      },
      {
        id: 'shift-normal',
        type: 'scheduling.shift',
        sourceModule: 'calendar-scheduling',
        title: 'Normal shift',
        start: '2025-07-02T09:00:00',
        end: '2025-07-02T17:00:00',
        resourceIds: ['user-1'],
        metadata: { eventId: 102, userIds: ['user-1'], shiftSeriesId: 100 },
      },
    ];
    const assignmentEvents: CalendarSchedulingEvent[] = [
      {
        id: 'assignment-conflict',
        type: 'scheduling.assignment',
        sourceModule: 'calendar-scheduling',
        title: 'Conflict assignment',
        start: '2025-07-01T10:00:00',
        end: '2025-07-01T12:00:00',
        metadata: {
          eventId: 201,
          assignedShiftIds: ['41'],
          assignedUserIds: ['user-1'],
        },
      },
    ];

    const viewModel = buildCalendarSchedulingViewModel(
      {
        contributions: {
          'calendar.events': {
            moduleId: 'calendar',
            contributionId: 'calendar.events',
            events: [],
            data: {
              conflicts: [
                {
                  id: '201:stat-holiday:CanadaDay:2025-07-01:America/Vancouver:user-1',
                  title: 'Assignment ↔ Holiday',
                  resourceId: 'user-1',
                  entry: {
                    eventId: '201',
                    sourceModule: 'scheduling',
                    title: 'Conflict assignment',
                    start: '2025-07-01T17:00:00Z',
                    end: '2025-07-01T19:00:00Z',
                    sourceEntityId: null,
                    timeZoneId: null,
                  },
                  overlaps: {
                    eventId: 'stat-holiday:CanadaDay:2025-07-01:America/Vancouver',
                    sourceModule: 'calendar',
                    title: 'Canada Day',
                    start: '2025-07-01T07:00:00Z',
                    end: '2025-07-02T07:00:00Z',
                    sourceEntityId: null,
                    timeZoneId: 'America/Vancouver',
                  },
                  overlapStart: '2025-07-01T17:00:00Z',
                  overlapEnd: '2025-07-01T19:00:00Z',
                  isOverridden: false,
                  reportOnEntry: true,
                  reportOnOverlaps: true,
                },
              ],
            },
          },
          'scheduling.events': {
            moduleId: 'scheduling',
            contributionId: 'scheduling.events',
            events: [...shiftEvents, ...assignmentEvents],
            resources: [
              {
                id: 'user-1',
                type: 'user',
                sourceModule: 'scheduling',
                label: 'Alex Alpha',
                title: 'Alex Alpha',
              },
            ] as CalendarSchedulingUserResource[],
          },
        },
      },
      { startDate: '2025-07-01', endDate: '2025-07-08', filters: {} },
      'week',
    );

    const headers = viewModel.cells.flatMap((cell) => cell.headers ?? []);

    const conflictHeader = headers.find((header) => header.id === 'shift-conflict');
    expect(conflictHeader?.action?.ariaLabel).toBe('View unresolved conflicts');
    expect(conflictHeader?.conflicts?.[0]?.currentEventId).toBe(201);
    expect(conflictHeader?.conflicts?.[0]?.conflict.overlaps.title).toBe('Canada Day');

    const assignmentItem = viewModel.cells
      .find((cell) => cell.resourceId === 'user-1' && cell.date === '2025-07-01')
      ?.groups[0]?.events.find((item) => item.event.id === 'assignment-conflict');
    expect(assignmentItem?.display?.action?.ariaLabel).toBe('View unresolved conflicts');
    expect(assignmentItem?.conflicts?.[0]?.conflict.overlaps.sourceModule).toBe('calendar');
    expect(headers.find((header) => header.id === 'shift-normal')?.action).toBeUndefined();
    expect(headers.find((header) => header.id === 'shift-normal')?.info?.icons).toContainEqual({
      icon: mdiCalendarSync,
      ariaLabel: 'Part of a shift series',
      title: 'Part of a shift series',
    });
  });
});

function createAssignmentResource(
  id: string,
  title: string,
  categoryName?: string,
  subCategoryName?: string,
): CalendarSchedulingAssignmentResource {
  return {
    id,
    type: 'assignment',
    sourceModule: 'scheduling',
    label: title,
    title,
    assignmentDefinitionId: Number(id.replace(/\D/g, '')) || id.length,
    categoryName,
    subCategoryName,
  };
}

describe('calendar period options', () => {
  it('excludes month by default and allows views to opt in', () => {
    expect(buildCalendarPeriodSelectOptions(DEFAULT_CALENDAR_PERIODS)).toEqual([
      { code: 'week', description: 'Week' },
      { code: 'day', description: 'Day' },
      { code: 'work-week', description: 'Work week' },
    ]);

    expect(buildCalendarPeriodSelectOptions([...DEFAULT_CALENDAR_PERIODS, 'month'])).toContainEqual({
      code: 'month',
      description: 'Month',
    });
  });
});

describe('calendar event mappers', () => {
  it('maps all-day API events and defaults empty event types', () => {
    expect(
      mapApiCalendarEventToCalendarEventBase({
        id: '10',
        title: 'Holiday',
        startAtUtc: '2025-07-01T00:00:00Z',
        endAtUtc: '2025-07-02T00:00:00Z',
        allDay: true,
        isReadOnly: true,
        isException: false,
        holidayType: 'CanadaDay',
        eventTypeCode: '',
        statusTypeCode: CalendarEventStatusTypeCode.Active,
        sourceModule: 'calendar',
      } as unknown as CalendarEventResponse),
    ).toMatchObject({
      id: '10',
      type: CalendarEventType.calendarevent,
      start: '2025-07-01',
      end: '2025-07-02',
      eventTypeCode: CalendarEventTypeCode.General,
      statusTypeCode: CalendarEventStatusTypeCode.Active,
      isReadOnly: true,
      holidayType: 'CanadaDay',
    });
  });

  it('preserves timestamp values for non all-day events', () => {
    expect(
      mapApiCalendarEventToCalendarEventBase({
        id: '11',
        title: 'Meeting',
        startAtUtc: '2025-07-01T09:00:00Z',
        endAtUtc: '2025-07-01T10:00:00Z',
        allDay: false,
        isReadOnly: false,
        isException: true,
        type: CalendarEventType.calendarevent,
        eventTypeCode: CalendarEventTypeCode.Deadline,
        statusTypeCode: CalendarEventStatusTypeCode.Draft,
        sourceModule: 'calendar',
      }),
    ).toMatchObject({
      id: '11',
      type: CalendarEventType.calendarevent,
      start: '2025-07-01T09:00:00Z',
      end: '2025-07-01T10:00:00Z',
      isException: true,
      eventTypeCode: CalendarEventTypeCode.Deadline,
    });
  });
});
