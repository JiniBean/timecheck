<script setup lang="ts">
import { computed, toRef } from "vue";
import type { WeekDay } from "../../types/dashboard";
import { useDialogKeyboard } from "../../composables/useDialogKeyboard";
import { shiftDateKey } from "../../utils/weekNav";

const props = defineProps<{
  open: boolean;
  weekStart: string;
  weekendDays: WeekDay[];
}>();

const emit = defineEmits<{
  "update:open": [value: boolean];
  add: [workDate: string];
  delete: [workDate: string];
}>();

const satDate = computed(() => (props.weekStart ? shiftDateKey(props.weekStart, 5) : ""));
const sunDate = computed(() => (props.weekStart ? shiftDateKey(props.weekStart, 6) : ""));

const hasSat = computed(() => props.weekendDays.some((day) => day.workDate === satDate.value));
const hasSun = computed(() => props.weekendDays.some((day) => day.workDate === sunDate.value));

function closeSheet() {
  emit("update:open", false);
}

function toggleDay(workDate: string, exists: boolean) {
  if (!workDate) {
    return;
  }
  if (exists) {
    emit("delete", workDate);
  } else {
    emit("add", workDate);
  }
}

function formatShortDate(dateKey: string): string {
  if (!dateKey) {
    return "";
  }
  const [, month, day] = dateKey.split("-");
  return `${Number(month)}/${Number(day)}`;
}

useDialogKeyboard({
  open: toRef(props, "open"),
  onClose: closeSheet,
});
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="modal-backdrop" @click.self="closeSheet">
      <div class="modal-panel weekend-sheet" role="dialog" aria-modal="true" aria-label="주말 시간외근무 관리">
        <h3 class="sheet-title">주말 시간외근무</h3>
        <div class="day-list">
          <div class="day-item">
            <span class="day-label">토요일 ({{ formatShortDate(satDate) }})</span>
            <button
              type="button"
              class="button"
              :class="hasSat ? 'button-danger' : 'button-primary'"
              @click="toggleDay(satDate, hasSat)"
            >
              {{ hasSat ? "삭제" : "추가" }}
            </button>
          </div>
          <div class="day-item">
            <span class="day-label">일요일 ({{ formatShortDate(sunDate) }})</span>
            <button
              type="button"
              class="button"
              :class="hasSun ? 'button-danger' : 'button-primary'"
              @click="toggleDay(sunDate, hasSun)"
            >
              {{ hasSun ? "삭제" : "추가" }}
            </button>
          </div>
        </div>

        <div class="sheet-actions">
          <button type="button" class="button button-outline" @click="closeSheet">닫기</button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 200;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background-color: var(--color-overlay);
}

.modal-panel {
  background-color: var(--color-surface);
  border-radius: 16px;
  padding: 16px;
  box-shadow: 0 -4px 24px var(--color-shadow-modal);
  max-height: min(88dvh, 560px);
  overflow-y: auto;
}

.weekend-sheet {
  width: min(340px, calc(100vw - 32px));
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.sheet-title {
  margin: 0;
  font-size: var(--font-lg);
  font-weight: var(--weight-bold);
  color: var(--color-text);
}

.sheet-desc {
  margin: -6px 0 0;
  font-size: var(--font-sm);
  color: var(--color-text-muted);
  line-height: 1.4;
}

.day-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.day-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 12px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-surface);
}

.day-label {
  font-size: var(--font-base);
  font-weight: var(--weight-semibold);
  color: var(--color-text);
}

.sheet-actions {
  display: flex;
  justify-content: flex-end;
  margin-top: 2px;
}

.button-danger {
  color: var(--color-danger, #dc2626);
  border: 1px solid var(--color-danger, #dc2626);
  background: transparent;
}
</style>
