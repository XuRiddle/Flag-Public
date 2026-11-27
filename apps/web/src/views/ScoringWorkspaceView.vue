<script setup lang="ts">
import { computed, defineAsyncComponent } from 'vue';
import { useRoute } from 'vue-router';
import { session } from '../api';
import { canViewParticipationStatistics, canViewScores, isSystemDeveloper, scoreWorkspaceScope } from '../view-access';
import PersonalAttendanceView from './PersonalAttendanceView.vue';
import ScoringView from './ScoringView.vue';

const ParticipationStatisticsView = defineAsyncComponent(() => import('./ParticipationStatisticsView.vue'));
const TaskAssignmentReferenceView = defineAsyncComponent(() => import('./TaskAssignmentReferenceView.vue'));
const route = useRoute();
const showScores = computed(() => canViewScores(session.user));
const showSections = computed(() => canViewParticipationStatistics(session.user));
const showStatistics = computed(() => showSections.value && route.query.tab === 'participation');
const showTaskAssignment = computed(() => showSections.value && route.query.tab === 'task-assignment');
const showSquadScope = computed(() => scoreWorkspaceScope(session.user) === 'squad'
  && !(isSystemDeveloper(session.user) && (showStatistics.value || showTaskAssignment.value)));
</script>

<template>
  <nav v-if="showSections" class="scoring-sections" aria-label="志愿计分栏目">
    <RouterLink to="/scoring" custom v-slot="{ href, navigate }">
      <a :href="href" class="secondary-button" :aria-current="!showStatistics && !showTaskAssignment ? 'page' : undefined" @click="navigate">
        {{ showScores ? '计分明细' : '我的考勤' }}
      </a>
    </RouterLink>
    <RouterLink :to="{ name: 'scoring', query: { tab: 'participation' } }" custom v-slot="{ href, navigate }">
      <a :href="href" class="secondary-button" :aria-current="showStatistics ? 'page' : undefined" @click="navigate">
        队员统计
      </a>
    </RouterLink>
    <RouterLink :to="{ name: 'scoring', query: { tab: 'task-assignment' } }" custom v-slot="{ href, navigate }">
      <a :href="href" class="secondary-button" :aria-current="showTaskAssignment ? 'page' : undefined" @click="navigate">
        任务安排参考
      </a>
    </RouterLink>
  </nav>
  <p v-if="showSquadScope" class="scoring-scope-note">仅显示当前学期所带分队的成员。</p>
  <ParticipationStatisticsView v-if="showStatistics" />
  <TaskAssignmentReferenceView v-else-if="showTaskAssignment" />
  <ScoringView v-else-if="showScores" />
  <PersonalAttendanceView v-else />
</template>

<style scoped>
.scoring-sections { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 20px; }
.scoring-sections a[aria-current="page"] {
  color: var(--ink);
  background: var(--action-tint);
  border-color: var(--navy-900);
}
.scoring-scope-note { margin: -8px 0 16px; color: var(--muted); font-size: 13px; }
</style>
