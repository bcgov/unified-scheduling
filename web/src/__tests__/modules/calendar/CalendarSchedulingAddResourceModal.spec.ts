import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { createVuetify } from 'vuetify';
import * as components from 'vuetify/components';
import * as directives from 'vuetify/directives';
import LuxonAdapter from '@date-io/luxon';
import { useLocationsStore } from '@/stores/LocationsStore';
import { useCalendarStore } from '@/modules/calendar/calendarStore';
import { useAuthStore } from '@/stores/auth';
import { useConfigStore } from '@/stores/config';
import { Permissions } from '@/api-access/generated/models';
import { http, HttpResponse } from 'msw';
import { server } from '../../mocks/server';
import { createTestApp } from '../../helpers/createTestApp';

function createModalTestApp(permissions = Object.values(Permissions)) {
  const pinia = createPinia();
  useConfigStore(pinia).config = { defaultLunchMinutes: 30, featureFlags: { Scheduling: { enabled: true } } };
  useAuthStore(pinia).setUserInfo({
    isAuthenticated: true,
    isRegistered: true,
    name: 'Unit Test User',
    authenticationType: 'test',
    claims: [],
    permissions,
    userId: null,
    homeLocationId: null,
  });
  const vuetify = createVuetify({
    components,
    directives,
    date: { adapter: LuxonAdapter },
  });

  return { pinia, mountPlugins: [pinia, vuetify] };
}

type ShiftApiRequest = {
  execute?: () => Promise<unknown>;
};

type ShiftApiMock = {
  loadEntries?: ReturnType<typeof vi.fn>;
  loadSeries?: ReturnType<typeof vi.fn>;
  postEntry?: (body: unknown, options?: unknown) => ShiftApiRequest;
  postEntryPublish?: (id: unknown, options?: unknown) => ShiftApiRequest;
  postSeries?: (body: unknown, options?: unknown) => ShiftApiRequest;
  postSeriesPublish?: (id: unknown, options?: unknown) => ShiftApiRequest;
};

async function executeRequest(request: ShiftApiRequest | undefined) {
  await request?.execute?.();
  return request;
}

function buildShiftApiMock(api: ShiftApiMock) {
  return {
    loadShiftEntries:
      api.loadEntries ??
      vi.fn().mockResolvedValue({
        data: { value: [] },
        error: { value: null },
      }),
    loadShiftSeriesList:
      api.loadSeries ??
      vi.fn().mockResolvedValue({
        data: { value: [] },
        error: { value: null },
      }),
    createShiftEntry: (body: unknown) => executeRequest(api.postEntry?.(body, { options: { immediate: false } })),
    createShiftSeries: (body: unknown) => executeRequest(api.postSeries?.(body, { options: { immediate: false } })),
    publishShiftEntry: (id: unknown) => executeRequest(api.postEntryPublish?.(id, { options: { immediate: false } })),
    publishShiftSeries: (id: unknown) => executeRequest(api.postSeriesPublish?.(id, { options: { immediate: false } })),
  };
}

const buildUsersModuleMock = () => ({
  getApiUsers: vi.fn().mockReturnValue({
    data: {
      value: [
        {
          id: '3d6f0a75-0a77-4dd9-9f5a-f4d0a0bc4f62',
          idirName: 'aalpha',
          idirId: null,
          isEnabled: true,
          firstName: 'Alex',
          lastName: 'Alpha',
          email: 'alex.alpha@example.com',
          gender: 'Male',
          rank: null,
          badgeNumber: null,
          homeLocationId: 12,
          lastLogin: null,
        },
      ],
    },
    error: { value: null },
    execute: vi.fn().mockResolvedValue(undefined),
  }),
});

const buildUsersModuleMockForUser = (userId: string, firstName = 'Alex', lastName = 'Alpha') => ({
  getApiUsers: vi.fn().mockReturnValue({
    data: {
      value: [
        {
          id: userId,
          idirName: `${firstName.toLowerCase()}${lastName.toLowerCase()}`,
          idirId: null,
          isEnabled: true,
          firstName,
          lastName,
          email: `${firstName.toLowerCase()}.${lastName.toLowerCase()}@example.com`,
          gender: 'Male',
          rank: null,
          badgeNumber: null,
          homeLocationId: 12,
          lastLogin: null,
        },
      ],
    },
    error: { value: null },
    execute: vi.fn().mockResolvedValue(undefined),
  }),
});

describe('CalendarSchedulingAddResourceModal', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it.each(['entries', 'series'])(
    'creates leave %s with the selected location and scheduled employee',
    async (endpoint) => {
      const userId = '3d6f0a75-0a77-4dd9-9f5a-f4d0a0bc4f62';
      let saved: unknown;
      server.use(
        http.get('*/api/users', () =>
          HttpResponse.json([
            { id: userId, firstName: 'Alex', lastName: 'Alpha', isEnabled: true, homeLocationId: 12 },
          ]),
        ),
        http.get('*/api/leave/leave-types', () => HttpResponse.json([{ id: 9, name: 'Vacation' }])),
        http.post(`*/api/scheduling/leave/${endpoint}`, async ({ request }) => {
          saved = await request.json();
          return HttpResponse.json({ id: 42 });
        }),
      );
      const { default: CalendarSchedulingAddResourceModal } =
        await import('@/modules/scheduling/CalendarSchedulingAddResourceModal.vue');
      const app = await createTestApp({
        featureFlags: { Leave: { enabled: true } },
        permissions: [Permissions.LeaveCreateAndAssign],
      });
      const locationsStore = useLocationsStore(app.pinia);
      locationsStore.entities = [
        { id: 12, name: 'Vancouver', timezone: 'America/Vancouver' },
        { id: 8, name: 'Toronto', timezone: 'America/Toronto' },
        { id: 9, name: 'Edmonton', timezone: 'America/Edmonton' },
      ];
      locationsStore.setSelectedLocationId('12');
      const wrapper = mount(CalendarSchedulingAddResourceModal, {
        props: {
          initialDate: '2026-06-10',
          resource: { id: userId, type: 'user', title: 'Alex Alpha' },
        },
        global: {
          plugins: app.mountPlugins,
          stubs: { UaModal: { template: '<div><slot /><slot name="actions" /></div>' } },
        },
      });
      try {
        const form = wrapper.getComponent({ name: 'LeaveForm' });
        expect(form.props('modelValue')).toMatchObject({ locationId: 12, userIds: [userId] });
        await vi.waitFor(() => expect(form.props('employeeOptions')).toMatchObject([{ code: userId }]));
        const locationSelect = form
          .findAllComponents({ name: 'UaSelect' })
          .find((select) => select.vm.$attrs.id === 'user-leave-location');
        expect(locationSelect?.props('items')).toContainEqual({ code: 8, description: 'Toronto' });
        locationSelect!.vm.$emit('update:modelValue', 8);
        await flushPromises();
        expect(locationsStore.selectedLocationId).toBe('12');
        expect(form.props('employeeOptions')).toMatchObject([{ code: userId }]);
        expect(form.props('modelValue')).toMatchObject({ locationId: 8, userIds: [userId] });

        locationsStore.setSelectedLocationId(9);
        await flushPromises();
        expect(form.props('modelValue')).toMatchObject({ locationId: 8, userIds: [userId] });
        expect(form.props('timeZoneId')).toBe('America/Toronto');
        form.vm.$emit('update:modelValue', {
          ...form.props('modelValue'),
          leaveType: 9,
          ...(endpoint === 'series' ? { repeatMode: 'custom', recurrenceRule: 'FREQ=DAILY;COUNT=2' } : {}),
        });
        await flushPromises();
        await wrapper
          .findAll('button')
          .find((button) => button.text() === 'Save')!
          .trigger('click');
        await vi.waitFor(() =>
          expect(saved).toMatchObject({
            locationId: 8,
            timeZoneId: 'America/Toronto',
            userIds: [userId],
            startAtUtc: '2026-06-10T13:00:00Z',
            endAtUtc: '2026-06-10T21:00:00Z',
            ...(endpoint === 'series' ? { recurrenceRule: 'FREQ=DAILY;COUNT=2' } : {}),
          }),
        );
      } finally {
        wrapper.unmount();
      }
    },
  );

  it.each(['entry', 'series'])('displays the detailed duplicate loan-out error when creating a %s', async (kind) => {
    const message = 'A selected resource already has a loan-out on one or more of these dates.';
    const userId = '3d6f0a75-0a77-4dd9-9f5a-f4d0a0bc4f62';
    server.use(
      http.get('/api/scheduling/assignments/entries', () => HttpResponse.json([])),
      http.get('/api/scheduling/assignments/series', () => HttpResponse.json([])),
      http.post(`/api/scheduling/loan-out/${kind === 'series' ? 'series' : 'entries'}`, () =>
        HttpResponse.json({ title: 'Conflict.', status: 409, errors: { UserIds: [message] } }, { status: 409 }),
      ),
    );
    const { default: CalendarSchedulingAddResourceModal } =
      await import('@/modules/scheduling/CalendarSchedulingAddResourceModal.vue');
    const app = await createTestApp({
      featureFlags: { LoanOut: { enabled: true } },
      permissions: [Permissions.LoanOutCreateAndAssign],
    });
    useLocationsStore(app.pinia).setSelectedLocationId(12);
    const wrapper = mount(CalendarSchedulingAddResourceModal, {
      props: { initialDate: '2026-08-24', timeZone: 'America/Vancouver' },
      global: {
        plugins: app.mountPlugins,
        stubs: {
          UaModal: { template: '<div><slot name="alerts"/><slot/><slot name="actions"/></div>' },
          UaAlert: { template: '<div role="alert"><slot/></div>' },
          UaBtn: { template: '<button><slot/></button>' },
          CalendarSchedulingResourceTabs: {
            template:
              '<div><button @click="$emit(\'update:activeTab\', \'loanout\')">Loan Out</button><slot name="loanout"/></div>',
          },
          LoanOutForm: { name: 'LoanOutForm', props: ['modelValue', 'formErrors'], template: '<div />' },
        },
      },
    });
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Loan Out')!
      .trigger('click');
    const form = wrapper.findComponent({ name: 'LoanOutForm' });
    form.vm.$emit('update:modelValue', {
      userIds: [userId],
      date: '2026-08-24',
      loanOutLocationId: 10,
      repeatMode: kind === 'series' ? 'custom' : 'never',
      recurrenceRule: kind === 'series' ? 'FREQ=DAILY;COUNT=2' : null,
    });
    await flushPromises();
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Save')!
      .trigger('click');
    await vi.waitFor(() => expect(wrapper.get('[role="alert"]').text()).toBe(message));
    expect(form.props('formErrors')).toEqual({ userIds: message });
    expect(wrapper.emitted('close')).toBeUndefined();
    wrapper.unmount();
  });

  it.each([
    { kind: 'entry', resource: false, minutes: 30 },
    { kind: 'entry', resource: true, minutes: 30 },
    { kind: 'series', resource: false, minutes: 30 },
    { kind: 'series', resource: true, minutes: 30 },
    { kind: 'entry', resource: false, minutes: 20 },
    { kind: 'entry', resource: false, minutes: 0 },
  ])('uses configured lunch for $kind creation ($resource, $minutes)', async ({ kind, resource, minutes }) => {
    server.use(
      http.get('/api/scheduling/assignments/entries', () => HttpResponse.json([])),
      http.get('/api/scheduling/assignments/series', () => HttpResponse.json([])),
    );
    const response = {
      data: { value: { id: 321 } },
      error: { value: null },
      execute: vi.fn().mockResolvedValue(undefined),
    };
    const postEntry = vi.fn().mockReturnValue(response);
    const postSeries = vi.fn().mockReturnValue(response);
    vi.doMock('@/modules/scheduling/calendarSchedulingShiftApi', () => buildShiftApiMock({ postEntry, postSeries }));
    vi.doMock('@/api-access/generated/users/users', buildUsersModuleMock);
    const { default: CalendarSchedulingAddResourceModal } =
      await import('@/modules/scheduling/CalendarSchedulingAddResourceModal.vue');
    const app = createModalTestApp();
    const config = useConfigStore(app.pinia);
    config.config = { featureFlags: { Scheduling: { enabled: true } }, defaultLunchMinutes: minutes };
    useLocationsStore(app.pinia).setSelectedLocationId(12);
    const userId = '3d6f0a75-0a77-4dd9-9f5a-f4d0a0bc4f62';
    const wrapper = mount(CalendarSchedulingAddResourceModal, {
      props: {
        initialDate: '2026-08-24',
        timeZone: 'America/Vancouver',
        resource: resource ? { id: userId, type: 'user', title: 'Alex Alpha' } : undefined,
      },
      global: { plugins: app.mountPlugins },
      attachTo: document.body,
    });
    await flushPromises();
    const form = wrapper.findComponent({ name: 'CalendarSchedulingShiftForm' });
    expect(form.props('modelValue')).toMatchObject({ lunchAvailableMinutes: minutes, workedLunchMinutes: 0 });
    const lunchSelect = form
      .findAllComponents({ name: 'UaSelect' })
      .find((select) => select.vm.$attrs.id === 'new-shift-lunch-available');
    expect(lunchSelect?.props('items')).toContainEqual(expect.objectContaining({ code: minutes }));
    form.vm.$emit('update:modelValue', {
      ...form.props('modelValue'),
      userIds: [userId],
      repeatMode: kind === 'series' ? 'custom' : 'never',
      recurrenceRule: kind === 'series' ? 'FREQ=DAILY;COUNT=2' : null,
    });
    // A later config update must not reset the user's in-progress form.
    config.config = { ...config.config, defaultLunchMinutes: 60 };
    await flushPromises();
    const saveButton = Array.from(document.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Save'),
    );
    saveButton?.dispatchEvent(new Event('click', { bubbles: true }));
    await flushPromises();
    expect(kind === 'series' ? postSeries : postEntry).toHaveBeenCalledWith(
      expect.objectContaining({ lunchAvailableMinutes: minutes, workedLunchMinutes: 0 }),
      expect.anything(),
    );
    wrapper.unmount();
  });

  it('allows draft creation without exposing publish when SchedulePublish is missing', async () => {
    vi.doMock('@/modules/scheduling/calendarSchedulingShiftApi', () => buildShiftApiMock({}));
    vi.doMock('@/api-access/generated/users/users', buildUsersModuleMock);
    const { default: CalendarSchedulingAddResourceModal } =
      await import('@/modules/scheduling/CalendarSchedulingAddResourceModal.vue');
    const app = createModalTestApp([Permissions.ShiftsCreateAndAssign]);
    useLocationsStore(app.pinia).setSelectedLocationId(12);

    const wrapper = mount(CalendarSchedulingAddResourceModal, {
      props: { initialDate: '2026-08-24', timeZone: 'America/Vancouver' },
      global: { plugins: app.mountPlugins },
      attachTo: document.body,
    });
    await flushPromises();

    expect(document.body.textContent).toContain('Save');
    expect(document.querySelector('[aria-label="Publish"]')).toBeNull();

    wrapper.unmount();
  });

  it('does not load shift lists when opening the modal', async () => {
    const loadEntries = vi.fn().mockResolvedValue({ data: { value: [] }, error: { value: null } });
    const loadSeries = vi.fn().mockResolvedValue({ data: { value: [] }, error: { value: null } });
    vi.doMock('@/modules/scheduling/calendarSchedulingShiftApi', () => buildShiftApiMock({ loadEntries, loadSeries }));
    vi.doMock('@/api-access/generated/users/users', buildUsersModuleMock);

    const { default: CalendarSchedulingAddResourceModal } =
      await import('@/modules/scheduling/CalendarSchedulingAddResourceModal.vue');
    const app = createModalTestApp();
    useLocationsStore(app.pinia).setSelectedLocationId(12);
    const wrapper = mount(CalendarSchedulingAddResourceModal, {
      props: { initialDate: '2026-08-24', timeZone: 'America/Vancouver' },
      global: { plugins: app.mountPlugins },
    });

    await flushPromises();

    expect(loadEntries).not.toHaveBeenCalled();
    expect(loadSeries).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  for (const formName of ['LeaveForm', 'LoanOutForm']) {
    it(`updates historical members when the ${formName} date changes`, async () => {
      const movedUserId = '00000000-0000-0000-0000-000000000012';
      server.use(http.post('*/api/loan-out/scheduling/users', () => HttpResponse.json([])));
      vi.doMock('@/modules/scheduling/calendarSchedulingShiftApi', () => buildShiftApiMock({}));
      vi.doMock('@/api-access/generated/users/users', () => ({
        getApiUsers: vi.fn().mockImplementation((params: { LocationId?: number }) => ({
          data: {
            value: params.LocationId
              ? []
              : [
                  {
                    id: movedUserId,
                    firstName: 'Moved',
                    lastName: 'Employee',
                    homeLocationId: 99,
                    userLocations: [{ locationId: 12, effectiveFrom: null, effectiveUntil: '2026-11-13T08:00:00Z' }],
                  },
                ],
          },
          error: { value: null },
          execute: vi.fn().mockResolvedValue(undefined),
        })),
      }));
      const { default: CalendarSchedulingAddResourceModal } =
        await import('@/modules/scheduling/CalendarSchedulingAddResourceModal.vue');
      const app = createModalTestApp();
      useConfigStore(app.pinia).config = {
        defaultLunchMinutes: 30,
        featureFlags: { Scheduling: { enabled: true }, LoanOut: { enabled: true }, Leave: { enabled: true } },
      };
      useLocationsStore(app.pinia).setSelectedLocationId(12);
      const wrapper = mount(CalendarSchedulingAddResourceModal, {
        props: { initialDate: '2026-11-12', timeZone: 'America/Vancouver' },
        global: {
          plugins: app.mountPlugins,
          stubs: {
            UaModal: { template: '<div><slot/></div>' },
            CalendarSchedulingResourceTabs: {
              template: '<div><slot name="schedule"/><slot name="leave"/><slot name="loanout"/></div>',
            },
            CalendarSchedulingShiftForm: true,
            LeaveForm: { name: 'LeaveForm', props: ['modelValue', 'employeeOptions'], template: '<div />' },
            LoanOutForm: { name: 'LoanOutForm', props: ['modelValue', 'employeeOptions'], template: '<div />' },
          },
        },
      });
      try {
        await flushPromises();
        const form = wrapper.getComponent({ name: formName });
        expect((form.props('employeeOptions') as { code: string }[]).map((option) => option.code)).toEqual([
          movedUserId,
        ]);
        form.vm.$emit('update:modelValue', { ...form.props('modelValue'), date: '2026-11-13' });
        await flushPromises();
        expect(form.props('employeeOptions')).toEqual([]);
      } finally {
        wrapper.unmount();
      }
    });
  }

  it('offers loaned-in employees on the shift tab but not on the leave or loan-out tabs', async () => {
    const homeUserId = '3d6f0a75-0a77-4dd9-9f5a-f4d0a0bc4f62';
    const loanedInUserId = '7b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e';
    server.use(
      http.get('/api/scheduling/assignments/entries', () => HttpResponse.json([])),
      http.get('/api/scheduling/assignments/series', () => HttpResponse.json([])),
      http.post('/api/loan-out/scheduling/users', () =>
        HttpResponse.json([
          {
            id: loanedInUserId,
            idirName: 'lloaned',
            isEnabled: true,
            firstName: 'Lee',
            lastName: 'Loaned',
            email: 'lee.loaned@example.com',
            employeeNumber: '2001',
            homeLocationId: 99,
            loanOutMetaData: [],
          },
        ]),
      ),
    );
    vi.doMock('@/modules/scheduling/calendarSchedulingShiftApi', () => buildShiftApiMock({}));
    vi.doMock('@/api-access/generated/users/users', buildUsersModuleMock);

    const { default: CalendarSchedulingAddResourceModal } =
      await import('@/modules/scheduling/CalendarSchedulingAddResourceModal.vue');
    const app = createModalTestApp();
    useConfigStore(app.pinia).config = {
      defaultLunchMinutes: 30,
      featureFlags: { Scheduling: { enabled: true }, LoanOut: { enabled: true }, Leave: { enabled: true } },
    };
    useLocationsStore(app.pinia).setSelectedLocationId(12);
    const wrapper = mount(CalendarSchedulingAddResourceModal, {
      props: { initialDate: '2026-08-24', timeZone: 'America/Vancouver' },
      global: {
        plugins: app.mountPlugins,
        stubs: {
          UaModal: { template: '<div><slot name="alerts"/><slot/><slot name="actions"/></div>' },
          CalendarSchedulingResourceTabs: {
            template: '<div><slot name="schedule"/><slot name="leave"/><slot name="loanout"/></div>',
          },
          CalendarSchedulingShiftForm: {
            name: 'CalendarSchedulingShiftForm',
            props: ['employeeOptions'],
            template: '<div />',
          },
          LeaveForm: { name: 'LeaveForm', props: ['employeeOptions'], template: '<div />' },
          LoanOutForm: { name: 'LoanOutForm', props: ['employeeOptions'], template: '<div />' },
        },
      },
    });

    const shiftForm = wrapper.findComponent({ name: 'CalendarSchedulingShiftForm' });
    await vi.waitFor(() =>
      expect((shiftForm.props('employeeOptions') as { code: string }[]).map((option) => option.code)).toEqual([
        homeUserId,
        loanedInUserId,
      ]),
    );

    const codesOf = (name: string) =>
      (wrapper.findComponent({ name }).props('employeeOptions') as { code: string }[]).map((option) => option.code);
    expect(codesOf('LeaveForm')).toEqual([homeUserId]);
    expect(codesOf('LoanOutForm')).toEqual([homeUserId]);
    wrapper.unmount();
  });

  it('does not load shift lists when location changes', async () => {
    const loadEntries = vi.fn().mockResolvedValue({ data: { value: [] }, error: { value: null } });
    const loadSeries = vi.fn().mockResolvedValue({ data: { value: [] }, error: { value: null } });
    vi.doMock('@/modules/scheduling/calendarSchedulingShiftApi', () => buildShiftApiMock({ loadEntries, loadSeries }));
    vi.doMock('@/api-access/generated/users/users', buildUsersModuleMock);

    const { default: CalendarSchedulingAddResourceModal } =
      await import('@/modules/scheduling/CalendarSchedulingAddResourceModal.vue');
    const app = createModalTestApp();
    useLocationsStore(app.pinia).setSelectedLocationId(12);
    const wrapper = mount(CalendarSchedulingAddResourceModal, {
      global: { plugins: app.mountPlugins },
    });

    await flushPromises();

    useLocationsStore(app.pinia).setSelectedLocationId(9);
    await flushPromises();

    expect(loadEntries).not.toHaveBeenCalled();
    expect(loadSeries).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('posts a shift entry, refreshes the calendar, and closes the modal', async () => {
    const postEntryExecute = vi.fn().mockResolvedValue(undefined);
    const publishEntryExecute = vi.fn().mockResolvedValue(undefined);
    const postEntry = vi.fn().mockReturnValue({
      data: { value: { id: 321 } },
      error: { value: null },
      execute: postEntryExecute,
    });

    const postSeries = vi.fn();
    const postEntryPublish = vi.fn().mockReturnValue({
      data: { value: { id: 321 } },
      error: { value: null },
      execute: publishEntryExecute,
    });
    const postSeriesPublish = vi.fn();

    vi.doMock('@/modules/scheduling/calendarSchedulingShiftApi', () =>
      buildShiftApiMock({ postEntry, postEntryPublish, postSeries, postSeriesPublish }),
    );
    vi.doMock('@/api-access/generated/users/users', buildUsersModuleMock);

    const { default: CalendarSchedulingAddResourceModal } =
      await import('@/modules/scheduling/CalendarSchedulingAddResourceModal.vue');

    const app = createModalTestApp();
    const locationsStore = useLocationsStore(app.pinia);
    const calendarStore = useCalendarStore(app.pinia);
    locationsStore.setSelectedLocationId(12);

    const wrapper = mount(CalendarSchedulingAddResourceModal, {
      props: {
        resource: {
          id: '3d6f0a75-0a77-4dd9-9f5a-f4d0a0bc4f62',
          type: 'user',
          title: 'Alex Alpha',
        },
      },
      global: { plugins: app.mountPlugins },
      attachTo: document.body,
    });

    await flushPromises();

    const vm = wrapper.vm as unknown as {
      formData: {
        cancel: 'yes' | 'no';
        date?: string;
        publish: 'yes' | 'no';
      };
    };

    expect(vm.formData.cancel).toBe('no');
    vm.formData.date = '2026-07-02';
    vm.formData.publish = 'yes';

    const saveButton = Array.from(document.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Save'),
    );
    saveButton?.dispatchEvent(new Event('click', { bubbles: true }));

    await flushPromises();

    expect(postEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        locationId: 12,
        userIds: ['3d6f0a75-0a77-4dd9-9f5a-f4d0a0bc4f62'],
      }),
      expect.objectContaining({ options: { immediate: false } }),
    );
    expect(postEntryExecute).toHaveBeenCalled();
    expect(postEntryPublish).toHaveBeenCalledWith(321, expect.objectContaining({ options: { immediate: false } }));
    expect(publishEntryExecute).toHaveBeenCalled();
    expect(calendarStore.refreshNonce).toBe(1);
    expect(wrapper.emitted('close')).toBeTruthy();

    wrapper.unmount();
  });

  it('maps a structured create conflict to employees and does not publish', async () => {
    const postEntryPublish = vi.fn();
    const postEntry = vi.fn().mockReturnValue({
      data: { value: { errors: { UserIds: ['Alex Alpha already has a shift at this location.'] } } },
      error: {
        value: new Error('Conflict.'),
      },
      execute: vi.fn().mockResolvedValue(undefined),
    });

    vi.doMock('@/modules/scheduling/calendarSchedulingShiftApi', () =>
      buildShiftApiMock({
        postEntry,
        postEntryPublish,
        postSeries: vi.fn(),
        postSeriesPublish: vi.fn(),
      }),
    );
    vi.doMock('@/api-access/generated/users/users', buildUsersModuleMock);

    const { default: CalendarSchedulingAddResourceModal } =
      await import('@/modules/scheduling/CalendarSchedulingAddResourceModal.vue');
    const app = createModalTestApp();
    useLocationsStore(app.pinia).setSelectedLocationId(12);
    const wrapper = mount(CalendarSchedulingAddResourceModal, {
      props: {
        initialDate: '2026-07-02',
        resource: {
          id: '3d6f0a75-0a77-4dd9-9f5a-f4d0a0bc4f62',
          type: 'user',
          title: 'Alex Alpha',
        },
      },
      global: { plugins: app.mountPlugins },
      attachTo: document.body,
    });

    await flushPromises();
    const vm = wrapper.vm as unknown as {
      handleSave: () => Promise<void>;
      formData: { publish: 'yes' | 'no' };
    };
    vm.formData.publish = 'yes';
    await vm.handleSave();
    await flushPromises();

    const employeeField = document.querySelector('.shift-form__employee-field');
    expect(employeeField?.textContent).toContain('Alex Alpha already has a shift at this location.');
    expect(wrapper.emitted('close')).toBeUndefined();
    expect(postEntryPublish).not.toHaveBeenCalled();
    expect(Array.from(document.querySelectorAll('button')).some((button) => button.textContent?.includes('Save'))).toBe(
      true,
    );
    expect(postEntry).toHaveBeenCalledOnce();

    wrapper.unmount();
  });

  it('posts a shift entry from the create action without a preselected resource', async () => {
    const postEntryExecute = vi.fn().mockResolvedValue(undefined);
    const postEntry = vi.fn().mockReturnValue({
      data: { value: { id: 322 } },
      error: { value: null },
      execute: postEntryExecute,
    });

    vi.doMock('@/modules/scheduling/calendarSchedulingShiftApi', () =>
      buildShiftApiMock({
        postEntry,
        postEntryPublish: vi.fn(),
        postSeries: vi.fn(),
        postSeriesPublish: vi.fn(),
      }),
    );
    vi.doMock('@/api-access/generated/users/users', buildUsersModuleMock);

    const { default: CalendarSchedulingAddResourceModal } =
      await import('@/modules/scheduling/CalendarSchedulingAddResourceModal.vue');
    const app = createModalTestApp();
    const locationsStore = useLocationsStore(app.pinia);
    const wrapper = mount(CalendarSchedulingAddResourceModal, {
      props: { initialDate: '2026-08-24', timeZone: 'America/Vancouver' },
      global: { plugins: app.mountPlugins },
      attachTo: document.body,
    });

    await flushPromises();
    locationsStore.setSelectedLocationId(12);
    await flushPromises();
    const vm = wrapper.vm as unknown as {
      handleSave: () => Promise<void>;
      formErrors: Record<string, string>;
      formData: { locationId?: number | null };
      apiError: string;
    };
    expect(vm.formData.locationId).toBe(12);
    await vm.handleSave();

    expect(vm.formErrors).toEqual({});
    expect(vm.apiError).toBe('');
    expect(postEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'New shift',
        locationId: 12,
        userIds: [],
      }),
      expect.objectContaining({ options: { immediate: false } }),
    );
    expect(postEntryExecute).toHaveBeenCalled();
    expect(wrapper.emitted('close')).toBeTruthy();

    wrapper.unmount();
  });

  it('posts a recurring shift series and publishes it when requested', async () => {
    const postSeriesExecute = vi.fn().mockResolvedValue(undefined);
    const publishSeriesExecute = vi.fn().mockResolvedValue(undefined);

    const postSeries = vi.fn().mockReturnValue({
      data: { value: { id: 654 } },
      error: { value: null },
      execute: postSeriesExecute,
    });
    const postSeriesPublish = vi.fn().mockReturnValue({
      data: { value: { id: 654 } },
      error: { value: null },
      execute: publishSeriesExecute,
    });

    vi.doMock('@/modules/scheduling/calendarSchedulingShiftApi', () =>
      buildShiftApiMock({ postEntry: vi.fn(), postEntryPublish: vi.fn(), postSeries, postSeriesPublish }),
    );
    vi.doMock('@/api-access/generated/users/users', buildUsersModuleMock);

    const { default: CalendarSchedulingAddResourceModal } =
      await import('@/modules/scheduling/CalendarSchedulingAddResourceModal.vue');

    const app = createModalTestApp();
    const locationsStore = useLocationsStore(app.pinia);
    locationsStore.setSelectedLocationId(12);

    const wrapper = mount(CalendarSchedulingAddResourceModal, {
      props: {
        resource: {
          id: '3d6f0a75-0a77-4dd9-9f5a-f4d0a0bc4f62',
          type: 'user',
          title: 'Alex Alpha',
        },
      },
      global: { plugins: app.mountPlugins },
      attachTo: document.body,
    });

    await flushPromises();

    const vm = wrapper.vm as unknown as {
      formData: {
        date?: string;
        repeatMode: 'never' | 'custom';
        recurrenceRule?: string | null;
        publish: 'yes' | 'no';
      };
    };

    vm.formData.date = '2026-07-02';
    vm.formData.repeatMode = 'custom';
    vm.formData.recurrenceRule = 'FREQ=WEEKLY;COUNT=2';
    vm.formData.publish = 'yes';

    const saveButton = Array.from(document.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Save'),
    );
    saveButton?.dispatchEvent(new Event('click', { bubbles: true }));

    await flushPromises();

    expect(postSeries).toHaveBeenCalledWith(
      expect.objectContaining({
        locationId: 12,
        recurrenceRule: 'FREQ=WEEKLY;COUNT=2',
      }),
      expect.objectContaining({ options: { immediate: false } }),
    );
    expect(postSeriesExecute).toHaveBeenCalled();
    expect(postSeriesPublish).toHaveBeenCalledWith(654, expect.objectContaining({ options: { immediate: false } }));
    expect(publishSeriesExecute).toHaveBeenCalled();
    expect(wrapper.emitted('close')).toBeTruthy();

    wrapper.unmount();
  });

  it.each([
    { kind: 'entry' as const, createdId: 701 },
    { kind: 'series' as const, createdId: 702 },
  ])('prevents duplicate $kind creation when publication fails', async ({ kind, createdId }) => {
    const createExecute = vi.fn().mockResolvedValue(undefined);
    const publishExecute = vi.fn().mockResolvedValue(undefined);
    const create = vi.fn().mockReturnValue({
      data: { value: { id: createdId } },
      error: { value: null },
      execute: createExecute,
    });
    const publish = vi.fn().mockReturnValue({
      data: { value: null },
      error: { value: { message: 'Publish failed.' } },
      execute: publishExecute,
    });

    vi.doMock('@/modules/scheduling/calendarSchedulingShiftApi', () =>
      buildShiftApiMock({
        postEntry: kind === 'entry' ? create : vi.fn(),
        postEntryPublish: kind === 'entry' ? publish : vi.fn(),
        postSeries: kind === 'series' ? create : vi.fn(),
        postSeriesPublish: kind === 'series' ? publish : vi.fn(),
      }),
    );
    vi.doMock('@/api-access/generated/users/users', buildUsersModuleMock);

    const { default: CalendarSchedulingAddResourceModal } =
      await import('@/modules/scheduling/CalendarSchedulingAddResourceModal.vue');
    const app = createModalTestApp();
    const calendarStore = useCalendarStore(app.pinia);
    useLocationsStore(app.pinia).setSelectedLocationId(12);
    const wrapper = mount(CalendarSchedulingAddResourceModal, {
      props: {
        initialDate: '2026-07-02',
        resource: {
          id: '3d6f0a75-0a77-4dd9-9f5a-f4d0a0bc4f62',
          type: 'user',
          title: 'Alex Alpha',
        },
      },
      global: { plugins: app.mountPlugins },
      attachTo: document.body,
    });

    await flushPromises();
    const vm = wrapper.vm as unknown as {
      formData: {
        publish: 'yes' | 'no';
        repeatMode: 'never' | 'custom';
        recurrenceRule?: string | null;
      };
      handleSave: () => Promise<void>;
      handleClose: () => void;
    };
    vm.formData.publish = 'yes';
    if (kind === 'series') {
      vm.formData.repeatMode = 'custom';
      vm.formData.recurrenceRule = 'FREQ=WEEKLY;COUNT=2';
    }

    await vm.handleSave();

    expect(create).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(calendarStore.refreshNonce).toBe(0);
    expect(document.body.textContent).toContain('The shift was created and remains Draft');
    expect(document.body.textContent).toContain('could not be published');
    expect(wrapper.emitted('close')).toBeUndefined();
    expect(Array.from(document.querySelectorAll('button')).some((button) => button.textContent?.includes('Save'))).toBe(
      false,
    );
    expect(Array.from(document.querySelectorAll('button')).some((button) => button.textContent === 'Close')).toBe(true);

    await vm.handleSave();

    expect(create).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledTimes(1);

    vm.handleClose();

    expect(calendarStore.refreshNonce).toBe(1);
    expect(wrapper.emitted('close')).toBeTruthy();

    wrapper.unmount();
  });

  it('shows inline field errors when save is clicked with invalid values', async () => {
    vi.doMock('@/modules/scheduling/calendarSchedulingShiftApi', () =>
      buildShiftApiMock({
        postEntry: vi.fn(),
        postEntryPublish: vi.fn(),
        postSeries: vi.fn(),
        postSeriesPublish: vi.fn(),
      }),
    );
    vi.doMock('@/api-access/generated/users/users', buildUsersModuleMock);

    const { default: CalendarSchedulingAddResourceModal } =
      await import('@/modules/scheduling/CalendarSchedulingAddResourceModal.vue');

    const app = createModalTestApp();
    const locationsStore = useLocationsStore(app.pinia);
    locationsStore.setSelectedLocationId(12);

    const wrapper = mount(CalendarSchedulingAddResourceModal, {
      props: {
        resource: {
          id: '3d6f0a75-0a77-4dd9-9f5a-f4d0a0bc4f62',
          type: 'user',
          title: 'Alex Alpha',
        },
      },
      global: { plugins: app.mountPlugins },
      attachTo: document.body,
    });

    await flushPromises();

    const vm = wrapper.vm as unknown as {
      formData: {
        date?: string;
        startTime?: string;
        endTime?: string;
      };
    };

    vm.formData.date = '';
    vm.formData.startTime = '';
    vm.formData.endTime = '';

    const saveButton = Array.from(document.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Save'),
    );
    saveButton?.dispatchEvent(new Event('click', { bubbles: true }));

    await flushPromises();

    const content = document.body.textContent ?? '';
    expect(content).toContain('Could not save the shift. Check the highlighted fields.');

    wrapper.unmount();
  });

  it('normalizes displayed time labels back to model values before save', async () => {
    const postEntryExecute = vi.fn().mockResolvedValue(undefined);
    const postEntry = vi.fn().mockReturnValue({
      data: { value: { id: 321 } },
      error: { value: null },
      execute: postEntryExecute,
    });

    vi.doMock('@/modules/scheduling/calendarSchedulingShiftApi', () =>
      buildShiftApiMock({ postEntry, postEntryPublish: vi.fn(), postSeries: vi.fn(), postSeriesPublish: vi.fn() }),
    );
    vi.doMock('@/api-access/generated/users/users', buildUsersModuleMock);

    const { default: CalendarSchedulingAddResourceModal } =
      await import('@/modules/scheduling/CalendarSchedulingAddResourceModal.vue');

    const app = createModalTestApp();
    const locationsStore = useLocationsStore(app.pinia);
    locationsStore.setSelectedLocationId(12);

    const wrapper = mount(CalendarSchedulingAddResourceModal, {
      props: {
        resource: {
          id: '3d6f0a75-0a77-4dd9-9f5a-f4d0a0bc4f62',
          type: 'user',
          title: 'Alex Alpha',
        },
      },
      global: { plugins: app.mountPlugins },
      attachTo: document.body,
    });

    await flushPromises();

    const vm = wrapper.vm as unknown as {
      formData: {
        date?: string;
        startTime?: string;
        endTime?: string;
      };
    };

    vm.formData.date = '2026-07-02';
    vm.formData.startTime = '9:00am';
    vm.formData.endTime = '5:00pm';

    const saveButton = Array.from(document.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Save'),
    );
    saveButton?.dispatchEvent(new Event('click', { bubbles: true }));

    await flushPromises();

    expect(vm.formData.startTime).toBe('09:00');
    expect(vm.formData.endTime).toBe('17:00');
    expect(postEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        locationId: 12,
        userIds: ['3d6f0a75-0a77-4dd9-9f5a-f4d0a0bc4f62'],
      }),
      expect.objectContaining({ options: { immediate: false } }),
    );
    expect(postEntryExecute).toHaveBeenCalled();
    expect(document.body.textContent ?? '').not.toContain('Invalid start time.');
    expect(document.body.textContent ?? '').not.toContain('Invalid end time.');

    wrapper.unmount();
  });

  it('allows saving with no selected employees', async () => {
    const postEntryExecute = vi.fn().mockResolvedValue(undefined);
    const postEntry = vi.fn().mockReturnValue({
      data: { value: { id: 321 } },
      error: { value: null },
      execute: postEntryExecute,
    });

    vi.doMock('@/modules/scheduling/calendarSchedulingShiftApi', () =>
      buildShiftApiMock({ postEntry, postEntryPublish: vi.fn(), postSeries: vi.fn(), postSeriesPublish: vi.fn() }),
    );
    vi.doMock('@/api-access/generated/users/users', buildUsersModuleMock);

    const { default: CalendarSchedulingAddResourceModal } =
      await import('@/modules/scheduling/CalendarSchedulingAddResourceModal.vue');

    const app = createModalTestApp();
    const locationsStore = useLocationsStore(app.pinia);
    locationsStore.setSelectedLocationId(12);

    const wrapper = mount(CalendarSchedulingAddResourceModal, {
      props: {
        resource: {
          id: '3d6f0a75-0a77-4dd9-9f5a-f4d0a0bc4f62',
          type: 'user',
          title: 'Alex Alpha',
        },
      },
      global: { plugins: app.mountPlugins },
      attachTo: document.body,
    });

    await flushPromises();

    const vm = wrapper.vm as unknown as {
      formData: {
        date?: string;
        publish: 'yes' | 'no';
        userIds?: string[];
      };
    };

    vm.formData.date = '2026-07-02';
    vm.formData.publish = 'no';
    vm.formData.userIds = [];

    const saveButton = Array.from(document.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Save'),
    );
    saveButton?.dispatchEvent(new Event('click', { bubbles: true }));

    await flushPromises();

    expect(postEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        locationId: 12,
        userIds: [],
      }),
      expect.objectContaining({ options: { immediate: false } }),
    );
    expect(postEntryExecute).toHaveBeenCalled();
    expect(document.body.textContent ?? '').not.toContain('Required');

    wrapper.unmount();
  });

  it('accepts system-style guid user ids during validation and save', async () => {
    const systemUserId = '00000000-0000-0000-0000-000000000001';
    const postEntryExecute = vi.fn().mockResolvedValue(undefined);
    const postEntry = vi.fn().mockReturnValue({
      data: { value: { id: 321 } },
      error: { value: null },
      execute: postEntryExecute,
    });

    vi.doMock('@/modules/scheduling/calendarSchedulingShiftApi', () =>
      buildShiftApiMock({ postEntry, postEntryPublish: vi.fn(), postSeries: vi.fn(), postSeriesPublish: vi.fn() }),
    );
    vi.doMock('@/api-access/generated/users/users', () =>
      buildUsersModuleMockForUser(systemUserId, 'System', 'System'),
    );

    const { default: CalendarSchedulingAddResourceModal } =
      await import('@/modules/scheduling/CalendarSchedulingAddResourceModal.vue');

    const app = createModalTestApp();
    const locationsStore = useLocationsStore(app.pinia);
    locationsStore.setSelectedLocationId(12);

    const wrapper = mount(CalendarSchedulingAddResourceModal, {
      props: {
        resource: {
          id: systemUserId,
          type: 'user',
          title: 'System System',
        },
      },
      global: { plugins: app.mountPlugins },
      attachTo: document.body,
    });

    await flushPromises();

    const vm = wrapper.vm as unknown as {
      formData: {
        date?: string;
        userIds?: string[];
      };
    };

    vm.formData.date = '2026-07-02';

    const saveButton = Array.from(document.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Save'),
    );
    saveButton?.dispatchEvent(new Event('click', { bubbles: true }));

    await flushPromises();

    expect(postEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        locationId: 12,
        userIds: [systemUserId],
      }),
      expect.objectContaining({ options: { immediate: false } }),
    );
    expect(postEntryExecute).toHaveBeenCalled();
    expect(document.body.textContent ?? '').not.toContain('Invalid UUID');

    wrapper.unmount();
  });

  it('keeps a label option for an initially selected assignment while async options load', async () => {
    vi.doMock('@/api-access/generated/shift/shift', () => ({
      postApiSchedulingShiftEntries: vi.fn(),
      postApiSchedulingShiftEntriesIdPublish: vi.fn(),
      postApiSchedulingShiftSeries: vi.fn(),
      postApiSchedulingShiftSeriesIdPublish: vi.fn(),
    }));
    vi.doMock('@/api-access/generated/users/users', buildUsersModuleMock);

    const { default: CalendarSchedulingAddResourceModal } =
      await import('@/modules/scheduling/CalendarSchedulingAddResourceModal.vue');

    const app = createModalTestApp();
    const locationsStore = useLocationsStore(app.pinia);
    locationsStore.setSelectedLocationId(12);

    const wrapper = mount(CalendarSchedulingAddResourceModal, {
      props: {
        initialAssignmentEntryId: 251,
        initialAssignmentEvents: [
          {
            id: 'scheduling.assignment-entry.251',
            type: 'scheduling.assignment',
            sourceModule: 'scheduling',
            title: 'Yellow Assignment',
            start: '2026-07-13T16:00:00Z',
            end: '2026-07-14T00:00:00Z',
            timeZoneId: 'America/Vancouver',
            metadata: {
              assignmentEntryId: '251',
            },
          } as never,
        ],
        resource: {
          id: '3d6f0a75-0a77-4dd9-9f5a-f4d0a0bc4f62',
          type: 'user',
          title: 'Alex Alpha',
        },
        timeZone: 'America/Vancouver',
      },
      global: { plugins: app.mountPlugins },
      attachTo: document.body,
    });

    await flushPromises();

    const vm = wrapper.vm as unknown as {
      formData: {
        assignmentEntryIds?: number[];
      };
      mergedAssignmentEntryOptions: Array<{ code: number | string; description: string }>;
    };

    expect(vm.formData.assignmentEntryIds).toEqual([251]);
    expect(vm.mergedAssignmentEntryOptions).toContainEqual({
      code: 251,
      description: 'Yellow Assignment (9:00 AM - 5:00 PM)',
    });

    wrapper.unmount();
  });

  it('initializes assignment entry links with assignedUserIds for the selected user', async () => {
    vi.doMock('@/api-access/generated/shift/shift', () => ({
      postApiSchedulingShiftEntries: vi.fn(),
      postApiSchedulingShiftEntriesIdPublish: vi.fn(),
      postApiSchedulingShiftSeries: vi.fn(),
      postApiSchedulingShiftSeriesIdPublish: vi.fn(),
    }));
    vi.doMock('@/api-access/generated/users/users', buildUsersModuleMock);

    const { default: CalendarSchedulingAddResourceModal } =
      await import('@/modules/scheduling/CalendarSchedulingAddResourceModal.vue');

    const app = createModalTestApp();
    const locationsStore = useLocationsStore(app.pinia);
    locationsStore.setSelectedLocationId(12);

    const wrapper = mount(CalendarSchedulingAddResourceModal, {
      props: {
        initialAssignmentEntryId: 251,
        resource: {
          id: '3d6f0a75-0a77-4dd9-9f5a-f4d0a0bc4f62',
          type: 'user',
          title: 'Alex Alpha',
        },
        timeZone: 'America/Vancouver',
      },
      global: { plugins: app.mountPlugins },
      attachTo: document.body,
    });

    await flushPromises();

    const vm = wrapper.vm as unknown as {
      formData: {
        assignmentEntryLinks?: Array<{
          assignmentEntryId?: number;
          assignedUserIds?: string[];
          userIds?: string[];
        }>;
      };
    };

    expect(vm.formData.assignmentEntryLinks).toEqual([
      {
        assignmentEntryId: 251,
        assignedUserIds: ['3d6f0a75-0a77-4dd9-9f5a-f4d0a0bc4f62'],
      },
    ]);
    expect(vm.formData.assignmentEntryLinks?.[0]).not.toHaveProperty('userIds');

    wrapper.unmount();
  });

  it('sends assignedUserIds when saving a shift created from assignment and user context', async () => {
    const postEntryExecute = vi.fn().mockResolvedValue(undefined);
    const postEntry = vi.fn().mockReturnValue({
      data: { value: { id: 321 } },
      error: { value: null },
      execute: postEntryExecute,
    });

    vi.doMock('@/modules/scheduling/calendarSchedulingShiftApi', () =>
      buildShiftApiMock({ postEntry, postEntryPublish: vi.fn(), postSeries: vi.fn(), postSeriesPublish: vi.fn() }),
    );
    vi.doMock('@/api-access/generated/users/users', buildUsersModuleMock);

    const { default: CalendarSchedulingAddResourceModal } =
      await import('@/modules/scheduling/CalendarSchedulingAddResourceModal.vue');

    const app = createModalTestApp();
    const locationsStore = useLocationsStore(app.pinia);
    locationsStore.setSelectedLocationId(12);

    const wrapper = mount(CalendarSchedulingAddResourceModal, {
      props: {
        initialAssignmentEntryId: 251,
        missingShiftWarning: true,
        resource: {
          id: '3d6f0a75-0a77-4dd9-9f5a-f4d0a0bc4f62',
          type: 'user',
          title: 'Alex Alpha',
        },
        timeZone: 'America/Vancouver',
      },
      global: { plugins: app.mountPlugins },
      attachTo: document.body,
    });

    await flushPromises();
    expect(document.body.textContent).toContain(
      'Creating a shift here will also link the user to the selected assignment.',
    );
    expect(document.body.textContent).not.toContain('try again');

    const vm = wrapper.vm as unknown as {
      formData: {
        date?: string;
      };
      handleSave: () => Promise<void>;
      formErrors: Record<string, string>;
      apiError: string;
    };
    vm.formData.date = '2026-07-12';
    await vm.handleSave();

    expect(vm.formErrors).toEqual({});
    expect(vm.apiError).toBe('');
    expect(postEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        assignmentEntryLinks: [
          {
            assignmentEntryId: 251,
            assignedUserIds: ['3d6f0a75-0a77-4dd9-9f5a-f4d0a0bc4f62'],
          },
        ],
      }),
      expect.objectContaining({ options: { immediate: false } }),
    );
    expect(postEntry).toHaveBeenCalledTimes(1);
    const body = postEntry.mock.calls[0]?.[0];
    expect(body.userIds).toEqual(['3d6f0a75-0a77-4dd9-9f5a-f4d0a0bc4f62']);
    expect(body.assignmentEntryLinks).toEqual([
      {
        assignmentEntryId: 251,
        assignedUserIds: ['3d6f0a75-0a77-4dd9-9f5a-f4d0a0bc4f62'],
      },
    ]);
    expect(postEntryExecute).toHaveBeenCalled();

    wrapper.unmount();
  });

  it('uses the initial assignment event label when only an assignment id is preselected', async () => {
    vi.doMock('@/api-access/generated/shift/shift', () => ({
      postApiSchedulingShiftEntries: vi.fn(),
      postApiSchedulingShiftEntriesIdPublish: vi.fn(),
      postApiSchedulingShiftSeries: vi.fn(),
      postApiSchedulingShiftSeriesIdPublish: vi.fn(),
    }));
    vi.doMock('@/api-access/generated/users/users', buildUsersModuleMock);

    const { default: CalendarSchedulingAddResourceModal } =
      await import('@/modules/scheduling/CalendarSchedulingAddResourceModal.vue');

    const app = createModalTestApp();
    const locationsStore = useLocationsStore(app.pinia);
    locationsStore.setSelectedLocationId(12);

    const wrapper = mount(CalendarSchedulingAddResourceModal, {
      props: {
        initialAssignmentEntryId: 259,
        initialAssignmentEvents: [
          {
            id: 'scheduling.assignment-entry.259',
            type: 'scheduling.assignment',
            sourceModule: 'scheduling',
            title: 'Yellow Assignment',
            start: '2026-07-13T16:00:00Z',
            end: '2026-07-14T00:00:00Z',
            timeZoneId: 'America/Vancouver',
            metadata: {
              assignmentEntryId: '259',
            },
          } as never,
        ],
        resource: {
          id: '3d6f0a75-0a77-4dd9-9f5a-f4d0a0bc4f62',
          type: 'user',
          title: 'Alex Alpha',
        },
        timeZone: 'America/Vancouver',
      },
      global: { plugins: app.mountPlugins },
      attachTo: document.body,
    });

    await flushPromises();

    const vm = wrapper.vm as unknown as {
      mergedAssignmentEntryOptions: Array<{ code: number | string; description: string }>;
    };

    expect(vm.mergedAssignmentEntryOptions.find((option) => option.code === 259)?.description).toBe(
      'Yellow Assignment (9:00 AM - 5:00 PM)',
    );

    wrapper.unmount();
  });
});
