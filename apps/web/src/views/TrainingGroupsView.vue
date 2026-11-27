<script setup lang="ts">
import { useRouter } from 'vue-router';
import TrainingGroupsPanel from '../components/TrainingGroupsPanel.vue';
const router = useRouter();
function publishGroup(groupId: string) {
  void router.push({ name: 'calendar', query: { action: 'schedule', groupId } });
}
</script>

<template>
  <TrainingGroupsPanel @publish="publishGroup" />
</template>
