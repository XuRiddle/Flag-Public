<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRoute } from 'vue-router';
import { IconArchive, IconAward, IconCalendarTime, IconClock, IconPhoto, IconShieldLock } from '@tabler/icons-vue';
import SectionTabs from '../components/SectionTabs.vue';
import { systemSettingsPages } from '../system-settings-navigation';

const icons = {
  settings: IconArchive,
  'settings-volunteer-policy': IconAward,
  'settings-training-defaults': IconCalendarTime,
  'settings-attendance-automation': IconClock,
  'settings-mail-images': IconPhoto,
  'settings-data-protection': IconShieldLock,
};
const tabs = systemSettingsPages.map(({ name, label }) => ({ name, label, icon: icons[name] }));
const route = useRoute();
const semesterContext = ref(0);
// Forms for the previous active semester must be read again after an archive change.
const formKey = computed(() => route.name === 'settings-volunteer-policy' || route.name === 'settings-training-defaults'
  ? `${route.name}-${semesterContext.value}` : undefined);
</script>

<template>
  <section class="page-heading-row"><div><h2>学期与平台配置</h2></div></section>
  <SectionTabs label="系统设置栏目" :pages="tabs" />
  <RouterView v-slot="{ Component }">
    <KeepAlive>
      <component :is="Component" :key="formKey" @semester-context-changed="semesterContext++" />
    </KeepAlive>
  </RouterView>
</template>
