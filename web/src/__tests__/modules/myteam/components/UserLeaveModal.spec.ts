import { createTestApp } from '@/__tests__/helpers/createTestApp';
import { server } from '@/__tests__/mocks/server';
import type { LeaveFormData } from '@/modules/leave/components/LeaveForm.vue';
import UserLeaveModal from '@/modules/myteam/components/UserLeaveModal.vue';
import { useLocationsStore } from '@/stores/LocationsStore';
import { flushPromises, mount } from '@vue/test-utils';
import { http, HttpResponse } from 'msw';
import { defineComponent } from 'vue';
import { describe, expect, it, vi } from 'vitest';

const UaModalStub = defineComponent({
  name: 'UaModal',
  template: '<div><slot /><slot name="actions" /></div>',
});

const UaBtnStub = defineComponent({
  name: 'UaBtn',
  emits: ['click'],
  template: '<button @click="$emit(\'click\')"><slot /></button>',
});

const LeaveFormStub = defineComponent({
  name: 'LeaveFormComponent',
  props: ['modelValue'],
  emits: ['update:modelValue'],
  template: '<div data-test="form">{{ JSON.stringify(modelValue) }}</div>',
});

const entry = {
  id: 42,
  title: 'Leave',
  userIds: ['current-user'],
  leaveTypeId: 9,
  startAtUtc: '2026-06-10T17:00:00Z',
  endAtUtc: '2026-06-10T18:00:00Z',
  timeZoneId: 'America/Vancouver',
  notes: 'Latest server note',
  locationId: 3,
  leaveSeriesId: 77,
};

async function mountModal(
  scope?: 'event' | 'series',
  selectedEntry: (Omit<typeof entry, 'endAtUtc'> & { endAtUtc: string | null }) | null = entry,
  homeLocationId: number | null = 3,
) {
  const app = await createTestApp({ loadConfig: false });
  const locationsStore = useLocationsStore(app.pinia);
  locationsStore.entities = [
    { id: 3, name: 'Vancouver', timezone: 'America/Vancouver' },
    { id: 8, name: 'Edmonton', timezone: 'America/Edmonton' },
    { id: 9, name: 'Toronto', timezone: 'America/Toronto' },
  ];
  locationsStore.setSelectedLocationId('9');
  return mount(UserLeaveModal, {
    props: {
      user: { id: 'current-user', homeLocationId } as never,
      scope,
      entry: selectedEntry,
    },
    global: {
      plugins: app.mountPlugins,
      stubs: {
        UaModal: UaModalStub,
        UaBtn: UaBtnStub,
        UaAlert: true,
        LeaveFormComponent: LeaveFormStub,
      },
    },
  });
}

describe('UserLeaveModal', () => {
  it.each([
    { startAtUtc: '2026-06-10T17:00:00Z', endAtUtc: '2026-06-10T18:00:00Z', endTime: '11:00', locationId: 3 },
    { startAtUtc: '2026-06-10T17:00:00Z', endAtUtc: null, endTime: null, locationId: 3 },
    { startAtUtc: '2026-06-11T02:00:00Z', endAtUtc: null, endTime: null, locationId: null },
  ])(
    'preserves the loaded location and times when saving unrelated changes ($startAtUtc, $endAtUtc)',
    async ({ startAtUtc, endAtUtc, endTime, locationId }) => {
      const loadedEntry = { ...entry, startAtUtc, endAtUtc, locationId };
      let saved: unknown;
      server.use(
        http.get('*/api/scheduling/leave/entries/42', () => HttpResponse.json(loadedEntry)),
        http.put('*/api/scheduling/leave/entries/42', async ({ request }) => {
          saved = await request.json();
          return HttpResponse.json(loadedEntry);
        }),
      );
      const wrapper = await mountModal(
        'event',
        {
          ...entry,
          locationId: 9,
          timeZoneId: 'America/Toronto',
          notes: 'Stale note',
        },
        8,
      );
      await vi.waitFor(() => expect(wrapper.get('[data-test="form"]').text()).toContain('Latest server note'));
      expect(wrapper.get('[data-test="form"]').text()).not.toContain('Stale note');
      const form = wrapper.getComponent(LeaveFormStub);
      const modelValue = form.props('modelValue') as LeaveFormData;
      expect(modelValue.endTime).toBe(endTime);
      form.vm.$emit('update:modelValue', { ...modelValue, notes: 'Edited unrelated notes' });
      await flushPromises();
      await wrapper
        .findAll('button')
        .find((button) => button.text() === 'Save')!
        .trigger('click');
      await vi.waitFor(() =>
        expect(saved).toMatchObject({
          notes: 'Edited unrelated notes',
          leaveTypeId: 9,
          leaveSeriesId: 77,
          locationId,
          timeZoneId: loadedEntry.timeZoneId,
          startAtUtc,
          endAtUtc,
        }),
      );
      await vi.waitFor(() => expect(wrapper.emitted('save')).toHaveLength(1));
      wrapper.unmount();
    },
  );

  it('preserves the timed parent date, hours and recurrence when editing notes through an all-day exception', async () => {
    const series = {
      ...entry,
      id: 77,
      allDay: false,
      leaveDate: null,
      startAtUtc: '2026-06-02T02:00:00Z',
      endAtUtc: '2026-06-02T04:00:00Z',
      recurrenceRule: 'FREQ=WEEKLY;COUNT=4',
    };
    const exception = {
      ...entry,
      locationId: 8,
      timeZoneId: 'America/Edmonton',
      allDay: true,
      leaveDate: '2026-06-15',
    };
    let saved: unknown;
    server.use(
      http.get('*/api/scheduling/leave/series/77', () => HttpResponse.json(series)),
      http.put('*/api/scheduling/leave/series/77', async ({ request }) => {
        saved = await request.json();
        return HttpResponse.json(series);
      }),
    );
    const wrapper = await mountModal('series', exception);
    const form = wrapper.getComponent(LeaveFormStub);
    await vi.waitFor(() =>
      expect(form.props('modelValue')).toMatchObject({
        date: '2026-06-01',
        allDay: false,
        startTime: '19:00',
        endTime: '21:00',
        recurrenceRule: series.recurrenceRule,
      }),
    );
    form.vm.$emit('update:modelValue', { ...form.props('modelValue'), notes: 'Updated notes' });
    await flushPromises();
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Save')!
      .trigger('click');

    await vi.waitFor(() =>
      expect(saved).toMatchObject({
        allDay: false,
        startAtUtc: series.startAtUtc,
        endAtUtc: series.endAtUtc,
        locationId: series.locationId,
        timeZoneId: 'America/Vancouver',
        recurrenceRule: series.recurrenceRule,
        notes: 'Updated notes',
      }),
    );
    expect(saved).not.toHaveProperty('leaveDate');
    wrapper.unmount();
  });

  it.each([
    {
      location: 'the employee home location',
      homeLocationId: 3,
      request: {
        locationId: 3,
        timeZoneId: 'America/Vancouver',
        startAtUtc: '2026-06-10T16:00:00Z',
        endAtUtc: '2026-06-11T00:00:00Z',
      },
    },
    {
      location: 'the global location when the employee has no home location',
      homeLocationId: null,
      request: {
        locationId: 9,
        timeZoneId: 'America/Toronto',
        startAtUtc: '2026-06-10T13:00:00Z',
        endAtUtc: '2026-06-10T21:00:00Z',
      },
    },
  ])('creates leave at $location', async ({ homeLocationId, request: expectedRequest }) => {
    let saved: unknown;
    let requestedEntry = false;
    let requestedSeries = false;
    server.use(
      http.get('*/api/scheduling/leave/entries/:id', () => {
        requestedEntry = true;
        return HttpResponse.json(entry);
      }),
      http.get('*/api/scheduling/leave/series/:id', () => {
        requestedSeries = true;
        return HttpResponse.json({});
      }),
      http.post('*/api/scheduling/leave/entries', async ({ request }) => {
        saved = await request.json();
        return HttpResponse.json(entry);
      }),
    );
    const wrapper = await mountModal(undefined, null, homeLocationId);
    await flushPromises();
    expect(requestedEntry).toBe(false);
    expect(requestedSeries).toBe(false);
    const form = wrapper.getComponent(LeaveFormStub);
    const modelValue = form.props('modelValue') as LeaveFormData;
    expect(modelValue.startTime).toBe('09:00');
    expect(modelValue.endTime).toBe('17:00');
    form.vm.$emit('update:modelValue', { ...modelValue, date: '2026-06-10', leaveType: 9 });
    await flushPromises();
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Save')!
      .trigger('click');
    await vi.waitFor(() => expect(saved).toMatchObject(expectedRequest));
    await vi.waitFor(() => expect(wrapper.emitted('save')).toHaveLength(1));
    wrapper.unmount();
  });
});
