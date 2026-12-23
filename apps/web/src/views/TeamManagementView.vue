<script setup lang="ts">
import PageHeading from '../components/PageHeading.vue';
import { computed } from 'vue';
import { IconFlag, IconUsers, IconUsersGroup } from '@tabler/icons-vue';
import { hasCapability, isObserver, session } from '../api';
import SectionTabs from '../components/SectionTabs.vue';
import { accessibleTeamManagementPages } from '../team-management-navigation';

const icons = { squadrons: IconUsersGroup, squads: IconUsers, 'training-groups': IconFlag };
const pages = computed(() => accessibleTeamManagementPages(session.user).map((page) => ({
  name: page.name,
  icon: icons[page.name],
  label: page.name === 'squads' && isObserver.value ? '分队概况'
    : page.name === 'squads' && !hasCapability('organization.squad.read.managed') ? '我的分队'
      : page.label,
})));
</script>

<template>
  <PageHeading eyebrow="组织与编制" title="队伍管理" />
  <SectionTabs v-if="pages.length" label="队伍管理栏目" :pages="pages" :mobile-columns="pages.length" />
  <RouterView />
</template>
