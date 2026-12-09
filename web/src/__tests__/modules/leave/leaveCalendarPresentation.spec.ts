import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, flushPromises } from '@vue/test-utils';
import { server } from '../../mocks/server';
import { createTestApp } from '../../helpers/createTestApp';
import {
  calendarSchedulingEventsContribution,
  mapLeaveCalendarOccurrence,
  mapUserToCalendarSchedulingResource,
  type CalendarSchedulingUserResource,
} from '@/modules/scheduling/contributions/calendarSchedulingEventsContribution';
import { buildCalendarSchedulingViewModel } from '@/modules/scheduling/calendarSchedulingMappers';
import { buildCalendarDefaultViewModel } from '@/modules/calendar/views/calendarViewModels';
import { CALENDAR_ALL_DAY_LABEL } from '@/utils/date';
import { formatCalendarConflictEventRange } from '@/modules/calendar/calendarConflictFormatting';
import UserLeaveModal from '@/modules/myteam/components/UserLeaveModal.vue';
import LeaveForm from '@/modules/leave/components/LeaveForm.vue';
import { calendarSchedulingActionIds } from '@/modules/scheduling/calendarSchedulingActionIds';
import type { CalendarConflict, CalendarDataResponse } from '@/modules/calendar/calendarTypes';
import { Permissions } from '@/api-access/generated/models';
import type { LeaveCalendarEvent } from '@/modules/leave/api/leaveApi';
import { useUsersStore } from '@/stores/Users';

beforeEach(() => setActivePinia(createPinia()));

describe('location-independent scheduling headers', () => {
  const query = { startDate: '2025-03-03', endDate: '2025-03-10', locationId: 1, filters: {} };
  const home = {
    id: 'home',
    homeLocationId: 1,
    firstName: 'Home',
    lastName: 'User',
    idirName: 'home',
    isEnabled: true,
    email: '',
    employeeNumber: '',
    gender: 'Male' as const,
  };
  const borrowed = { ...home, id: 'borrowed', homeLocationId: 2, firstName: 'Borrowed' };
  const leave: LeaveCalendarEvent = {
    id: 'scheduling.leave-entry.42',
    leaveEntryId: 42,
    leaveSeriesId: 17,
    userIds: [home.id, borrowed.id],
    title: 'Vacation',
    type: 'scheduling.leave',
    sourceModule: 'leave',
    eventTypeCode: 'leave',
    statusTypeCode: 'Active',
    start: '2025-03-09T19:00:00Z',
    end: '2025-03-09T20:00:00Z',
    locationId: 3,
  };

  it.each(['interactive', 'print'] as const)(
    'deduplicates group leave and filters lifecycle in %s',
    (presentationMode) => {
      useUsersStore().allUsers = [home, borrowed];
      const active = mapLeaveCalendarOccurrence(leave);
      const events = [
        active,
        { ...active, id: 'draft', statusTypeCode: 'Draft', metadata: { userIds: leave.userIds } },
        { ...active, id: 'cancelled', statusTypeCode: 'Cancelled', metadata: { userIds: leave.userIds } },
        { ...active, id: 'cancelled-at', cancelledAt: leave.start, metadata: { userIds: leave.userIds } },
      ];
      const borrowedResource: CalendarSchedulingUserResource = {
        ...mapUserToCalendarSchedulingResource(borrowed, []),
        sourceModule: 'loanout',
        loanOutMetaData: [
          { startAtUtc: '2025-03-09T17:00:00Z', endAtUtc: leave.start },
          { startAtUtc: leave.end, endAtUtc: '2025-03-09T22:00:00Z' },
        ],
      };
      const response: CalendarDataResponse = {
        contributions: {
          'scheduling.events': {
            moduleId: 'scheduling',
            contributionId: 'scheduling.events',
            events: [],
            resources: [mapUserToCalendarSchedulingResource(home, [])],
            data: {
              leaveEvents: events.map((event) => ({ ...event, metadata: { ...event.metadata, userIds: [home.id] } })),
            },
          },
          'scheduling.loanout': {
            moduleId: 'loanout',
            contributionId: 'scheduling.loanout',
            events: [],
            resources: [borrowedResource],
            data: { leaveEvents: events },
          },
        },
      };
      const model = buildCalendarSchedulingViewModel(response, query, 'week', true, {
        featureFlags: { Leave: { enabled: true }, LoanOut: { enabled: true } },
        permissions: [Permissions.LeaveView, Permissions.LoanOutView],
        presentationMode,
      });
      for (const employee of [home, borrowed]) {
        const headers = model.cells.find(
          (cell) => cell.resourceId === employee.id && cell.date === '2025-03-09',
        )?.headers;
        expect(headers?.map((header) => header.id)).toEqual(
          presentationMode === 'print' ? [active.id] : [active.id, 'draft'],
        );
        expect(headers?.[0]?.payload).toMatchObject({ id: active.id, start: leave.start, end: leave.end });
      }
    },
  );

  it('keeps all-day dates and timed boundaries across DST', () => {
    useUsersStore().allUsers = [home];
    const allDay = {
      ...leave,
      allDay: true,
      leaveDate: '2025-03-07',
      timeZoneId: 'Asia/Tokyo',
      start: '2025-03-06T15:00:00Z',
      end: '2025-03-09T15:00:00Z',
    };
    const overnight = {
      ...leave,
      id: 'scheduling.leave-entry.43',
      leaveEntryId: 43,
      timeZoneId: 'America/Toronto',
      start: '2025-03-09T07:00:00Z',
      end: '2025-03-10T07:00:00Z',
    };
    const response: CalendarDataResponse = {
      contributions: {
        'scheduling.events': {
          moduleId: 'scheduling',
          contributionId: 'scheduling.events',
          events: [],
          resources: [mapUserToCalendarSchedulingResource(home, [])],
          data: { leaveEvents: [allDay, overnight].map(mapLeaveCalendarOccurrence) },
        },
      },
    };
    const model = buildCalendarSchedulingViewModel(response, query, 'week');
    const datesFor = (id: string) =>
      model.cells.filter((cell) => cell.headers?.some((header) => header.id === id)).map((cell) => cell.date);
    expect(datesFor(allDay.id)).toEqual(['2025-03-07', '2025-03-08', '2025-03-09']);
    expect(datesFor(overnight.id)).toEqual(['2025-03-08', '2025-03-09']);
    const nextDay = { ...query, startDate: '2025-03-10', endDate: '2025-03-11' };
    expect(buildCalendarSchedulingViewModel(response, nextDay, 'day').cells[0]?.headers).toEqual([]);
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
