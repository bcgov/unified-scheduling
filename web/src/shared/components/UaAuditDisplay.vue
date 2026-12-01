<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { getApiUsersIdName } from '@/api-access/generated/users/users';
import type { UserNameResponse } from '@/api-access/generated/models/userNameResponse';
import { formatCalendarEventDate, formatCalendarTime } from '@/utils/date';
import { formatUserName } from '@/utils/user';

export interface AuditFields {
  createdById?: string | null;
  createdOn?: string | null;
  updatedById?: string | null;
  updatedOn?: string | null;
}

const props = withDefaults(
  defineProps<{
    audit: AuditFields;
    timeZone?: string;
    mode?: 'latest' | 'created' | 'updated';
  }>(),
  { mode: 'latest' },
);

const selectedAudit = computed(() =>
  props.mode === 'updated' || (props.mode === 'latest' && props.audit.updatedOn)
    ? { userId: props.audit.updatedById, date: props.audit.updatedOn }
    : { userId: props.audit.createdById, date: props.audit.createdOn },
);
const auditUser = ref<UserNameResponse>();
const isLoadingUserName = ref(false);
let userRequestSequence = 0;

watch(
  () => selectedAudit.value.userId,
  async (userId) => {
    const requestSequence = ++userRequestSequence;
    auditUser.value = undefined;
    isLoadingUserName.value = Boolean(userId);
    if (!userId) {
      return;
    }

    try {
      const { data, error, execute } = getApiUsersIdName(userId, { options: { immediate: false } });
      await execute();
      if (requestSequence === userRequestSequence && !error.value && data.value) {
        auditUser.value = data.value;
      }
    } finally {
      if (requestSequence === userRequestSequence) {
        isLoadingUserName.value = false;
      }
    }
  },
  { immediate: true },
);

const userName = computed(() => (auditUser.value && formatUserName(auditUser.value)) || 'Unknown user');
const dateTime = computed(() => {
  if (!selectedAudit.value.date) {
    return '';
  }

  const date = formatCalendarEventDate(selectedAudit.value.date, { timeZone: props.timeZone });
  const time = formatCalendarTime(selectedAudit.value.date, props.timeZone);
  return date && time ? `${date} at ${time}` : '';
});
</script>

<template>
  <span class="ua-audit-display">
    <span
      v-if="isLoadingUserName"
      class="ua-audit-display__spinner"
      role="progressbar"
      aria-label="Loading audit user name"
    />
    <span v-else>{{ userName }}</span>
    <span v-if="dateTime"> · {{ dateTime }}</span>
  </span>
</template>

<style scoped>
.ua-audit-display {
  color: var(--ua-text-secondary);
  font-style: italic;
}

.ua-audit-display__spinner {
  display: inline-block;
  box-sizing: border-box;
  width: 0.85em;
  height: 0.85em;
  vertical-align: middle;
  border: 2px solid currentColor;
  border-right-color: transparent;
  border-radius: 50%;
  animation: audit-spinner 0.8s linear infinite;
}

@keyframes audit-spinner {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .ua-audit-display__spinner {
    animation: none;
  }
}
</style>
