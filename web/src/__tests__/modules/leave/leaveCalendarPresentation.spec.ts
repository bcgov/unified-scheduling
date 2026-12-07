import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, flushPromises } from '@vue/test-utils';
import { server } from '../../mocks/server';
import { createTestApp } from '../../helpers/createTestApp';
import { calendarSchedulingEventsContribution } from '@/modules/scheduling/contributions/calendarSchedulingEventsContribution';
import {
  mapLeaveCalendarOccurrence,
  mapUserToCalendarSchedulingResource,
} from '@/modules/scheduling/contributions/calendarSchedulingEventsContribution';
import { buildCalendarSchedulingViewModel } from '@/modules/scheduling/calendarSchedulingMappers';
import { buildCalendarDefaultViewModel } from '@/modules/calendar/views/calendarViewModels';
import { CALENDAR_ALL_DAY_LABEL } from '@/utils/date';
import { formatCalendarConflictEventRange } from '@/modules/calendar/calendarConflictFormatting';
import UserLeaveModal from '@/modules/myteam/components/UserLeaveModal.vue';
import LeaveForm from '@/modules/leave/components/LeaveForm.vue';
import { calendarSchedulingActionIds } from '@/modules/scheduling/calendarSchedulingActionIds';
import type {
  CalendarConflict,
  CalendarDataResponse,
  CalendarQueryContext,
  CalendarRuntimeContext,
} from '@/modules/calendar/calendarTypes';
import { Permissions, type LoanOutMetaData, type UserResponse } from '@/api-access/generated/models';
import type { LeaveCalendarEvent } from '@/modules/leave/api/leaveApi';
import type { CalendarSchedulingEvent } from '@/modules/scheduling/calendarSchedulingData';
import { useUsersStore } from '@/stores/Users';

beforeEach(() => setActivePinia(createPinia()));

describe('location-independent scheduling headers', () => {
  const query = {
    startDate: '2025-03-03',
    endDate: '2025-03-10',
    locationId: 1,
    filters: { timeZoneId: 'America/Vancouver' },
  };
  const access: CalendarRuntimeContext = {
    featureFlags: { Leave: { enabled: true }, LoanOut: { enabled: true } },
    permissions: [Permissions.LeaveView, Permissions.LoanOutView],
  };
  function user(id: string, homeLocationId = 1): UserResponse {
    return {
      id,
      homeLocationId,
      idirName: id,
      firstName: id,
      lastName: 'Employee',
      email: '',
      employeeNumber: '',
      isEnabled: true,
      gender: 'Male',
    };
  }
  function occurrence(id: number, userIds: string[], extra: Partial<LeaveCalendarEvent> = {}): LeaveCalendarEvent {
    return {
      id: `scheduling.leave-entry.${id}`,
      leaveEntryId: id,
      userIds,
      title: 'Vacation',
      type: 'scheduling.leave',
      sourceModule: 'leave',
      eventTypeCode: 'leave',
      statusTypeCode: 'Active',
      start: '2025-03-09T18:00:00Z',
      end: '2025-03-09T21:00:00Z',
      locationId: 3,
      ...extra,
    };
  }
  function contribution(
    id: 'scheduling.events' | 'scheduling.loanout',
    users: UserResponse[],
    occurrences: LeaveCalendarEvent[],
    {
      events = [],
      windows = [],
    }: {
      events?: CalendarSchedulingEvent[];
      windows?: LoanOutMetaData[];
    } = {},
  ) {
    return {
      moduleId: id === 'scheduling.events' ? 'scheduling' : 'loanout',
      contributionId: id,
      events,
      resources: users.map((employee) => ({
        ...mapUserToCalendarSchedulingResource(employee, []),
        loanOutMetaData: windows,
      })),
      data: { leaveEvents: occurrences.map(mapLeaveCalendarOccurrence) },
    };
  }
  function render(
    response: CalendarDataResponse,
    runtime = access,
    filters: CalendarQueryContext['filters'] = query.filters,
  ) {
    return buildCalendarSchedulingViewModel(response, { ...query, filters }, 'week', true, runtime);
  }
  function leaveHeaders(model: ReturnType<typeof render>, employeeId: string, date = '2025-03-09') {
    return (
      model.cells
        .find((cell) => cell.resourceId === employeeId && cell.date === date)
        ?.headers?.filter((header) => header.actionId === calendarSchedulingActionIds.viewLeaveDetails) ?? []
    );
  }
  const windows = [
    { loanOutLocationId: 1, startAtUtc: '2025-03-09T17:00:00Z', endAtUtc: '2025-03-09T19:00:00Z' },
    { loanOutLocationId: 1, startAtUtc: '2025-03-09T20:00:00Z', endAtUtc: '2025-03-09T22:00:00Z' },
  ];

  it('shows each group member one original occurrence and includes leave between loan windows', () => {
    const [home, borrowed, shared, unrelated] = [
      user('home'),
      user('borrowed', 2),
      user('shared', 2),
      user('other', 3),
    ];
    useUsersStore().allUsers = [home!, borrowed!, shared!, unrelated!];
    const group = occurrence(42, ['home', 'shared', 'other']);
    const borrowedGroup = { ...group, userIds: ['borrowed', 'shared'] };
    const gap = occurrence(43, ['borrowed'], { start: windows[0]!.endAtUtc, end: windows[1]!.startAtUtc });
    const model = render({
      contributions: {
        'scheduling.events': contribution('scheduling.events', [home!, shared!], [group]),
        'scheduling.loanout': contribution('scheduling.loanout', [borrowed!, shared!], [borrowedGroup, gap], {
          windows,
        }),
      },
    });

    expect(model.primaryColumn.resources.map((resource) => resource.id)).toEqual(['home', 'shared', 'borrowed']);
    for (const id of ['home', 'borrowed', 'shared']) {
      const headers = leaveHeaders(model, id).filter((header) => header.id === group.id);
      expect(headers).toHaveLength(1);
      expect(headers[0]?.payload).toMatchObject({
        id: group.id,
        start: group.start,
        end: group.end,
        metadata: { userIds: expect.arrayContaining([id]) },
      });
    }
    const borrowedHeaders = leaveHeaders(model, 'borrowed');
    expect(borrowedHeaders.map((header) => header.id)).toEqual([group.id, gap.id]);
    const borrowedHeader = borrowedHeaders[0];
    expect(borrowedHeader?.text).toContain('11:00 AM - 2:00 PM');
    expect(borrowedHeader?.payload).toEqual(mapLeaveCalendarOccurrence(borrowedGroup));
    expect(group.userIds).toEqual(['home', 'shared', 'other']);
  });

  it('uses all-day dates and selected-zone overnight boundaries across DST', () => {
    const employee = user('home');
    useUsersStore().allUsers = [employee];
    const allDay = occurrence(42, ['home'], {
      allDay: true,
      leaveDate: '2025-03-07',
      timeZoneId: 'Asia/Tokyo',
      start: '2025-03-06T15:00:00Z',
      end: '2025-03-09T15:00:00Z',
    });
    const overnight = occurrence(43, ['home'], {
      leaveSeriesId: 17,
      timeZoneId: 'America/Toronto',
      start: '2025-03-09T07:00:00Z',
      end: '2025-03-10T07:00:00Z',
    });
    const sameSeries = occurrence(44, ['home'], {
      leaveSeriesId: 17,
      start: '2025-03-06T20:00:00Z',
      end: '2025-03-06T21:00:00Z',
    });
    const model = render({
      contributions: {
        'scheduling.events': contribution('scheduling.events', [employee], [allDay, overnight, sameSeries]),
      },
    });
    expect(leaveHeaders(model, employee.id, '2025-03-06').map((header) => header.id)).toEqual([sameSeries.id]);
    expect(leaveHeaders(model, employee.id, '2025-03-07').map((header) => header.id)).toEqual([allDay.id]);
    expect(leaveHeaders(model, employee.id, '2025-03-08').map((header) => header.id)).toEqual([
      allDay.id,
      overnight.id,
    ]);
    expect(leaveHeaders(model, employee.id, '2025-03-09').map((header) => header.id)).toEqual([
      allDay.id,
      overnight.id,
    ]);
    const nextDay = buildCalendarSchedulingViewModel(
      { contributions: { 'scheduling.events': contribution('scheduling.events', [employee], [allDay, overnight]) } },
      { ...query, startDate: '2025-03-10', endDate: '2025-03-11' },
      'day',
      true,
      access,
    );
    expect(leaveHeaders(nextDay, employee.id, '2025-03-10')).toEqual([]);
  });

  it('preserves filtered shift recovery and keeps leave off unassigned or unrelated rows', () => {
    const home = user('home');
    useUsersStore().allUsers = [home, user('recovered', 2), user('filtered', 2), user('unrelated', 2)];
    const legacy = mapLeaveCalendarOccurrence(occurrence(42, ['unrelated']));
    const shift: CalendarSchedulingEvent = {
      id: 'shared-shift',
      type: 'scheduling.shift',
      sourceModule: 'scheduling',
      title: 'Shared shift',
      start: legacy.start,
      end: legacy.end,
      resourceIds: ['recovered', 'filtered'],
      metadata: { userIds: ['recovered', 'filtered'] },
    };
    const unassigned = { ...shift, id: 'unassigned-shift', resourceIds: [], metadata: {} };
    const model = render(
      {
        contributions: {
          'scheduling.events': contribution(
            'scheduling.events',
            [home],
            [occurrence(43, ['home', 'scheduling.unassigned'])],
            { events: [legacy, shift, unassigned] },
          ),
        },
      },
      access,
      { ...query.filters, userIds: ['home', 'recovered', 'unrelated'] },
    );
    expect(model.primaryColumn.resources.map((resource) => resource.id)).toEqual([
      'home',
      'recovered',
      'scheduling.unassigned',
    ]);
    expect(leaveHeaders(model, 'home')).toHaveLength(1);
    expect(leaveHeaders(model, 'scheduling.unassigned')).toEqual([]);
    expect(
      model.cells.find((cell) => cell.resourceId === 'scheduling.unassigned' && cell.date === '2025-03-09'),
    ).toMatchObject({ disabled: false, headers: [expect.objectContaining({ id: unassigned.id })] });
  });

  it('shows active and draft leave interactively and only active leave in print for both employee groups', () => {
    const home = user('home');
    const borrowed = user('borrowed', 2);
    useUsersStore().allUsers = [home, borrowed];
    const participants = [home.id, borrowed.id];
    const active = occurrence(42, participants);
    const draft = occurrence(43, participants, { statusTypeCode: 'Draft' });
    const cancelled = occurrence(44, participants, { statusTypeCode: 'Cancelled' });
    const cancelledAt = occurrence(45, participants, { cancelledAt: active.start });
    const events = [active, draft, cancelled, cancelledAt];
    const response = {
      contributions: {
        'scheduling.events': contribution(
          'scheduling.events',
          [home],
          events.map((event) => ({ ...event, userIds: [home.id] })),
        ),
        'scheduling.loanout': contribution(
          'scheduling.loanout',
          [borrowed],
          events.map((event) => ({ ...event, userIds: [borrowed.id] })),
          { windows },
        ),
      },
    };
    const interactive = render(response);
    const print = render(response, { ...access, presentationMode: 'print' });
    for (const id of participants) {
      expect(leaveHeaders(interactive, id).map((header) => header.id)).toEqual([active.id, draft.id]);
      expect(leaveHeaders(print, id).map((header) => header.id)).toEqual([active.id]);
    }

    const leaveOnly = render(response, { ...access, permissions: [Permissions.LeaveView] });
    expect(leaveHeaders(leaveOnly, home.id)).toHaveLength(2);
    expect(leaveHeaders(leaveOnly, borrowed.id)).toEqual([]);
    const loanOutDisabled = render(response, {
      ...access,
      featureFlags: { ...access.featureFlags, LoanOut: { enabled: false } },
    });
    expect(leaveHeaders(loanOutDisabled, borrowed.id)).toEqual([]);
    for (const noLeave of [
      { ...access, permissions: [Permissions.LoanOutView] },
      { ...access, featureFlags: { ...access.featureFlags, Leave: { enabled: false } } },
    ]) {
      expect(leaveHeaders(render(response, noLeave), home.id)).toEqual([]);
    }
  });
});

describe('all-day leave calendar presentation', () => {
  const context = { startDate: '2026-06-01', endDate: '2026-06-08', locationId: 1, filters: {} };
  const userId = '11111111-1111-1111-1111-111111111111';

  it('shows leave conflicts on a standalone shift even when leave details are unavailable', () => {
    const conflict: CalendarConflict = {
      id: 'leave-shift',
      title: 'Leave ↔ Shift',
      resourceId: userId,
      isOverridden: false,
      reportOnEntry: false,
      reportOnOverlaps: true,
      overrideNote: null,
      overlapStart: '2026-06-01T16:00:00Z',
      overlapEnd: '2026-06-01T17:00:00Z',
      createdById: null,
      createdOn: null,
      updatedById: null,
      updatedOn: null,
      entry: {
        eventId: '123',
        sourceModule: 'leave',
        title: 'Leave',
        start: '2026-06-01T07:00:00Z',
        end: '2026-06-02T07:00:00Z',
        allDay: true,
        timeZoneId: 'America/Vancouver',
        sourceEntityId: 42,
      },
      overlaps: {
        eventId: '20',
        sourceModule: 'scheduling',
        title: 'Shift',
        start: '2026-06-01T16:00:00Z',
        end: '2026-06-01T17:00:00Z',
        timeZoneId: 'America/Vancouver',
        sourceEntityId: 1,
      },
    };
    const model = buildCalendarSchedulingViewModel(
      {
        contributions: {
          'calendar.events': {
            moduleId: 'calendar',
            contributionId: 'calendar.events',
            events: [],
            data: { conflicts: [conflict] },
          },
          'scheduling.events': {
            moduleId: 'scheduling',
            contributionId: 'scheduling.events',
            events: [
              {
                id: 'shift-1',
                type: 'scheduling.shift',
                sourceModule: 'scheduling',
                title: 'Shift',
                start: conflict.overlaps.start,
                end: conflict.overlaps.end,
                timeZoneId: 'America/Vancouver',
                resourceIds: [userId],
                metadata: { shiftEntryId: '1', eventId: 20 },
              } as never,
            ],
            resources: [
              { id: userId, type: 'user', sourceModule: 'scheduling', label: 'Employee', title: 'Employee' } as never,
            ],
          },
        },
      },
      context,
      'week',
    );
    const header = model.cells.find((cell) => cell.date === '2026-06-01')?.headers?.[0];
    expect(header?.conflicts).toEqual([{ conflict, currentEventId: 20 }]);
    expect(header?.action?.actionId).toBe(calendarSchedulingActionIds.showConflict);
  });

  it.each([
    ['Asia/Tokyo', '2026-05-31T15:00:00Z', '2026-06-01'],
    ['America/Vancouver', '2026-06-01T07:00:00Z', '2026-06-01'],
    ['Asia/Tokyo', '2026-05-31T15:00:00Z', undefined],
  ] as const)('keeps leave on its local date in %s', async (timeZoneId, start, leaveDate) => {
    await createTestApp({ loadConfig: false });
    const employee = {
      id: userId,
      idirName: userId,
      firstName: 'Employee',
      lastName: 'One',
      homeLocationId: 1,
    };
    const event: LeaveCalendarEvent = {
      id: 'scheduling.leave-entry.42',
      type: 'scheduling.leave',
      sourceModule: 'leave',
      eventTypeCode: 'leave',
      statusTypeCode: 'Active',
      eventId: 123,
      title: 'Leave',
      leaveTypeName: 'Vacation',
      leaveTypeId: 1,
      leaveEntryId: 42,
      start,
      end: timeZoneId === 'Asia/Tokyo' ? '2026-06-01T15:00:00Z' : '2026-06-02T07:00:00Z',
      timeZoneId,
      leaveDate,
      allDay: true,
      userIds: [userId],
    };
    server.use(
      http.get('*/api/users', () => HttpResponse.json([employee])),
      http.get('*/api/lookup/PositionTypes', () => HttpResponse.json([{ code: 'Chief Sheriff', displayOrder: 1 }])),
      http.post('*/api/scheduling/calendar/events', () => HttpResponse.json({ events: [event] })),
      http.post('*/api/leave/calendar/events', () => HttpResponse.json([event])),
    );
    const runtimeContext = { featureFlags: { Leave: { enabled: true } }, permissions: [Permissions.LeaveView] };
    const matrixContext = { ...context, activeViewId: 'calendar.matrix-schedule' };
    const matrixData = await calendarSchedulingEventsContribution.load(matrixContext, { runtimeContext });
    const model = buildCalendarSchedulingViewModel(
      { contributions: { 'scheduling.events': matrixData } },
      matrixContext,
      'week',
      true,
      runtimeContext,
    );
    const cells = model.cells.filter((cell) => cell.headers?.some((header) => header.id === event.id));
    expect(cells.map((cell) => cell.date)).toEqual(['2026-06-01']);
    expect(cells[0]?.headers?.[0]).toMatchObject({
      text: 'Vacation',
      subtitle: CALENDAR_ALL_DAY_LABEL,
      actionId: calendarSchedulingActionIds.viewLeaveDetails,
      payload: { id: event.id, start: event.start, end: event.end },
    });
    const defaultContext = { ...context, activeViewId: 'calendar-default' };
    const defaultData = await calendarSchedulingEventsContribution.load(defaultContext, { runtimeContext });
    const fullCalendar = buildCalendarDefaultViewModel(
      { contributions: { 'scheduling.events': defaultData } },
      defaultContext,
      runtimeContext,
      'week',
    );
    expect(fullCalendar.events[0]).toMatchObject({ start: '2026-06-01', end: '2026-06-02', allDay: true });
  });

  it('loads the canonical date and mode for a My Team edit', async () => {
    const app = await createTestApp({ loadConfig: false });
    server.use(
      http.get('*/api/scheduling/leave/entries/42', () =>
        HttpResponse.json({
          id: 42,
          leaveTypeId: 1,
          allDay: true,
          leaveDate: '2026-06-01',
          timeZoneId: 'Asia/Tokyo',
          startAtUtc: '2026-05-31T15:00:00Z',
          endAtUtc: '2026-06-01T15:00:00Z',
          userIds: [userId],
          locationId: 5,
        }),
      ),
    );
    const wrapper = mount(UserLeaveModal, {
      props: { user: { id: userId } as never, entry: { id: 42 }, scope: 'event' },
      global: {
        plugins: app.mountPlugins,
        stubs: { UaModal: { template: '<div><slot /></div>' }, LeaveFormComponent: true },
      },
    });
    await flushPromises();
    expect(wrapper.findComponent(LeaveForm).props('modelValue')).toMatchObject({
      date: '2026-06-01',
      allDay: true,
      startTime: '09:00',
      endTime: '17:00',
    });
    wrapper.unmount();
  });

  it('shows the operational date and All day for a cross-timezone conflict', () => {
    const label = formatCalendarConflictEventRange(
      {
        eventId: '123',
        sourceModule: 'leave',
        title: 'Leave',
        start: '2026-05-31T15:00:00Z',
        end: '2026-06-01T15:00:00Z',
        timeZoneId: 'Asia/Tokyo',
        allDay: true,
        sourceEntityId: 42,
      },
      'America/Vancouver',
    );
    expect(label).toContain(CALENDAR_ALL_DAY_LABEL);
    expect(label).not.toContain('12:00');
    expect(label).toContain('June 1, 2026');
  });
});
