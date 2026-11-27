<script setup lang="ts">
import { isObserver } from '../api';
import { displayAccountId } from '../account-display';
import { computed, onMounted, reactive, ref } from 'vue';
import { IconSearch } from '@tabler/icons-vue';
import { api, hasCapability } from '../api';
import EmptyState from '../components/EmptyState.vue';
import SquadMembershipPanel from '../components/SquadMembershipPanel.vue';
import SquadInsightsPanel from '../components/SquadInsightsPanel.vue';

interface Captain {
  id: string;
  username: string;
  displayName: string;
  squadronName: string | null;
}

interface TrainingSquad {
  id: string;
  name: string;
  status: 'ACTIVE' | 'ARCHIVED';
  createdAt: string;
  traineeSquadronId: string;
  traineeSquadronCode: string;
  traineeSquadronName: string;
  captains: Captain[];
  memberCount: number;
}

interface SquadronOption {
  id: string;
  code: string;
  name: string;
  entryYear: number;
  status: 'ACTIVE';
}

interface SquadsData {
  semester: { id: string; name: string; status: string } | null;
  canConfigure: boolean;
  squads: TrainingSquad[];
  squadronOptions: SquadronOption[];
  captainCandidates: Captain[];
}

const data = ref<SquadsData | null>(null);
const loading = ref(true);
const saving = ref(false);
const error = ref('');
const notice = ref('');
const search = ref('');
const showForm = ref(false);
const editingSquad = ref<TrainingSquad | null>(null);
const form = reactive({ name: '', traineeSquadronId: '', captainIds: [] as string[] });
const canReadManaged = computed(() => hasCapability('organization.squad.read.managed'));
const reservePortal = computed(() => hasCapability('organization.squad.join') && !canReadManaged.value);

const filteredSquads = computed(() => {
  const keyword = search.value.trim().toLowerCase();
  return (data.value?.squads ?? []).filter((squad) => !keyword
    || squad.name.toLowerCase().includes(keyword)
    || squad.traineeSquadronName.toLowerCase().includes(keyword)
    || squad.captains.some((captain) => captain.displayName.toLowerCase().includes(keyword)));
});
const activeCount = computed(() => data.value?.squads.filter((item) => item.status === 'ACTIVE').length ?? 0);
const captainCount = computed(() => new Set(data.value?.squads.flatMap((item) => item.captains.map((captain) => captain.id)) ?? []).size);
const memberCount = computed(() => data.value?.squads.reduce((sum, item) => sum + item.memberCount, 0) ?? 0);

function openCreate() {
  if (!data.value?.squadronOptions.length) {
    error.value = '请先在“中队管理”中创建至少一个现役中队';
    return;
  }
  editingSquad.value = null;
  form.name = '';
  form.traineeSquadronId = data.value.squadronOptions[0].id;
  form.captainIds = [];
  showForm.value = true;
}

function openEdit(squad: TrainingSquad) {
  editingSquad.value = squad;
  form.name = squad.name;
  form.traineeSquadronId = squad.traineeSquadronId;
  form.captainIds = squad.captains.map((captain) => captain.id);
  showForm.value = true;
}

function toggleCaptain(id: string, checked: boolean) {
  if (checked) {
    if (!form.captainIds.includes(id)) form.captainIds.push(id);
  } else {
    form.captainIds = form.captainIds.filter((item) => item !== id);
  }
}

async function load() {
  if (!canReadManaged.value) {
    loading.value = false;
    return;
  }
  loading.value = true;
  error.value = '';
  try {
    data.value = await api<SquadsData>('/squads');
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '分队信息加载失败';
  } finally {
    loading.value = false;
  }
}

async function saveSquad() {
  if (!data.value) return;
  saving.value = true;
  error.value = '';
  try {
    const result = editingSquad.value
      ? await api<{ message: string }>(`/squads/${editingSquad.value.id}`, {
          method: 'PATCH',
          body: JSON.stringify(data.value.canConfigure
            ? { name: form.name, captainIds: form.captainIds }
            : { name: form.name }),
        })
      : await api<{ message: string }>('/squads', {
          method: 'POST',
          body: JSON.stringify({
            name: form.name,
            traineeSquadronId: form.traineeSquadronId,
            captainIds: form.captainIds,
          }),
        });
    notice.value = result.message;
    showForm.value = false;
    await load();
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '分队信息保存失败';
  } finally {
    saving.value = false;
  }
}

async function toggleStatus(squad: TrainingSquad) {
  const status = squad.status === 'ACTIVE' ? 'ARCHIVED' : 'ACTIVE';
  const action = status === 'ARCHIVED' ? '归档' : '恢复';
  if (!window.confirm(`确认${action}“${squad.name}”吗？分队长和后续队员归属历史不会被删除。`)) return;
  saving.value = true;
  error.value = '';
  try {
    const result = await api<{ message: string }>(`/squads/${squad.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
    notice.value = result.message;
    await load();
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '分队状态更新失败';
  } finally {
    saving.value = false;
  }
}

onMounted(load);
</script>

<template>
  <section class="page-heading-row">
    <div>
      <p class="eyebrow">训练分队</p>
      <h2>{{ reservePortal ? '我的分队' : '分队基础管理' }}</h2>
      <p>{{ reservePortal ? '可主动申请加入分队；分队长直接配置后立即入队，并以配置后的分队归属为准。' : '分队长可直接配置本人分队的预备役成员；刀手和主席团可配置全队分队。' }}</p>
    </div>
    <button v-if="canReadManaged && data?.canConfigure" class="primary-button" type="button" @click="openCreate">＋ 创建分队</button>
  </section>

  <template v-if="canReadManaged">
    <div v-if="notice" class="alert success">{{ notice }}<button @click="notice = ''">×</button></div>
    <div v-if="error" class="alert error">{{ error }}<button @click="error = ''">×</button></div>
    <div v-if="loading" class="loading-panel">正在读取分队档案……</div>

    <template v-else>
    <section class="directory-stats squad-stats">
      <article><span>当前学期</span><strong class="organization-semester-name">{{ data?.semester?.name || '未启用' }}</strong><small>分队在每个学期独立留档</small></article>
      <article><span>现役分队</span><strong>{{ activeCount }}</strong><small>共 {{ data?.squads.length ?? 0 }} 个分队档案</small></article>
      <article><span>分队长</span><strong>{{ captainCount }}</strong><small>同一分队可设置多名并列分队长</small></article>
      <article><span>预备役队员</span><strong>{{ memberCount }}</strong><small>当前学期有效分队归属</small></article>
    </section>

    <section v-if="data?.canConfigure && !data.squadronOptions.length" class="panel squad-prerequisite">
      <div><p class="eyebrow">前置设置</p><h3>请先建立目标中队</h3><p>分队需要归属于预备役所在中队，例如“26中队第一分队”。</p></div>
      <RouterLink class="primary-button" to="/squadrons">前往中队管理</RouterLink>
    </section>

    <section class="panel squads-panel" data-tutorial="squad-directory">
      <div class="panel-heading">
        <div><p class="eyebrow">分队名录</p><h3>{{ data?.canConfigure || isObserver ? '全队分队档案' : '我带领的分队' }}</h3><p>{{ isObserver ? '可查看当前学期全队分队与队员记录。' : data?.canConfigure ? '刀手和主席团可配置所有分队的成员、并列分队长、名称及归档状态。' : '这里只显示你当前学期担任分队长的分队，可在下方直接添加或调整队员。' }}</p></div>
        <label class="search-box squad-search"><span><IconSearch :size="17" :stroke-width="1.7" aria-hidden="true" /></span><input v-model="search" placeholder="搜索分队、中队或分队长" /></label>
      </div>
      <EmptyState v-if="!filteredSquads.length" :title="data?.canConfigure ? '还没有分队档案' : '暂未分配带领分队'" :description="data?.canConfigure ? '创建中队后，可在这里建立分队并设置一名或多名分队长。' : '被管理员设置为分队长后，相关分队会显示在这里。'" />
      <div v-else class="training-squad-grid">
        <article v-for="squad in filteredSquads" :key="squad.id" class="training-squad-card" :class="{ archived: squad.status === 'ARCHIVED' }">
          <div class="training-squad-heading">
            <div><span class="status-pill" :class="squad.status === 'ACTIVE' ? 'approved' : 'cancelled'">{{ squad.status === 'ACTIVE' ? '使用中' : '已归档' }}</span><h3>{{ squad.name }}</h3><p>{{ squad.traineeSquadronName }} · 当前 {{ squad.memberCount }} 名预备役</p></div>
            <span class="squad-cohort-mark">{{ squad.traineeSquadronCode }}</span>
          </div>
          <div class="captain-section">
            <span>并列分队长</span>
            <div class="captain-list"><span v-if="!squad.captains.length" class="muted">待任命分队长</span>
              <span v-for="captain in squad.captains" :key="captain.id" class="captain-chip"><b>{{ captain.displayName.slice(-2) }}</b><span><strong>{{ captain.displayName }}</strong><small>{{ captain.squadronName || '未分中队' }} · {{ displayAccountId(captain.username) }}</small></span></span>
            </div>
          </div>
          <div class="squad-stage-note"><span>成员配置</span><p>可在下方直接添加预备役、调整分队归属、审批入队申请，并处理退队或移出。</p></div>
          <div class="training-squad-actions">
            <button v-if="!isObserver" class="secondary-button" type="button" @click="openEdit(squad)">{{ data?.canConfigure ? '配置分队' : '修改名称' }}</button>
            <button v-if="data?.canConfigure" class="text-button" type="button" :disabled="saving" @click="toggleStatus(squad)">{{ squad.status === 'ACTIVE' ? '归档分队' : '恢复分队' }}</button>
          </div>
        </article>
      </div>
    </section>
    </template>
  </template>

  <SquadInsightsPanel v-if="canReadManaged" />
  <SquadMembershipPanel @changed="load" />

  <div v-if="canReadManaged && showForm" class="modal-backdrop" @click.self="showForm = false">
    <form class="modal-card wide squad-form-modal" @submit.prevent="saveSquad">
      <div class="modal-heading"><div><p class="eyebrow">分队资料</p><h3>{{ editingSquad ? '配置分队' : '创建分队' }}</h3><p v-if="editingSquad" class="modal-subtitle">{{ editingSquad.traineeSquadronName }} · {{ editingSquad.status === 'ACTIVE' ? '使用中' : '已归档' }}</p></div><button type="button" @click="showForm = false">×</button></div>
      <label class="field-label"><span>分队名称</span><input v-model="form.name" minlength="2" maxlength="100" placeholder="例如：26中队第一分队" required /></label>
      <label v-if="!editingSquad" class="field-label"><span>目标预备役中队</span><select v-model="form.traineeSquadronId" required><option v-for="squadron in data?.squadronOptions" :key="squadron.id" :value="squadron.id">{{ squadron.name }}（{{ squadron.entryYear }}年届）</option></select></label>
      <div v-if="data?.canConfigure" class="captain-selector">
        <div><span>并列分队长</span><small>可以暂不选择；所有分队长地位相等。</small></div>
        <label v-for="captain in data.captainCandidates" :key="captain.id">
          <input :checked="form.captainIds.includes(captain.id)" type="checkbox" @change="toggleCaptain(captain.id, ($event.target as HTMLInputElement).checked)" />
          <span class="avatar small">{{ captain.displayName.slice(-2) }}</span>
          <span><strong>{{ captain.displayName }}</strong><small>{{ displayAccountId(captain.username) }} · {{ captain.squadronName || '未分中队' }}</small></span>
        </label>
      </div>
      <div class="form-note">刀手和主席团可设置全队分队长。分队长可修改自己分队的名称并直接配置成员，不能自行移除其他并列分队长。所有任职调整均保留历史。</div>
      <div class="modal-actions"><button class="secondary-button" type="button" @click="showForm = false">取消</button><button class="primary-button" type="submit" :disabled="saving">{{ saving ? '保存中……' : '保存分队' }}</button></div>
    </form>
  </div>
</template>
