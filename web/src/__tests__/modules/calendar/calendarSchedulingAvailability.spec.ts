import { toOffsetDateTimeString } from '@/utils/date';
import { defaultSchedulingTimeZoneId } from '@/modules/scheduling/schedulingTimeZone';
import { describe, expect, it } from 'vitest';
import {
  isAvailableForSchedule,
  buildCalendarSchedulingViewModel,
} from '@/modules/scheduling/calendarSchedulingMappers';
import { createPinia, setActivePinia } from 'pinia';
import { useUsersStore } from '@/stores/Users';
import { Permissions, type UserResponse } from '@/api-access/generated/models';
import type { CalendarSchedulingEvent } from '@/modules/scheduling/calendarSchedulingData';
import {
  mapLeaveCalendarOccurrence,
  mapUserToCalendarSchedulingResource,
} from '@/modules/scheduling/contributions/calendarSchedulingEventsContribution';
import type { CalendarDataResponse, CalendarRuntimeContext } from '@/modules/calendar/calendarTypes';
import type { LeaveCalendarEvent } from '@/modules/leave/api/leaveApi';

const employeeId = 'employee';
const selectedLocationId = 12;
const destinationLocationId = 15;
const calendarDay = '2026-11-12';
const loanWindow = {
  startAtUtc: '2026-11-12T19:00:00Z',
  endAtUtc: toOffsetDateTimeString('2026-11-14', undefined, defaultSchedulingTimeZoneId),
};

function createLoanOutEvent(overrides: Partial<CalendarSchedulingEvent> = {}): CalendarSchedulingEvent {
  return {
    id: 'outgoing-loan',
    type: 'scheduling.LoanOut',
    sourceModule: 'loanout',
    title: 'Loan out',
    locationId: selectedLocationId,
    start: loanWindow.startAtUtc,
    end: loanWindow.endAtUtc,
    metadata: { userIds: [employeeId], loanOutLocationId: destinationLocationId },
    ...overrides,
  };
}

describe('leave on applicable scheduling days', () => {
  const employee: UserResponse = {
    id: employeeId,
    idirName: employeeId,
    firstName: 'First',
    lastName: 'User',
    email: '',
    employeeNumber: '',
    isEnabled: true,
    gender: 'Male',
    homeLocationId: selectedLocationId,
  };
  const range = { startDate: '2026-11-09', endDate: '2026-11-16', filters: {} };
  const leave: LeaveCalendarEvent = {
    id: 'scheduling.leave-entry.42',
    leaveEntryId: 42,
    leaveSeriesId: 77,
    eventId: 51,
    type: 'scheduling.leave',
    sourceModule: 'leave',
    eventTypeCode: 'leave',
    statusTypeCode: 'Draft',
    title: 'Vacation',
    userIds: [employeeId],
    locationId: 99,
    timeZoneId: defaultSchedulingTimeZoneId,
    start: '2026-11-11T18:00:00Z',
    end: '2026-11-14T23:00:00Z',
  };
  const runtime: CalendarRuntimeContext = {
    featureFlags: { Leave: { enabled: true }, LoanOut: { enabled: true } },
    permissions: [Permissions.LeaveView, Permissions.LoanOutView],
  };

  function homeResponse(events: CalendarSchedulingEvent[] = []): CalendarDataResponse {
    return {
      contributions: {
        'scheduling.events': {
          moduleId: 'scheduling',
          contributionId: 'scheduling.events',
          resources: [mapUserToCalendarSchedulingResource(employee, [])],
          events,
          data: { leaveEvents: [mapLeaveCalendarOccurrence(leave)] },
        },
      },
    };
  }

  function leaveCells(response: CalendarDataResponse, locationId: number, access = runtime) {
    const model = buildCalendarSchedulingViewModel(response, { ...range, locationId }, 'week', true, access);
    return model.cells.filter((cell) => cell.headers?.some((header) => header.id === leave.id));
  }

  it('shows unclipped leave at home and at the destination on eligible loan days', () => {
    setActivePinia(createPinia());
    useUsersStore().allUsers = [employee];
    const outgoing = createLoanOutEvent();
    const source = homeResponse([outgoing]);
    source.contributions['training.events'] = {
      moduleId: 'training',
      contributionId: 'training.events',
      events: [
        {
          id: 'training',
          type: 'training.user-training',
          sourceModule: 'training',
          title: 'Training',
          start: calendarDay,
          end: '2026-11-13',
          allDay: true,
          resourceIds: [employeeId],
        },
      ],
    };
    const destination: CalendarDataResponse = {
      contributions: {
        'scheduling.loanout': {
          moduleId: 'loanout',
          contributionId: 'scheduling.loanout',
          events: [],
          resources: [
            {
              ...mapUserToCalendarSchedulingResource(employee, []),
              sourceModule: 'loanout',
              loanOutMetaData: [{ ...loanWindow, loanOutLocationId: destinationLocationId }],
            },
          ],
          data: { leaveEvents: [mapLeaveCalendarOccurrence(leave)] },
        },
      },
    };

    expect(leaveCells(source, selectedLocationId).map((cell) => cell.date)).toEqual([
      '2026-11-11',
      '2026-11-12',
      '2026-11-13',
      '2026-11-14',
    ]);
    const borrowed = leaveCells(destination, destinationLocationId);
    expect(borrowed.map((cell) => cell.date)).toEqual(['2026-11-12', '2026-11-13']);
    const payload = borrowed[0]?.headers?.find((header) => header.id === leave.id)?.payload;
    expect(payload).toMatchObject({
      id: leave.id,
      start: leave.start,
      end: leave.end,
      locationId: 99,
      metadata: { leaveEntryId: '42', leaveSeriesId: '77', eventId: 51 },
    });
    expect(payload).not.toHaveProperty('isReadOnly');
    const model = buildCalendarSchedulingViewModel(
      source,
      { ...range, locationId: selectedLocationId },
      'week',
      true,
      runtime,
    );
    expect(model.cells.every((cell) => cell.disabled === false)).toBe(true);
    expect(model.cells.find((cell) => cell.date === calendarDay)?.headers?.map((header) => header.id)).toEqual([
      leave.id,
      outgoing.id,
      'training',
    ]);
  });

  it('uses the historical assignment through the exclusive transfer date', () => {
    setActivePinia(createPinia());
    useUsersStore().allUsers = [
      {
        ...employee,
        homeLocationId: destinationLocationId,
        userLocations: [{ locationId: selectedLocationId, effectiveUntil: '2026-11-13T08:00:00Z' }],
      },
    ];
    const access = { ...runtime, permissions: [Permissions.LeaveView] };
    expect(leaveCells(homeResponse(), selectedLocationId, access).map((cell) => cell.date)).toEqual([
      '2026-11-11',
      '2026-11-12',
    ]);
    expect(leaveCells(homeResponse(), destinationLocationId, access).map((cell) => cell.date)).toEqual([
      '2026-11-13',
      '2026-11-14',
    ]);
  });
});

describe('isAvailableForSchedule', () => {
  it.each([
    [['selected-user'], ['selected-user']],
    [undefined, ['selected-user', 'other-user']],
    [[], ['selected-user', 'other-user']],
    [
      ['', ' '],
      ['selected-user', 'other-user'],
    ],
  ])('respects the employee filter %j when recovering shared-shift participants', (userIds, expectedIds) => {
    setActivePinia(createPinia());
    useUsersStore().allUsers = ['selected-user', 'other-user'].map((id) => ({
      id,
      idirName: id,
      firstName: id,
      lastName: 'User',
      email: '',
      employeeNumber: '',
      isEnabled: true,
      gender: 'Male',
      homeLocationId: 15,
      userLocations: [{ locationId: 12, effectiveUntil: '2026-11-13T08:00:00Z' }],
    }));
    const model = buildCalendarSchedulingViewModel(
      {
        contributions: {
          'scheduling.events': {
            moduleId: 'scheduling',
            contributionId: 'scheduling.events',
            resources: [],
            events: [
              {
                id: 'shared-shift',
                type: 'scheduling.shift',
                sourceModule: 'scheduling',
                title: 'Shared shift',
                start: '2026-11-12T17:00:00Z',
                end: '2026-11-13T01:00:00Z',
                resourceIds: ['selected-user', 'other-user'],
                metadata: { userIds: ['selected-user', 'other-user'] },
              } as CalendarSchedulingEvent,
            ],
          },
        },
      },
      { startDate: '2026-11-12', endDate: '2026-11-13', locationId: 12, filters: { userIds } },
      'day',
    );
    expect(model.primaryColumn.resources.map((resource) => resource.id)).toEqual(expect.arrayContaining(expectedIds));
    expect(model.primaryColumn.resources).toHaveLength(expectedIds.length);
  });

  it.each([
    ['UTC-8', false],
    ['UTC-5', true],
  ])('uses the calendar timezone for the exclusive end date (%s)', (timeZone, expected) => {
    const historicalUser = {
      homeLocationId: 15,
      userLocations: [{ locationId: 12, effectiveFrom: null, effectiveUntil: '2026-11-13T07:00:00Z' }],
    };
    expect(isAvailableForSchedule(new Date('2026-11-12T20:00:00Z'), historicalUser, 12, timeZone)).toBe(expected);
  });
  it('disables both borrowed employees outside loan-out dates even when one has no history', () => {
    setActivePinia(createPinia());
    useUsersStore().allUsers = ['first', 'second'].map((id) => ({
      id,
      idirName: id,
      firstName: id,
      lastName: 'User',
      email: '',
      employeeNumber: '',
      isEnabled: true,
      gender: 'Male',
      homeLocationId: 12,
      userLocations: id === 'first' ? [{ locationId: 10, effectiveUntil: '2026-10-01T07:00:00Z' }] : [],
    }));
    const model = buildCalendarSchedulingViewModel(
      {
        contributions: {
          'scheduling.events': {
            moduleId: 'scheduling',
            contributionId: 'scheduling.events',
            events: [],
            resources: [],
          },
          'scheduling.loanout': {
            moduleId: 'loanout',
            contributionId: 'scheduling.loanout',
            events: [],
            resources: ['first', 'second'].map((id) => ({
              id,
              type: 'user',
              sourceModule: 'loanout',
              label: id,
              title: id,
              homeLocationId: 12,
              loanOutMetaData: [{ startAtUtc: '2026-10-28T07:00:00Z', endAtUtc: '2026-10-29T07:00:00Z' }],
            })),
          },
        },
      },
      { startDate: '2026-10-26', endDate: '2026-11-02', locationId: 15, filters: {} },
      'week',
    );
    for (const userId of ['first', 'second']) {
      const cells = model.cells.filter((cell) => cell.resourceId === userId);
      expect(cells).toHaveLength(7);
      expect(cells.filter((cell) => !cell.disabled).map((cell) => cell.date)).toEqual(['2026-10-28']);
    }
  });

  it('keeps the assigned row enabled and shows the outgoing loan header on its existing day', () => {
    setActivePinia(createPinia());
    const employee: UserResponse = {
      id: employeeId,
      idirName: employeeId,
      firstName: 'First',
      lastName: 'User',
      email: '',
      employeeNumber: '',
      isEnabled: true,
      gender: 'Male',
      homeLocationId: selectedLocationId,
    };
    useUsersStore().allUsers = [employee];
    const loan = createLoanOutEvent();
    const model = buildCalendarSchedulingViewModel(
      {
        contributions: {
          'scheduling.events': {
            moduleId: 'scheduling',
            contributionId: 'scheduling.events',
            events: [loan],
            resources: [mapUserToCalendarSchedulingResource(employee, [])],
          },
        },
      },
      { startDate: '2026-11-09', endDate: '2026-11-16', locationId: selectedLocationId, filters: {} },
      'week',
    );

    const cells = model.cells.filter((cell) => cell.resourceId === employeeId);
    expect(cells).toHaveLength(7);
    expect(cells.every((cell) => cell.disabled === false)).toBe(true);
    expect(
      cells.filter((cell) => cell.headers?.some((header) => header.id === loan.id)).map((cell) => cell.date),
    ).toEqual([calendarDay]);
  });

  const transferAt = toOffsetDateTimeString('2026-11-13', '00:00', defaultSchedulingTimeZoneId);
  const user = {
    homeLocationId: 15,
    userLocations: [{ locationId: 12, effectiveFrom: null, effectiveUntil: transferAt }],
  };

  it.each([
    ['2026-11-12T23:59', 12, true],
    ['2026-11-13T00:00', 12, false],
    ['2026-11-12T23:59', 15, false],
    ['2026-11-13T00:00', 15, true],
    ['2026-11-13T00:00', 99, false],
  ])('checks membership at %s for location %s', (date, locationId, expected) => {
    expect(
      isAvailableForSchedule(
        new Date(toOffsetDateTimeString(date.slice(0, 10), date.slice(11), defaultSchedulingTimeZoneId)),
        user,
        locationId,
      ),
    ).toBe(expected);
  });

  it('includes the start boundary and excludes the required end boundary', () => {
    const assignment = {
      userLocations: [
        {
          locationId: 12,
          effectiveFrom: transferAt,
          effectiveUntil: toOffsetDateTimeString('2026-11-14', '00:00', defaultSchedulingTimeZoneId),
        },
      ],
    };
    expect(isAvailableForSchedule(new Date(transferAt), assignment, 12)).toBe(true);
    expect(
      isAvailableForSchedule(
        new Date(toOffsetDateTimeString('2026-11-12', '23:59', defaultSchedulingTimeZoneId)),
        assignment,
        12,
      ),
    ).toBe(false);
    expect(
      isAvailableForSchedule(
        new Date(toOffsetDateTimeString('2026-11-14', '00:00', defaultSchedulingTimeZoneId)),
        assignment,
        12,
      ),
    ).toBe(false);
  });

  it('uses the latest transfer date even when history is not sorted', () => {
    const movedUser = {
      homeLocationId: 15,
      userLocations: [
        { locationId: 12, effectiveUntil: '2026-11-13T20:00:00Z' },
        { locationId: 10, effectiveUntil: '2026-10-01T07:00:00Z' },
      ],
    };
    expect(isAvailableForSchedule(new Date('2026-11-12T08:00:00Z'), movedUser, 15)).toBe(false);
    expect(isAvailableForSchedule(new Date('2026-11-13T08:00:00Z'), movedUser, 15)).toBe(true);
  });

  it('returns true when location history is missing or empty', () => {
    expect(isAvailableForSchedule(new Date(), { homeLocationId: 12 }, 12)).toBe(true);
    expect(isAvailableForSchedule(new Date(), { homeLocationId: 12 }, 15)).toBe(false);
    expect(isAvailableForSchedule(new Date(), { homeLocationId: 12, userLocations: [] }, 15)).toBe(false);
  });

  it('returns false for missing inputs or an invalid date', () => {
    expect(isAvailableForSchedule(new Date(), undefined, 12)).toBe(false);
    expect(isAvailableForSchedule(new Date(), user, undefined)).toBe(false);
    expect(isAvailableForSchedule(new Date('invalid'), user, 12)).toBe(false);
  });
});
