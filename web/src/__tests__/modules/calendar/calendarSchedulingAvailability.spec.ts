import { toOffsetDateTimeString } from '@/utils/date';
import { defaultSchedulingTimeZoneId } from '@/modules/scheduling/schedulingTimeZone';
import { describe, expect, it } from 'vitest';
import {
  isAvailableForSchedule,
  buildCalendarSchedulingViewModel,
} from '@/modules/scheduling/calendarSchedulingMappers';
import { createPinia, setActivePinia } from 'pinia';
import { useUsersStore } from '@/stores/Users';
import type { CalendarSchedulingEvent } from '@/modules/scheduling/calendarSchedulingData';
import { mapUserToCalendarSchedulingResource } from '@/modules/scheduling/contributions/calendarSchedulingEventsContribution';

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
    useUsersStore().allUsers = ['selected-user', 'other-user', 'leave-only-user'].map((id) => ({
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
              {
                id: 'legacy-leave',
                type: 'scheduling.leave',
                sourceModule: 'leave',
                title: 'Leave',
                start: '2026-11-12T17:00:00Z',
                metadata: { userIds: ['leave-only-user'] },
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
    const leave: CalendarSchedulingEvent = {
      id: 'leave-1',
      type: 'scheduling.leave',
      sourceModule: 'leave',
      title: 'Leave',
      locationId: 99,
      start: '2026-10-27T07:00:00Z',
      end: '2026-10-30T07:00:00Z',
      metadata: { userIds: ['first', 'second'] },
    };
    const destination = buildCalendarSchedulingViewModel(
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
            data: { leaveEvents: [leave] },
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
      const cells = destination.cells.filter((cell) => cell.resourceId === userId);
      expect(cells).toHaveLength(7);
      expect(cells.filter((cell) => !cell.disabled).map((cell) => cell.date)).toEqual(['2026-10-28']);
      expect(cells.filter((cell) => cell.headers?.some((header) => header.id === leave.id))).toMatchObject([
        { date: '2026-10-28', headers: [expect.objectContaining({ payload: leave })] },
      ]);
    }

    const home = buildCalendarSchedulingViewModel(
      {
        contributions: {
          'scheduling.events': {
            moduleId: 'scheduling',
            contributionId: 'scheduling.events',
            events: [],
            resources: useUsersStore().allUsers.map((employee) => mapUserToCalendarSchedulingResource(employee, [])),
            data: { leaveEvents: [leave] },
          },
        },
      },
      { startDate: '2026-10-26', endDate: '2026-11-02', locationId: 12, filters: {} },
      'week',
    );
    expect(
      home.cells.filter((cell) => cell.resourceId === 'first' && cell.headers?.length).map((cell) => cell.date),
    ).toEqual(['2026-10-27', '2026-10-28', '2026-10-29']);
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

  it.each([
    [12, ['2026-11-11', '2026-11-12']],
    [15, ['2026-11-13', '2026-11-14']],
  ])('shows leave during historical membership at location %s', (locationId, dates) => {
    setActivePinia(createPinia());
    const employee = {
      ...user,
      id: 'employee',
      firstName: 'Test',
      lastName: 'User',
      idirName: 'employee',
      isEnabled: true,
      email: '',
      employeeNumber: '',
      gender: 'Male' as const,
    };
    const leave: CalendarSchedulingEvent = {
      id: 'leave',
      type: 'scheduling.leave',
      sourceModule: 'leave',
      title: 'Leave',
      locationId: 99,
      start: '2026-11-11T18:00:00Z',
      end: '2026-11-14T23:00:00Z',
      metadata: { userIds: [employee.id] },
    };
    useUsersStore().allUsers = [employee];
    const model = buildCalendarSchedulingViewModel(
      {
        contributions: {
          'scheduling.events': {
            moduleId: 'scheduling',
            contributionId: 'scheduling.events',
            events: [],
            resources: [mapUserToCalendarSchedulingResource(employee, [])],
            data: { leaveEvents: [leave] },
          },
        },
      },
      { startDate: '2026-11-09', endDate: '2026-11-16', locationId, filters: {} },
      'week',
    );
    expect(model.cells.filter((cell) => cell.headers?.length).map((cell) => cell.date)).toEqual(dates);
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
