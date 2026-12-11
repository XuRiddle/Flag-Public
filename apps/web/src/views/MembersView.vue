<script setup lang="ts">
import OrganizationDepartmentSelect from '../components/OrganizationDepartmentSelect.vue';
import OrganizationPositionSelect from '../components/OrganizationPositionSelect.vue';
import { loadOrganizationDirectory, organizationDirectory } from '../organization-directory';
import { registrationDepartmentGroup, registrationDepartmentName } from '../registration';
import ChineseDateInput from '../components/ChineseDateInput.vue';
import { formatChineseDateTime } from '../date-display';
import { displayAccountId } from '../account-display';
import { computed, onMounted, reactive, ref } from 'vue';
import { IconSearch } from '@tabler/icons-vue';
import { api, session, hasCapability } from '../api';
import EmptyState from '../components/EmptyState.vue';
import { colleges } from '../colleges';
import GradeSelect from '../components/GradeSelect.vue';
import MemberTypeSelect from '../components/MemberTypeSelect.vue';
import { defaultMemberType, memberLabels, twoYearsAfter } from '../member-profile';
import { registrationGroupLabels, registrationPositionLabels, type RegistrationDutyGroup, type RegistrationPosition } from '../registration';
import type { MemberType, UserRole } from '../types';
import MeasurementsFields from '../components/MeasurementsFields.vue';
import MemberExportDialog from '../components/MemberExportDialog.vue';
import { clothingSizeOptions, trouserSizeOptions, numericMeasurementFields, measurementsForm, measurementsPayload, sizingFilled, sizingKeys, type Measurements } from '../personal-info';

interface Member extends Measurements {
  id: string;
  username: string;
  displayName: string;
  studentNo: string | null;
  role: UserRole;
  memberType: MemberType;
  college: string | null;
  gradeLabel: string | null;
  orgUnit: string | null;
  phone: string | null;
  email: string | null;
  joinedOn: string | null;
  leftOn: string | null;
  accountPermanent:boolean;
  dutyGroup:RegistrationDutyGroup|null;
  primaryDepartmentId?: string | null;
  departmentIds?: string[];
  positionCodes:RegistrationPosition[];
  notes: string | null;
  isActive: boolean;
  departureId?: string | null;
  departedAt?: string | null;
  mustChangePassword: boolean;
  failedLoginAttempts: number;
  lockedUntil: string | null;
  lastLoginAt: string | null;
  approverUsername: string | null;
  approverName: string | null;
  score: number;
  volunteerHours: number;
}

interface OrganizationMemberSummary {
  id: string;
  squadronName: string | null;
  dutyGroup: RegistrationDutyGroup | null;
  primaryDepartmentId?: string | null;
  departmentIds?: string[];
  positionCodes: RegistrationPosition[];
}

const props = withDefaults(defineProps<{
  embedded?: boolean;
  organizationMembers?: OrganizationMemberSummary[];
  positionOptions?: Array<{ code: RegistrationPosition; name: string; description: string }>;
  semesterActive?: boolean;
}>(), {
  embedded: false,
  organizationMembers: () => [],
  positionOptions: () => [],
  semesterActive: false,
});
const emit = defineEmits<{
  (event: 'edit-organization', memberId: string): void;
  (event: 'changed'): void;
}>();

const members = ref<Member[]>([]);
const loading = ref(true);
const error = ref('');
const notice = ref('');
const search = ref('');
const statusFilter = ref('active');
const groupFilter = ref<string>('ALL');
const showForm = ref(false);
const editingId = ref<string | null>(null);
const saving = ref(false);
const reactivatingId = ref('');
const resettingPassword = ref(false);
const unlockingAccount = ref(false);
const resetCredential = ref<{ username: string; displayName: string; temporaryPassword: string; message: string } | null>(null);
const newCredential = ref<{ username: string; password: string } | null>(null);
const showImport = ref(false);
const showExport = ref(false);
const importing = ref(false);
const importMemberType = ref<MemberType | ''>('');
let importPreviewRevision = 0;
const importApprover = ref('');
const importFile = ref<File | null>(null);
interface ImportRow extends Measurements {
  rowNumber: number; username: string; displayName: string; studentNo: string;
  role: UserRole; memberType: MemberType; gradeLabel: string | null; orgUnit: string | null;
  phone: string | null; email?: string | null; college?: string | null; warnings?: string[];
  status: 'CREATE' | 'UPDATE' | 'INVALID'; message: string;
}
interface ImportPreview {
  fileName: string; sheetName: string; headers: string[]; rows: ImportRow[];
  matchedColumns?: Array<{ header: string; label: string }>; columnWarnings?: string[];
  summary: { total: number; create: number; update: number; invalid: number; warningRows?: number };
}
const importPreview = ref<ImportPreview | null>(null);

function importBasicDetails(row: ImportRow) {
  return [
    ['性别', row.gender ? ({ MALE: '男', FEMALE: '女', OTHER: '其他' } as Record<string, string>)[row.gender] : null],
    ['手机号', row.phone], ['邮箱', row.email], ['书院', row.college],
    ['宿舍', row.dormitory], ['政治面貌', row.politicalStatus], ['民族', row.ethnicity],
    ...numericMeasurementFields.map((field) => [field.label, row[field.key] != null ? `${row[field.key]} ${field.unit}` : null]),
    ['衣服尺码', clothingSizeOptions.find((size) => size.value === row.clothingSize)?.label ?? row.clothingSize],
    ['裤子尺码', trouserSizeOptions.find((size) => size.value === row.trouserSize)?.label ?? row.trouserSize], ['鞋码', row.shoeSize ? `EU ${row.shoeSize}` : null],
  ].filter(([, value]) => value != null && value !== '').map(([label, value]) => `${label}：${value}`);
}

const form = reactive({
  ...measurementsForm(),
  username: '', displayName: '', studentNo: '', role: 'member' as UserRole,
  memberType: 'reserve_first' as MemberType, gradeLabel: '大一', orgUnit: '预备役',
  college: '', phone: '', email: '', joinedOn: new Date().toISOString().slice(0, 10),
  accountPermanent:false, dutyGroup:'TRAINING' as RegistrationDutyGroup|null, primaryDepartmentId: undefined as string | null | undefined, positionCodes:[] as RegistrationPosition[],
  leftOn: '', approverUsername: '', notes: '', isActive: true,
});

const originalForm = ref<Record<string,unknown>>({});
function roleChanged() {
  if (form.role === 'observer') Object.assign(form, { memberType: 'retired', dutyGroup: null, primaryDepartmentId: null, orgUnit: '已退队', positionCodes: [], approverUsername: '', accountPermanent: true, leftOn: '' });

}
function normalizeOrganization() {
  if (form.role === 'observer') { roleChanged(); return; }
  if (form.primaryDepartmentId) { form.dutyGroup = registrationDepartmentGroup(form.primaryDepartmentId); form.orgUnit = registrationDepartmentName(form.primaryDepartmentId, form.dutyGroup); }
  else if (form.dutyGroup) form.orgUnit = registrationGroupLabels[form.dutyGroup];
}
function gradeChanged(value:string) { if (value && form.role !== 'observer' && !(props.embedded && editingId.value)) { form.memberType=defaultMemberType(value); normalizeOrganization(); } }
function joinedChanged() { if (form.joinedOn && !form.accountPermanent) form.leftOn=twoYearsAfter(form.joinedOn); }
function permanentChanged() { form.leftOn=form.accountPermanent ? '' : twoYearsAfter(form.joinedOn); }
const canEdit = computed(() => session.user?.role !== 'observer' && hasCapability('member.manage'));
const canExport = computed(() => canEdit.value && (session.user?.capabilities?.includes('report.export') ?? false));
const editingMember = computed(() => members.value.find((item) => item.id === editingId.value) ?? null);
const canEditProfile = computed(() => canEdit.value && !editingMember.value?.departureId);
const activeCount = computed(() => members.value.filter((item) => item.isActive).length);
const organizationById = computed(() => new Map(props.organizationMembers.map((member) => [member.id, member])));
const organizationFor = (memberId: string) => organizationById.value.get(memberId);
const positionName = (code: RegistrationPosition) => props.positionOptions.find((item) => item.code === code)?.name ?? registrationPositionLabels[code];
function groupText(member: Member) {
  const current = organizationFor(member.id);
  const group = current?.dutyGroup ?? member.dutyGroup;
  const departmentId = current?.primaryDepartmentId ?? member.primaryDepartmentId;
  if (departmentId) return registrationDepartmentName(departmentId, group);
  if (group) return registrationGroupLabels[group];
  return member.isActive ? member.orgUnit || '未分组' : `历史组织：${member.orgUnit || '未分组'}`;
}
const filtered = computed(() => members.value.filter((member) => {
  const term = search.value.trim().toLowerCase();
  const organization = organizationFor(member.id);
  const matchesSearch = !term || [member.username, member.displayName, member.studentNo, member.orgUnit, member.college, organization?.squadronName, groupText(member), ...(organization?.positionCodes ?? member.positionCodes ?? []).map(code => registrationPositionLabels[code])]
    .some((value) => value?.toLowerCase().includes(term));
  const matchesStatus = statusFilter.value === 'all' || (statusFilter.value === 'departed' ? Boolean(member.departureId)
    : statusFilter.value === 'active' ? member.isActive : !member.isActive && !member.departureId);
  const matchesGroup = !props.embedded || groupFilter.value === 'ALL'
    || (groupFilter.value === 'NONE' ? !(organization?.primaryDepartmentId ?? member.primaryDepartmentId ?? organization?.dutyGroup) : organization?.dutyGroup === groupFilter.value || (organization?.primaryDepartmentId ?? member.primaryDepartmentId) === groupFilter.value || Boolean(organization?.departmentIds?.includes(groupFilter.value) || member.departmentIds?.includes(groupFilter.value)));
  return matchesSearch && matchesStatus && matchesGroup;
}));

const memberTypeLabels = memberLabels;
const roleLabels: Record<UserRole, string> = { observer: '参观者', member: '队员', leader: '历史角色（已停用）', admin: '队员' };

async function load() {
  loading.value = true;
  error.value = '';
  try {
    members.value = await api<Member[]>('/members');
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '队员名单加载失败';
  } finally {
    loading.value = false;
  }
}

function resetForm() {
  Object.assign(form, {
    ...measurementsForm(),
    username: '', displayName: '', studentNo: '', role: 'member', memberType: 'reserve_first',
    college: '', gradeLabel: '大一', orgUnit: '训练组', dutyGroup:'TRAINING', primaryDepartmentId:undefined, positionCodes:[], accountPermanent:false, phone: '', email: '',
    joinedOn: new Date().toISOString().slice(0, 10), leftOn: '',
    approverUsername: '', notes: '', isActive: true,
  });
}

function openCreate() {
  editingId.value = null;
  resetCredential.value = null;
  newCredential.value = null;
  resetForm();
  form.leftOn=twoYearsAfter(form.joinedOn);
  showForm.value = true;
}

function openEdit(member: Member) {
  editingId.value = member.id;
  resetCredential.value = null;
  newCredential.value = null;
  Object.assign(form, {
    ...measurementsForm(member),
    username: member.username, displayName: member.displayName, studentNo: member.studentNo ?? '',
    college: member.college ?? '', role: member.role, memberType: member.memberType, gradeLabel: member.gradeLabel ?? '',
    accountPermanent:member.accountPermanent ?? false, dutyGroup:member.dutyGroup ?? (Object.entries(registrationGroupLabels).find(([,label])=>label===member.orgUnit)?.[0] as RegistrationDutyGroup ?? null), positionCodes:[...(member.positionCodes ?? [])], primaryDepartmentId:member.primaryDepartmentId,
    orgUnit: member.orgUnit ?? '', phone: member.phone ?? '', email: member.email ?? '',
    joinedOn: member.joinedOn ?? '', leftOn: member.leftOn ?? '',
    approverUsername: member.approverUsername ?? '', notes: member.notes ?? '', isActive: member.isActive,
  });
  originalForm.value=JSON.parse(JSON.stringify(form));
  showForm.value = true;
}

async function resetMemberPassword() {
  const member = editingMember.value;
  if (!member || member.id === session.user?.id) return;
  if (!window.confirm(`确认重置“${member.displayName}（${displayAccountId(member.username)}）”的登录密码吗？该账号在其他设备上的登录将立即失效。`)) return;
  resettingPassword.value = true;
  error.value = '';
  try {
    resetCredential.value = await api<{ username: string; displayName: string; temporaryPassword: string; message: string }>(`/members/${member.id}/reset-password`, {
      method: 'POST',
    });
    notice.value = resetCredential.value.message;
    await load();
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '密码重置失败';
  } finally {
    resettingPassword.value = false;
  }
}

async function copyTemporaryPassword(password: string) {
  try {
    await navigator.clipboard.writeText(password);
    notice.value = '临时密码已复制；请通过可信渠道单独发送给队员';
  } catch {
    error.value = '浏览器未允许自动复制，请手动选中临时密码复制';
  }
}

function loginStateText(member: Member) {
  if (member.departureId) return `归档于 ${formatChineseDateTime(member.departedAt, { seconds: false })}`;
  if (member.lockedUntil && new Date(member.lockedUntil).getTime() > Date.now()) {
    return `登录失败次数过多，锁定至 ${formatChineseDateTime(member.lockedUntil)}`;
  }
  if (member.mustChangePassword) return '等待使用临时密码改密';
  if (member.failedLoginAttempts > 0) return `近期登录失败 ${member.failedLoginAttempts} 次`;
  if (!member.lastLoginAt) return '尚未登录';
  return `最近登录 ${formatChineseDateTime(member.lastLoginAt)}`;
}

function isLocked(member: Member) {
  return Boolean(member.lockedUntil && new Date(member.lockedUntil).getTime() > Date.now());
}

async function unlockMemberAccount() {
  const member = editingMember.value;
  if (!member || (!isLocked(member) && member.failedLoginAttempts === 0)) return;
  if (!window.confirm(`确认解除“${member.displayName}（${displayAccountId(member.username)}）”的登录限制吗？`)) return;
  unlockingAccount.value = true;
  error.value = '';
  try {
    const result = await api<{ message: string }>(`/members/${member.id}/unlock`, { method: 'POST' });
    notice.value = result.message;
    await load();
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '解除账号限制失败';
  } finally {
    unlockingAccount.value = false;
  }
}

async function save() {
  if (!canEditProfile.value) return;
  saving.value = true;
  error.value = '';
  try {
    const payload = { ...form, ...measurementsPayload(form) };
    if (editingId.value) {
      const originalPayload = { ...originalForm.value, ...measurementsPayload(originalForm.value as unknown as typeof form) };
      const changes = Object.fromEntries(Object.entries(payload).filter(([key,value])=>key!=='username' && JSON.stringify(value)!==JSON.stringify(originalPayload[key])));
      if (!Object.keys(changes).length) { showForm.value=false; return; }
      const result = await api<{ message: string }>(`/members/${editingId.value}`, {
        method: 'PATCH', body: JSON.stringify(changes),
      });
      notice.value = result.message;
    } else {
      const result = await api<{ message: string; initialPassword: string }>('/members', {
        method: 'POST', body: JSON.stringify(Object.fromEntries(Object.entries(payload).filter(([key])=>!['notes','isActive'].includes(key)))),
      });
      newCredential.value = { username: payload.username, password: result.initialPassword };
      notice.value = result.message;
    }
    showForm.value = false;
    await load();
    emit('changed');
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '保存失败';
  } finally {
    saving.value = false;
  }
}

function openImport() {
  ++importPreviewRevision;
  importing.value = false;
  error.value = '';
  importFile.value = null;
  importPreview.value = null;
  importMemberType.value = '';
  importApprover.value = '';
  showImport.value = true;
}

async function previewImport(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0];
  if (!file) return;
  await runPreview(file);
}

async function runPreview(file: File) {
  const revision = ++importPreviewRevision;
  const memberType = importMemberType.value;
  importFile.value = file;
  importPreview.value = null;
  error.value = '';
  if (!memberType) {
    importing.value = false;
    error.value = '请先选择本批队员类型，再预检花名册';
    return;
  }
  importing.value = true;
  try {
    const body = new FormData();
    body.append('file', file);
    body.append('memberType', memberType);
    const preview = await api<ImportPreview>('/members/import/preview', { method: 'POST', body });
    if (revision === importPreviewRevision && showImport.value && importMemberType.value === memberType) importPreview.value = preview;
  } catch (reason) {
    if (revision === importPreviewRevision && showImport.value) error.value = reason instanceof Error ? reason.message : 'Excel 预检失败';
  } finally {
    if (revision === importPreviewRevision) importing.value = false;
  }
}

async function refreshPreview() {
  if (!importFile.value) return;
  await runPreview(importFile.value);
}

async function confirmImport() {
  if (!importMemberType.value || !importPreview.value || importing.value) return;
  if (!window.confirm(`确认导入 ${importPreview.value.summary.total - importPreview.value.summary.invalid} 条有效队员资料吗？未出现在表格中的旧账号不会被删除。`)) return;
  importing.value = true;
  error.value = '';
  try {
    const result = await api<{
      message: string; skipped: number; created: number; updated: number; initialPasswordRule: string;
    }>('/members/import/confirm', {
      method: 'POST',
      body: JSON.stringify({ rows: importPreview.value.rows, approverUsername: importApprover.value || undefined }),
    });
    const credentialNotice = result.created > 0
      ? `；${result.initialPasswordRule}，首次登录必须修改密码`
      : '；本次没有新增账号，已有账号密码未被重置';
    notice.value = `${result.message}，跳过 ${result.skipped} 条无效数据${credentialNotice}`;
    showImport.value = false;
    await load();
    emit('changed');
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : 'Excel 导入失败';
  } finally {
    importing.value = false;
  }
}

async function refreshAll() {
  await load();
  emit('changed');
}

async function reactivateMember(member: Member) {
  if (!member.departureId || !canEdit.value || !props.semesterActive || reactivatingId.value) return;
  if (!window.confirm(`确认重新启用「${member.displayName}」的账号和当前学期资格？`)) return;
  reactivatingId.value = member.id;
  error.value = '';
  try {
    const result = await api<{ message: string }>(`/members/${member.id}/reactivate`, {
      method: 'POST', body: JSON.stringify({ departureId: member.departureId }),
    });
    notice.value = result.message;
    await load();
    emit('changed');
  } catch (reason) { error.value = reason instanceof Error ? reason.message : '账号重新启用失败'; }
  finally { reactivatingId.value = ''; }
}
defineExpose({ refresh: load, openCreate, openImport });
onMounted(() => { void loadOrganizationDirectory(); void load(); });
</script>

<template>
  <section v-if="!embedded" class="page-heading-row">
    <div><p class="eyebrow">队员名录</p><h2>队员与组织关系</h2><p>停用账号不会删除历史记录；组别、职务和分队关系按学期独立保存。</p></div>
    <div v-if="canEdit" class="heading-actions" data-tutorial="member-actions"><button class="secondary-button" type="button" @click="openImport">导入 Excel</button><button class="primary-button" type="button" @click="openCreate">＋ 新增队员</button></div>
  </section>

  <div v-if="notice" class="alert success">{{ notice }}<button @click="notice = ''">×</button></div>
  <section v-if="newCredential && canEditProfile" class="temporary-password-card" aria-label="新账号初始密码">
    <strong>账号 {{ newCredential.username }} 的初始密码</strong>
    <div><code>{{ newCredential.password }}</code><button type="button" class="secondary-button" @click="copyTemporaryPassword(newCredential.password)">复制密码</button></div>
    <p>请将密码单独交给该队员，首次登录时须修改。关闭后无法再次查看。</p>
    <button type="button" class="secondary-button" @click="newCredential = null">已记录，关闭显示</button>
  </section>
  <div v-if="error" class="alert error">{{ error }}<button @click="error = ''">×</button></div>

  <section class="directory-stats" :class="{ 'embedded-directory-stats': embedded, 'member-directory-stats': embedded }">
    <article><span>启用账号</span><strong>{{ activeCount }}</strong><small>全部 {{ members.length }} 人</small></article>
    <article><span>预备役</span><strong>{{ members.filter((item) => item.isActive && item.memberType.startsWith('reserve')).length }}</strong><small>参与日常训练</small></article>
    <article><span>正式役</span><strong>{{ members.filter((item) => item.isActive && item.memberType === 'formal').length }}</strong><small>当前在队</small></article>
    <article v-if="embedded"><span>留队</span><strong>{{ members.filter((item) => item.isActive && item.memberType === 'retained').length }}</strong><small>当前留队成员</small></article>
    <article><span>{{ registrationPositionLabels.TEAM_ADMIN }}</span><strong>{{ members.filter(item => item.isActive && (organizationFor(item.id)?.positionCodes ?? item.positionCodes ?? []).includes('TEAM_ADMIN')).length }}</strong><small>当前已任命的长期职务</small></article>
    <article v-if="embedded"><span>停用账号</span><strong>{{ members.length - activeCount }}</strong><small>历史记录保留</small></article>
  </section>


  <section class="panel members-panel">
    <div v-if="embedded" class="panel-heading">
      <div><p class="eyebrow">队员名录</p><h3>队员资料与职务</h3><p>查看资料、计分和账号状态；“设置归属与职务”维护当前学期身份、中队、组别及职务。</p></div>
      <span class="muted">{{ filtered.length }} / {{ members.length }} 人</span>
    </div>
    <div class="member-toolbar">
      <label class="search-box"><span><IconSearch :size="17" :stroke-width="1.7" aria-hidden="true" /></span><input v-model="search" aria-label="搜索队员" placeholder="搜索姓名、账号、学号或组织" /></label>
      <select v-model="statusFilter" aria-label="筛选账号状态"><option value="active">启用账号</option><option value="inactive">已停用</option><option value="departed">已退队</option><option value="all">全部状态</option></select>
      <select v-if="embedded" v-model="groupFilter" aria-label="筛选所属部门"><option value="ALL">全部部门</option><template v-if="organizationDirectory"><option v-for="department in organizationDirectory.departments.filter(d => d.isActive)" :key="department.id" :value="department.id">{{ registrationDepartmentName(department.id) }}</option></template><template v-else><option v-for="(name, code) in registrationGroupLabels" :key="code" :value="code">{{ name }}</option></template><option value="NONE">未分配部门</option></select>
      <button v-if="canExport" class="secondary-button" type="button" data-tutorial="member-export" @click="showExport = true">导出人员信息 Excel</button>
      <span class="muted">显示 {{ filtered.length }} 人</span>
    </div>
    <p v-if="embedded && !loading && filtered.length" class="member-table-hint">左右滑动表格可查看完整资料和编辑操作。</p>
    <div v-if="loading" class="loading-panel compact">正在加载队员名单…</div>
    <EmptyState v-else-if="!filtered.length" title="没有符合条件的队员" :description="canEdit ? '请调整筛选条件或创建新账号。' : '请调整筛选条件。'" />
    <div v-else class="data-table-wrap">
      <table class="data-table member-table" :class="{ 'integrated-member-table': embedded }">
        <thead><tr><th>队员</th><th>身份 / 年级</th><th v-if="embedded">中队 / 组别</th><th v-else>年级 / 组织</th><th v-if="embedded">兼任职务</th><th>尺码信息</th><th>本学期</th><th>账号状态</th><th>操作</th></tr></thead>
        <tbody>
          <tr v-for="member in filtered" :key="member.id">
            <td data-label="队员"><div class="member-cell"><span class="avatar small">{{ member.displayName.slice(-2) }}</span><div><strong>{{ member.displayName }}</strong><small>{{ displayAccountId(member.username) }}<template v-if="member.studentNo !== member.username"> · {{ member.studentNo || '未填学号' }}</template></small></div></div></td>
            <td data-label="身份 / 年级">{{ memberTypeLabels[member.memberType] }}<small>{{ member.gradeLabel || '未设置年级' }} · {{ roleLabels[member.role] }}</small></td>
            <td v-if="embedded" data-label="中队 / 组别"><span v-if="organizationFor(member.id)?.squadronName" class="organization-tag squadron">{{ organizationFor(member.id)?.squadronName }}</span><span v-else class="muted">{{ member.isActive ? '未分中队' : '不在当前架构' }}</span><small>{{ groupText(member) }} · {{ member.college || '书院未填写' }}</small></td>
            <td v-else data-label="年级 / 组织">{{ member.gradeLabel || '—' }}<small>{{ groupText(member) }} · {{ member.college || '书院未填写' }}</small></td>
            <td v-if="embedded" data-label="兼任职务"><div v-if="organizationFor(member.id)?.positionCodes.length" class="position-tags"><span v-for="code in organizationFor(member.id)?.positionCodes" :key="code">{{ positionName(code) }}</span></div><span v-else class="muted">—</span></td>
            <td data-label="尺码信息"><span :class="{ muted: !sizingFilled(member) }">{{ sizingFilled(member) ? `已填 ${sizingFilled(member)} / ${sizingKeys.length} 项` : '未填写' }}</span><small v-if="member.clothingSize || member.shoeSize">{{ member.clothingSize ? `衣服 ${member.clothingSize}` : '' }}{{ member.clothingSize && member.shoeSize ? ' · ' : '' }}{{ member.shoeSize ? `鞋 ${member.shoeSize}` : '' }}</small></td>
            <td v-if="member.departureId" data-label="本学期"><span class="muted">考勤统计已暂停</span></td><td v-else-if="member.role === 'observer'" data-label="本学期"><span class="muted">不参与考勤计分</span></td>
            <td v-else data-label="本学期"><strong>{{ member.score }} 分</strong><small>预计 {{ member.volunteerHours }} 小时</small></td>
            <td data-label="账号状态"><span class="status-pill" :class="!member.isActive ? 'cancelled' : isLocked(member) ? 'rejected' : member.mustChangePassword ? 'pending' : 'approved'">{{ member.departureId ? '已退队' : !member.isActive ? '已停用' : isLocked(member) ? '已锁定' : member.mustChangePassword ? '待改密' : '已启用' }}</span><small>{{ loginStateText(member) }}</small></td>
            <td data-label="操作"><div class="member-row-actions"><button class="secondary-button compact-button" type="button" @click="openEdit(member)">{{ canEdit && !member.departureId ? '编辑资料' : '查看资料' }}</button><button v-if="embedded && canEdit && semesterActive && member.departureId" class="primary-button compact-button" type="button" :disabled="Boolean(reactivatingId)" @click="reactivateMember(member)">{{ reactivatingId === member.id ? '启用中…' : '重新启用' }}</button><button v-if="embedded && canEdit && semesterActive && !member.departureId && organizationFor(member.id)"  class="secondary-button compact-button" type="button" @click="emit('edit-organization', member.id)">设置归属与职务</button></div></td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>

  <div v-if="showImport" class="modal-backdrop" @click.self="showImport = false">
    <div class="modal-card wide">
      <div class="modal-heading"><div><p class="eyebrow">花名册导入</p><h3>导入队员花名册</h3></div><button type="button" @click="showImport = false">×</button></div>
      <label class="field-label"><span>本批默认队员类型</span><select v-model="importMemberType" required @change="refreshPreview"><option value="" disabled>请选择队员类型</option><option value="reserve_first">预备役</option><option value="formal">正式役</option><option value="retained">留队</option></select></label>
      <div v-if="error" class="alert error" role="alert">{{ error }}</div>
      <label class="excel-drop"><input type="file" accept=".xlsx" @change="previewImport" /><span>选择 .xlsx 花名册</span><small>自动匹配身份、联系方式、身体尺寸与服装鞋码；支持带题号、星号及单位的常见表头；文件不超过 5MB</small><small class="excel-required-note">Excel 文件必须至少包含“姓名”和“学号”两列；学号用于创建登录账号，学号后六位作为初始密码。</small></label>
      <p class="form-note">新增可匹配：宿舍、政治面貌、民族、肩宽、袖长、胸围、腰围、臀围、裤长、小腿围和脚长。以上均为选填，预检后可查看每人的匹配结果。</p>
      <p class="form-note">身体尺寸使用厘米，体重使用千克，最多一位小数；袖长不分左右。衣服与裤子尺码按预设匹配，例如 L、175/80A、L / 32 / 175/80A → 175 / L；旧表头“裤码”仍可识别。鞋码使用欧码。格式不正确的选填内容留空，多列冲突的栏目整列留空；更新已有账号时保留其原资料。</p>
      <div class="form-note">导入采用“按学号匹配”的安全更新：新增账号以学号作为账号、学号后六位作为初始密码，并在首次登录时强制改密；已有账号只更新资料，不重置密码，并保留请假、考勤、计分和借用历史；表格中没有出现的账号不会自动停用。</div>
      <div v-if="importing" class="loading-panel compact">正在预检名单…</div>
      <template v-else-if="importPreview">
        <div class="import-summary">
          <div><span>识别</span><strong>{{ importPreview.summary.total }}</strong></div>
          <div><span>新增</span><strong>{{ importPreview.summary.create }}</strong></div>
          <div><span>更新</span><strong>{{ importPreview.summary.update }}</strong></div>
          <div><span>跳过</span><strong>{{ importPreview.summary.invalid }}</strong></div>
        </div>
        <p v-if="importPreview.matchedColumns?.length" class="import-field-summary">已匹配：{{ importPreview.matchedColumns.map((column) => `${column.header} → ${column.label}`).join('；') }}</p>
        <p v-if="importPreview.summary.warningRows" class="import-warning">{{ importPreview.summary.warningRows }} 行有选填内容无法识别，相关字段已留空，其他有效信息仍可导入。</p>
        <p v-for="warning in importPreview.columnWarnings" :key="warning" class="import-warning">{{ warning }}</p>
        <div class="data-table-wrap import-preview-table">
          <table class="data-table"><thead><tr><th>Excel 行</th><th>姓名 / 学号</th><th>组织</th><th>基础信息匹配结果</th><th>处理方式</th></tr></thead><tbody>
            <tr v-for="row in importPreview.rows.slice(0, 15)" :key="row.rowNumber">
              <td>{{ row.rowNumber }}</td><td><strong>{{ row.displayName || '未填写' }}</strong><small>{{ row.studentNo || '未填写学号' }}</small></td><td>{{ row.gradeLabel || '—' }}<small>{{ row.orgUnit || '待分组' }}</small></td>
              <td class="import-basic-cell"><small v-for="detail in importBasicDetails(row)" :key="detail">{{ detail }}</small><span v-if="!importBasicDetails(row).length">—</span></td>
              <td><span class="status-pill" :class="row.status === 'CREATE' ? 'approved' : row.status === 'UPDATE' ? 'pending' : 'rejected'">{{ row.message }}</span><small v-for="warning in row.warnings" :key="warning" class="import-warning">{{ warning }}</small></td>
            </tr>
          </tbody></table>
        </div>
        <p v-if="importPreview.rows.length > 15" class="preview-more">这里只预览前 15 行，确认后会处理全部 {{ importPreview.rows.length }} 行。</p>
      </template>
      <div class="modal-actions"><button class="secondary-button" type="button" @click="showImport = false">取消</button><button class="primary-button" type="button" :disabled="!importMemberType || importing || !importPreview || importPreview.summary.total === importPreview.summary.invalid" @click="confirmImport">确认导入有效数据</button></div>
    </div>
  </div>

  <div v-if="showForm" class="modal-backdrop" @click.self="showForm = false">
    <form class="modal-card wide" @submit.prevent="save">
      <div class="modal-heading"><div><p class="eyebrow">队员资料</p><h3>{{ !canEditProfile ? '查看队员资料' : editingId ? '编辑队员资料' : '新增队员账号' }}</h3><p v-if="embedded && editingId" class="modal-subtitle">身份、中队、组别与职务请使用名单中的“设置归属与职务”。</p></div><button type="button" aria-label="关闭队员资料" @click="showForm = false">×</button></div>
      <p v-if="editingMember?.departureId" class="form-note">资料已归档。可在「已退队」名单中重新启用。</p><fieldset :disabled="!canEditProfile" class="observer-fieldset">
      <div class="form-columns">
        <label class="field-label"><span>账号</span><input v-model="form.username" :disabled="Boolean(editingId)" minlength="3" required /></label>
        <label class="field-label"><span>姓名</span><input v-model="form.displayName" minlength="2" required /></label>
        <label class="field-label"><span>学号</span><input v-model="form.studentNo" /></label>
        <label class="field-label"><span>账号类别</span><select v-model="form.role" @change="roleChanged"><option value="member">普通账号（权限由当前任职决定）</option><option value="admin">队务管理员（对应长期职务）</option><option value="observer">参观者账号（只读）</option></select></label>
        <label v-if="!embedded || !editingId" class="field-label"><span>在队身份</span><MemberTypeSelect :disabled="form.role === 'observer'" v-model="form.memberType" @change="normalizeOrganization" /></label>
        <label class="field-label"><span>书院</span><select v-model="form.college"><option value="">未填写</option><option v-for="college in colleges" :key="college">{{ college }}</option></select></label>
        <label class="field-label"><span>年级</span><GradeSelect v-model="form.gradeLabel" @change="gradeChanged" /></label>
        <label v-if="!embedded || !editingId" class="field-label"><span>主部门</span><OrganizationDepartmentSelect v-model="form.primaryDepartmentId" :legacy-group="form.dutyGroup" :disabled="form.role === 'observer'" :required="!editingId && form.role !== 'observer'" @group-change="form.dutyGroup = $event; normalizeOrganization()" /></label>
        <label class="field-label"><span>入队日期</span><ChineseDateInput v-model="form.joinedOn" type="date" @change="joinedChanged" /></label>
        <div class="field-label"><span>离队日期</span><div class="validity-fields"><ChineseDateInput v-model="form.leftOn" aria-label="离队日期" type="date" :disabled="form.accountPermanent" /><label class="check-label"><input v-model="form.accountPermanent" type="checkbox" @change="permanentChanged" />永久</label></div><small>{{ form.accountPermanent ? '不受离队日期限制，仍可人工停用' : '离队日期当天仍可使用，次日到期；可手动修改' }}</small></div>
        <label class="field-label"><span>联系电话</span><input v-model="form.phone" /></label>
        <label class="field-label"><span>邮箱</span><input v-model="form.email" type="email" /></label>
      </div>
      <section class="member-measurements"><h4>基础信息（选填）</h4><p class="muted">队员可自行填写，主席团也可代填或修改；保存后立即生效，无需审批。</p><MeasurementsFields :values="form" /></section>
      <section v-if="!embedded || !editingId" class="position-selector"><h4>兼任职务（可不选）</h4><OrganizationPositionSelect v-model="form.positionCodes" :member-type="form.memberType" :disabled="form.role === 'observer'" /></section>
      <p v-if="embedded && editingId" class="form-note">部门与任职请在“设置归属与职务”或“架构设置 → 成员任职”维护。未修改的账号类别不会恢复已经撤销的长期职务。</p>
      <p v-if="!editingId && form.role === 'admin'" class="form-note">创建时会同时任命队务管理员长期职务，实际权限以该职务的当前配置为准。</p>
      <div v-if="error" class="alert error" role="alert">{{ error }}</div>
      <label v-if="editingId" class="field-label"><span>备注</span><textarea v-model="form.notes" rows="3"></textarea></label>
      <p v-if="form.role === 'observer'" class="form-note">参观者为非在役账号，不分配职务、不参与当前学期考勤与计分；可浏览队伍概况、基本成员名录与训练安排，可调整自己的外观和密码。可设置有效期或随时停用。</p>
      <label v-if="editingId" class="check-label"><input v-model="form.isActive" type="checkbox" /><span>账号保持启用</span></label>
      <section v-if="canEditProfile && editingId && editingMember" class="account-security-box">
        <div class="account-security-heading"><div><strong>账号安全</strong><small>{{ loginStateText(editingMember) }}</small></div><div class="heading-actions"><button v-if="isLocked(editingMember) || editingMember.failedLoginAttempts > 0" class="secondary-button" type="button" :disabled="unlockingAccount" @click="unlockMemberAccount">{{ unlockingAccount ? '解除中…' : '解除登录限制' }}</button><button class="secondary-button" type="button" :disabled="resettingPassword || !editingMember.isActive || editingMember.id === session.user?.id" @click="resetMemberPassword">{{ resettingPassword ? '正在重置…' : '生成一次性临时密码' }}</button></div></div>
        <p v-if="editingMember.id === session.user?.id" class="muted">当前登录账号请通过左侧“修改密码”功能更新密码。</p>
        <p v-else-if="!editingMember.isActive" class="muted">停用账号不能重置密码；如需恢复使用，请先勾选“账号保持启用”并保存资料。</p>
        <div v-if="resetCredential" class="temporary-password-card">
          <span>仅本次显示，请立即复制并安全发送</span>
          <div><code>{{ resetCredential.temporaryPassword }}</code><button class="secondary-button" type="button" @click="copyTemporaryPassword(resetCredential.temporaryPassword)">复制临时密码</button></div>
          <small>旧密码和旧登录均已失效；队员使用此密码登录后，系统会要求其设置个人新密码。</small>
        </div>
      </section>
      <div class="form-note">新建或导入的正式账号首次登录时必须修改初始密码；管理员无法查看任何人的原密码。</div>
      </fieldset>
      <div class="modal-actions"><button class="secondary-button" type="button" @click="showForm = false">取消</button><button v-if="canEditProfile" class="primary-button" type="submit" :disabled="saving">{{ saving ? '保存中…' : '保存资料' }}</button></div>
    </form>
  </div>
  <MemberExportDialog v-if="showExport && canEdit" @close="showExport = false" />
</template>

<style scoped>
.member-directory-stats { grid-template-columns: repeat(6, minmax(0, 1fr)); }
.member-table-hint { display: none; }
@media (max-width: 1200px) { .member-directory-stats { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
@media (max-width: 700px) { .member-directory-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); } .member-table-hint { display: block; font-size: 12px; color: var(--muted); margin: 8px 0 12px; } }
.validity-fields { display:flex;align-items:center;gap:12px; }.validity-fields > .chinese-date-input { min-width:0;flex:1; }.validity-fields label { white-space:nowrap;margin:0; }
.member-measurements { margin: 22px 0; border-top: 1px solid var(--line); padding-top: 18px; }.member-measurements h4 { margin: 0 0 10px; }.member-measurements p { font-size: 13px; line-height: 1.7; }
.excel-drop .excel-required-note { font-size: 11px; line-height: 1.7; color: var(--ink); }
.import-field-summary { font-size: 12px; line-height: 1.8; color: var(--muted); overflow-wrap: anywhere; }
.import-basic-cell { min-width: 190px; }.import-basic-cell small { overflow-wrap: anywhere; white-space: normal; }
.import-warning { font-size: 12px; line-height: 1.7; color: var(--red-700); white-space: normal; }
</style>
