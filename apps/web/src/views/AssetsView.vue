<script setup lang="ts">
import ChineseDateInput from '../components/ChineseDateInput.vue';
import { formatChineseDate, formatChineseDateTime } from '../date-display';
import { isObserver } from '../api';
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { IconArchive, IconArrowBack, IconHandMove, IconSearch } from '@tabler/icons-vue';
import { useRoute } from 'vue-router';
import { api, ApiError, session } from '../api';
import { displayAccountId, displayAccountText } from '../account-display';
import EmptyState from '../components/EmptyState.vue';
import RequestEmailReminder from '../components/RequestEmailReminder.vue';
import AssetBorrowPolicyModal from '../components/AssetBorrowPolicyModal.vue';
import AssetBorrowBatchPolicyModal from '../components/AssetBorrowBatchPolicyModal.vue';
import AssetVariantBorrowStatus from '../components/AssetVariantBorrowStatus.vue';
import AssetRenameControl from '../components/AssetRenameControl.vue';
import ActionMenu from '../components/ActionMenu.vue';
import AssetInventoryBoard from '../components/AssetInventoryBoard.vue';
import type { InventoryCard } from '../asset-display';
import AssetBorrowSpecialAccessModal from '../components/AssetBorrowSpecialAccessModal.vue';
import UniformLoanRequestModal from '../components/UniformLoanRequestModal.vue';
import { assetPages, type AssetPage } from '../asset-navigation';

const props = withDefaults(defineProps<{ page?: AssetPage }>(), { page: 'summary' });
const currentPage = computed(() => assetPages.find((item) => item.page === props.page)!);

interface BorrowEligibility { allowed: boolean; reason: 'ALLOWED' | 'NO_ACTIVE_MEMBERSHIP' | 'INACTIVE' | 'CONSUMABLE' | 'PAUSED' | 'PERSON_DENIED' | 'RESTRICTED' }
interface InlineBorrowPolicy {
  categoryId: string; variantId: string | null;
  mode: 'OPEN' | 'RESTRICTED' | 'PAUSED'; resumeMode: 'OPEN' | 'RESTRICTED' | 'PAUSED' | 'INHERIT';
}

interface VariantNote {
  id: string;
  content: string;
  status: 'OPEN' | 'RESOLVED';
  authorName: string;
  authorUsername: string;
  createdAt: string;
  resolvedByName: string | null;
  resolvedAt: string | null;
}

interface BorrowerOption {
  username: string;
  displayName: string;
  memberType: string;
  orgUnit: string | null;
}

interface Variant {
  id: string;
  label: string;
  itemCode: string | null;
  fit: AssetFit;
  serialized: boolean;
  totalQuantity: number;
  availableQuantity: number;
  isActive: boolean;
  borrowEligibility: BorrowEligibility;
  notes: VariantNote[];
}

interface Category {
  id: string;
  name: string;
  trackingMode: string;
  allowPartialReturn: boolean;
  fitEnabled: boolean;
  overviewGroup: string | null;
  overviewOrder: number;
  createdAt: string;
  variants: Variant[];
}

interface OverviewGroup {
  key: string;
  name: string;
  order: number;
  categories: Category[];
  availableQuantity: number;
  totalQuantity: number;
  variantCount: number;
}

interface Loan {
  id: string;
  borrowerUsername: string;
  borrowerName: string;
  issuedByName: string;
  borrowedAt: string;
  dueAt: string | null;
  returnedAt: string | null;
  purpose: string;
  status: 'BORROWED' | 'PARTIAL' | 'RETURNED' | 'OVERDUE';
  canManage: boolean;
  items: Array<Variant & { variantId: string; categoryId: string; name: string; quantity: number; returnedQuantity: number; damageNote: string | null; allowPartialReturn: boolean }>;
  returns: Array<{ id: string; variantId: string; name: string; label: string; quantity: number; damageNote: string | null; disposition: 'AVAILABLE' | 'DAMAGED' | 'LOST'; returnedByName: string; returnedAt: string }>;
  dueDateChanges: Array<{ id: string; previousDueAt: string | null; newDueAt: string; reason: string; changedByName: string; createdAt: string }>;
}

interface LoanRequest {
  id: string;
  status: 'PENDING' | 'APPROVED' | 'DISPATCHED' | 'REJECTED' | 'CANCELLED';
  purpose: string;
  dueAt: string | null;
  reviewNote: string | null;
  createdAt: string;
  reviewedAt: string | null;
  dispatchedAt: string | null;
  loanId: string | null;
  requesterUsername: string;
  requesterName: string;
  approverUsername: string | null;
  approverName: string | null;
  reviewedByName: string | null;
  dispatchedByName: string | null;
  routingType: 'LOGISTICS_GROUP' | 'LEGACY_RELATION';
  routingLabel: string;
  eligibleApproverNames: string[];
  isLegacyRouting: boolean;
  eligibilityBlocked: boolean;
  canReview: boolean;
  canDispatch: boolean;
  items: Array<{
    variantId: string; categoryName: string; label: string;
    quantity: number; availableQuantity: number;
  }>;
}

interface ReturnRequest {
  id: string; loanId: string; requesterId: string; requesterName: string;
  note: string | null; status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'COMPLETED' | 'SUPERSEDED';
  reviewNote: string | null; reviewedByName: string | null; completedByName: string | null;
  createdAt: string; reviewedAt: string | null; completedAt: string | null;
  canReview: boolean; canReceive: boolean;
  items: Array<{ variantId: string; quantity: number; name: string; label: string }>;
}

interface AssetPermissions {
  canReviewUniform: boolean;
  canDispatchUniform: boolean;
  canManageReturns: boolean;
  canProposeCategory: boolean;
  canReviewCategory: boolean;
  canManageCatalog: boolean;
  canManageStock: boolean;
  canManageNotes: boolean;
  canDirectIssue: boolean;
  canConsumeNonUniform: boolean;
  canViewMovements: boolean;
  canManageBorrowPolicy: boolean;
  directIssueScope: 'ALL' | 'NON_UNIFORM' | 'NONE';
}

interface CategoryProposal {
  id: string;
  name: string;
  trackingMode: 'SIZE_QUANTITY' | 'INDIVIDUAL' | 'CONSUMABLE';
  allowPartialReturn: boolean;
  fitEnabled: boolean;
  overviewGroup: string | null;
  reason: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
  reviewNote: string | null;
  proposerUsername: string;
  proposerName: string;
  reviewerName: string | null;
  createdAt: string;
  reviewedAt: string | null;
  canReview: boolean;
}

interface StockMovement {
  id: string; movementType: string; totalDelta: number; availableDelta: number;
  reason: string; sourceType: string | null; sourceId: string | null;
  categoryName: string; label: string; operatorName: string | null; createdAt: string;
}

const categories = ref<Category[]>([]);
const route = useRoute();
const loans = ref<Loan[]>([]);
const loanRequests = ref<LoanRequest[]>([]);
const returnRequests = ref<ReturnRequest[]>([]);
const movements = ref<StockMovement[]>([]);
const categoryProposals = ref<CategoryProposal[]>([]);
const archivedCategories = ref<ArchivedCategory[]>([]);
const permissions = ref<AssetPermissions>({
  canReviewUniform: false,
  canDispatchUniform: false,
  canManageReturns: false,
  canProposeCategory: false,
  canReviewCategory: false,
  canManageCatalog: false,
  canManageStock: false,
  canManageNotes: false,
  canDirectIssue: false,
  canConsumeNonUniform: false,
  canViewMovements: false,
  canManageBorrowPolicy: false,
  directIssueScope: 'NONE',
});
const loading = ref(true);
const loadFailed = ref(false);
const error = ref('');
const notice = ref('');
const showLoanForm = ref(false);
const showRequestForm = ref(false);
const showRequestReview = ref(false);
const showBorrowHistory = ref(false);
const showReturnHistory = ref(false);
const showReturnForm = ref(false);
const showReturnRequestForm = ref(false);
const showReturnReview = ref(false);
const showDueDateForm = ref(false);
const showMaintenance = ref(false);
const showCategoryProposalForm = ref(false);
const showConsumeForm = ref(false);
const showBorrowPolicy = ref(false);
const policyCategoryId = ref(''), policyVariantId = ref<string | null>(null);
const showBatchBorrowPolicy = ref(false), batchPolicyCategoryId = ref('');
const showBorrowSpecialAccess = ref(false);
const selectedOverviewKey = ref<string | null>(null);
const selectedCategoryId = ref<string | null>(null);
const inlineBorrowPolicies = ref<InlineBorrowPolicy[]>([]);
const inlineBorrowPoliciesReady = ref(false), inlineBorrowPoliciesLoading = ref(false), inlineBorrowPoliciesError = ref('');
let inlineBorrowPolicyRequest = 0;
const categoryFitFilter = ref<AssetFit | 'ALL'>('ALL');
const categorySpecSearch = ref('');
const categorySettingsOpen = ref(false);
const categorySettingsForm = reactive({ trackingMode: 'SIZE_QUANTITY', allowPartialReturn: true, fitEnabled: false, overviewGroup: '' });
const pendingCategorySettings = ref<{
  categoryId: string;
  payload: { trackingMode: string; allowPartialReturn: boolean; fitEnabled: boolean; overviewGroup: string | null };
  timeoutId: number;
  deadline: number;
} | null>(null);
const fitDrafts = reactive<Record<string, AssetFit>>({});
const reclassifyForm = reactive({ sourceVariantId: '', targetVariantId: '', quantity: 1, reason: '' });
const previewError = ref('');
const previewNotice = ref('');
const returningLoan = ref<Loan | null>(null);
const receivingRequest = ref<ReturnRequest | null>(null);
const reviewingReturnRequest = ref<ReturnRequest | null>(null);
const returnReview = reactive({ status: 'APPROVED' as 'APPROVED' | 'REJECTED', reviewNote: '' });
const dueDateLoan = ref<Loan | null>(null);
const reviewingRequest = ref<LoanRequest | null>(null);
const noteTarget = ref<{ categoryId: string; categoryName: string; variant: Variant } | null>(null);
const noteContent = ref('');
const processingNotes = reactive<Record<string, { timeoutId: number; deadline: number; action: 'resolve' | 'delete' }>>({});
const pendingCatalogDeletion = ref<{ kind: 'category' | 'variant'; id: string; timeoutId: number; deadline: number } | null>(null);
const processingDispatches = reactive<Record<string, { timeoutId: number; deadline: number }>>({});
const processingReturn = ref<{ timeoutId: number; deadline: number; items: ReturnLoanPayload[] } | null>(null);
const processingClock = ref(Date.now());
let processingClockId: number | undefined;
const saving = ref(false);
const requestedLoanStatus = String(route.query.loanStatus ?? '').toUpperCase();
const loanStatus = ref<'ALL' | 'OVERDUE'>(
  requestedLoanStatus === 'OVERDUE'
    ? 'OVERDUE'
    : 'ALL',
);
const loanSearch = ref('');
const borrowerOptions = ref<BorrowerOption[]>([]);
const borrowerSearch = ref('');
const borrowerOptionsVisible = ref(false);
const form = reactive({ borrowerUsername: '', purpose: '升旗任务', useReturnDate: false, dueAt: '' });
const returnRequestNote = ref('');
const reminderMode = ref<'OVER_7' | 'OVER_30' | 'ALL' | 'SELECTED'>('OVER_30');
const selectedReminderIds = ref<string[]>([]);
const requestReview = reactive({ status: 'APPROVED' as 'APPROVED' | 'REJECTED', reviewNote: '' });
const dueDateForm = reactive({ dueDate: '', reason: '' });
const loanItems = ref<Array<{ variantId: string; quantity: number }>>([]);
const returnItems = ref<Array<{ variantId: string; categoryId: string; name: string; label: string; remaining: number; quantity: number; allowPartialReturn: boolean; disposition: 'AVAILABLE' | 'DAMAGED' | 'LOST'; damageNote: string }>>([]);
type ReturnLoanPayload = { variantId: string; quantity: number; disposition: 'AVAILABLE' | 'DAMAGED' | 'LOST'; damageNote?: string };
const categoryForm = reactive({ name: '', trackingMode: 'SIZE_QUANTITY', allowPartialReturn: true, fitEnabled: false, overviewGroup: '', borrowMode: '' });
const variantForm = reactive({ categoryId: '', label: '', itemCode: '', initialQuantity: 0, fit: '' });
const adjustForm = reactive({ categoryId: '', variantId: '', action: 'RESTOCK', direction: 'IN', quantity: 1, reason: '' });
const categoryToArchiveId = ref('');
const variantToArchiveId = ref('');
const proposalForm = reactive({ name: '', trackingMode: 'SIZE_QUANTITY', allowPartialReturn: true, fitEnabled: false, overviewGroup: '', reason: '' });
const consumeForm = reactive({ reason: '' });
const consumeItems = ref<Array<{ variantId: string; quantity: number }>>([]);
const borrowerEligibility = ref<Record<string, BorrowEligibility>>({});
const borrowerEligibilityLoading = ref(false);
let borrowerEligibilityRequest = 0;

const canManage = computed(() => permissions.value.canReviewUniform || permissions.value.canDispatchUniform || permissions.value.canManageReturns || permissions.value.canDirectIssue);
const canMaintain = computed(() => permissions.value.canManageCatalog || permissions.value.canManageStock);
const variants = computed(() => categories.value.flatMap((category) => category.variants.map((variant) => ({
  ...variant,
  categoryId: category.id,
  categoryName: category.name,
  overviewGroup: category.overviewGroup,
  trackingMode: category.trackingMode,
}))));
const activeVariants = computed(() => variants.value.filter((variant) => variant.isActive));
const deletableVariants = computed(() => activeVariants.value.filter((variant) => variant.categoryId === variantForm.categoryId));
const adjustmentVariants = computed(() => activeVariants.value.filter((variant) =>
  variant.categoryId === adjustForm.categoryId,
));

function selectVariantCategory() {
  cancelCatalogDeletion('variant');
  variantToArchiveId.value = '';
  variantForm.fit = '';
}

function categoryModeChanged(form: { trackingMode: string; allowPartialReturn: boolean; overviewGroup: string }) {
  if (form.trackingMode === 'CONSUMABLE') {
    form.allowPartialReturn = false;
    form.overviewGroup = '';
  }
}

function categoryPayload(form: { name: string; trackingMode: string; allowPartialReturn: boolean; fitEnabled: boolean; overviewGroup: string; borrowMode?: string; reason?: string }) {
  return {
    name: form.name,
    trackingMode: form.trackingMode,
    allowPartialReturn: form.trackingMode !== 'CONSUMABLE' && form.allowPartialReturn,
    fitEnabled: form.fitEnabled,
    overviewGroup: form.overviewGroup || undefined,
    ...(form.borrowMode || form.trackingMode === 'CONSUMABLE'
      ? { borrowMode: form.trackingMode === 'CONSUMABLE' ? 'PAUSED' : form.borrowMode } : {}),
    ...(form.reason === undefined ? {} : { reason: form.reason }),
  };
}

type AssetFit = 'UNSPECIFIED' | 'MEN' | 'WOMEN' | 'UNISEX';
interface ArchivedCategory { id: string; name: string; trackingMode: string; archivedAt: string | null; variantCount: number }

function selectAdjustmentCategory() {
  adjustForm.variantId = '';
}
const directIssueVariants = computed(() => activeVariants.value.filter((variant) =>
  variant.trackingMode !== 'CONSUMABLE'
    && (permissions.value.directIssueScope === 'ALL' || variant.overviewGroup !== '礼服'),
));
const directIssueSelectionValid = computed(() => Boolean(selectedBorrower.value)
  && !borrowerEligibilityLoading.value && loanItems.value.length > 0
  && loanItems.value.every((item) => borrowerEligibility.value[item.variantId]?.allowed));
const consumableVariants = computed(() => activeVariants.value.filter((variant) =>
  variant.overviewGroup !== '礼服' && variant.trackingMode === 'CONSUMABLE',
));
const activeLoanRequests = computed(() => loanRequests.value.filter((request) => ['PENDING', 'APPROVED'].includes(request.status)));
const completedLoanRequests = computed(() => loanRequests.value.filter((request) => !['PENDING', 'APPROVED'].includes(request.status)));
const pendingRequestCount = computed(() => activeLoanRequests.value.length);
const activeLoans = computed(() => loans.value.filter((loan) => loan.status !== 'RETURNED'));
const reminderCandidates = computed(() => activeLoans.value.filter((loan) => {
  if (reminderMode.value === 'ALL') return true;
  if (reminderMode.value === 'SELECTED') return selectedReminderIds.value.includes(loan.id);
  return new Date(loan.borrowedAt).getTime() <= Date.now()
    - (reminderMode.value === 'OVER_7' ? 7 : 30) * 24 * 60 * 60 * 1000;
}));
const activeReturnRequests = computed(() => returnRequests.value.filter((request) =>
  request.status === 'PENDING' || request.status === 'APPROVED'));
const returnedLoans = computed(() => loans.value.filter((loan) => loan.status === 'RETURNED'));
const overdueLoanCount = computed(() => loans.value.filter((loan) => loan.status === 'OVERDUE').length);
const filteredLoans = computed(() => {
  const keyword = loanSearch.value.trim().toLocaleLowerCase('zh-CN');
  return activeLoans.value.filter((loan) => {
    const matchesStatus = loanStatus.value === 'ALL'
      || loan.status === loanStatus.value;
    if (!matchesStatus) return false;
    if (!keyword) return true;
    const content = [
      loan.borrowerName, loan.borrowerUsername, loan.purpose,
      ...loan.items.flatMap((item) => [item.name, item.label]),
    ].join(' ').toLocaleLowerCase('zh-CN');
    return content.includes(keyword);
  });
});
const selectedBorrower = computed(() => borrowerOptions.value.find((item) => item.username === form.borrowerUsername) ?? null);
const filteredBorrowers = computed(() => {
  const keyword = borrowerSearch.value.trim().toLocaleLowerCase('zh-CN');
  if (!keyword) return borrowerOptions.value;
  return borrowerOptions.value.filter((item) =>
    `${item.displayName} ${item.username} ${item.orgUnit ?? ''}`.toLocaleLowerCase('zh-CN').includes(keyword),
  );
});
const borrowerNotFound = computed(() => borrowerSearch.value.trim().length > 0 && filteredBorrowers.value.length === 0);
const overviewGroups = computed<OverviewGroup[]>(() => {
  const groups = new Map<string, { key: string; name: string; order: number; categories: Category[] }>();
  for (const category of categories.value) {
    const name = category.overviewGroup || category.name;
    const key = category.overviewGroup ? `group:${category.overviewGroup}` : `category:${category.id}`;
    const current = groups.get(key) ?? { key, name, order: category.overviewOrder ?? 100, categories: [] };
    current.order = Math.min(current.order, category.overviewOrder ?? 100);
    current.categories.push(category);
    groups.set(key, current);
  }
  return [...groups.values()]
    .map((group) => {
      const groupVariants = group.categories.flatMap((category) => category.variants).filter((variant) => variant.isActive);
      return {
        ...group,
        availableQuantity: groupVariants.reduce((sum, variant) => sum + variant.availableQuantity, 0),
        totalQuantity: groupVariants.reduce((sum, variant) => sum + variant.totalQuantity, 0),
        variantCount: groupVariants.length,
      };
    })
    .sort((left, right) => left.order - right.order || left.name.localeCompare(right.name, 'zh-CN'));
});
const selectedOverview = computed(() => overviewGroups.value.find((group) => group.key === selectedOverviewKey.value) ?? null);
const inventoryCards = computed<InventoryCard[]>(() => categories.value.map((category) => ({
  id: category.id, name: category.name, createdAt: category.createdAt ?? '', trackingLabel: trackingModeLabel(category.trackingMode),
  searchText: category.overviewGroup ?? '', status: categoryBorrowStatus(category), availableQuantity: categoryAvailable(category),
  totalQuantity: categoryTotal(category), summary: categoryFitSummary(category), noteCount: categoryOpenNoteCount(category),
  variantCount: activeCategoryVariants(category).length,
})));
const selectedCategory = computed(() => categories.value.find((category) => category.id === selectedCategoryId.value) ?? null);
const canEditVariantSettings = computed(() => !!selectedCategory.value && (
  permissions.value.canManageBorrowPolicy && selectedCategory.value.trackingMode !== 'CONSUMABLE'
  || permissions.value.canManageCatalog && selectedCategory.value.fitEnabled
));
const selectedVariantCategory = computed(() => categories.value.find((category) => category.id === variantForm.categoryId) ?? null);
const reclassifySources = computed(() => selectedCategory.value?.trackingMode === 'SIZE_QUANTITY'
  ? selectedCategory.value.variants.filter((variant) => variant.isActive && variant.fit === 'UNSPECIFIED' && variant.availableQuantity > 0)
  : []);
const reclassifySource = computed(() => reclassifySources.value.find((variant) => variant.id === reclassifyForm.sourceVariantId) ?? null);
const reclassifyTargets = computed(() => selectedCategory.value?.variants.filter((variant) =>
  variant.isActive && !variant.serialized && variant.fit !== 'UNSPECIFIED'
  && variant.label === reclassifySource.value?.label) ?? []);
const visibleCategoryVariants = computed(() => {
  const category = selectedCategory.value;
  if (!category) return [];
  const search = categorySpecSearch.value.trim().toLocaleLowerCase('zh-CN');
  return category.variants
    .filter((variant) => variant.isActive && (categoryFitFilter.value === 'ALL' || variant.fit === categoryFitFilter.value))
    .filter((variant) => !search || [variant.label, variant.itemCode ?? '', fitLabel(variant.fit)]
      .join(' ').toLocaleLowerCase('zh-CN').includes(search))
    .sort((left, right) => left.fit.localeCompare(right.fit) || left.label.localeCompare(right.label, 'zh-CN', { numeric: true }));
});

function fitLabel(fit: AssetFit) {
  return ({ MEN: '男款', WOMEN: '女款', UNISEX: '通用', UNSPECIFIED: '待核验' } as const)[fit];
}

function trackingModeLabel(mode: string) {
  return ({ SIZE_QUANTITY: '按规格数量借还', INDIVIDUAL: '逐件编号借还', CONSUMABLE: '消耗品数量管理' } as Record<string, string>)[mode] ?? mode;
}

function borrowStatusLabel(eligibility: BorrowEligibility | undefined) {
  if (!eligibility) return '借用资格待核验';
  if (eligibility.allowed) return '可借用';
  if (eligibility.reason === 'PAUSED') return '暂停借用';
  if (eligibility.reason === 'CONSUMABLE') return '消耗品不可借用';
  return '无借用权限';
}

function categoryBorrowStatus(category: Category) {
  if (category.trackingMode === 'CONSUMABLE') return '消耗品不可借用';
  const active = activeCategoryVariants(category);
  if (!active.length) return '';
  const allowed = active.filter((variant) => variant.borrowEligibility?.allowed).length;
  if (allowed === active.length) return '可借用';
  if (allowed) return '部分规格可借';
  return active.every((variant) => variant.borrowEligibility?.reason === 'PAUSED')
    ? '暂停借用' : '无借用权限';
}

function variantDisplayLabel(variant: Variant) {
  return variant.fit === 'UNSPECIFIED' ? variant.label : `${fitLabel(variant.fit)} · ${variant.label}`;
}

function activeCategoryVariants(category: Category) {
  return category.variants.filter((variant) => variant.isActive);
}

function categoryOpenNoteCount(category: Category) {
  return activeCategoryVariants(category).reduce((sum, variant) =>
    sum + (variant.notes?.filter((note) => note.status === 'OPEN').length ?? 0), 0);
}

function categoryFitSummary(category: Category) {
  const active = activeCategoryVariants(category);
  if (!category.fitEnabled) {
    const unit = category.trackingMode === 'INDIVIDUAL' ? '个编号' : category.trackingMode === 'CONSUMABLE' ? '个品项' : '个规格';
    return `${active.length} ${unit}`;
  }
  const parts = (['MEN', 'WOMEN', 'UNISEX', 'UNSPECIFIED'] as AssetFit[])
    .map((fit) => ({ fit, count: active.filter((variant) => variant.fit === fit).length }))
    .filter((item) => item.count > 0)
    .map((item) => `${fitLabel(item.fit)} ${item.count}`);
  return parts.length ? parts.join(' · ') : '尚未建立规格';
}

function openInventoryCategory(id: string) {
  const category = categories.value.find((item) => item.id === id); if (category) openCategoryPreview(category);
}
function openInventoryOverview(key: string) {
  const group = overviewGroups.value.find((item) => item.key === key); if (group) openOverviewPreview(group);
}
function openBorrowPolicy(categoryId = '', variantId: string | null = null) {
  if (!permissions.value.canManageBorrowPolicy) return;
  policyCategoryId.value = categoryId; policyVariantId.value = variantId; showBorrowPolicy.value = true;
}
function openBatchBorrowPolicy(categoryId = '') {
  if (!permissions.value.canManageBorrowPolicy) return;
  showBorrowPolicy.value = false; batchPolicyCategoryId.value = categoryId; showBatchBorrowPolicy.value = true;
}

async function loadInlineBorrowPolicies() {
  const request = ++inlineBorrowPolicyRequest, categoryId = selectedCategoryId.value;
  inlineBorrowPoliciesReady.value = false;
  inlineBorrowPoliciesLoading.value = false;
  inlineBorrowPoliciesError.value = '';
  if (!categoryId || !permissions.value.canManageBorrowPolicy || selectedCategory.value?.trackingMode === 'CONSUMABLE') return;
  inlineBorrowPoliciesLoading.value = true;
  try {
    const result = await api<{ policies: InlineBorrowPolicy[] }>('/assets/borrow-policies');
    if (request !== inlineBorrowPolicyRequest || categoryId !== selectedCategoryId.value) return;
    inlineBorrowPolicies.value = result.policies;
    inlineBorrowPoliciesReady.value = true;
  } catch (cause) {
    if (request === inlineBorrowPolicyRequest && categoryId === selectedCategoryId.value) {
      inlineBorrowPoliciesError.value = cause instanceof Error ? cause.message : '借用状态加载失败';
    }
  } finally {
    if (request === inlineBorrowPolicyRequest) inlineBorrowPoliciesLoading.value = false;
  }
}

function inlineBorrowPolicy(categoryId: string, variantId: string | null) {
  return inlineBorrowPolicies.value.find((item) => item.categoryId === categoryId && item.variantId === variantId);
}

let inlineBorrowRefreshRunning = false, inlineBorrowRefreshPending = false;
async function refreshAfterVariantBorrowStatusSave() {
  inlineBorrowRefreshPending = true;
  if (inlineBorrowRefreshRunning) return;
  inlineBorrowRefreshRunning = true;
  try {
    // Queue another read when a second save completes during the first refresh.
    while (inlineBorrowRefreshPending) {
      inlineBorrowRefreshPending = false;
      await load();
    }
  } finally {
    inlineBorrowRefreshRunning = false;
  }
}

function handleVariantBorrowStatusSaved(message: string) {
  previewNotice.value = message;
  void refreshAfterVariantBorrowStatusSave();
}

watch(selectedCategoryId, () => { void loadInlineBorrowPolicies(); });

function openCategoryPreview(category: Category) {
  cancelPendingCategorySettings();
  categorySettingsOpen.value = false;
  selectedOverviewKey.value = null;
  selectedCategoryId.value = category.id;
  categoryFitFilter.value = 'ALL';
  categorySpecSearch.value = '';
  previewError.value = '';
  previewNotice.value = '';
  reclassifyForm.sourceVariantId = '';
  reclassifyForm.targetVariantId = '';
  reclassifyForm.quantity = 1;
  reclassifyForm.reason = '';
  for (const variant of category.variants) fitDrafts[variant.id] = variant.fit;
}

function closeCategoryPreview() {
  cancelPendingCategorySettings();
  categorySettingsOpen.value = false;
  selectedCategoryId.value = null;
}

function openCategorySettings(category: Category) {
  if (categorySettingsOpen.value) {
    closeCategorySettings();
    return;
  }
  categorySettingsForm.trackingMode = category.trackingMode;
  categorySettingsForm.allowPartialReturn = category.allowPartialReturn;
  categorySettingsForm.fitEnabled = category.fitEnabled;
  categorySettingsForm.overviewGroup = category.overviewGroup ?? '';
  categorySettingsOpen.value = true;
  previewError.value = '';
}

function closeCategorySettings() {
  cancelPendingCategorySettings();
  categorySettingsOpen.value = false;
}

function categorySettingsChanged(category: Category) {
  return categorySettingsForm.trackingMode !== category.trackingMode
    || categorySettingsForm.allowPartialReturn !== category.allowPartialReturn
    || categorySettingsForm.fitEnabled !== category.fitEnabled
    || (categorySettingsForm.overviewGroup || null) !== category.overviewGroup;
}

function categorySettingsSeconds() {
  const pending = pendingCategorySettings.value;
  return pending ? Math.max(1, Math.ceil((pending.deadline - processingClock.value) / 1000)) : 0;
}

function cancelPendingCategorySettings() {
  if (!pendingCategorySettings.value) return;
  window.clearTimeout(pendingCategorySettings.value.timeoutId);
  pendingCategorySettings.value = null;
  stopProcessingClockIfIdle();
}

function toggleCategorySettings() {
  if (pendingCategorySettings.value) {
    cancelPendingCategorySettings();
    previewNotice.value = '已撤销，本次修改未保存';
    return;
  }
  const category = selectedCategory.value;
  if (!category || !categorySettingsChanged(category)) return;
  previewError.value = '';
  previewNotice.value = '';
  const duration = 5000;
  const deadline = Date.now() + duration;
  const payload = {
    trackingMode: categorySettingsForm.trackingMode,
    allowPartialReturn: categorySettingsForm.trackingMode === 'CONSUMABLE' ? false : categorySettingsForm.allowPartialReturn,
    fitEnabled: categorySettingsForm.fitEnabled,
    overviewGroup: categorySettingsForm.overviewGroup || null,
  };
  const timeoutId = window.setTimeout(() => { void completeCategorySettings(); }, duration);
  pendingCategorySettings.value = { categoryId: category.id, payload, timeoutId, deadline };
  startProcessingClock();
}

async function completeCategorySettings() {
  const pending = pendingCategorySettings.value;
  if (!pending) return;
  pendingCategorySettings.value = null;
  stopProcessingClockIfIdle();
  saving.value = true;
  try {
    const result = await api<{ message: string }>(`/assets/categories/${pending.categoryId}`, {
      method: 'PATCH', body: JSON.stringify(pending.payload),
    });
    await load();
    categorySettingsOpen.value = false;
    previewNotice.value = result.message;
  } catch (reason) {
    previewError.value = reason instanceof Error ? reason.message : '修改管理类型失败';
  } finally {
    saving.value = false;
  }
}

function selectReclassifySource() {
  reclassifyForm.targetVariantId = '';
  reclassifyForm.quantity = 1;
}

function prepareReclassifyTarget(category: Category) {
  variantForm.categoryId = category.id;
  variantForm.label = reclassifySource.value?.label ?? '';
  variantForm.itemCode = '';
  variantForm.initialQuantity = 0;
  variantForm.fit = '';
  closeCategoryPreview();
  showMaintenance.value = true;
}

async function reclassifyStock() {
  if (!reclassifySource.value || !reclassifyForm.targetVariantId) return;
  saving.value = true;
  previewError.value = '';
  previewNotice.value = '';
  try {
    const result = await api<{ message: string }>(`/assets/variants/${reclassifySource.value.id}/reclassify`, {
      method: 'POST', body: JSON.stringify({
        targetVariantId: reclassifyForm.targetVariantId,
        quantity: Number(reclassifyForm.quantity), reason: reclassifyForm.reason.trim(),
      }),
    });
    await load();
    previewNotice.value = result.message;
    reclassifyForm.sourceVariantId = '';
    reclassifyForm.targetVariantId = '';
    reclassifyForm.quantity = 1;
    reclassifyForm.reason = '';
  } catch (reason) {
    previewError.value = reason instanceof Error ? reason.message : '库存转入失败';
  } finally {
    saving.value = false;
  }
}

function openOverviewPreview(group: OverviewGroup) {
  if (group.categories.length === 1) openCategoryPreview(group.categories[0]);
  else selectedOverviewKey.value = group.key;
}

async function saveVariantFit(variant: Variant) {
  const fit = fitDrafts[variant.id];
  if (!fit || fit === variant.fit) return;
  saving.value = true;
  previewError.value = '';
  previewNotice.value = '';
  try {
    const result = await api<{ message: string }>(`/assets/variants/${variant.id}`, {
      method: 'PATCH', body: JSON.stringify({ fit }),
    });
    await load();
    previewNotice.value = result.message;
  } catch (reason) {
    previewError.value = reason instanceof Error ? reason.message : '版型保存失败';
  } finally {
    saving.value = false;
  }
}

function categoryAvailable(category: Category) {
  return category.variants.filter((variant) => variant.isActive).reduce((sum, variant) => sum + variant.availableQuantity, 0);
}

function categoryTotal(category: Category) {
  return category.variants.filter((variant) => variant.isActive).reduce((sum, variant) => sum + variant.totalQuantity, 0);
}

function openVariantNotes(category: Category, variant: Variant) {
  noteTarget.value = { categoryId: category.id, categoryName: category.name, variant };
  noteContent.value = '';
  selectedOverviewKey.value = null;
}

function refreshOpenNoteTarget(target: { categoryId: string; variant: Variant } | null) {
  if (!target) return;
  const refreshedCategory = categories.value.find((category) => category.id === target.categoryId);
  const refreshedVariant = refreshedCategory?.variants.find((variant) => variant.id === target.variant.id);
  if (refreshedCategory && refreshedVariant) {
    noteTarget.value = {
      categoryId: refreshedCategory.id,
      categoryName: refreshedCategory.name,
      variant: refreshedVariant,
    };
  } else {
    noteTarget.value = null;
  }
}

function startProcessingClock() {
  if (processingClockId !== undefined) return;
  processingClock.value = Date.now();
  processingClockId = window.setInterval(() => {
    processingClock.value = Date.now();
  }, 100);
}

function stopProcessingClockIfIdle() {
  if (Object.keys(processingNotes).length || pendingCatalogDeletion.value || pendingCategorySettings.value || Object.keys(processingDispatches).length || processingReturn.value || processingClockId === undefined) return;
  window.clearInterval(processingClockId);
  processingClockId = undefined;
}

function isNoteProcessing(noteId: string) {
  return Boolean(processingNotes[noteId]);
}

function processingSeconds(noteId: string) {
  const pending = processingNotes[noteId];
  if (!pending) return 0;
  return Math.max(1, Math.ceil((pending.deadline - processingClock.value) / 1000));
}

function noteProcessingAction(noteId: string) {
  return processingNotes[noteId]?.action ?? null;
}

function toggleNoteProcessing(note: VariantNote, action: 'resolve' | 'delete') {
  const pending = processingNotes[note.id];
  if (pending) {
    if (pending.action !== action) return;
    window.clearTimeout(pending.timeoutId);
    delete processingNotes[note.id];
    stopProcessingClockIfIdle();
    return;
  }
  const duration = 3000;
  const deadline = Date.now() + duration;
  const timeoutId = window.setTimeout(() => {
    void completeVariantNote(note, action);
  }, duration);
  processingNotes[note.id] = { timeoutId, deadline, action };
  startProcessingClock();
}

async function completeVariantNote(note: VariantNote, action: 'resolve' | 'delete') {
  const pending = processingNotes[note.id];
  if (!pending || pending.action !== action) return;
  delete processingNotes[note.id];
  stopProcessingClockIfIdle();
  const target = noteTarget.value;
  try {
    const result = await api<{ message: string }>(
      action === 'resolve' ? `/assets/notes/${note.id}/resolve` : `/assets/notes/${note.id}`,
      { method: action === 'resolve' ? 'PATCH' : 'DELETE' },
    );
    notice.value = result.message;
  } catch (reason) {
    if (reason instanceof ApiError && reason.status === 404) {
      notice.value = '该备注已经由其他负责人处理或删除';
    } else {
      error.value = reason instanceof Error ? reason.message : action === 'resolve' ? '备注处理失败' : '备注删除失败';
    }
  } finally {
    await load();
    refreshOpenNoteTarget(target);
  }
}

async function publishVariantNote() {
  const target = noteTarget.value;
  if (!target || !permissions.value.canManageNotes) return;
  saving.value = true;
  error.value = '';
  try {
    const result = await api<{ message: string }>(`/assets/variants/${target.variant.id}/notes`, {
      method: 'POST', body: JSON.stringify({ content: noteContent.value }),
    });
    notice.value = result.message;
    noteContent.value = '';
    await load();
    refreshOpenNoteTarget(target);
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '物资备注发布失败';
  } finally {
    saving.value = false;
  }
}

async function load() {
  loading.value = true;
  loadFailed.value = false;
  error.value = '';
  try {
    permissions.value = await api<AssetPermissions>('/assets/permissions');
    [categories.value, loans.value, loanRequests.value, returnRequests.value, movements.value, categoryProposals.value, archivedCategories.value] = await Promise.all([
      props.page !== 'return' ? api<Category[]>('/assets') : Promise.resolve([]),
      props.page === 'return' ? api<Loan[]>('/assets/loans') : Promise.resolve([]),
      props.page === 'borrow' ? api<LoanRequest[]>('/assets/loan-requests') : Promise.resolve([]),
      props.page === 'return' ? api<ReturnRequest[]>('/assets/return-requests') : Promise.resolve([]),
      props.page === 'summary' && permissions.value.canViewMovements ? api<StockMovement[]>('/assets/stock-movements?limit=80') : Promise.resolve([]),
      props.page === 'summary' && (isObserver.value || permissions.value.canProposeCategory || permissions.value.canReviewCategory)
        ? api<CategoryProposal[]>('/assets/category-proposals')
        : Promise.resolve([]),
      props.page === 'summary' && permissions.value.canManageCatalog
        ? api<ArchivedCategory[]>('/assets/archived-categories')
        : Promise.resolve([]),
    ]);
    if (!categories.value.some((category) => category.id === variantForm.categoryId)) {
      variantForm.categoryId = categories.value[0]?.id ?? '';
    }
    if (!categories.value.some((category) => category.id === adjustForm.categoryId && category.variants.some((variant) => variant.isActive))) {
      adjustForm.categoryId = '';
    }
    if (!adjustmentVariants.value.some((variant) => variant.id === adjustForm.variantId)) adjustForm.variantId = '';
    if (!categories.value.some((category) => category.id === categoryToArchiveId.value)) {
      categoryToArchiveId.value = '';
    }
    if (!deletableVariants.value.some((variant) => variant.id === variantToArchiveId.value)) {
      variantToArchiveId.value = '';
    }
    if (!loanItems.value.length && directIssueVariants.value[0]) loanItems.value = [{ variantId: directIssueVariants.value[0].id, quantity: 1 }];
    if (selectedCategoryId.value) await loadInlineBorrowPolicies();
  } catch (reason) {
    loadFailed.value = true;
    error.value = reason instanceof Error ? reason.message : '物资数据加载失败';
  } finally {
    loading.value = false;
  }
}

function openRequestForm() {
  showRequestForm.value = true;
}

async function handleRequestSubmitted(message: string) {
  notice.value = message;
  await load();
}

function openRequestReview(request: LoanRequest, status: 'APPROVED' | 'REJECTED') {
  reviewingRequest.value = request;
  requestReview.status = status;
  requestReview.reviewNote = '';
  showRequestReview.value = true;
}

function isDispatchProcessing(requestId: string) {
  return Boolean(processingDispatches[requestId]);
}

function dispatchSeconds(requestId: string) {
  const pending = processingDispatches[requestId];
  if (!pending) return 0;
  return Math.max(1, Math.ceil((pending.deadline - processingClock.value) / 1000));
}

function toggleDispatchProcessing(request: LoanRequest) {
  const pending = processingDispatches[request.id];
  if (pending) {
    window.clearTimeout(pending.timeoutId);
    delete processingDispatches[request.id];
    stopProcessingClockIfIdle();
    return;
  }
  const deadline = Date.now() + 3000;
  const timeoutId = window.setTimeout(() => {
    void dispatchLoanRequest(request);
  }, 3000);
  processingDispatches[request.id] = { timeoutId, deadline };
  startProcessingClock();
}

async function dispatchLoanRequest(request: LoanRequest) {
  if (!processingDispatches[request.id]) return;
  delete processingDispatches[request.id];
  stopProcessingClockIfIdle();
  try {
    const result = await api<{ message: string }>(`/assets/loan-requests/${request.id}/dispatch`, {
      method: 'PATCH',
    });
    notice.value = result.message;
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '礼服出库失败';
  } finally {
    await load();
  }
}

async function reviewLoanRequest() {
  const request = reviewingRequest.value;
  if (!request) return;
  saving.value = true;
  error.value = '';
  try {
    const result = await api<{ message: string }>(`/assets/loan-requests/${request.id}/review`, {
      method: 'PATCH',
      body: JSON.stringify({
        status: requestReview.status,
        reviewNote: requestReview.reviewNote || undefined,
      }),
    });
    notice.value = result.message;
    showRequestReview.value = false;
    reviewingRequest.value = null;
    await load();
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '借用申请审批失败';
  } finally {
    saving.value = false;
  }
}

async function cancelLoanRequest(request: LoanRequest) {
  if (!window.confirm(`确认撤销 ${formatChineseDate(request.createdAt)} 提交的物资借用申请吗？`)) return;
  try {
    const result = await api<{ message: string }>(`/assets/loan-requests/${request.id}/cancel`, {
      method: 'PATCH',
    });
    notice.value = result.message;
    await load();
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '借用申请撤销失败';
  }
}

function requestStatusLabel(status: LoanRequest['status']) {
  return ({ PENDING: '待审批', APPROVED: '已批准待出库', DISPATCHED: '已出库', REJECTED: '已驳回', CANCELLED: '已撤销' })[status];
}

function requestItemsSummary(request: LoanRequest) {
  return request.items.map((item) => `${item.categoryName} ${item.label} ×${item.quantity}`).join('、');
}

async function createLoan() {
  if (!selectedBorrower.value) {
    error.value = '请从检索结果中选择借用人账号';
    return;
  }
  if (!directIssueSelectionValid.value) {
    error.value = '所选物资中有借用人无权限的规格，请调整后再登记';
    return;
  }
  saving.value = true;
  error.value = '';
  try {
    const result = await api<{ message: string }>('/assets/loans', {
      method: 'POST',
      body: JSON.stringify({
        borrowerUsername: form.borrowerUsername,
        purpose: form.purpose,
        dueAt: form.useReturnDate && form.dueAt ? new Date(`${form.dueAt}T23:59:59+08:00`).toISOString() : undefined,
        items: loanItems.value.map((item) => ({ variantId: item.variantId, quantity: Number(item.quantity) })),
      }),
    });
    notice.value = result.message;
    showLoanForm.value = false;
    borrowerOptionsVisible.value = false;
    await load();
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '借出登记失败';
  } finally {
    saving.value = false;
  }
}

async function openLoanForm() {
  const firstAvailable = directIssueVariants.value.find((item) => item.availableQuantity > 0);
  loanItems.value = firstAvailable ? [{ variantId: firstAvailable.id, quantity: 1 }] : [];
  form.borrowerUsername = '';
  form.useReturnDate = false;
  form.dueAt = '';
  borrowerEligibility.value = {};
  borrowerEligibilityRequest++;
  borrowerEligibilityLoading.value = false;
  borrowerSearch.value = '';
  borrowerOptionsVisible.value = true;
  showLoanForm.value = true;
  try {
    borrowerOptions.value = await api<BorrowerOption[]>('/assets/borrower-options');
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '借用人账号加载失败';
  }
}

function updateBorrowerSearch(event: Event) {
  borrowerSearch.value = (event.target as HTMLInputElement).value;
  form.borrowerUsername = '';
  borrowerEligibility.value = {};
  borrowerEligibilityRequest++;
  borrowerEligibilityLoading.value = false;
  borrowerOptionsVisible.value = true;
}

async function selectBorrower(option: BorrowerOption) {
  form.borrowerUsername = option.username;
  borrowerSearch.value = option.displayName;
  borrowerOptionsVisible.value = false;
  borrowerEligibility.value = {};
  borrowerEligibilityLoading.value = true;
  const request = ++borrowerEligibilityRequest;
  try {
    const result = await api<Record<string, BorrowEligibility>>(
      `/assets/borrow-policies/eligibility?username=${encodeURIComponent(option.username)}`);
    if (request === borrowerEligibilityRequest) borrowerEligibility.value = result;
  } catch (reason) {
    if (request === borrowerEligibilityRequest) {
      error.value = reason instanceof Error ? reason.message : '借用资格核验失败';
    }
  } finally {
    if (request === borrowerEligibilityRequest) borrowerEligibilityLoading.value = false;
  }
}

function addLoanItem() {
  const used = new Set(loanItems.value.map((item) => item.variantId));
  const next = directIssueVariants.value.find((item) => item.availableQuantity > 0 && !used.has(item.id)
    && (!selectedBorrower.value || borrowerEligibility.value[item.id]?.allowed));
  if (!next) {
    error.value = '没有其他可为这名队员借出的物资';
    return;
  }
  loanItems.value.push({ variantId: next.id, quantity: 1 });
}

function removeLoanItem(index: number) {
  if (loanItems.value.length > 1) loanItems.value.splice(index, 1);
}

function availableFor(variantId: string) {
  return variants.value.find((item) => item.id === variantId)?.availableQuantity ?? 0;
}

function variantDisabled(variantId: string, currentIndex: number) {
  const variant = variants.value.find((item) => item.id === variantId);
  return !variant || !variant.isActive || variant.availableQuantity === 0
    || Boolean(selectedBorrower.value && !borrowerEligibility.value[variantId]?.allowed)
    || loanItems.value.some((item, index) => index !== currentIndex && item.variantId === variantId);
}

function activeReturnRequest(loanId: string) {
  return activeReturnRequests.value.find((request) => request.loanId === loanId);
}

function openReturnForm(loan: Loan, request: ReturnRequest | null = null) {
  cancelReturnProcessing();
  returningLoan.value = loan;
  receivingRequest.value = request;
  returnItems.value = loan.items
    .map((item) => ({
      variantId: item.variantId, categoryId: item.categoryId, name: item.name, label: item.label,
      remaining: item.quantity - item.returnedQuantity,
      quantity: request
        ? request.items.find((entry) => entry.variantId === item.variantId)?.quantity ?? 0
        : item.quantity - item.returnedQuantity,
      allowPartialReturn: item.allowPartialReturn,
      disposition: 'AVAILABLE' as const, damageNote: '',
    }))
    .filter((item) => item.remaining > 0);
  showReturnForm.value = true;
}

function openReturnRequestForm(loan: Loan) {
  openReturnForm(loan);
  showReturnForm.value = false;
  returnRequestNote.value = '';
  showReturnRequestForm.value = true;
}

async function submitReturnRequest() {
  const loan = returningLoan.value;
  if (!loan) return;
  const items = returnItems.value.filter((item) => Number(item.quantity) > 0)
    .map((item) => ({ variantId: item.variantId, quantity: Number(item.quantity) }));
  if (!items.length) {
    error.value = '请至少选择一项本次申请归还的物资';
    return;
  }
  saving.value = true;
  error.value = '';
  try {
    const result = await api<{ message: string }>(`/assets/loans/${loan.id}/return-requests`, {
      method: 'POST', body: JSON.stringify({ items, note: returnRequestNote.value || undefined }),
    });
    notice.value = result.message;
    showReturnRequestForm.value = false;
    await load();
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '提交归还申请失败';
  } finally {
    saving.value = false;
  }
}

function openReturnReview(request: ReturnRequest, status: 'APPROVED' | 'REJECTED') {
  reviewingReturnRequest.value = request;
  returnReview.status = status;
  returnReview.reviewNote = '';
  showReturnReview.value = true;
}

async function reviewReturnRequest() {
  const request = reviewingReturnRequest.value;
  if (!request) return;
  saving.value = true;
  error.value = '';
  try {
    const result = await api<{ message: string }>(`/assets/return-requests/${request.id}/review`, {
      method: 'PATCH', body: JSON.stringify(returnReview),
    });
    notice.value = result.message;
    showReturnReview.value = false;
    await load();
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '归还申请审批失败';
  } finally {
    saving.value = false;
  }
}

function receiveReturnRequest(request: ReturnRequest) {
  const loan = loans.value.find((item) => item.id === request.loanId);
  if (!loan) {
    error.value = '借用单已不在待归还列表，请刷新页面';
    return;
  }
  openReturnForm(loan, request);
}

async function sendReminders(loanIds?: string[]) {
  const mode = loanIds ? 'SELECTED' : reminderMode.value;
  saving.value = true;
  error.value = '';
  try {
    const result = await api<{ message: string }>('/assets/loan-reminders', {
      method: 'POST',
      body: JSON.stringify({ mode, loanIds: loanIds ?? (mode === 'SELECTED' ? selectedReminderIds.value : undefined) }),
    });
    notice.value = result.message;
    if (mode === 'SELECTED' && !loanIds) selectedReminderIds.value = [];
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '发送归还提醒失败';
  } finally {
    saving.value = false;
  }
}

function toggleReminderSelection(loanId: string) {
  selectedReminderIds.value = selectedReminderIds.value.includes(loanId)
    ? selectedReminderIds.value.filter((id) => id !== loanId)
    : [...selectedReminderIds.value, loanId];
}

function returnProcessingSeconds() {
  if (!processingReturn.value) return 0;
  return Math.max(1, Math.ceil((processingReturn.value.deadline - processingClock.value) / 1000));
}

function cancelReturnProcessing() {
  if (!processingReturn.value) return;
  window.clearTimeout(processingReturn.value.timeoutId);
  processingReturn.value = null;
  stopProcessingClockIfIdle();
}

function closeReturnForm() {
  cancelReturnProcessing();
  showReturnForm.value = false;
  receivingRequest.value = null;
}

function dateInputValue(value: string | null) {
  if (!value) return '';
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  });
  return formatter.format(new Date(value));
}

function setDefaultLoanReturnDate() {
  if (!form.useReturnDate || form.dueAt) return;
  const today = dateInputValue(new Date().toISOString());
  const date = new Date(`${today}T12:00:00+08:00`);
  date.setUTCDate(date.getUTCDate() + 30);
  form.dueAt = dateInputValue(date.toISOString());
}

function openDueDateForm(loan: Loan) {
  dueDateLoan.value = loan;
  dueDateForm.dueDate = dateInputValue(loan.dueAt);
  dueDateForm.reason = '';
  showDueDateForm.value = true;
}

async function updateDueDate() {
  const loan = dueDateLoan.value;
  if (!loan) return;
  saving.value = true;
  error.value = '';
  try {
    const result = await api<{ message: string }>(`/assets/loans/${loan.id}/due-date`, {
      method: 'PATCH',
      body: JSON.stringify({ dueDate: dueDateForm.dueDate, reason: dueDateForm.reason }),
    });
    notice.value = result.message;
    showDueDateForm.value = false;
    await load();
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '归还期限调整失败';
  } finally {
    saving.value = false;
  }
}

function clearReturnQuantities() {
  returnItems.value.forEach((item) => { item.quantity = 0; });
}

function fillAllReturns() {
  returnItems.value.forEach((item) => { item.quantity = item.remaining; });
}

function setCategoryReturn(categoryId: string, checked: boolean) {
  returnItems.value.filter((item) => item.categoryId === categoryId)
    .forEach((item) => { item.quantity = checked ? item.remaining : 0; });
}

function toggleReturnProcessing() {
  if (processingReturn.value) {
    cancelReturnProcessing();
    return;
  }
  const loan = returningLoan.value;
  if (!loan) return;
  const items = returnItems.value
    .filter((item) => Number(item.quantity) > 0)
    .map((item) => ({ variantId: item.variantId, quantity: Number(item.quantity), disposition: item.disposition, damageNote: item.damageNote || undefined }));
  if (!items.length) {
    error.value = '请至少填写一项本次归还数量';
    return;
  }
  const deadline = Date.now() + 3000;
  const requestId = receivingRequest.value?.id;
  const timeoutId = window.setTimeout(() => void submitReturn(loan.id, items, requestId), 3000);
  processingReturn.value = { timeoutId, deadline, items };
  startProcessingClock();
}

async function submitReturn(loanId: string, items: ReturnLoanPayload[], requestId?: string) {
  if (!processingReturn.value) return;
  processingReturn.value = null;
  stopProcessingClockIfIdle();
  saving.value = true;
  try {
    const result = await api<{ message: string }>(`/assets/loans/${loanId}/return`, {
      method: 'POST',
      body: JSON.stringify({ items, requestId }),
    });
    notice.value = result.message;
    showReturnForm.value = false;
    receivingRequest.value = null;
    await load();
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '归还登记失败';
  } finally {
    saving.value = false;
  }
}

function returnSummary(loan: Loan) {
  if (!loan.returns?.length) return '尚无归还流水';
  const latest = loan.returns[0];
  return `最近处理：${latest.name} ${latest.label} ×${latest.quantity} · ${dispositionLabel(latest.disposition ?? 'AVAILABLE')} · ${formatChineseDate(latest.returnedAt)}`;
}

function dueLabel(value: string | null) {
  if (!value) return '未设置期限';
  return `应还 ${formatChineseDate(value)}`;
}

function dueChangeSummary(loan: Loan) {
  const count = loan.dueDateChanges?.length ?? 0;
  if (!count) return '期限尚未调整';
  return `期限已调整 ${count} 次`;
}

function dispositionLabel(value: 'AVAILABLE' | 'DAMAGED' | 'LOST') {
  return ({ AVAILABLE: '正常入库', DAMAGED: '损坏待修', LOST: '遗失处理' })[value];
}

function movementLabel(value: string) {
  return ({
    INITIAL: '期初建账', LOAN: '借出', RETURN_AVAILABLE: '正常归还',
    RETURN_DAMAGED: '损坏归还', RETURN_LOST: '遗失处理', RESTOCK: '采购入库',
    MAINTENANCE_OUT: '送修出库', MAINTENANCE_IN: '修复入库',
    WRITE_OFF_AVAILABLE: '在库报废', WRITE_OFF_UNAVAILABLE: '异常报废',
    OTHER_IN: '其他增加', OTHER_OUT: '其他减少', CONSUME: '直接消耗',
    RECLASSIFY_OUT: '版型转出', RECLASSIFY_IN: '版型转入',
  } as Record<string, string>)[value] ?? value;
}

function signed(value: number) {
  return value > 0 ? `+${value}` : String(value);
}

async function createCategory() {
  saving.value = true;
  error.value = '';
  try {
    const result = await api<{ message: string }>('/assets/categories', {
      method: 'POST', body: JSON.stringify(categoryPayload(categoryForm)),
    });
    notice.value = result.message;
    categoryForm.name = '';
    categoryForm.fitEnabled = false;
    categoryForm.overviewGroup = '';
    categoryForm.borrowMode = '';
    await load();
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '物资类别创建失败';
  } finally {
    saving.value = false;
  }
}

function catalogDeletionSeconds() {
  const pending = pendingCatalogDeletion.value;
  return pending ? Math.max(1, Math.ceil((pending.deadline - processingClock.value) / 1000)) : 0;
}

function cancelCatalogDeletion(kind?: 'category' | 'variant') {
  const pending = pendingCatalogDeletion.value;
  if (!pending || (kind && pending.kind !== kind)) return;
  window.clearTimeout(pending.timeoutId);
  pendingCatalogDeletion.value = null;
  stopProcessingClockIfIdle();
}

function closeMaintenance() {
  cancelCatalogDeletion();
  showMaintenance.value = false;
}

function toggleCatalogDeletion(kind: 'category' | 'variant') {
  if (saving.value) return;
  const pending = pendingCatalogDeletion.value;
  if (pending) {
    if (pending.kind === kind) cancelCatalogDeletion(kind);
    return;
  }
  const id = kind === 'category' ? categoryToArchiveId.value : variantToArchiveId.value;
  if (kind === 'category') {
    const category = categories.value.find((item) => item.id === id);
    if (!category) return;
    if (category.variants.some((item) => item.totalQuantity !== 0 || item.availableQuantity !== 0)) {
      error.value = '请先将该类别下所有规格的库存清零，再删除类别';
      return;
    }
  } else {
    const variant = deletableVariants.value.find((item) => item.id === id);
    if (!variant) return;
    if (variant.totalQuantity !== 0 || variant.availableQuantity !== 0) {
      error.value = '请先将该规格的库存清零，再删除规格';
      return;
    }
  }
  error.value = '';
  const timeoutId = window.setTimeout(() => { void completeCatalogDeletion(kind, id); }, 3000);
  pendingCatalogDeletion.value = { kind, id, timeoutId, deadline: Date.now() + 3000 };
  startProcessingClock();
}

async function completeCatalogDeletion(kind: 'category' | 'variant', id: string) {
  const pending = pendingCatalogDeletion.value;
  if (!pending || pending.kind !== kind || pending.id !== id) return;
  pendingCatalogDeletion.value = null;
  stopProcessingClockIfIdle();
  saving.value = true;
  error.value = '';
  try {
    const endpoint = kind === 'category' ? `/assets/categories/${id}` : `/assets/variants/${id}`;
    const result = await api<{ message: string }>(endpoint, { method: 'DELETE' });
    notice.value = result.message;
    await load();
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : kind === 'category' ? '物资类别删除失败' : '物资规格删除失败';
  } finally {
    saving.value = false;
  }
}

async function createVariant() {
  if (!variantForm.categoryId) return;
  saving.value = true;
  error.value = '';
  try {
    const result = await api<{ message: string }>(`/assets/categories/${variantForm.categoryId}/variants`, {
      method: 'POST', body: JSON.stringify({
        label: variantForm.label, itemCode: variantForm.itemCode || undefined,
        initialQuantity: Number(variantForm.initialQuantity),
        fit: selectedVariantCategory.value?.fitEnabled ? variantForm.fit : undefined,
      }),
    });
    notice.value = result.message;
    variantForm.label = '';
    variantForm.itemCode = '';
    variantForm.initialQuantity = 0;
    variantForm.fit = '';
    await load();
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '物资规格创建失败';
  } finally {
    saving.value = false;
  }
}

async function adjustStock() {
  if (!adjustmentVariants.value.some((variant) => variant.id === adjustForm.variantId)) return;
  saving.value = true;
  error.value = '';
  try {
    const result = await api<{ message: string }>(`/assets/variants/${adjustForm.variantId}/adjust`, {
      method: 'POST', body: JSON.stringify({
        action: adjustForm.action === 'OTHER'
          ? (adjustForm.direction === 'IN' ? 'OTHER_IN' : 'OTHER_OUT')
          : adjustForm.action,
        quantity: Number(adjustForm.quantity), reason: adjustForm.reason,
      }),
    });
    notice.value = result.message;
    adjustForm.categoryId = '';
    adjustForm.variantId = '';
    adjustForm.action = 'RESTOCK';
    adjustForm.direction = 'IN';
    adjustForm.quantity = 1;
    adjustForm.reason = '';
    await load();
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '库存调整失败';
  } finally {
    saving.value = false;
  }
}

async function submitCategoryProposal() {
  saving.value = true;
  error.value = '';
  try {
    const result = await api<{ message: string }>('/assets/category-proposals', {
      method: 'POST',
      body: JSON.stringify(categoryPayload(proposalForm)),
    });
    notice.value = result.message;
    proposalForm.name = '';
    proposalForm.reason = '';
    proposalForm.fitEnabled = false;
    proposalForm.overviewGroup = '';
    showCategoryProposalForm.value = false;
    await load();
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '物资类别提议提交失败';
  } finally {
    saving.value = false;
  }
}

async function reviewCategoryProposal(proposal: CategoryProposal, status: 'APPROVED' | 'REJECTED') {
  const input = status === 'REJECTED'
    ? window.prompt(`请填写驳回“${proposal.name}”的原因：`)
    : window.prompt(`批准“${proposal.name}”。可填写审批说明（选填）：`);
  if (input === null) return;
  const reviewNote = input.trim();
  if (status === 'REJECTED' && !reviewNote) return;
  try {
    const result = await api<{ message: string }>(`/assets/category-proposals/${proposal.id}/review`, {
      method: 'PATCH',
      body: JSON.stringify({ status, reviewNote: reviewNote || undefined }),
    });
    notice.value = result.message;
    await load();
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '物资类别提议审批失败';
  }
}

function openConsumeForm() {
  const first = consumableVariants.value.find((item) => item.availableQuantity > 0);
  consumeItems.value = first ? [{ variantId: first.id, quantity: 1 }] : [];
  consumeForm.reason = '';
  showConsumeForm.value = true;
}

function addConsumeItem() {
  const used = new Set(consumeItems.value.map((item) => item.variantId));
  const next = consumableVariants.value.find((item) => item.availableQuantity > 0 && !used.has(item.id));
  consumeItems.value.push({ variantId: next?.id ?? '', quantity: 1 });
}

function consumeVariantDisabled(variantId: string, currentIndex: number) {
  const variant = consumableVariants.value.find((item) => item.id === variantId);
  return !variant || variant.availableQuantity === 0
    || consumeItems.value.some((item, index) => index !== currentIndex && item.variantId === variantId);
}

async function submitConsumption() {
  saving.value = true;
  error.value = '';
  try {
    const result = await api<{ message: string }>('/assets/consume', {
      method: 'POST',
      body: JSON.stringify({
        reason: consumeForm.reason,
        items: consumeItems.value.map((item) => ({ variantId: item.variantId, quantity: Number(item.quantity) })),
      }),
    });
    notice.value = result.message;
    showConsumeForm.value = false;
    await load();
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '物资消耗登记失败';
  } finally {
    saving.value = false;
  }
}

function applyRouteAction() {
  if (props.page === 'borrow' && route.query.history === 'borrow') showBorrowHistory.value = true;
  if (props.page === 'return' && route.query.history === 'return') showReturnHistory.value = true;
  if (props.page === 'borrow' && route.query.apply === 'uniform' && !isObserver.value) openRequestForm();
  if (props.page === 'summary' && route.query.action === 'stock' && canMaintain.value) showMaintenance.value = true;
  if (props.page === 'borrow' && route.query.action === 'issue' && permissions.value.canDirectIssue) openLoanForm();
  if (props.page === 'summary' && route.query.action === 'consume' && permissions.value.canConsumeNonUniform) {
    if (consumableVariants.value.length) openConsumeForm();
    else notice.value = '当前没有可登记消耗的物资，请先联系后勤补充消耗品库存。';
  }
  if (props.page === 'return') {
    loanStatus.value = String(route.query.loanStatus ?? '').toUpperCase() === 'OVERDUE' ? 'OVERDUE' : 'ALL';
  }
}

onMounted(async () => {
  await load();
  if (!error.value) applyRouteAction();
});

watch(() => route.query, () => {
  if (!loading.value && !error.value) applyRouteAction();
});

onBeforeUnmount(() => {
  inlineBorrowPolicyRequest++;
  inlineBorrowRefreshPending = false;
  for (const pending of Object.values(processingNotes)) window.clearTimeout(pending.timeoutId);
  cancelCatalogDeletion();
  cancelPendingCategorySettings();
  for (const pending of Object.values(processingDispatches)) window.clearTimeout(pending.timeoutId);
  if (processingReturn.value) window.clearTimeout(processingReturn.value.timeoutId);
  if (processingClockId !== undefined) window.clearInterval(processingClockId);
});
</script>

<template>
  <section class="page-heading-row">
    <div><p class="eyebrow">{{ currentPage.label }}</p><h2>{{ currentPage.title }}</h2><p>{{ currentPage.description }}</p></div>
    <div class="heading-actions asset-heading-actions" data-tutorial="asset-actions">
      <button class="secondary-button" type="button" :disabled="loading" @click="load">{{ props.page === 'summary' ? '刷新仓库' : '刷新记录' }}</button>
      <template v-if="props.page === 'summary'">
        <button v-if="permissions.canProposeCategory" class="secondary-button" type="button" @click="showCategoryProposalForm = true">提出新增类别</button>
        <button v-if="canMaintain" class="primary-button" type="button" @click="showMaintenance = true">维护库存台账</button>
        <ActionMenu v-if="permissions.canManageBorrowPolicy || permissions.canConsumeNonUniform && consumableVariants.length" label="管理设置">
          <button v-if="permissions.canManageBorrowPolicy" class="secondary-button" type="button" @click="openBorrowPolicy()">借用权限设置</button>
          <button v-if="permissions.canManageBorrowPolicy" class="secondary-button" type="button" @click="showBorrowSpecialAccess = true">特殊借用授权</button>
          <button v-if="permissions.canConsumeNonUniform && consumableVariants.length" class="secondary-button" type="button" @click="openConsumeForm">登记物资消耗</button>
        </ActionMenu>
      </template>
      <template v-if="props.page === 'borrow'">
        <button v-if="permissions.canDirectIssue" class="secondary-button" type="button" @click="openLoanForm">批量登记借出</button>
        <button v-if="!isObserver" class="primary-button" type="button" @click="openRequestForm">＋ 申请借用物资</button>
      </template>
    </div>
  </section>

  <nav class="section-tabs section-tabs-three-columns" aria-label="物资功能导航">
    <RouterLink v-for="item in assetPages" :key="item.page" :to="item.path" :aria-current="props.page === item.page ? 'page' : undefined">
      <component :is="{ summary: IconArchive, borrow: IconHandMove, return: IconArrowBack }[item.page]" :size="18" :stroke-width="1.7" aria-hidden="true" />{{ item.label }}
    </RouterLink>
  </nav>

  <div v-if="notice" class="alert success">{{ notice }}<button @click="notice = ''">×</button></div>
  <div v-if="error" class="alert error">{{ error }}<button @click="error = ''">×</button></div>
  <div v-if="loading" class="loading-panel">正在核对库存台账…</div>

  <template v-else-if="!loadFailed">
    <AssetInventoryBoard v-if="props.page === 'summary'" :cards="inventoryCards" :groups="overviewGroups" @category="openInventoryCategory" @overview="openInventoryOverview" />

    <section v-if="props.page === 'borrow'" id="loan-requests" class="panel loan-request-panel" data-tutorial="asset-request-panel">
      <div class="panel-heading"><div><p class="eyebrow">借用申请</p><h3>{{ isObserver || permissions.canReviewUniform || permissions.canDispatchUniform ? '物资借用申请与审批' : '我的物资借用申请' }}</h3><p>这里只保留仍可审批、出库、驳回或撤销的任务；办妥记录统一进入借用历史。</p></div><div class="panel-heading-actions"><button class="secondary-button compact" type="button" @click="showBorrowHistory = true">借用历史 {{ completedLoanRequests.length }}</button><span class="count-badge">{{ pendingRequestCount }}</span></div></div>
      <EmptyState v-if="!activeLoanRequests.length" title="暂无待处理的物资借用申请" description="已经出库、驳回或撤销的申请可在右上角“借用历史”中查询。" />
      <div v-else class="loan-request-list">
        <article v-for="request in activeLoanRequests" :key="request.id" class="loan-request-row" :class="{ dispatching: isDispatchProcessing(request.id) }">
          <div class="loan-person"><span class="avatar small">{{ request.requesterName.slice(-2) }}</span><div><strong>{{ request.requesterName }}</strong><small>{{ displayAccountId(request.requesterUsername) }}</small></div></div>
          <div class="loan-request-copy"><strong>{{ requestItemsSummary(request) }}</strong><small>{{ request.purpose }} · {{ formatChineseDateTime(request.createdAt) }} 提交</small><small>{{ request.routingLabel }}<template v-if="request.reviewNote"> · 意见：{{ request.reviewNote }}</template></small><small v-if="request.eligibilityBlocked" class="borrow-access-warning">借用权限已变更，当前不能批准或出库；可驳回申请，或先调整借用范围。</small></div>
          <div class="loan-status"><span class="status-pill" :class="request.status.toLowerCase()">{{ requestStatusLabel(request.status) }}</span><small>{{ request.dueAt ? `计划 ${formatChineseDate(request.dueAt)} 前归还` : '未设置归还日期' }}</small><small v-if="request.dispatchedByName">{{ request.dispatchedByName }} 已出库</small><small v-else-if="request.reviewedByName">{{ request.reviewedByName }} 已审批</small></div>
          <div v-if="['PENDING', 'APPROVED'].includes(request.status)" class="loan-actions">
            <button v-if="isDispatchProcessing(request.id)" class="secondary-button dispatch-undo-button" type="button" @click="toggleDispatchProcessing(request)">撤销出库（{{ dispatchSeconds(request.id) }}秒）</button>
            <template v-else>
              <RequestEmailReminder v-if="!isObserver && request.requesterUsername === session.user?.username && !request.eligibilityBlocked" source-type="UNIFORM_REQUEST" :source-id="request.id" :source-status="request.status" :disabled="saving || showBorrowHistory || showRequestForm || showRequestReview || showLoanForm" />
              <button v-if="!isObserver && request.status === 'PENDING' && request.requesterUsername === session.user?.username" class="secondary-button" type="button" @click="cancelLoanRequest(request)">撤销</button>
              <template v-if="request.canReview">
                <button v-if="request.status === 'PENDING'" class="secondary-button danger" type="button" @click="openRequestReview(request, 'REJECTED')">驳回</button>
                <button v-if="request.status === 'PENDING'" class="secondary-button" type="button" :disabled="request.eligibilityBlocked" @click="openRequestReview(request, 'APPROVED')">批准</button>
              </template>
              <button v-if="request.canDispatch" class="primary-button" type="button" :disabled="request.eligibilityBlocked" @click="toggleDispatchProcessing(request)">出库</button>
            </template>
          </div>
        </article>
      </div>
    </section>

    <section v-if="props.page === 'return'" id="loan-records" class="panel loan-panel" data-tutorial="asset-return-panel">
      <div class="panel-heading"><div><p class="eyebrow">物资归还</p><h3>{{ isObserver || canManage ? '待归还物资与跟进' : '我的待归还物资' }}</h3><p>这里只显示尚未全部归还、仍需跟进的借用单。</p></div><div class="panel-heading-actions"><button class="secondary-button compact" type="button" @click="showReturnHistory = true">归还历史 {{ returnedLoans.length }}</button><span class="count-badge">{{ activeLoans.length }}</span></div></div>
      <div v-if="permissions.canDispatchUniform" class="loan-toolbar" role="group" aria-label="批量催促归还">
        <label class="field-label"><span>催促范围</span><select v-model="reminderMode"><option value="OVER_30">借出满 30 天未归还</option><option value="OVER_7">借出满 7 天未归还</option><option value="ALL">全部未归还</option><option value="SELECTED">手动选择</option></select></label>
        <button class="secondary-button" type="button" :disabled="saving || !reminderCandidates.length" @click="sendReminders()">发送催还信息（{{ reminderCandidates.length }} 单）</button>
        <small class="muted">发送到借用人的工作台；未设置日期的借用不会自动催还。</small>
      </div>
      <div v-if="returnRequests.length" class="loan-request-list">
        <article v-for="request in returnRequests.filter((item) => ['PENDING', 'APPROVED'].includes(item.status)).concat(returnRequests.filter((item) => !['PENDING', 'APPROVED'].includes(item.status)).slice(0, 12))" :key="`return-request-${request.id}`" class="loan-request-row">
          <div class="loan-person"><span class="avatar small">{{ request.requesterName.slice(-2) }}</span><div><strong>{{ request.requesterName }}</strong><small>归还申请</small></div></div>
          <div class="loan-request-copy"><strong>{{ request.items.map((item) => `${item.name} ${item.label} ×${item.quantity}`).join('、') }}</strong><small>{{ formatChineseDateTime(request.createdAt) }} 提交<template v-if="request.note"> · {{ request.note }}</template></small><small v-if="request.reviewNote">审批意见：{{ request.reviewNote }}</small></div>
          <div class="loan-status"><span class="status-pill" :class="request.status.toLowerCase()">{{ request.status === 'PENDING' ? '待审批' : request.status === 'APPROVED' ? '待入库' : request.status === 'REJECTED' ? '已驳回' : request.status === 'COMPLETED' ? '已入库' : '已由直接归还替代' }}</span><small v-if="request.reviewedByName">{{ request.reviewedByName }} 已审批</small><small v-if="request.completedByName">{{ request.completedByName }} 已入库</small></div>
          <div v-if="request.canReview || request.canReceive" class="loan-actions"><button v-if="request.canReview" class="secondary-button danger" type="button" @click="openReturnReview(request, 'REJECTED')">驳回</button><button v-if="request.canReview" class="secondary-button" type="button" @click="openReturnReview(request, 'APPROVED')">批准</button><button v-if="request.canReceive" class="primary-button" type="button" @click="receiveReturnRequest(request)">核对入库</button></div>
        </article>
      </div>
      <div class="loan-toolbar">
        <label class="search-box"><span><IconSearch :size="17" :stroke-width="1.7" aria-hidden="true" /></span><input v-model="loanSearch" placeholder="搜索借用人、用途或物资" /></label>
        <div class="loan-filter-tabs" role="group" aria-label="借用状态筛选">
          <button type="button" :class="{ active: loanStatus === 'ALL' }" @click="loanStatus = 'ALL'">未归还 {{ activeLoans.length }}</button>
          <button type="button" :class="{ active: loanStatus === 'OVERDUE' }" @click="loanStatus = 'OVERDUE'">已逾期 {{ overdueLoanCount }}</button>
        </div>
        <span class="muted">显示 {{ filteredLoans.length }} 单</span>
      </div>
      <EmptyState v-if="!activeLoans.length" title="当前没有待归还物资" description="已经全部归还的记录可在右上角“归还历史”中查询。" />
      <EmptyState v-else-if="!filteredLoans.length" title="没有匹配的借用单" description="请调整搜索词或切换借用状态。" />
      <div v-else class="loan-list">
        <article v-for="loan in filteredLoans" :key="loan.id" class="loan-row">
          <div class="loan-person"><label v-if="permissions.canDispatchUniform && reminderMode === 'SELECTED'" class="check-label"><input type="checkbox" :checked="selectedReminderIds.includes(loan.id)" :aria-label="`选择催促${loan.borrowerName}的借用单`" @change="toggleReminderSelection(loan.id)" /></label><span class="avatar small">{{ loan.borrowerName.slice(-2) }}</span><div><strong>{{ loan.borrowerName }}</strong><small>{{ displayAccountId(loan.borrowerUsername) }}</small></div></div>
          <div class="loan-items"><strong>{{ loan.items.map((item) => `${item.name} ${item.label} ${item.returnedQuantity}/${item.quantity} 已还`).join('、') }}</strong><small>{{ loan.purpose }} · {{ formatChineseDate(loan.borrowedAt) }} 借出</small><small>{{ returnSummary(loan) }}</small></div>
          <div class="loan-status"><span class="status-pill" :class="loan.status.toLowerCase()">{{ loan.status === 'RETURNED' ? '已归还' : loan.status === 'PARTIAL' ? '部分归还' : loan.status === 'OVERDUE' ? '已逾期' : '借用中' }}</span><small>{{ dueLabel(loan.dueAt) }}</small><small v-if="loan.dueDateChanges?.length">{{ dueChangeSummary(loan) }}</small></div>
          <div class="loan-actions"><span v-if="activeReturnRequest(loan.id)" class="muted">{{ activeReturnRequest(loan.id)?.status === 'PENDING' ? '归还申请待审批' : '归还申请待入库' }}</span><button v-if="loan.borrowerUsername === session.user?.username && !activeReturnRequest(loan.id)" class="secondary-button" type="button" @click="openReturnRequestForm(loan)">申请归还</button><button v-if="permissions.canDispatchUniform" class="secondary-button" type="button" :disabled="saving" @click="sendReminders([loan.id])">催促归还</button><button v-if="loan.canManage" class="secondary-button" type="button" @click="openDueDateForm(loan)">调整期限</button><button v-if="loan.canManage" class="primary-button" type="button" @click="openReturnForm(loan)">直接归还入库</button></div>
        </article>
      </div>
    </section>

    <section v-if="props.page === 'summary' && (isObserver || permissions.canProposeCategory || permissions.canReviewCategory)" class="panel category-proposal-panel">
      <div class="panel-heading"><div><p class="eyebrow">类别审批</p><h3>{{ isObserver ? '全队物资类别提议' : permissions.canReviewCategory ? '新增物资类别审批' : '我的物资类别提议' }}</h3><p>正式役均可提出新类别；后勤组审批通过后，系统才会建立正式类别。</p></div><span class="count-badge">{{ categoryProposals.filter((item) => item.status === 'PENDING').length }}</span></div>
      <EmptyState v-if="!categoryProposals.length" title="暂无物资类别提议" :description="isObserver ? '有新提议后，可在此查看申请与审批记录。' : '需要新增物资类别时，请先提交名称、管理方式和使用理由。'" />
      <div v-else class="loan-request-list">
        <article v-for="proposal in categoryProposals" :key="proposal.id" class="loan-request-row">
          <div class="loan-person"><span class="avatar small">{{ proposal.proposerName.slice(-2) }}</span><div><strong>{{ proposal.proposerName }}</strong><small>{{ proposal.proposerUsername }}</small></div></div>
          <div class="loan-request-copy"><strong>{{ proposal.name }} · {{ proposal.trackingMode === 'CONSUMABLE' ? '消耗品' : proposal.trackingMode === 'INDIVIDUAL' ? '单件编号' : '规格计数' }}</strong><small>{{ proposal.reason }}</small><small>{{ formatChineseDateTime(proposal.createdAt) }} 提交<template v-if="proposal.reviewNote"> · 意见：{{ proposal.reviewNote }}</template></small></div>
          <div class="loan-status"><span class="status-pill" :class="proposal.status.toLowerCase()">{{ proposal.status === 'PENDING' ? '待后勤审批' : proposal.status === 'APPROVED' ? '已建立类别' : proposal.status === 'REJECTED' ? '已驳回' : '已撤销' }}</span><small v-if="proposal.reviewerName">{{ proposal.reviewerName }} 已处理</small></div>
          <div v-if="proposal.canReview" class="loan-actions"><button class="secondary-button danger" type="button" @click="reviewCategoryProposal(proposal, 'REJECTED')">驳回</button><button class="primary-button" type="button" @click="reviewCategoryProposal(proposal, 'APPROVED')">批准并建类</button></div>
        </article>
      </div>
    </section>

    <section v-if="props.page === 'summary' && permissions.canViewMovements" class="panel movement-panel">
      <div class="panel-heading"><div><p class="eyebrow">库存流水</p><h3>最近库存流水</h3></div><span class="muted">显示最近 {{ movements.length }} 条</span></div>
      <EmptyState v-if="!movements.length" title="暂无库存流水" description="新建规格、借出、归还和调整库存后会自动留痕。" />
      <div v-else class="data-table-wrap movement-table-wrap"><table class="data-table movement-table"><thead><tr><th>时间</th><th>物资</th><th>类型</th><th>总量变化</th><th>可用变化</th><th>原因</th><th>操作人</th></tr></thead><tbody><tr v-for="movement in movements" :key="movement.id"><td>{{ formatChineseDateTime(movement.createdAt) }}</td><td><strong>{{ movement.categoryName }}</strong><small>{{ movement.label }}</small></td><td><span class="status-pill cancelled">{{ movementLabel(movement.movementType) }}</span></td><td :class="{ positive: movement.totalDelta > 0, negative: movement.totalDelta < 0 }">{{ signed(movement.totalDelta) }}</td><td :class="{ positive: movement.availableDelta > 0, negative: movement.availableDelta < 0 }">{{ signed(movement.availableDelta) }}</td><td class="reason-cell">{{ displayAccountText(movement.reason) }}</td><td>{{ movement.operatorName || '系统迁移' }}</td></tr></tbody></table></div>
    </section>
  </template>

  <UniformLoanRequestModal :open="showRequestForm" @close="showRequestForm = false" @submitted="handleRequestSubmitted" />
  <AssetBorrowPolicyModal :open="showBorrowPolicy" :categories="categories" :initial-category-id="policyCategoryId" :initial-variant-id="policyVariantId" @close="showBorrowPolicy = false" @batch="openBatchBorrowPolicy(policyCategoryId)" @saved="(message) => { notice = message; void load(); }" />
  <AssetBorrowBatchPolicyModal :open="showBatchBorrowPolicy" :categories="categories" :initial-category-id="batchPolicyCategoryId" @close="showBatchBorrowPolicy = false" @saved="(message) => { notice = message; void load(); }" />
  <AssetBorrowSpecialAccessModal :open="showBorrowSpecialAccess" @close="showBorrowSpecialAccess = false" @saved="(message) => { notice = message; void load(); }" />

  <div v-if="showBorrowHistory" class="modal-backdrop" @click.self="showBorrowHistory = false">
    <section class="modal-card wide history-modal-card">
      <div class="modal-heading"><div><p class="eyebrow">借用历史</p><h3>物资借用申请办理记录</h3><p class="modal-subtitle">已出库、已驳回和已撤销的申请均保留完整办理信息。</p></div><button type="button" @click="showBorrowHistory = false">×</button></div>
      <EmptyState v-if="!completedLoanRequests.length" title="暂无借用历史" description="借用申请办妥后会自动归档到这里。" />
      <div v-else class="history-entry-list">
        <article v-for="request in completedLoanRequests" :key="`request-history-${request.id}`" class="history-entry-row">
          <div class="history-person"><strong>{{ request.requesterName }}</strong><small>{{ displayAccountId(request.requesterUsername) }} · {{ formatChineseDateTime(request.createdAt) }} 提交</small></div>
          <div><p>{{ requestItemsSummary(request) }}</p><small>{{ request.purpose }} · {{ request.routingLabel }}</small><small v-if="request.reviewedByName">{{ request.reviewedByName }} 于 {{ request.reviewedAt ? formatChineseDateTime(request.reviewedAt) : '未记录时间' }} 完成审批<template v-if="request.reviewNote"> · {{ request.reviewNote }}</template></small><small v-if="request.dispatchedByName">{{ request.dispatchedByName }} 于 {{ request.dispatchedAt ? formatChineseDateTime(request.dispatchedAt) : '未记录时间' }} 登记出库</small></div>
          <div class="history-entry-status"><span class="status-pill" :class="request.status.toLowerCase()">{{ requestStatusLabel(request.status) }}</span><small>{{ request.dueAt ? `计划 ${formatChineseDate(request.dueAt)} 前归还` : '未设置归还期限' }}</small></div>
        </article>
      </div>
    </section>
  </div>

  <div v-if="showReturnHistory" class="modal-backdrop" @click.self="showReturnHistory = false">
    <section class="modal-card wide history-modal-card">
      <div class="modal-heading"><div><p class="eyebrow">归还历史</p><h3>已经全部归还的借用单</h3><p class="modal-subtitle">每次部分或全部归还的数量、状态、办理人和时间均可追溯。</p></div><button type="button" @click="showReturnHistory = false">×</button></div>
      <EmptyState v-if="!returnedLoans.length" title="暂无归还历史" description="借用单全部归还后会自动归档到这里。" />
      <div v-else class="history-entry-list">
        <article v-for="loan in returnedLoans" :key="`return-history-${loan.id}`" class="history-entry-row return-history-row">
          <div class="history-person"><strong>{{ loan.borrowerName }}</strong><small>{{ displayAccountId(loan.borrowerUsername) }} · {{ formatChineseDateTime(loan.borrowedAt) }} 借出</small></div>
          <div><p>{{ loan.items.map((item) => `${item.name} ${item.label} ${item.returnedQuantity}/${item.quantity} 已还`).join('、') }}</p><small>{{ loan.purpose }} · 出库人：{{ loan.issuedByName }}</small><small v-for="entry in loan.returns" :key="entry.id">{{ formatChineseDateTime(entry.returnedAt) }} · {{ entry.returnedByName }}登记 {{ entry.name }} {{ entry.label }} ×{{ entry.quantity }} · {{ dispositionLabel(entry.disposition) }}<template v-if="entry.damageNote"> · {{ entry.damageNote }}</template></small></div>
          <div class="history-entry-status"><span class="status-pill returned">已归还</span><small>{{ loan.returnedAt ? formatChineseDateTime(loan.returnedAt) : '归还时间未记录' }}</small></div>
        </article>
      </div>
    </section>
  </div>

  <div v-if="showCategoryProposalForm && permissions.canProposeCategory" class="modal-backdrop" @click.self="showCategoryProposalForm = false">
    <form class="modal-card" @submit.prevent="submitCategoryProposal">
      <div class="modal-heading"><div><p class="eyebrow">类别提议</p><h3>提出新增物资类别</h3><p class="modal-subtitle">审批通过后才会写入正式库存目录。</p></div><button type="button" @click="showCategoryProposalForm = false">×</button></div>
      <label class="field-label"><span>类别名称</span><input v-model="proposalForm.name" maxlength="80" placeholder="例如 白手套" required /></label>
      <label class="field-label"><span>流转与记录方式</span><select v-model="proposalForm.trackingMode" @change="categoryModeChanged(proposalForm)"><option value="SIZE_QUANTITY">借还 · 按规格数量</option><option value="INDIVIDUAL">借还 · 逐件编号</option><option value="CONSUMABLE">领用消耗 · 按数量</option></select></label>
      <label v-if="proposalForm.trackingMode !== 'CONSUMABLE'" class="check-label"><input v-model="proposalForm.allowPartialReturn" type="checkbox" /><span>允许分批归还</span></label>
      <label v-if="proposalForm.trackingMode !== 'CONSUMABLE'" class="field-label"><span>所属借还体系</span><select v-model="proposalForm.overviewGroup"><option value="">普通物资</option><option value="礼服">礼服物资（进入礼服申请）</option></select></label>
      <label class="check-label"><input v-model="proposalForm.fitEnabled" type="checkbox" /><span>按版型区分规格（含待核验）</span></label>
      <label class="field-label"><span>新增理由</span><textarea v-model="proposalForm.reason" rows="4" minlength="2" maxlength="500" placeholder="说明物资用途、预计管理方式或使用场景" required></textarea></label>
      <div class="form-note">提议人不能审批自己的提议；后勤组审批时会再次核对是否已有同名类别。</div>
      <div class="modal-actions"><button class="secondary-button" type="button" @click="showCategoryProposalForm = false">取消</button><button class="primary-button" type="submit" :disabled="saving">{{ saving ? '提交中…' : '提交后勤审批' }}</button></div>
    </form>
  </div>

  <div v-if="showConsumeForm && permissions.canConsumeNonUniform" class="modal-backdrop" @click.self="showConsumeForm = false">
    <form class="modal-card wide" @submit.prevent="submitConsumption">
      <div class="modal-heading"><div><p class="eyebrow">物资消耗</p><h3>登记非礼服物资消耗</h3><p class="modal-subtitle">仅显示已设置为“消耗品数量管理”的非礼服物资。</p></div><button type="button" @click="showConsumeForm = false">×</button></div>
      <div class="batch-items-heading"><span>本次消耗明细</span><button class="text-button" type="button" :disabled="consumeItems.length >= consumableVariants.length" @click="addConsumeItem">＋ 添加一项</button></div>
      <div class="batch-loan-items">
        <div v-for="(item, index) in consumeItems" :key="index" class="batch-loan-row">
          <label class="field-label"><span>物资</span><select v-model="item.variantId" required><option v-for="variant in consumableVariants" :key="variant.id" :value="variant.id" :disabled="consumeVariantDisabled(variant.id, index)">{{ variant.categoryName }} · {{ variantDisplayLabel(variant) }}（可用 {{ variant.availableQuantity }}）</option></select></label>
          <label class="field-label"><span>数量</span><input v-model.number="item.quantity" type="number" min="1" :max="availableFor(item.variantId)" required /></label>
          <button class="secondary-button danger batch-remove" type="button" :disabled="consumeItems.length === 1" @click="consumeItems.splice(index, 1)">移除</button>
        </div>
      </div>
      <label class="field-label"><span>消耗原因</span><textarea v-model="consumeForm.reason" rows="3" minlength="2" maxlength="500" placeholder="例如：活动布置使用一次性扎带 20 根" required></textarea></label>
      <div class="form-note">确认后将同时核减账面总量和可用数量，并永久保留消耗单、明细、操作人和库存流水。</div>
      <div class="modal-actions"><button class="secondary-button" type="button" @click="showConsumeForm = false">取消</button><button class="primary-button" type="submit" :disabled="saving || !consumeItems.length">{{ saving ? '登记中…' : '确认登记消耗' }}</button></div>
    </form>
  </div>

  <div v-if="showRequestReview && reviewingRequest" class="modal-backdrop" @click.self="showRequestReview = false">
    <form class="modal-card" @submit.prevent="reviewLoanRequest">
      <div class="modal-heading"><div><p class="eyebrow">借用审批</p><h3>{{ requestReview.status === 'APPROVED' ? '批准礼服借用' : '驳回礼服借用' }}</h3><p class="modal-subtitle">{{ reviewingRequest.requesterName }} · {{ requestItemsSummary(reviewingRequest) }}</p></div><button type="button" @click="showRequestReview = false">×</button></div>
      <div class="due-date-current"><span>借用用途</span><strong>{{ reviewingRequest.purpose }}</strong><small>{{ reviewingRequest.dueAt ? `计划 ${formatChineseDate(reviewingRequest.dueAt)} 前归还` : '未设置计划归还日期' }}</small></div>
      <label class="field-label"><span>{{ requestReview.status === 'REJECTED' ? '驳回原因（必填）' : '审批说明（选填）' }}</span><textarea v-model="requestReview.reviewNote" rows="4" maxlength="500" :required="requestReview.status === 'REJECTED'" :placeholder="requestReview.status === 'REJECTED' ? '请说明需要调整的尺码、数量或其他原因' : '例如：任务结束后统一交回后勤组'"></textarea></label>
      <div class="form-note">批准只确认申请，不会扣减库存；队员实际领取并点击“出库”时，系统才核对库存并生成正式借用单。</div>
      <div class="modal-actions"><button class="secondary-button" type="button" @click="showRequestReview = false">返回</button><button class="primary-button" type="submit" :disabled="saving">{{ saving ? '处理中…' : requestReview.status === 'APPROVED' ? '确认批准' : '确认驳回' }}</button></div>
    </form>
  </div>

  <div v-if="selectedOverview" class="modal-backdrop" @click.self="selectedOverviewKey = null">
    <div class="modal-card overview-detail-modal" role="dialog" aria-modal="true" :aria-label="`${selectedOverview.name}库存详情`">
      <div class="modal-heading"><div><p class="eyebrow">库存详情</p><h3>{{ selectedOverview.name }}库存详情</h3><p class="modal-subtitle">数据与下方“库存明细”同步，数量变化后会自动更新。</p></div><button type="button" aria-label="关闭" @click="selectedOverviewKey = null">×</button></div>
      <div class="overview-detail-summary">
        <div><span>可用数量</span><strong>{{ selectedOverview.availableQuantity }}</strong></div>
        <div><span>账面总量</span><strong>{{ selectedOverview.totalQuantity }}</strong></div>
        <div><span>子类别</span><strong>{{ selectedOverview.categories.length }}</strong></div>
        <div><span>规格数量</span><strong>{{ selectedOverview.variantCount }}</strong></div>
      </div>
      <div class="overview-category-list">
        <article v-for="category in selectedOverview.categories" :key="category.id" class="overview-category-card">
          <div class="overview-category-heading">
            <div><span>{{ category.name.slice(0, 1) }}</span><div><strong>{{ category.name }}</strong><small>{{ trackingModeLabel(category.trackingMode) }}</small></div></div>
            <p><strong>{{ categoryAvailable(category) }}</strong>/ {{ categoryTotal(category) }} 件可用</p>
          </div>
          <p class="category-fit-summary">{{ categoryFitSummary(category) }}</p>
          <button class="secondary-button compact" type="button" @click="openCategoryPreview(category)">查看规格与备注 →</button>
        </article>
      </div>
      <div class="overview-detail-footer"><span>如需新增尺码或调整数量，请使用“维护库存台账”。</span><button class="primary-button" type="button" @click="selectedOverviewKey = null">查看完毕</button></div>
    </div>
  </div>

  <div v-if="selectedCategory" class="inventory-drawer-backdrop" @click.self="closeCategoryPreview">
    <aside class="inventory-drawer" data-tutorial="asset-specs-detail" role="dialog" aria-modal="true" :aria-label="`${selectedCategory.name}库存规格详情`">
      <div class="inventory-drawer-heading"><div><p class="eyebrow">库存详情</p><h3>{{ selectedCategory.name }}</h3><p>{{ trackingModeLabel(selectedCategory.trackingMode) }} · {{ categoryFitSummary(selectedCategory) }}</p></div><button type="button" aria-label="关闭库存详情" @click="closeCategoryPreview">×</button></div>
      <AssetRenameControl v-if="permissions.canManageCatalog" class="inventory-category-rename" kind="category" :id="selectedCategory.id" :name="selectedCategory.name" :disabled="saving || loading || !!pendingCategorySettings" @saved="handleVariantBorrowStatusSaved" />
      <div v-if="previewNotice" class="alert success" role="status">{{ previewNotice }}</div>
      <div v-if="previewError" class="alert error" role="alert">{{ previewError }}</div>
      <div class="inventory-drawer-metrics"><div><span>当前可用</span><strong>{{ categoryAvailable(selectedCategory) }}</strong></div><div><span>账面总量</span><strong>{{ categoryTotal(selectedCategory) }}</strong></div><div><span>规格／单件</span><strong>{{ activeCategoryVariants(selectedCategory).length }}</strong></div><div><span>待处理备注</span><strong>{{ categoryOpenNoteCount(selectedCategory) }}</strong></div></div>
      <div v-if="selectedCategory.fitEnabled" class="inventory-fit-tabs" aria-label="按版型筛选"><button v-for="fit in (['ALL', 'MEN', 'WOMEN', 'UNISEX', 'UNSPECIFIED'] as const)" :key="fit" type="button" :class="[{ active: categoryFitFilter === fit }, fit.toLowerCase()]" :aria-pressed="categoryFitFilter === fit" @click="categoryFitFilter = fit">{{ fit === 'ALL' ? '全部' : fitLabel(fit) }}<small>{{ fit === 'ALL' ? activeCategoryVariants(selectedCategory).length : activeCategoryVariants(selectedCategory).filter((item) => item.fit === fit).length }}</small></button></div>
      <div class="inventory-drawer-tools"><label class="inventory-search"><IconSearch :size="16" /><input v-model="categorySpecSearch" type="search" placeholder="搜索尺码、规格或编号" aria-label="搜索尺码、规格或编号" /></label><button v-if="permissions.canManageCatalog" class="secondary-button compact" type="button" :aria-expanded="categorySettingsOpen" :disabled="saving" @click="openCategorySettings(selectedCategory)">修改管理类型</button></div>
      <div v-if="permissions.canManageBorrowPolicy && selectedCategory.trackingMode !== 'CONSUMABLE'" class="inventory-policy-tools"><button class="secondary-button compact" type="button" @click="openBorrowPolicy(selectedCategory.id)">编辑类别借用规则</button><button class="secondary-button compact" type="button" @click="openBatchBorrowPolicy(selectedCategory.id)">批量暂停／恢复本类别</button></div>
      <template v-if="permissions.canManageBorrowPolicy && selectedCategory.trackingMode !== 'CONSUMABLE'">
        <p class="inventory-borrow-status-help">在每条规格的下拉栏选择借用状态后保存；启用会恢复原借用范围和个人例外，特殊授权继续按原规则生效。</p>
        <p v-if="inlineBorrowPoliciesLoading" class="muted" role="status">正在读取规格借用状态…</p>
        <div v-if="inlineBorrowPoliciesError" class="alert error" role="alert">{{ inlineBorrowPoliciesError }}<button type="button" @click="loadInlineBorrowPolicies">重试</button></div>
      </template>
      <form v-if="categorySettingsOpen && permissions.canManageCatalog" class="inventory-category-settings" @submit.prevent="toggleCategorySettings">
        <h4>修改管理类型</h4>
        <fieldset :disabled="!!pendingCategorySettings || saving">
          <label class="field-label"><span>流转与记录方式</span><select v-model="categorySettingsForm.trackingMode" @change="categoryModeChanged(categorySettingsForm)"><option value="SIZE_QUANTITY">借还 · 按规格数量</option><option value="INDIVIDUAL">借还 · 逐件编号</option><option value="CONSUMABLE">领用消耗 · 按数量</option></select></label>
          <label v-if="categorySettingsForm.trackingMode !== 'CONSUMABLE'" class="check-label"><input v-model="categorySettingsForm.allowPartialReturn" type="checkbox" /><span>允许分批归还</span></label>
          <label v-if="categorySettingsForm.trackingMode !== 'CONSUMABLE'" class="field-label"><span>所属借还体系</span><select v-model="categorySettingsForm.overviewGroup"><option value="">普通物资</option><option value="礼服">礼服物资（进入礼服申请）</option></select></label>
          <label class="check-label"><input v-model="categorySettingsForm.fitEnabled" type="checkbox" /><span>按版型区分规格（含待核验）</span></label>
        </fieldset>
        <p v-if="selectedCategory.fitEnabled && selectedCategory.variants.some((item) => item.fit !== 'UNSPECIFIED')" class="catalog-mode-help">如需关闭版型区分，请先将该类别所有规格改为“待核验”。</p>
        <p class="catalog-mode-help">改为逐件编号时，每条现有规格须有唯一编号且账面数量不超过 1；未归还借用或待处理申请须先完成。</p>
        <div class="inventory-category-settings-actions"><button class="secondary-button" type="button" @click="closeCategorySettings">取消</button><button class="primary-button inventory-category-settings-save" :class="{ pending: !!pendingCategorySettings }" type="submit" :disabled="saving || !pendingCategorySettings && !categorySettingsChanged(selectedCategory)"><span>{{ pendingCategorySettings ? `撤销修改（${categorySettingsSeconds()}秒）` : '保存修改' }}</span></button></div>
      </form>
      <div class="inventory-variant-table" :class="{ 'inventory-variant-readonly': !canEditVariantSettings }">
        <div class="inventory-variant-header"><span>规格／编号与备注</span><span>可用／总量</span><span v-if="canEditVariantSettings">状态设置</span></div>
        <div v-for="variant in visibleCategoryVariants" :key="variant.id" class="inventory-variant-row">
          <div class="inventory-variant-info">
            <strong>{{ variant.label }}</strong>
            <span v-if="selectedCategory.fitEnabled" class="inventory-fit-chip" :class="variant.fit.toLowerCase()">{{ fitLabel(variant.fit) }}</span>
            <span class="borrow-access-pill" :class="{ denied: !variant.borrowEligibility?.allowed }">{{ borrowStatusLabel(variant.borrowEligibility) }}</span>
            <small v-if="!variant.borrowEligibility?.allowed && selectedCategory.trackingMode !== 'CONSUMABLE'">如因队内任务需要借用，请联系后勤组组长。</small>
            <small v-if="variant.itemCode">编号 {{ variant.itemCode }}</small>
            <small v-if="selectedCategory.trackingMode === 'INDIVIDUAL' && !variant.serialized">旧编号台账：按数量记录</small>
            <div class="inventory-variant-note">
              <button v-if="permissions.canManageNotes || variant.notes?.length" class="inventory-note-button" type="button" @click="openVariantNotes(selectedCategory, variant)">{{ variant.notes?.length ? `备注 ${variant.notes.length} 条` : '＋ 添加备注' }}</button>
              <span v-else class="muted">暂无备注</span>
              <AssetRenameControl v-if="permissions.canManageCatalog" kind="variant" :id="variant.id" :name="variant.label" :disabled="saving || loading || !!pendingCategorySettings" @saved="handleVariantBorrowStatusSaved" />
            </div>
          </div>
          <div class="inventory-variant-quantity"><strong :class="{ low: variant.availableQuantity <= 2 }">{{ variant.availableQuantity }}</strong><span>/ {{ variant.totalQuantity }}</span></div>
          <div v-if="canEditVariantSettings" class="inventory-variant-actions">
            <AssetVariantBorrowStatus v-if="permissions.canManageBorrowPolicy && selectedCategory.trackingMode !== 'CONSUMABLE'" :category-id="selectedCategory.id" :variant-id="variant.id" :label="variant.label" :policy="inlineBorrowPolicy(selectedCategory.id, variant.id)" :category-policy="inlineBorrowPolicy(selectedCategory.id, null)" :ready="inlineBorrowPoliciesReady" :disabled="saving || loading" @saved="handleVariantBorrowStatusSaved" @refresh="loadInlineBorrowPolicies" />
            <div v-if="permissions.canManageCatalog && selectedCategory.fitEnabled" class="inventory-fit-edit">
              <span class="inventory-editor-label" aria-hidden="true">版型</span>
              <select v-model="fitDrafts[variant.id]" :aria-label="`设置${variant.label}版型`"><option value="UNSPECIFIED">待核验</option><option value="MEN">男款</option><option value="WOMEN">女款</option><option value="UNISEX">通用</option></select>
              <button type="button" :aria-label="`保存${variant.label}版型`" :disabled="saving || fitDrafts[variant.id] === variant.fit" @click="saveVariantFit(variant)">保存</button>
            </div>
          </div>
        </div>
        <p v-if="!visibleCategoryVariants.length" class="overview-empty">没有符合筛选条件的规格</p>
      </div>
      <details v-if="permissions.canManageCatalog && permissions.canManageStock && selectedCategory.fitEnabled && selectedCategory.trackingMode === 'SIZE_QUANTITY' && activeCategoryVariants(selectedCategory).some((item) => item.fit === 'UNSPECIFIED')" class="inventory-reclassify-details"><summary>同一规格含多种版型？拆分已核对库存</summary><p>先选择待核验规格，再建立相同尺码的目标版型规格，初始数量填 0；这里只转移实际核对过的可用件数，借出或送修中的物资留在原记录，归还或修复后再转入。</p><form @submit.prevent="reclassifyStock"><label class="field-label"><span>待核验规格</span><select v-model="reclassifyForm.sourceVariantId" required @change="selectReclassifySource"><option value="" disabled>请选择待核验规格</option><option v-for="variant in reclassifySources" :key="variant.id" :value="variant.id">{{ variant.label }}（可用 {{ variant.availableQuantity }}）</option></select></label><label class="field-label"><span>核对后的目标版型</span><select v-model="reclassifyForm.targetVariantId" required :disabled="!reclassifySource"><option value="" disabled>请选择同尺码目标规格</option><option v-for="variant in reclassifyTargets" :key="variant.id" :value="variant.id">{{ variantDisplayLabel(variant) }}</option></select></label><label class="field-label"><span>转入件数</span><input v-model.number="reclassifyForm.quantity" type="number" min="1" :max="reclassifySource?.availableQuantity ?? 0" required /></label><label class="field-label"><span>实物核对依据</span><input v-model="reclassifyForm.reason" minlength="2" maxlength="300" placeholder="例如：逐件核对吊牌及尺码" required /></label><div class="inventory-reclassify-actions"><button class="primary-button" type="submit" :disabled="saving || !reclassifySource || !reclassifyTargets.length">确认转入</button><button class="secondary-button" type="button" :disabled="!reclassifySource" @click="prepareReclassifyTarget(selectedCategory)">创建目标规格</button></div></form><p v-if="!reclassifySources.length">当前没有可转移的待核验库存；借出或送修的物资须待归还或修复后再核对。</p></details>
    </aside>
  </div>

  <div v-if="noteTarget" class="modal-backdrop" @click.self="noteTarget = null">
    <div class="modal-card asset-note-modal" role="dialog" aria-modal="true" :aria-label="`${noteTarget.categoryName}${variantDisplayLabel(noteTarget.variant)}备注`">
      <div class="modal-heading"><div><p class="eyebrow">共享物资备注</p><h3>{{ noteTarget.categoryName }} · {{ variantDisplayLabel(noteTarget.variant) }}</h3><p class="modal-subtitle">共享备注对所有已登录队员可见</p></div><button type="button" aria-label="关闭" @click="noteTarget = null">×</button></div>
      <div class="asset-note-stock"><div><span>当前可用</span><strong>{{ noteTarget.variant.availableQuantity }}</strong></div><div><span>账面总量</span><strong>{{ noteTarget.variant.totalQuantity }}</strong></div><div><span>备注数量</span><strong>{{ noteTarget.variant.notes?.length ?? 0 }}</strong></div></div>
      <div class="asset-note-history">
        <div class="asset-note-history-heading"><strong>备注历史</strong><small>最新内容显示在最前</small></div>
        <article v-for="note in noteTarget.variant.notes" :key="note.id" :class="{ processing: isNoteProcessing(note.id), resolved: note.status === 'RESOLVED' }">
          <div class="asset-note-copy"><p>{{ note.content }}</p><small>{{ note.authorName }} · {{ formatChineseDateTime(note.createdAt) }}</small><small v-if="note.status === 'RESOLVED' && note.resolvedAt">{{ note.resolvedByName || '负责人' }}于 {{ formatChineseDateTime(note.resolvedAt) }} 处理</small></div>
          <div v-if="permissions.canManageNotes" class="note-action-group">
            <span v-if="note.status === 'RESOLVED'" class="status-pill approved">已处理</span>
            <button v-else class="note-complete-button" :class="{ undo: noteProcessingAction(note.id) === 'resolve' }" type="button" :disabled="isNoteProcessing(note.id) && noteProcessingAction(note.id) !== 'resolve'" @click="toggleNoteProcessing(note, 'resolve')">{{ noteProcessingAction(note.id) === 'resolve' ? `撤销（${processingSeconds(note.id)}秒）` : '处理' }}</button>
            <button class="note-delete-button" :class="{ undo: noteProcessingAction(note.id) === 'delete' }" type="button" :disabled="isNoteProcessing(note.id) && noteProcessingAction(note.id) !== 'delete'" @click="toggleNoteProcessing(note, 'delete')">{{ noteProcessingAction(note.id) === 'delete' ? `撤销（${processingSeconds(note.id)}秒）` : '删除' }}</button>
          </div>
        </article>
        <p v-if="!noteTarget.variant.notes?.length" class="overview-empty">该物资目前没有备注</p>
      </div>
      <form v-if="permissions.canManageNotes" class="asset-note-form" @submit.prevent="publishVariantNote">
        <label class="field-label"><span>追加共享备注</span><textarea v-model="noteContent" rows="4" minlength="2" maxlength="500" placeholder="例如：58cm 的帽子损坏 1 顶，已单独存放等待维修" required></textarea></label>
        <div class="form-note">新备注会追加保存，不会覆盖以前的记录；发布后所有队员重新进入物资管理页即可看到。</div>
        <div class="modal-actions"><button class="secondary-button" type="button" @click="noteTarget = null">关闭</button><button class="primary-button" type="submit" :disabled="saving">{{ saving ? '发布中…' : '发布共享备注' }}</button></div>
      </form>
      <div v-else class="overview-detail-footer"><span>只有后勤组和系统管理员可以发布或处理待办。</span><button class="primary-button" type="button" @click="noteTarget = null">查看完毕</button></div>
    </div>
  </div>

  <div v-if="showMaintenance && canMaintain" class="modal-backdrop" @click.self="closeMaintenance">
    <div class="modal-card ledger-modal" role="dialog" aria-modal="true" aria-label="维护库存台账">
      <div class="modal-heading"><div><p class="eyebrow">库存维护</p><h3>维护库存台账</h3><p class="modal-subtitle">所有新增与调整都会记录到库存流水和管理员审计日志。</p></div><button type="button" aria-label="关闭库存维护" @click="closeMaintenance">×</button></div>
      <div v-if="notice" class="alert success" role="status">{{ notice }}<button type="button" aria-label="关闭成功提示" @click="notice = ''">×</button></div>
      <div v-if="error" class="alert error" role="alert">{{ error }}<button type="button" aria-label="关闭错误提示" @click="error = ''">×</button></div>
      <div v-if="permissions.canManageCatalog" class="form-note ledger-delete-note">删除类别或规格前，请核对并清空库存；有未完成借用或申请时仍不能删除。删除后历史流水与审计记录保留。</div>
      <div class="ledger-form-grid">
        <form v-if="permissions.canManageCatalog" class="ledger-form-card" @submit.prevent="createCategory">
          <h4>一、新增物资类别</h4>
          <label class="field-label"><span>类别名称</span><input v-model="categoryForm.name" maxlength="80" placeholder="例如 白手套" required /></label>
          <label class="field-label"><span>流转与记录方式</span><select v-model="categoryForm.trackingMode" @change="categoryModeChanged(categoryForm)"><option value="SIZE_QUANTITY">借还 · 按规格数量</option><option value="INDIVIDUAL">借还 · 逐件编号</option><option value="CONSUMABLE">领用消耗 · 按数量</option></select></label>
          <p class="catalog-mode-help">{{ categoryForm.trackingMode === 'INDIVIDUAL' ? '每件须有唯一编号；新建单件每条最多 1 件。' : categoryForm.trackingMode === 'CONSUMABLE' ? '领用后扣减总量，不办理归还。' : '同版型、同规格的实物合并计数并办理借还。' }}</p>
          <label v-if="categoryForm.trackingMode !== 'CONSUMABLE'" class="check-label"><input v-model="categoryForm.allowPartialReturn" type="checkbox" /><span>允许分批归还</span></label>
          <label v-if="categoryForm.trackingMode !== 'CONSUMABLE'" class="field-label"><span>所属借还体系</span><select v-model="categoryForm.overviewGroup"><option value="">普通物资</option><option value="礼服">礼服物资（进入礼服申请）</option></select></label>
          <label class="check-label"><input v-model="categoryForm.fitEnabled" type="checkbox" /><span>按版型区分规格（含待核验）</span></label>
          <label v-if="categoryForm.trackingMode !== 'CONSUMABLE'" class="field-label"><span>初始借用范围</span><select v-model="categoryForm.borrowMode" required><option value="" disabled>请选择借用范围</option><option value="OPEN">全体在队成员可借</option><option value="PAUSED">先暂停借用，稍后设置指定范围</option></select></label>
          <button class="secondary-button" type="submit" :disabled="saving || !!pendingCatalogDeletion || categoryForm.trackingMode !== 'CONSUMABLE' && !categoryForm.borrowMode">创建类别</button>
          <div class="ledger-delete-section">
            <label class="field-label"><span>删除已有类别</span><select v-model="categoryToArchiveId" @change="cancelCatalogDeletion('category')"><option value="">请先选择类别</option><option v-for="category in categories" :key="category.id" :value="category.id">{{ category.name }}</option></select></label>
            <button class="secondary-button ledger-delete-button" :class="{ pending: pendingCatalogDeletion?.kind === 'category' }" type="button" :disabled="saving || !!pendingCatalogDeletion && pendingCatalogDeletion.kind !== 'category' || !categoryToArchiveId" @click="toggleCatalogDeletion('category')"><span>{{ pendingCatalogDeletion?.kind === 'category' ? `撤销删除（${catalogDeletionSeconds()}秒）` : '删除类别' }}</span></button>
          </div>
        </form>

        <form v-if="permissions.canManageCatalog" class="ledger-form-card" @submit.prevent="createVariant">
          <h4>二、新增规格或单件</h4>
          <label class="field-label"><span>所属类别</span><select v-model="variantForm.categoryId" required @change="selectVariantCategory"><option v-for="category in categories" :key="category.id" :value="category.id">{{ category.name }}</option></select></label>
          <label v-if="selectedVariantCategory?.fitEnabled" class="field-label"><span>版型</span><select v-model="variantForm.fit" required><option value="" disabled>请选择版型</option><option value="MEN">男款</option><option value="WOMEN">女款</option><option value="UNISEX">通用</option><option value="UNSPECIFIED">待核验</option></select></label>
          <div class="form-columns"><label class="field-label"><span>{{ selectedVariantCategory?.trackingMode === 'INDIVIDUAL' ? '单件名称' : '尺码 / 规格' }}</span><input v-model="variantForm.label" maxlength="80" placeholder="例如 175/92" required /></label><label class="field-label"><span>物资编号{{ selectedVariantCategory?.trackingMode === 'INDIVIDUAL' ? '（必填且唯一）' : '（可选）' }}</span><input v-model="variantForm.itemCode" maxlength="80" :required="selectedVariantCategory?.trackingMode === 'INDIVIDUAL'" placeholder="例如 SABER-003" /></label></div>
          <label class="field-label"><span>初始在库数量</span><input v-model.number="variantForm.initialQuantity" type="number" min="0" :max="selectedVariantCategory?.trackingMode === 'INDIVIDUAL' ? 1 : undefined" required /></label>
          <button class="secondary-button" type="submit" :disabled="saving || !!pendingCatalogDeletion || !categories.length">建立规格</button>
          <div class="ledger-delete-section">
            <label class="field-label"><span>删除本类别已有规格</span><select v-model="variantToArchiveId" @change="cancelCatalogDeletion('variant')"><option value="">请先选择规格</option><option v-for="variant in deletableVariants" :key="variant.id" :value="variant.id">{{ variantDisplayLabel(variant) }}（可用 {{ variant.availableQuantity }}/{{ variant.totalQuantity }}）</option></select></label>
            <button class="secondary-button ledger-delete-button" :class="{ pending: pendingCatalogDeletion?.kind === 'variant' }" type="button" :disabled="saving || !!pendingCatalogDeletion && pendingCatalogDeletion.kind !== 'variant' || !variantToArchiveId" @click="toggleCatalogDeletion('variant')"><span>{{ pendingCatalogDeletion?.kind === 'variant' ? `撤销删除（${catalogDeletionSeconds()}秒）` : '删除规格' }}</span></button>
          </div>
        </form>

        <form v-if="permissions.canManageStock" class="ledger-form-card ledger-adjust-card" @submit.prevent="adjustStock">
          <h4>三、登记库存变化</h4>
          <label class="field-label"><span>物资类别</span><select v-model="adjustForm.categoryId" required @change="selectAdjustmentCategory"><option value="" disabled>请先选择物资类别</option><option v-for="category in categories.filter((item) => item.variants.some((variant) => variant.isActive))" :key="category.id" :value="category.id">{{ category.name }}</option></select></label>
          <label class="field-label"><span>物资规格</span><select v-model="adjustForm.variantId" required :disabled="!adjustForm.categoryId"><option value="" disabled>再选择具体规格</option><option v-for="variant in adjustmentVariants" :key="variant.id" :value="variant.id">{{ variantDisplayLabel(variant) }}（可用 {{ variant.availableQuantity }}/{{ variant.totalQuantity }}）</option></select></label>
          <div class="form-columns"><label class="field-label"><span>变化类型</span><select v-model="adjustForm.action"><option value="RESTOCK">采购 / 补充入库</option><option value="MAINTENANCE_OUT">送修（减少可用）</option><option value="MAINTENANCE_IN">修复入库（恢复可用）</option><option value="WRITE_OFF_AVAILABLE">报废在库物资</option><option value="WRITE_OFF_UNAVAILABLE">报废送修 / 损坏物资</option><option value="OTHER">其他</option></select></label><label class="field-label"><span>数量</span><input v-model.number="adjustForm.quantity" type="number" min="1" required /></label></div>
          <label v-if="adjustForm.action === 'OTHER'" class="field-label"><span>其他变化方向</span><select v-model="adjustForm.direction" required><option value="IN">库存增加</option><option value="OUT">库存减少</option></select></label>
          <label class="field-label"><span>调整原因</span><textarea v-model="adjustForm.reason" rows="2" minlength="2" maxlength="500" placeholder="例如：新采购白手套 20 双，验收入库" required></textarea></label>
          <div class="form-note">“送修”只减少可用数量；“修复入库”只恢复可用数量。“其他”同时增减账面和可用库存，适合更正误入库；请写明原因。报废时请区分物资当前是否仍在库。</div>
          <button class="primary-button" type="submit" :disabled="saving || !adjustmentVariants.some((variant) => variant.id === adjustForm.variantId)">确认调整</button>
        </form>
      </div>
      <details v-if="permissions.canManageCatalog" class="archived-catalog-details"><summary>历史归档类别（{{ archivedCategories.length }}）</summary><p>归档类别只用于查阅历史，不会恢复到当前库存。需要重新使用同名类别时，请新建类别和规格。</p><ul><li v-for="category in archivedCategories" :key="category.id"><strong>{{ category.name }}</strong><span>{{ category.variantCount }} 个历史规格 · {{ category.archivedAt ? formatChineseDateTime(category.archivedAt) : '历史归档' }}</span></li></ul><p v-if="!archivedCategories.length">暂无归档类别</p></details>
    </div>
  </div>

  <div v-if="showLoanForm" class="modal-backdrop" @click.self="showLoanForm = false">
    <form class="modal-card wide" @submit.prevent="createLoan">
      <div class="modal-heading"><div><p class="eyebrow">批量借用</p><h3>批量登记个人借用</h3></div><button type="button" @click="showLoanForm = false">×</button></div>
      <div class="borrower-picker">
        <label class="field-label"><span>检索并选择借用人</span><input :value="borrowerSearch" autocomplete="off" placeholder="输入姓名、学号或所属组别" @input="updateBorrowerSearch" @focus="borrowerOptionsVisible = true" /></label>
        <div v-if="borrowerOptionsVisible && filteredBorrowers.length" class="borrower-options" role="listbox" aria-label="可选借用人账号">
          <button v-for="option in filteredBorrowers" :key="option.username" type="button" :class="{ selected: option.username === form.borrowerUsername }" @click="selectBorrower(option)"><strong>{{ option.displayName }}</strong><small>{{ option.orgUnit || '未设置组别' }} · {{ option.memberType === 'formal' ? '正式役' : option.memberType.startsWith('reserve') ? '预备役' : '留任或历史队员' }}</small></button>
        </div>
        <div v-if="borrowerNotFound" class="borrower-not-found" role="alert">未找到借用人账号</div>
        <div v-if="selectedBorrower" class="selected-borrower"><span>已选择</span><strong>{{ selectedBorrower.displayName }}</strong><small>{{ selectedBorrower.orgUnit || '未设置组别' }}</small></div>
        <p v-if="selectedBorrower" class="form-note">{{ borrowerEligibilityLoading ? '正在核验这名队员可借用的物资…' : '无权限的规格仍可查看，但不能选入本次借出。' }}</p>
      </div>
      <div class="batch-items-heading"><span>本次借出物资</span><button class="text-button" type="button" @click="addLoanItem">＋ 添加一项</button></div>
      <div class="batch-loan-items">
        <div v-for="(item, index) in loanItems" :key="index" class="batch-loan-row">
          <label class="field-label"><span>物资与尺码</span><select v-model="item.variantId" required><option v-for="variant in directIssueVariants" :key="variant.id" :value="variant.id" :disabled="variantDisabled(variant.id, index)">{{ variant.categoryName }} · {{ variantDisplayLabel(variant) }}（可用 {{ variant.availableQuantity }}{{ selectedBorrower && !borrowerEligibility[variant.id]?.allowed ? ' · 无借用权限' : '' }}）</option></select><small v-if="selectedBorrower && !borrowerEligibilityLoading && !borrowerEligibility[item.variantId]?.allowed" class="borrow-access-warning">该队员不能借用所选规格，请更换物资。</small></label>
          <label class="field-label"><span>数量</span><input v-model.number="item.quantity" type="number" min="1" :max="availableFor(item.variantId)" required /></label>
          <button class="secondary-button danger batch-remove" type="button" :disabled="loanItems.length === 1" @click="removeLoanItem(index)">移除</button>
        </div>
      </div>
      <div class="field-label"><label class="check-label"><input v-model="form.useReturnDate" type="checkbox" @change="setDefaultLoanReturnDate" /><span>设置计划归还日期</span></label><label v-if="form.useReturnDate" class="field-label"><span>计划归还日期</span><ChineseDateInput v-model="form.dueAt" type="date" :min="dateInputValue(new Date().toISOString())" required /><small>默认 30 天后，可自行调整。</small></label><small v-else>未设置日期时不会自动催还。</small></div>
      <label class="field-label"><span>借用用途</span><input v-model="form.purpose" minlength="2" maxlength="200" required /></label>
      <div class="form-note">{{ permissions.directIssueScope === 'NON_UNIFORM' ? '活动宣教组只能直接登记非礼服物资；礼服仍须由本人提交申请并经后勤审批、出库。' : '系统会逐项校验库存，并把操作写入库存流水。' }}</div>
      <div class="modal-actions"><button class="secondary-button" type="button" @click="showLoanForm = false">取消</button><button class="primary-button" type="submit" :disabled="saving || !directIssueSelectionValid">{{ saving ? '登记中…' : `确认借出 ${loanItems.length} 项` }}</button></div>
    </form>
  </div>

  <div v-if="showReturnRequestForm && returningLoan" class="modal-backdrop" @click.self="showReturnRequestForm = false">
    <form class="modal-card wide" @submit.prevent="submitReturnRequest">
      <div class="modal-heading"><div><p class="eyebrow">自主归还</p><h3>提交归还申请</h3><p class="modal-subtitle">{{ returningLoan.purpose }} · 后勤审批后由组长核对入库</p></div><button type="button" @click="showReturnRequestForm = false">×</button></div>
      <div class="return-toolbar"><span>本次不归还的物品数量填 0</span><div><button class="text-button" type="button" @click="clearReturnQuantities">全部清零</button><button class="text-button" type="button" @click="fillAllReturns">全部填满</button></div></div>
      <div class="return-item-list"><div v-for="item in returnItems" :key="item.variantId" class="return-item-row"><div><strong>{{ item.name }} · {{ item.label }}</strong><small>尚未归还 {{ item.remaining }} 件</small></div><label v-if="item.allowPartialReturn" class="field-label"><span>本次申请数量</span><input v-model.number="item.quantity" type="number" min="0" :max="item.remaining" required /></label><label v-else class="check-label return-whole-category"><input type="checkbox" :checked="item.quantity > 0" @change="setCategoryReturn(item.categoryId, ($event.target as HTMLInputElement).checked)" /><span>整类归还（不支持分批）</span></label></div></div>
      <label class="field-label"><span>补充说明（选填）</span><textarea v-model="returnRequestNote" rows="2" maxlength="500" placeholder="例如：已把物资交给后勤组"></textarea></label>
      <div class="form-note">提交申请不会直接增加库存；后勤组核对并由组长入库后才完成归还。</div>
      <div class="modal-actions"><button class="secondary-button" type="button" @click="showReturnRequestForm = false">取消</button><button class="primary-button" type="submit" :disabled="saving">{{ saving ? '提交中…' : '提交归还申请' }}</button></div>
    </form>
  </div>

  <div v-if="showReturnReview && reviewingReturnRequest" class="modal-backdrop" @click.self="showReturnReview = false">
    <form class="modal-card" @submit.prevent="reviewReturnRequest">
      <div class="modal-heading"><div><p class="eyebrow">归还审批</p><h3>{{ returnReview.status === 'APPROVED' ? '批准归还申请' : '驳回归还申请' }}</h3><p class="modal-subtitle">{{ reviewingReturnRequest.requesterName }} · {{ reviewingReturnRequest.items.map((item) => `${item.name} ${item.label} ×${item.quantity}`).join('、') }}</p></div><button type="button" @click="showReturnReview = false">×</button></div>
      <label class="field-label"><span>审批意见{{ returnReview.status === 'REJECTED' ? '（必填）' : '（选填）' }}</span><textarea v-model="returnReview.reviewNote" rows="3" maxlength="500" :required="returnReview.status === 'REJECTED'"></textarea></label>
      <div class="modal-actions"><button class="secondary-button" type="button" @click="showReturnReview = false">取消</button><button class="primary-button" type="submit" :disabled="saving">{{ saving ? '提交中…' : '确认审批' }}</button></div>
    </form>
  </div>

  <div v-if="showReturnForm && returningLoan" class="modal-backdrop" @click.self="closeReturnForm">
    <form class="modal-card wide return-confirm-card" :class="{ processing: processingReturn }" @submit.prevent="toggleReturnProcessing">
      <div class="modal-heading"><div><p class="eyebrow">物资归还</p><h3>{{ receivingRequest ? '核对申请并入库' : '直接归还入库' }}</h3><p class="modal-subtitle">{{ returningLoan.borrowerName }} · {{ returningLoan.purpose }}</p></div><button type="button" @click="closeReturnForm">×</button></div>
      <div class="return-toolbar"><span>{{ receivingRequest ? '入库数量以已批准的申请为准；请核对实物状态' : '本次不归还的物品数量填 0' }}</span><div v-if="!receivingRequest"><button class="text-button" type="button" @click="clearReturnQuantities">全部清零</button><button class="text-button" type="button" @click="fillAllReturns">全部填满</button></div></div>
      <div class="return-item-list">
        <div v-for="item in returnItems" :key="item.variantId" class="return-item-row">
          <div><strong>{{ item.name }} · {{ item.label }}</strong><small>尚未归还 {{ item.remaining }} 件</small></div>
          <label v-if="item.allowPartialReturn" class="field-label"><span>本次数量</span><input v-model.number="item.quantity" type="number" min="0" :max="item.remaining" :disabled="Boolean(receivingRequest)" required /></label>
          <label v-else class="check-label return-whole-category"><input type="checkbox" :checked="item.quantity > 0" :disabled="Boolean(receivingRequest)" @change="setCategoryReturn(item.categoryId, ($event.target as HTMLInputElement).checked)" /><span>整类归还（不支持分批）</span></label>
          <label class="field-label"><span>物资状态</span><select v-model="item.disposition"><option value="AVAILABLE">正常入库</option><option value="DAMAGED">损坏待修</option><option value="LOST">遗失处理</option></select></label>
          <label class="field-label"><span>情况说明</span><input v-model="item.damageNote" maxlength="500" :required="item.disposition !== 'AVAILABLE'" :placeholder="item.disposition === 'AVAILABLE' ? '正常则留空' : `请说明${dispositionLabel(item.disposition)}情况`" /></label>
        </div>
      </div>
      <div class="form-note">正常归还会恢复可用库存；损坏待修不会恢复可用库存；遗失处理会核减总库存。每次处理都会保存独立流水。</div>
      <div class="modal-actions"><button class="secondary-button" type="button" @click="closeReturnForm">取消</button><button class="primary-button return-confirm-button" :class="{ undo: processingReturn }" type="submit" :disabled="saving">{{ saving ? '登记中…' : processingReturn ? `撤销归还（${returnProcessingSeconds()}秒）` : '确认本次归还' }}</button></div>
    </form>
  </div>

  <div v-if="showDueDateForm && dueDateLoan" class="modal-backdrop" @click.self="showDueDateForm = false">
    <form class="modal-card" @submit.prevent="updateDueDate">
      <div class="modal-heading"><div><p class="eyebrow">期限跟进</p><h3>调整归还期限</h3><p class="modal-subtitle">{{ dueDateLoan.borrowerName }} · {{ dueDateLoan.purpose }}</p></div><button type="button" aria-label="关闭" @click="showDueDateForm = false">×</button></div>
      <div class="due-date-current"><span>当前期限</span><strong>{{ dueLabel(dueDateLoan.dueAt) }}</strong><small>{{ dueDateLoan.status === 'OVERDUE' ? '该借用单当前已经逾期' : '借用单尚未全部归还' }}</small></div>
      <label class="field-label"><span>新的计划归还日期</span><ChineseDateInput v-model="dueDateForm.dueDate" type="date" :min="dateInputValue(dueDateLoan.borrowedAt)" required /></label>
      <label class="field-label"><span>调整原因</span><textarea v-model="dueDateForm.reason" rows="3" minlength="2" maxlength="300" placeholder="例如：任务延期，经装备负责人确认延长至本周五" required></textarea></label>
      <div v-if="dueDateLoan.dueDateChanges?.length" class="due-history">
        <strong>历史调整记录</strong>
        <div v-for="change in dueDateLoan.dueDateChanges" :key="change.id">
          <span>{{ change.previousDueAt ? dateInputValue(change.previousDueAt) : '未设置' }} → {{ dateInputValue(change.newDueAt) }}</span>
          <p>{{ change.reason }}</p>
          <small>{{ change.changedByName }} · {{ formatChineseDateTime(change.createdAt) }}</small>
        </div>
      </div>
      <div class="form-note">期限调整不会删除原期限；新旧日期、原因和操作人都会保存到借用单及管理员操作日志中。</div>
      <div class="modal-actions"><button class="secondary-button" type="button" @click="showDueDateForm = false">取消</button><button class="primary-button" type="submit" :disabled="saving">{{ saving ? '保存中…' : '确认调整期限' }}</button></div>
    </form>
  </div>
</template>
