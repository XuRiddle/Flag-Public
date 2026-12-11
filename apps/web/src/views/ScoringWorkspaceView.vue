<script setup lang="ts">
import { computed, defineAsyncComponent } from 'vue';
import { useRoute } from 'vue-router';
import { IconAward, IconCalendarCheck, IconFlag, IconUsers } from '@tabler/icons-vue';
import { session } from '../api';
import { accessibleScoringTabs, isSystemDeveloper, scoreWorkspaceScope } from '../view-access';
import PersonalAttendanceView from './PersonalAttendanceView.vue';
import ScoringView from './ScoringView.vue';

const ParticipationStatisticsView = defineAsyncComponent(() => import('./ParticipationStatisticsView.vue'));
const TaskAssignmentReferenceView = defineAsyncComponent(() => import('./TaskAssignmentReferenceView.vue'));
const tabInfo = {
  attendance: { label: '我的考勤', icon: IconCalendarCheck },
  details: { label: '计分明细', icon: IconAward },
  participation: { label: '队员统计', icon: IconUsers },
  'task-assignment': { label: '任务安排参考', icon: IconFlag },
};
const route = useRoute();
const tabs = computed(() => accessibleScoringTabs(session.user));
const activeTab = computed(() => tabs.value.find((tab) => tab === route.query.tab)
  ?? (tabs.value.includes('details') ? 'details' : tabs.value[0]));
const showSquadScope = computed(() => activeTab.value !== 'attendance' && scoreWorkspaceScope(session.user) === 'squad'
  && (activeTab.value === 'details' || !isSystemDeveloper(session.user)));
</script>

<template>
  <nav v-if="tabs.length" class="section-tabs" aria-label="志愿计分栏目" :style="{ '--mobile-tab-columns': Math.min(2, tabs.length) }">
    <RouterLink v-for="tab in tabs" :key="tab" :to="{ name: 'scoring', query: tab === 'details' ? {} : { tab } }"
      custom v-slot="{ href, navigate }">
      <a :href="href" :aria-current="tab === activeTab ? 'page' : undefined" @click="navigate">
        <component :is="tabInfo[tab].icon" :size="18" :stroke-width="1.7" aria-hidden="true" />
        {{ tabInfo[tab].label }}
      </a>
    </RouterLink>
  </nav>
  <p v-if="showSquadScope" class="scoring-scope-note">仅显示当前学期所带分队的成员。</p>
  <PersonalAttendanceView v-if="activeTab === 'attendance'" />
  <ScoringView v-else-if="activeTab === 'details'" />
  <ParticipationStatisticsView v-else-if="activeTab === 'participation'" />
  <TaskAssignmentReferenceView v-else-if="activeTab === 'task-assignment'" />
</template>

<style scoped>
.scoring-scope-note { margin: -8px 0 16px; color: var(--muted); font-size: 13px; }
</style>
