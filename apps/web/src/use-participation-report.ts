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

export function useParticipationReport<T>(endpoint: string) {
  const semesters = ref<SemesterOption[]>([]);
  const selectedSemesterId = ref('');
  const members = shallowRef<T[]>([]);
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
    members.value = [];
    error.value = '';
    loading.value = true;
    try {
      const query = semesterId ? '?semesterId=' + encodeURIComponent(semesterId) : '';
      const result = await api<Report<T>>(endpoint + query, { signal: current.signal });
      if (current.signal.aborted) return;
      semesters.value = result.semesters;
      selectedSemesterId.value = result.semesterId ?? '';
      members.value = result.members;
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
      members.value = [];
    }
  });
  onMounted(() => void load());
  onBeforeUnmount(() => request?.abort());

  return { semesters, selectedSemesterId, members, loading, error, canView, load };
}
