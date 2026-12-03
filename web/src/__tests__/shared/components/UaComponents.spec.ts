import type { UserResponse } from '@/api-access/generated/models/userResponse';
import UaAlert from '@/shared/components/UaAlert.vue';
import UaAutocomplete from '@/shared/components/UaAutocomplete.vue';
import UaAuditDisplay from '@/shared/components/UaAuditDisplay.vue';
import UaCard from '@/shared/components/UaCard.vue';
import UaDisplayField from '@/shared/components/UaDisplayField.vue';
import UaFormGrid from '@/shared/components/UaFormGrid.vue';
import UaModal from '@/shared/components/UaModal.vue';
import UaPageHeader from '@/shared/components/UaPageHeader.vue';
import UaPlaceholderPage from '@/shared/components/UaPlaceholderPage.vue';
import UaTextField from '@/shared/components/UaTextField.vue';
import { useUsersStore } from '@/stores/Users';
import { flushPromises, mount } from '@vue/test-utils';
import type { Pinia } from 'pinia';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createVuetify } from 'vuetify';
import { http, HttpResponse } from 'msw';
import { server } from '../../mocks/server';
import { createTestApp } from '../../helpers/createTestApp';

describe('UaPageHeader', () => {
  it('renders title text', () => {
    const wrapper = mount(UaPageHeader, { props: { title: 'My Page' } });
    expect(wrapper.text()).toContain('My Page');
  });

  it('renders action slot when provided', () => {
    const wrapper = mount(UaPageHeader, {
      props: { title: 'My Page' },
      slots: { actions: '<button>Click</button>' },
    });
    expect(wrapper.text()).toContain('Click');
  });
});

describe('UaAuditDisplay', () => {
  const storedUser: UserResponse = {
    id: 'user-2',
    firstName: 'Taylor',
    lastName: 'Ng',
    idirName: 'tng',
    isEnabled: true,
    email: 'taylor.ng@example.com',
    gender: 'Other',
    employeeNumber: '2',
  };
  let pinia: Pinia;

  beforeEach(async () => {
    ({ pinia } = await createTestApp({ loadConfig: false }));
  });

  it('formats a user from the store without requesting user data', async () => {
    useUsersStore(pinia).allUsers = [{ ...storedUser, firstName: '', lastName: '' }];
    let requestedUserData = false;
    server.use(
      http.get(/\/api\/users(?:\/.*)?$/, () => {
        requestedUserData = true;
        return new HttpResponse(null, { status: 404 });
      }),
    );
    const wrapper = mount(UaAuditDisplay, {
      props: { audit: { createdById: storedUser.id } },
      global: { plugins: [pinia] },
    });

    expect(wrapper.text()).toBe('tng');
    await flushPromises();
    expect(requestedUserData).toBe(false);
  });

  it('requests only the selected user name when the user is missing from the store', async () => {
    useUsersStore(pinia).allUsers = [storedUser];
    const requestedUsers: string[] = [];
    server.use(
      http.get('*/api/users', () => {
        requestedUsers.push('all users');
        return HttpResponse.json([]);
      }),
      http.get('*/api/users/:id/name', ({ params }) => {
        requestedUsers.push(String(params.id));
        return HttpResponse.json({ firstName: 'Jane', lastName: 'Smith' });
      }),
    );
    const wrapper = mount(UaAuditDisplay, {
      props: { audit: { createdById: 'user-1' } },
      global: { plugins: [pinia] },
    });

    await vi.waitFor(() => expect(wrapper.text()).toBe('Jane Smith'));
    expect(requestedUsers).toEqual(['user-1']);
  });

  it.each([
    { mode: undefined, name: 'Taylor Ng', time: '10:30 AM' },
    { mode: 'created', name: 'Jane Smith', time: '9:00 AM' },
    { mode: 'updated', name: 'Taylor Ng', time: '10:30 AM' },
  ] as const)(
    'displays the selected audit user and timestamp in the requested time zone ($mode)',
    async ({ mode, name, time }) => {
      server.use(
        http.get('*/api/users/:id/name', ({ params }) =>
          HttpResponse.json(
            params.id === 'user-1' ? { firstName: 'Jane', lastName: 'Smith' } : { firstName: 'Taylor', lastName: 'Ng' },
          ),
        ),
      );
      const wrapper = mount(UaAuditDisplay, {
        props: {
          audit: {
            createdById: 'user-1',
            createdOn: '2026-08-11T16:00:00Z',
            updatedById: 'user-2',
            updatedOn: '2026-08-11T17:30:00Z',
          },
          mode,
          timeZone: 'America/Vancouver',
        },
        global: { plugins: [pinia] },
      });
      await flushPromises();

      expect(wrapper.text()).toContain(name);
      expect(wrapper.text()).toContain(`August 11, 2026 at ${time}`);
    },
  );

  it('displays Unknown user when the selected audit user ID is absent', () => {
    const wrapper = mount(UaAuditDisplay, {
      props: {
        audit: {
          createdById: null,
          createdOn: '2026-08-11T16:00:00Z',
        },
        timeZone: 'America/Vancouver',
      },
      global: { plugins: [pinia] },
    });

    expect(wrapper.text()).toContain('Unknown user');
  });

  it.each([
    { outcome: 'returns 404', response: () => HttpResponse.json({ title: 'Not Found' }, { status: 404 }) },
    { outcome: 'returns blank names', response: () => HttpResponse.json({ firstName: '', lastName: '' }) },
  ])('displays Unknown user when the name lookup $outcome', async ({ response }) => {
    let lookupRequested = false;
    server.use(
      http.get('*/api/users/audit-user/name', () => {
        lookupRequested = true;
        return response();
      }),
    );
    const wrapper = mount(UaAuditDisplay, {
      props: { audit: { createdById: 'audit-user' } },
      global: { plugins: [pinia] },
    });

    await vi.waitFor(() => expect(lookupRequested).toBe(true));
    await flushPromises();

    expect(wrapper.text()).toBe('Unknown user');
  });

  it.each(['API', 'store'])('keeps the current %s name when an earlier lookup finishes', async (source) => {
    if (source === 'store') {
      useUsersStore(pinia).allUsers = [storedUser];
    }
    let firstLookupStarted = false;
    let secondLookupStarted = false;
    let completeFirstLookup!: () => void;
    const pendingFirstLookup = new Promise<void>((resolve) => {
      completeFirstLookup = resolve;
    });
    server.use(
      http.get('*/api/users/user-1/name', async () => {
        firstLookupStarted = true;
        await pendingFirstLookup;
        return HttpResponse.json({ firstName: 'Jane', lastName: 'Smith' });
      }),
      http.get('*/api/users/user-2/name', () => {
        secondLookupStarted = true;
        return HttpResponse.json({ firstName: 'Taylor', lastName: 'Ng' });
      }),
    );
    const wrapper = mount(UaAuditDisplay, {
      props: { audit: { createdById: 'user-1' } },
      global: { plugins: [pinia] },
    });

    try {
      await vi.waitFor(() => expect(firstLookupStarted).toBe(true));
      await wrapper.setProps({ audit: { createdById: 'user-2' } });
      await vi.waitFor(() => expect(wrapper.text()).toBe('Taylor Ng'));
    } finally {
      completeFirstLookup();
      await flushPromises();
    }

    expect(wrapper.text()).toBe('Taylor Ng');
    expect(secondLookupStarted).toBe(source === 'API');
  });
});

describe('UaCard', () => {
  it('renders without header when no title', () => {
    const wrapper = mount(UaCard, { slots: { default: '<p>Body</p>' } });
    expect(wrapper.find('.ua-card__header').exists()).toBe(false);
    expect(wrapper.text()).toContain('Body');
  });

  it('renders header when title is provided', () => {
    const wrapper = mount(UaCard, {
      props: { title: 'Card Title' },
      slots: { default: '<p>Content</p>' },
    });
    expect(wrapper.find('.ua-card__header').exists()).toBe(true);
    expect(wrapper.text()).toContain('Card Title');
    expect(wrapper.text()).toContain('Content');
  });
});

describe('UaFormGrid', () => {
  it('renders slot content in a grid', () => {
    const wrapper = mount(UaFormGrid, {
      slots: { default: '<label>Name</label><input />' },
    });
    expect(wrapper.find('.ua-form-grid').exists()).toBe(true);
    expect(wrapper.text()).toContain('Name');
  });
});

describe('UaDisplayField', () => {
  it('renders label and value text', () => {
    const wrapper = mount(UaDisplayField, {
      props: { label: 'Location', value: 'Headquarters' },
    });

    expect(wrapper.find('.ua-form-label').text()).toBe('Location');
    expect(wrapper.find('.ua-display-field__value').text()).toBe('Headquarters');
  });

  it('renders the empty fallback when value is blank', () => {
    const wrapper = mount(UaDisplayField, {
      props: { label: 'Notes', value: '', emptyText: 'None' },
    });

    expect(wrapper.find('.ua-display-field__value').text()).toBe('None');
  });
});

// TODO: Previously used top-level `await createTestApp()` inside `async describe` which works
// with happy-dom but is not idiomatic. Use `beforeAll` for clarity and portability.
describe('UaTextField', () => {
  let vuetify: ReturnType<typeof createVuetify>;
  beforeAll(async () => {
    ({ vuetify } = await createTestApp());
  });

  it('renders label and input', () => {
    const wrapper = mount(UaTextField, {
      props: { label: 'Email', id: 'email-field' },
      global: { plugins: [vuetify] },
    });
    expect(wrapper.text()).toContain('Email');
    expect(wrapper.find('label.ua-form-label').attributes('for')).toBe('email-field');
  });
});

describe('UaAlert', () => {
  let vuetify: ReturnType<typeof createVuetify>;
  beforeAll(async () => {
    ({ vuetify } = await createTestApp());
  });

  it('renders alert content', () => {
    const wrapper = mount(UaAlert, {
      props: { type: 'error' },
      slots: { default: 'Something went wrong' },
      global: { plugins: [vuetify] },
    });
    expect(wrapper.text()).toContain('Something went wrong');
  });
});

describe('UaAutocomplete', () => {
  let vuetify: ReturnType<typeof createVuetify>;
  beforeAll(async () => {
    ({ vuetify } = await createTestApp());
  });

  it('renders provided items and emits update:search', async () => {
    const wrapper = mount(UaAutocomplete, {
      props: {
        items: [{ code: '1', description: 'Jane Doe' }],
        modelValue: null,
        label: 'Actor',
      },
      global: { plugins: [vuetify] },
    });

    await wrapper.findComponent({ name: 'VAutocomplete' }).vm.$emit('update:search', 'jan');
    expect(wrapper.emitted('update:search')?.[0]).toEqual(['jan']);
    expect(wrapper.findComponent({ name: 'VAutocomplete' }).props('noFilter')).toBe(true);
    expect(wrapper.findComponent({ name: 'VAutocomplete' }).props('autocomplete')).toBe('on');
    expect(wrapper.findComponent({ name: 'VAutocomplete' }).props('clearOnSelect')).toBe(true);
  });

  it('allows browser autocomplete to be disabled', () => {
    const wrapper = mount(UaAutocomplete, {
      props: {
        items: [{ code: '1', description: 'Jane Doe' }],
        browserAutocomplete: 'off',
      },
      global: { plugins: [vuetify] },
    });

    expect(wrapper.findComponent({ name: 'VAutocomplete' }).props('autocomplete')).toBe('off');
  });

  it('supports client-side filtering when requested', () => {
    const wrapper = mount(UaAutocomplete, {
      props: {
        items: [{ code: '1', description: 'Jane Doe' }],
        clientFilter: true,
      },
      global: { plugins: [vuetify] },
    });

    expect(wrapper.findComponent({ name: 'VAutocomplete' }).props('noFilter')).toBe(false);
  });
});

describe('UaPlaceholderPage', () => {
  it('renders title and default description', () => {
    const wrapper = mount(UaPlaceholderPage, {
      props: { title: 'Coming Soon Feature' },
    });
    expect(wrapper.text()).toContain('Coming Soon Feature');
    expect(wrapper.text()).toContain('This feature is coming soon.');
  });

  it('renders custom description', () => {
    const wrapper = mount(UaPlaceholderPage, {
      props: { title: 'Search', description: 'Under construction' },
    });
    expect(wrapper.text()).toContain('Under construction');
  });
});

describe('UaModal', () => {
  let vuetify: ReturnType<typeof createVuetify>;
  beforeAll(async () => {
    ({ vuetify } = await createTestApp());
  });

  it('renders modal with title', () => {
    // v-dialog requires visualViewport which is unavailable in happy-dom.
    // We test the inner component structure by disabling teleport.
    const wrapper = mount(UaModal, {
      props: { title: 'Edit User' },
      slots: { default: '<p>Form content</p>' },
      global: {
        plugins: [vuetify],
        stubs: { VDialog: { template: '<div><slot /></div>' } },
      },
    });
    expect(wrapper.text()).toContain('Edit User');
    expect(wrapper.text()).toContain('Form content');
    expect(wrapper.find('.ua-modal__close-btn').exists()).toBe(true);
  });

  it('renders secondary header slot between alerts and body', () => {
    const wrapper = mount(UaModal, {
      props: { title: 'Edit User' },
      slots: {
        alerts: '<div class="test-alert">Alert content</div>',
        'secondary-header': '<div class="test-secondary-header">Secondary header</div>',
        default: '<div class="test-body">Form content</div>',
      },
      global: {
        plugins: [vuetify],
        stubs: { VDialog: { template: '<div><slot /></div>' } },
      },
    });

    const modalText = wrapper.text();
    expect(modalText.indexOf('Alert content')).toBeLessThan(modalText.indexOf('Secondary header'));
    expect(modalText.indexOf('Secondary header')).toBeLessThan(modalText.indexOf('Form content'));
    expect(wrapper.find('.ua-modal__secondary-header').exists()).toBe(true);
  });
});
