<script setup lang="ts">
import UaRequiredIndicator from '@/shared/components/UaRequiredIndicator.vue';
import RRuleEditor from '@/components/recurrence/RRuleEditor.vue';
import UaFormGrid from '@/shared/components/UaFormGrid.vue';
import UaSelect from '@/shared/components/UaSelect.vue';
import UaTextField from '@/shared/components/UaTextField.vue';
import UaTextarea from '@/shared/components/UaTextarea.vue';
import { repeatOptions, type RepeatMode } from '@/modules/scheduling/calendarSchedulingShiftForm';
import { defaultEndTime, defaultStartTime, timeOptions } from '@/modules/scheduling/schedulingDateTime';
import { resolveSchedulingTimeZoneId } from '@/modules/scheduling/schedulingTimeZone';
import { expandSchedulingRecurrence } from '@/modules/scheduling/schedulingRecurrence';
import { useLocationsStore } from '@/stores/LocationsStore';
import { toUtcBusinessDate } from '@/utils/utcBusinessDate';
import type { SelectOption, SelectValue } from '@/types/select';
import { DateTime } from 'luxon';
import { computed, ref, watch } from 'vue';
import { useLeaveTypeOptions } from '../composables/useLeaveTypeOptions';

export type LeaveFormData = {
  userIds?: string[];
  locationId?: number | null;
  leaveType?: string | number | null;
  date?: string;
  allDay?: boolean;
  startTime?: string;
  /** Null preserves an intentionally absent entry end; undefined uses the creation default. */
  endTime?: string | null;
  repeatMode?: RepeatMode;
  recurrenceRule?: string | null;
  notes?: string | null;
};

export type EmployeeProps = {
  employeeOptions?: SelectOption[];
  loadingEmployees?: boolean;
};

export type LeaveTypeProps = {
  leaveTypeOptions?: SelectOption[];
};

const props = defineProps<
  {
    modelValue: LeaveFormData;
    disabled?: boolean;
    showEmployees?: boolean;
    showRequired?: boolean;
    showRepeat?: boolean;
    timeZoneId?: string;
  } & EmployeeProps &
    LeaveTypeProps
>();

const emit = defineEmits<{
  (event: 'update:modelValue', value: LeaveFormData): void;
  (event: 'validation-change', hasError: boolean): void;
}>();

const locationsStore = useLocationsStore();
const {
  filterLeaveTypeOptionsByDate,
  leaveTypeOptions: allLeaveTypeOptions,
  isLoadingLeaveTypes,
  leaveTypesError,
} = useLeaveTypeOptions();
const formErrors = ref<Record<string, string>>({});
const leaveTypesForSelectedDate = computed(() => filterLeaveTypeOptionsByDate(filterDate.value, props.timeZoneId));
const showRepeat = computed(() => props.showRepeat ?? true);
const filterDate = computed(() => {
  const date = props.modelValue.date;
  const zone = resolveSchedulingTimeZoneId(props.timeZoneId);
  if (!date) return DateTime.now().setZone(zone);
  const parsedDate = DateTime.fromISO(date, { zone });
  return parsedDate.isValid ? parsedDate : DateTime.now().setZone(zone);
});

const filteredLeaveTypeOptions = computed(() => props.leaveTypeOptions ?? leaveTypesForSelectedDate.value);
const displayedLeaveTypeOptions = computed(() => {
  const selected = allLeaveTypeOptions.value.find(
    (option) => Number(option.code) === Number(props.modelValue.leaveType),
  );
  if (!selected || filteredLeaveTypeOptions.value.some((option) => Number(option.code) === Number(selected.code))) {
    return filteredLeaveTypeOptions.value;
  }
  return [...filteredLeaveTypeOptions.value, { ...selected, props: { disabled: true } }];
});
const leaveTypeError = computed(() => {
  if (
    props.modelValue.leaveType != null &&
    props.modelValue.leaveType !== '' &&
    !filteredLeaveTypeOptions.value.some((option) => Number(option.code) === Number(props.modelValue.leaveType))
  ) {
    return 'The selected leave type is not active for this date. Select an active leave type.';
  }
  return '';
});
const leaveTypeRecurrenceError = computed(() => {
  if ((props.modelValue.repeatMode ?? 'never') !== 'custom' || !props.modelValue.recurrenceRule) return '';
  const selectedLeaveType = allLeaveTypeOptions.value.find(
    (option) => Number(option.code) === Number(props.modelValue.leaveType),
  );
  const expiryDate = toUtcBusinessDate(selectedLeaveType?.expiryDateUtc);
  const startDate = props.modelValue.date;
  if (!expiryDate || !startDate) return '';
  const zone = resolveSchedulingTimeZoneId(props.timeZoneId);
  const recurrenceStart = DateTime.fromISO(startDate, { zone }).startOf('day');
  const expiryDateLocal = DateTime.fromISO(expiryDate, { zone }).startOf('day');
  if (!recurrenceStart.isValid || !expiryDateLocal.isValid) return '';
  const occurrences = expandSchedulingRecurrence(
    recurrenceStart,
    recurrenceStart.diff(recurrenceStart),
    props.modelValue.recurrenceRule,
  );
  if (!occurrences.some((occurrence) => occurrence.start >= expiryDateLocal)) return '';
  return `This leave type expires ${expiryDateLocal.toFormat('LLLL d, yyyy')} before the recurrence ends.`;
});
const hasValidationError = computed(() => Boolean(leaveTypeError.value || leaveTypeRecurrenceError.value));

watch(hasValidationError, (hasError) => emit('validation-change', hasError), { immediate: true });

const updateField = (field: keyof LeaveFormData, value: string | string[] | number | boolean | null | undefined) => {
  emit('update:modelValue', { ...props.modelValue, [field]: value });
};

const updateSelectField = (field: 'startTime' | 'endTime', value: SelectValue | undefined) => {
  const time = typeof value === 'string' ? value : undefined;
  updateField(field, field === 'endTime' && value === null ? null : time);
};

const updateRepeatMode = (value: SelectValue | undefined) => {
  const repeatMode = value === 'custom' ? 'custom' : 'never';
  emit('update:modelValue', {
    ...props.modelValue,
    repeatMode,
    ...(repeatMode === 'never' ? { recurrenceRule: null } : {}),
  });
};

watch(
  () => props.modelValue.date,
  () => {
    const currentLeaveType = props.modelValue.leaveType;
    const selectedOptionIsActive =
      currentLeaveType != null &&
      filteredLeaveTypeOptions.value.some((option) => Number(option.code) === Number(currentLeaveType));
    if (currentLeaveType != null && !selectedOptionIsActive) {
      updateField('leaveType', null);
    }
  },
);

const updateRecurrenceRule = (value: string | null) => {
  emit('update:modelValue', { ...props.modelValue, recurrenceRule: value });
};

const updateEmployees = (value: SelectValue | undefined) => {
  updateField('userIds', Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);
};
</script>

<template>
  <UaFormGrid>
    <label v-if="showEmployees" class="user-leave__label" for="user-leave-employee">
      Employee(s)<UaRequiredIndicator v-if="showRequired" />
    </label>
    <div v-if="showEmployees" class="user-leave__field">
      <UaSelect
        id="user-leave-employee"
        :model-value="modelValue.userIds"
        aria-label="Employee(s)"
        :aria-required="showRequired || undefined"
        :items="employeeOptions ?? []"
        :error="Boolean(formErrors.userIds)"
        :disabled="disabled || loadingEmployees"
        :loading="loadingEmployees"
        multiple
        chips
        closable-chips
        clearable
        @update:model-value="updateEmployees"
      />
      <p v-if="formErrors.userIds" class="user-leave__field-error">{{ formErrors.userIds }}</p>
    </div>

    <label class="user-leave__label" for="user-leave-location">
      Location<UaRequiredIndicator v-if="showRequired" />
    </label>
    <UaSelect
      id="user-leave-location"
      :model-value="modelValue.locationId"
      :items="locationsStore.selectOptions"
      :disabled="disabled"
      placeholder="Select a location"
      aria-label="Location"
      :aria-required="showRequired || undefined"
      @update:model-value="(value) => updateField('locationId', typeof value === 'number' ? value : null)"
    />

    <label class="user-leave__label" for="user-leave-type">
      Leave Type<UaRequiredIndicator v-if="showRequired" />
    </label>
    <div class="user-leave__field">
      <UaSelect
        id="user-leave-type"
        :model-value="modelValue.leaveType"
        :items="displayedLeaveTypeOptions"
        :loading="isLoadingLeaveTypes"
        :error="Boolean(leaveTypesError)"
        :disabled="disabled || isLoadingLeaveTypes"
        placeholder="Select a leave type"
        aria-label="Leave Type"
        :aria-required="showRequired || undefined"
        @update:model-value="
          (value: SelectValue | undefined) =>
            updateField('leaveType', typeof value === 'string' || typeof value === 'number' ? value : null)
        "
      />
      <p v-if="leaveTypesError" class="user-leave__field-error">{{ leaveTypesError }}</p>
      <p v-if="leaveTypeError" class="user-leave__field-error" role="alert">{{ leaveTypeError }}</p>
      <p v-if="leaveTypeRecurrenceError" class="user-leave__field-error" role="alert">
        {{ leaveTypeRecurrenceError }}
      </p>
    </div>

    <label class="user-leave__label" for="user-leave-date">Date<UaRequiredIndicator v-if="showRequired" /></label>
    <UaTextField
      id="user-leave-date"
      label=""
      :required="showRequired"
      type="date"
      :model-value="modelValue.date"
      :error-messages="formErrors.date"
      :disabled="disabled"
      @update:model-value="(value: string) => updateField('date', value)"
    />

    <template v-if="showRepeat">
      <label class="user-leave__label" for="user-leave-repeat">Repeat</label>
      <UaSelect
        id="user-leave-repeat"
        :model-value="modelValue.repeatMode ?? 'never'"
        aria-label="Repeat"
        :items="repeatOptions"
        :disabled="disabled"
        @update:model-value="updateRepeatMode"
      />

      <RRuleEditor
        v-if="(modelValue.repeatMode ?? 'never') === 'custom'"
        id-prefix="user-leave-recurrence"
        :model-value="modelValue.recurrenceRule ?? null"
        :start-date="modelValue.date ?? null"
        :disabled="disabled"
        :show-required="showRequired"
        use-parent-grid
        @update:model-value="updateRecurrenceRule"
      />
      <template v-else>
        <span aria-hidden="true"></span>
        <p class="user-leave__helper-text">This leave will not repeat.</p>
      </template>
    </template>

    <label class="user-leave__label" for="user-leave-all-day">All day</label>
    <v-switch
      id="user-leave-all-day"
      :model-value="modelValue.allDay ?? false"
      aria-label="All day"
      color="primary"
      hide-details
      :disabled="disabled"
      @update:model-value="(value) => updateField('allDay', Boolean(value))"
    />

    <template v-if="!modelValue.allDay">
      <span id="user-leave-time-label" class="user-leave__label">Time</span>
      <div class="user-leave__time-fields" aria-labelledby="user-leave-time-label">
        <div class="user-leave__field">
          <span class="user-leave__time-caption">Start<UaRequiredIndicator v-if="showRequired" /></span>
          <UaSelect
            :model-value="modelValue.startTime ?? defaultStartTime"
            aria-label="Start Time"
            :aria-required="showRequired || undefined"
            :items="timeOptions"
            :error="Boolean(formErrors.startTime)"
            :disabled="disabled"
            @update:model-value="(value: SelectValue | undefined) => updateSelectField('startTime', value)"
          />
          <p v-if="formErrors.startTime" class="user-leave__field-error">{{ formErrors.startTime }}</p>
        </div>
        <div class="user-leave__field">
          <!-- The API allows a nullable entry end time, but requires it for a series. -->
          <span class="user-leave__time-caption">
            End<UaRequiredIndicator v-if="showRequired && modelValue.repeatMode === 'custom'" />
          </span>
          <UaSelect
            :model-value="modelValue.endTime === undefined ? defaultEndTime : modelValue.endTime"
            aria-label="End Time"
            :aria-required="(showRequired && modelValue.repeatMode === 'custom') || undefined"
            :items="timeOptions"
            :error="Boolean(formErrors.endTime)"
            :disabled="disabled"
            @update:model-value="(value: SelectValue | undefined) => updateSelectField('endTime', value)"
          />
          <p v-if="formErrors.endTime" class="user-leave__field-error">{{ formErrors.endTime }}</p>
        </div>
      </div>
    </template>

    <UaTextarea
      id="user-leave-notes"
      :model-value="modelValue.notes ?? ''"
      label="Notes"
      :disabled="disabled"
      @update:model-value="(value: string) => updateField('notes', value)"
    />
  </UaFormGrid>
</template>

<style scoped>
.user-leave__time-fields {
  display: grid;
  gap: var(--ua-spacing-md);
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.user-leave__field {
  min-width: 0;
}

.user-leave__label {
  color: var(--ua-text-primary);
  font-size: var(--ua-font-size-lg);
  font-weight: var(--ua-font-weight-bold);
}

.user-leave__time-caption {
  color: var(--ua-text-secondary);
  display: block;
  font-size: var(--ua-font-size-sm);
}

.user-leave__field-error {
  color: rgb(var(--v-theme-error));
  font-size: var(--ua-font-size-sm);
  margin: var(--ua-spacing-xs) 0 0;
}

.user-leave__helper-text {
  color: var(--ua-text-secondary);
  margin: 0;
}

@media (max-width: 640px) {
  .user-leave__time-fields {
    grid-template-columns: 1fr;
  }
}
</style>
