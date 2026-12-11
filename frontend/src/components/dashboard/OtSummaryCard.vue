<script setup lang="ts">
import type { SummaryOut } from "../../utils/main";
import { formatMinutes } from "../../utils/time";

defineProps<{
  summary: SummaryOut;
}>();

const emit = defineEmits<{
  "open-weekend": [];
}>();
</script>

<template>
  <section
    class="card card-ot-summary card-clickable"
    role="button"
    tabindex="0"
    aria-label="주말 시간외근무 추가"
    @click="emit('open-weekend')"
    @keydown.enter.prevent="emit('open-weekend')"
    @keydown.space.prevent="emit('open-weekend')"
  >
    <div class="stat-row stat-row--3 stat-row--ot">
      <div class="stat-item">
        <p class="stat-label">1형</p>
        <p class="stat-value">{{ formatMinutes(summary.weekExtra1) }}</p>
      </div>
      <div class="stat-item stat-item--divider">
        <p class="stat-label">2형</p>
        <p class="stat-value">{{ formatMinutes(summary.weekExtra2) }}</p>
      </div>
      <div class="stat-item stat-item--divider">
        <p class="stat-label">합계</p>
        <p class="stat-value">{{ formatMinutes(summary.weekExtraTotal) }}</p>
      </div>
    </div>
  </section>
</template>

<style scoped>
.card-clickable {
  cursor: pointer;
  transition: background-color 0.15s ease;
}

@media (hover: hover) and (pointer: fine) {
  .card-clickable:hover {
    background-color: var(--color-surface-muted);
  }
}
</style>
