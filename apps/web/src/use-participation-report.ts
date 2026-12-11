import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { api, session } from './api';
import { canViewParticipationStatistics } from './view-access';

interface SemesterOption {
  id: string;
  name: string;
  isActive: boolean;
}

interface Report<T> {
  semesters: SemesterOption[];
  semesterId: string | null;
  members: T[];
}

export function useParticipationReport<T, Extras extends object = object>(endpoint: string) {
  const semesters = ref<SemesterOption[]>([]);
  const selectedSemesterId = ref('');
  const report = shallowRef<(Report<T> & Extras) | null>(null);
  const members = computed<T[]>(() => report.value?.members ?? []);
  const loading = ref(true);
  const error = ref('');
  const canView = computed(() => canViewParticipationStatistics(session.user));
  let request: AbortController | undefined;

  async function load(semesterId = selectedSemesterId.value) {
    if (!canView.value) return;
    request?.abort();
    const current = new AbortController();
    request = current;
    selectedSemesterId.value = semesterId;
    report.value = null;
    error.value = '';
    loading.value = true;
    try {
      const query = semesterId ? '?semesterId=' + encodeURIComponent(semesterId) : '';
      const result = await api<Report<T> & Extras>(endpoint + query, { signal: current.signal });
      if (current.signal.aborted) return;
      semesters.value = result.semesters;
      selectedSemesterId.value = result.semesterId ?? '';
      report.value = result;
    } catch (failure) {
      if (!current.signal.aborted) error.value = failure instanceof Error ? failure.message : '统计加载失败，请重试。';
    } finally {
      if (!current.signal.aborted) loading.value = false;
    }
  }

  watch(canView, (allowed) => {
    if (allowed) void load();
    else {
      request?.abort();
      report.value = null;
    }
  });
  onMounted(() => void load());
  onBeforeUnmount(() => request?.abort());

  return { semesters, selectedSemesterId, members, report, loading, error, canView, load };
}
