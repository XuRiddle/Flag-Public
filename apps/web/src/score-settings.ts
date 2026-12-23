import { computed, inject, onActivated, ref, type InjectionKey } from 'vue';
import { api, isObserver } from './api';
import type { TrainingDefaults } from './training-planner';
import type { ScorePair, VolunteerPolicy } from './volunteer-policy';

export interface ScoreSections {
  distribution: Pick<VolunteerPolicy, 'baseScore' | 'fullHours' | 'decimals' | 'capAtFullHours'>;
  identity: Pick<VolunteerPolicy, 'coefficients' | 'fixedHours'>;
  colleges: VolunteerPolicy['colleges'];
  tasks: { normal: Record<'LARGE' | 'SMALL', number>; exception: Record<'LARGE' | 'SMALL', number> };
  training: { WEEKDAY: number; WEEKEND: number; SPECIAL: number | null };
  leave: Record<string, ScorePair>;
  incidents: Record<string, ScorePair>;
  manual: { scores: Record<string, ScorePair>; factors: Record<string, number> };
  schedule: Omit<TrainingDefaults, 'specialLeavePenalty'>;
}
export type Section = keyof ScoreSections;
interface Settings {
  semester: { id: string; name: string; status: string };
  version: string;
  sections: ScoreSections;
}
type Feedback = { error?: string; notice?: string };
export const editorKey: InjectionKey<ReturnType<typeof createScoreEditor>> = Symbol('score-settings');
// An unfinished number must not compare equal to the optional "not configured" value.
const serialize = (value: unknown) => JSON.stringify(value, (_, n) =>
  typeof n === 'number' && !Number.isFinite(n) ? '__invalid__' : n);

// Owned by SettingsView. Both tabs edit the same leave values, including unsaved changes.
export function createScoreEditor() {
  const settings = ref<Settings | null>(null);
  const sections = computed(() => settings.value?.sections);
  const semester = computed(() => settings.value?.semester);
  const saved = ref<Partial<Record<Section, string>>>({});
  const feedback = ref<Partial<Record<Section, Feedback>>>({});
  const loading = ref(false);
  const saving = ref<Section | null>(null);
  const error = ref('');
  const busy = computed(() => loading.value || saving.value !== null);
  const readOnly = computed(() => isObserver.value || semester.value?.status === 'CLOSED');
  const dirty = (key: Section) => !!sections.value && serialize(sections.value[key]) !== saved.value[key];
  const hasDraft = computed(() => (Object.keys(saved.value) as Section[]).some(dirty));

  async function load() {
    if (busy.value || (hasDraft.value && !window.confirm('重新读取将放弃志愿时长和训练默认信息中未保存的修改，确定继续吗？'))) return;
    loading.value = true;
    error.value = '';
    try {
      const next = await api<Settings>('/scoring/score-settings');
      settings.value = next;
      saved.value = Object.fromEntries(Object.entries(next.sections).map(([key, value]) => [key, serialize(value)]));
      feedback.value = {};
    } catch (e) { error.value = e instanceof Error ? e.message : '设置读取失败'; }
    finally { loading.value = false; }
  }

  async function save(key: Section) {
    if (!settings.value || busy.value || readOnly.value) return;
    const { version, semester, sections } = settings.value;
    const keys: Section[] = key === 'schedule' ? ['schedule', 'leave'] : [key];
    const values = Object.fromEntries(keys.map(name => [name, sections[name]]));
    saving.value = key;
    feedback.value[key] = {};
    try {
      const body = JSON.stringify({ expectedVersion: version, sections: values }, (_, n) => {
        if (typeof n === 'number' && !Number.isFinite(n)) throw new Error('请检查分值格式，最多输入两位小数');
        return n;
      });
      const result = await api<{ message: string; version: string }>('/scoring/score-settings/' + semester.id, {
        method: 'PATCH', body,
      });
      settings.value.version = result.version;
      for (const name of keys) {
        saved.value[name] = serialize(sections[name]);
        feedback.value[name] = { notice: result.message };
      }
    } catch (e) {
      feedback.value[key] = { error: e instanceof Error ? e.message : '设置保存失败' };
    } finally { saving.value = null; }
  }
  return { sections, semester, loading, saving, busy, readOnly, error, feedback, dirty, hasDraft, load, save };
}

export function useScoreEditor() {
  const editor = inject(editorKey)!;
  onActivated(() => {
    if (!editor.hasDraft.value) void editor.load();
  });
  return editor;
}
