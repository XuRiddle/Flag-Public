<script setup lang="ts">
import PageHeading from '../components/PageHeading.vue';
import { computed, provide, ref, watch } from 'vue';
import { createScoreEditor, editorKey } from '../score-settings';
import { onBeforeRouteLeave, useRoute } from 'vue-router';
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
const scoreEditor = createScoreEditor();
provide(editorKey, scoreEditor);
onBeforeRouteLeave(() => !scoreEditor.hasDraft.value || window.confirm('志愿时长或训练默认信息仍有未保存的修改，确定离开吗？'));
watch(scoreEditor.hasDraft, (dirty, _, onCleanup) => {
  if (!dirty) return;
  const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
  window.addEventListener('beforeunload', warn);
  onCleanup(() => window.removeEventListener('beforeunload', warn));
});
function semesterChanged() {
  semesterContext.value++;
  void scoreEditor.load();
}
// Forms for the previous active semester must be read again after an archive change.
const formKey = computed(() => route.name === 'settings-volunteer-policy' || route.name === 'settings-training-defaults'
  ? `${route.name}-${semesterContext.value}` : undefined);
</script>

<template>
  <PageHeading eyebrow="学期与平台配置" title="系统设置" />
  <SectionTabs label="系统设置栏目" :pages="tabs" />
  <RouterView v-slot="{ Component }">
    <KeepAlive>
      <component :is="Component" :key="formKey" @semester-context-changed="semesterChanged" />
    </KeepAlive>
  </RouterView>
</template>
