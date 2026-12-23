<script setup lang="ts">
import AttendanceDeadlineForm from './AttendanceDeadlineForm.vue';
</script>

<template>
  <div class="attendance-automation-settings">
    <div class="deadline-grid">
      <AttendanceDeadlineForm type="TRAINING" />
      <AttendanceDeadlineForm type="TASK" />
    </div>
    <p class="muted">
      <strong>保存后立即检查对应的未封账场次，两段均到期将直接封账计分。</strong>
      按北京时间次日 00:00 起算，填 0 表示无需等待。手动关闭不改变封账时间，待审批的请假或销假会暂缓封账。系统每分钟复查。
    </p>
  </div>
</template>

<style scoped>
.deadline-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 460px), 1fr)); gap: var(--section-gap); }
.muted { margin: var(--section-gap) 0 0; }
.muted strong { color: var(--ink); }
</style>
