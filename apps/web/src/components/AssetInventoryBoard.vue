<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { IconSearch, IconPin, IconGripVertical, IconArrowUp, IconArrowDown } from '@tabler/icons-vue';
import { api } from '../api';
import { effectivePinnedKeys, moveAssetKey, sortInventoryCards, type AssetDisplayPreferences, type AssetSortMode,
  type InventoryCard, type OverviewCard } from '../asset-display';
const props = defineProps<{ cards: InventoryCard[]; groups: OverviewCard[] }>();
const emit = defineEmits<{ category: [id: string]; overview: [key: string] }>();
const preferences = ref<AssetDisplayPreferences>({ sortMode: 'INITIAL', customCategoryIds: [], personalPinnedKeys: [], version: 0 });
const globalKeys = ref<string[]>([]), globalVersion = ref(0), canManageGlobalPins = ref(false);
const ready = ref(false), loading = ref(false), saving = ref(false), error = ref(''), notice = ref(''), search = ref('');
const mode = ref<AssetSortMode>('INITIAL'), editingOrder = ref(false), customDraft = ref<string[]>([]);
const pinOpen = ref(false), pinScope = ref<'personal' | 'global'>('personal'), pinSearch = ref('');
const personalDraft = ref<string[]>([]), globalDraft = ref<string[]>([]);
type SortKind = 'inventory' | 'personal' | 'global';
let generation = 0, dragged: { kind: SortKind; key: string } | null = null, pointerId: number | null = null, lastPointerTarget = '';
const pinOptions = computed(() => {
  const options = new Map(props.groups.map((group) => [group.key, { ...group, label: group.key.startsWith('group:') ? `${group.name}（汇总）` : group.name }]));
  for (const card of props.cards) options.set(`category:${card.id}`, { key: `category:${card.id}`, name: card.name,
    label: card.name, availableQuantity: card.availableQuantity, totalQuantity: card.totalQuantity, variantCount: card.variantCount, categories: [] });
  return [...options.values()].sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'));
});
const optionsByKey = computed(() => new Map(pinOptions.value.map((item) => [item.key, item])));
const pinnedCards = computed(() => effectivePinnedKeys(globalKeys.value, preferences.value.personalPinnedKeys,
  new Set(optionsByKey.value.keys())).map((key) => optionsByKey.value.get(key)!));
const filteredPinOptions = computed(() => pinOptions.value.filter((item) => item.label.toLowerCase().includes(pinSearch.value.trim().toLowerCase())));
const displayedCards = computed(() => sortInventoryCards(props.cards, editingOrder.value ? 'CUSTOM' : preferences.value.sortMode,
  editingOrder.value ? customDraft.value : preferences.value.customCategoryIds).filter((card) =>
    `${card.name} ${card.searchText}`.toLowerCase().includes(search.value.trim().toLowerCase())));
const editablePinKeys = computed(() => (pinScope.value === 'global' ? globalDraft.value : personalDraft.value.filter((key) => !globalKeys.value.includes(key)))
  .filter((key) => optionsByKey.value.has(key)));

async function loadSettings() {
  const request = ++generation; loading.value = true; ready.value = false; error.value = '';
  try {
    const result = await api<{ preferences: AssetDisplayPreferences; globalPinnedKeys: string[]; globalVersion: number; canManageGlobalPins: boolean }>('/assets/display-settings');
    if (request !== generation) return;
    preferences.value = result.preferences; globalKeys.value = result.globalPinnedKeys;
    globalVersion.value = result.globalVersion; canManageGlobalPins.value = result.canManageGlobalPins;
    mode.value = result.preferences.sortMode; ready.value = true; editingOrder.value = false;
    if (pinOpen.value) {
      pinScope.value = pinScope.value === 'global' && result.canManageGlobalPins ? 'global' : 'personal';
      resetPinDrafts();
    }
  } catch (cause) { if (request === generation) error.value = cause instanceof Error ? cause.message : '物资显示偏好加载失败'; }
  finally { if (request === generation) loading.value = false; }
}
async function savePreferences(change: Partial<Omit<AssetDisplayPreferences, 'version'>>) {
  if (!ready.value || saving.value) return false;
  const session = generation; saving.value = true; error.value = ''; notice.value = '';
  try {
    const result = await api<{ message: string; preferences: AssetDisplayPreferences }>('/assets/display-preferences', {
      method: 'PATCH', body: JSON.stringify({ ...change, expectedVersion: preferences.value.version }) });
    if (session !== generation) return false;
    preferences.value = result.preferences; mode.value = result.preferences.sortMode; notice.value = result.message; return true;
  } catch (cause) { if (session === generation) error.value = cause instanceof Error ? cause.message : '显示偏好保存失败'; return false; }
  finally { if (session === generation) saving.value = false; }
}
async function changeMode() {
  const next = mode.value;
  if (!await savePreferences({ sortMode: next })) mode.value = preferences.value.sortMode;
}
function startOrderEdit() {
  if (!ready.value || saving.value) return;
  search.value = ''; customDraft.value = sortInventoryCards(props.cards, 'CUSTOM', preferences.value.customCategoryIds).map((card) => card.id);
  editingOrder.value = true; error.value = ''; notice.value = '';
}
async function saveOrder() {
  if (await savePreferences({ sortMode: 'CUSTOM', customCategoryIds: displayedCards.value.map((card) => card.id) })) editingOrder.value = false;
}
async function togglePersonalPin(key: string) {
  if (globalKeys.value.includes(key) || editingOrder.value) return;
  const keys = preferences.value.personalPinnedKeys;
  await savePreferences({ personalPinnedKeys: keys.includes(key) ? keys.filter((item) => item !== key) : [...keys, key] });
}
function resetPinDrafts() { personalDraft.value = [...preferences.value.personalPinnedKeys]; globalDraft.value = [...globalKeys.value]; }
function openPinSettings() { if (ready.value && !saving.value) { setPinScope('personal'); resetPinDrafts(); pinOpen.value = true; pinSearch.value = ''; error.value = ''; } }
function closePinSettings() { if (!saving.value) { pinOpen.value = false; stopPointer(); } }
function setPinScope(scope: 'personal' | 'global') {
  if (saving.value || scope === 'global' && !canManageGlobalPins.value) return;
  pinScope.value = scope;
}
function toggleDraft(key: string, checked: boolean) {
  if (saving.value || pinScope.value === 'personal' && globalKeys.value.includes(key)) return;
  const target = pinScope.value === 'global' ? globalDraft : personalDraft;
  target.value = checked ? [...new Set([...target.value, key])] : target.value.filter((item) => item !== key);
}
async function savePins() {
  if (pinScope.value === 'personal') {
    if (await savePreferences({ personalPinnedKeys: personalDraft.value })) closePinSettings();
    return;
  }
  if (!canManageGlobalPins.value || saving.value) return;
  const session = generation; saving.value = true; error.value = '';
  try {
    const result = await api<{ message: string; globalPinnedKeys: string[]; globalVersion: number }>('/assets/global-pins', {
      method: 'PUT', body: JSON.stringify({ keys: globalDraft.value, expectedVersion: globalVersion.value }) });
    if (session !== generation) return;
    globalKeys.value = result.globalPinnedKeys; globalVersion.value = result.globalVersion; notice.value = result.message; pinOpen.value = false;
  } catch (cause) { if (session === generation) error.value = cause instanceof Error ? cause.message : '全置顶保存失败'; }
  finally { if (session === generation) saving.value = false; }
}
function orderedKeys(kind: SortKind) { return kind === 'inventory' ? customDraft.value : kind === 'global' ? globalDraft.value : personalDraft.value; }
function reorder(kind: SortKind, from: string, to: string) {
  if (saving.value || kind === 'global' && !canManageGlobalPins.value || kind === 'personal' && globalKeys.value.includes(from)) return;
  const next = moveAssetKey(orderedKeys(kind), from, to);
  if (kind === 'inventory') customDraft.value = next;
  else if (kind === 'global') globalDraft.value = next;
  else personalDraft.value = next;
}
function moveStep(kind: SortKind, key: string, delta: number) {
  const keys = kind === 'personal' ? orderedKeys(kind).filter((item) => !globalKeys.value.includes(item)) : orderedKeys(kind);
  const index = keys.indexOf(key); if (keys[index + delta]) reorder(kind, key, keys[index + delta]!);
}
function startDrag(kind: SortKind, key: string, event: DragEvent) {
  if (saving.value) { event.preventDefault(); return; }
  dragged = { kind, key }; event.dataTransfer?.setData('text/plain', key);
  if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
}
function drop(kind: SortKind, key: string) { if (dragged?.kind === kind) reorder(kind, dragged.key, key); dragged = null; }
function pointerMove(event: PointerEvent) {
  if (event.pointerId !== pointerId || !dragged) return;
  const target = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-sort-key]');
  const key = target?.dataset.sortKey;
  if (key && target?.dataset.sortKind === dragged.kind && key !== dragged.key && key !== lastPointerTarget) {
    reorder(dragged.kind, dragged.key, key); lastPointerTarget = key;
  }
  if (dragged.kind === 'inventory') {
    if (event.clientY > window.innerHeight - 60) window.scrollBy(0, 12);
    else if (event.clientY < 80) window.scrollBy(0, -12);
  }
}
function stopPointer() {
  document.removeEventListener('pointermove', pointerMove); document.removeEventListener('pointerup', stopPointer);
  document.removeEventListener('pointercancel', stopPointer); pointerId = null; dragged = null; lastPointerTarget = '';
}
function pointerStart(kind: SortKind, key: string, event: PointerEvent) {
  if (saving.value || event.button !== 0) return;
  event.preventDefault(); dragged = { kind, key }; pointerId = event.pointerId; lastPointerTarget = '';
  document.addEventListener('pointermove', pointerMove); document.addEventListener('pointerup', stopPointer); document.addEventListener('pointercancel', stopPointer);
}
function viewPinned(key: string) { if (key.startsWith('category:')) emit('category', key.slice(9)); else emit('overview', key); }
onMounted(loadSettings);
onBeforeUnmount(() => { generation++; stopPointer(); });
</script>

<template>
  <div v-if="error && !pinOpen" class="alert error" role="alert">{{ error }}<button type="button" :disabled="saving || loading" @click="loadSettings">重新加载显示设置</button></div>
  <div v-if="notice" class="alert success" role="status">{{ notice }}</div>
  <div class="inventory-pin-heading"><div><strong>置顶库存</strong><p class="muted">全置顶固定在前，个人置顶和顺序仅对本账号生效。</p></div><button class="secondary-button compact" type="button" :disabled="!ready || saving || editingOrder" @click="openPinSettings">置顶设置</button></div>
  <section class="inventory-overview" aria-label="置顶库存概览">
    <button v-for="item in pinnedCards" :key="item.key" class="inventory-mini inventory-overview-button" type="button" :aria-label="`查看${item.name}库存详情`" @click="viewPinned(item.key)"><span>{{ item.name.slice(0, 1) }}</span><div><strong>{{ item.name }}</strong><p>{{ item.availableQuantity }} / {{ item.totalQuantity }} 件可用</p><small>{{ globalKeys.includes(item.key) ? '全置顶' : '个人置顶' }} · {{ item.key.startsWith('group:') ? `${item.categories.length} 个子类别` : `${item.variantCount} 个规格` }}</small></div><b aria-hidden="true">→</b></button>
    <div v-if="!pinnedCards.length" class="inventory-pin-empty"><strong>{{ loading ? '正在读取置顶设置…' : '选择你关注的物资' }}</strong><p>在“置顶设置”或下方物资卡片上选择置顶，查看它们的可用数量。</p></div>
  </section>

  <section class="panel inventory-panel" data-tutorial="asset-inventory">
    <div class="panel-heading"><div><p class="eyebrow">库存</p><h3>库存明细</h3></div><span class="muted">{{ displayedCards.length }}/{{ cards.length }} 类物资</span></div>
    <div class="inventory-display-toolbar"><label class="inventory-search"><IconSearch :size="16" aria-hidden="true" /><input v-model="search" type="search" aria-label="搜索物资类别" placeholder="搜索物资类别或所属体系" :disabled="editingOrder" /></label><label class="inventory-sort-select"><span>排序</span><select v-model="mode" aria-label="库存明细排序" :disabled="!ready || saving || editingOrder" @change="changeMode"><option value="INITIAL">首字母升序</option><option value="CREATED">创建时间（早 → 晚）</option><option value="CUSTOM">自定义排序</option></select></label><button v-if="mode === 'CUSTOM' && !editingOrder" class="secondary-button compact" type="button" :disabled="!ready || saving" @click="startOrderEdit">编辑排序</button></div>
    <div v-if="editingOrder" class="inventory-sort-edit-bar" role="status"><p>拖动卡片或使用上下移动按钮调整本账号的显示顺序。</p><div><button class="secondary-button compact" type="button" :disabled="saving" @click="editingOrder = false">取消排序编辑</button><button class="primary-button compact" type="button" :disabled="saving" @click="saveOrder">{{ saving ? '保存中…' : '保存排序' }}</button></div></div>
    <div class="inventory-grid" :class="{ 'inventory-grid-editing': editingOrder }">
      <article v-for="(card, index) in displayedCards" :key="card.id" class="category-card" :data-category-id="card.id" data-sort-kind="inventory" :data-sort-key="card.id" :draggable="editingOrder && !saving" @dragstart="startDrag('inventory', card.id, $event)" @dragend="dragged = null" @dragover.prevent @drop.prevent="drop('inventory', card.id)">
        <div v-if="editingOrder" class="inventory-card-order-tools"><button class="asset-drag-handle" type="button" :aria-label="`拖动${card.name}`" :disabled="saving" @pointerdown="pointerStart('inventory', card.id, $event)"><IconGripVertical :size="18" /><span>{{ index + 1 }}</span></button><button type="button" :aria-label="`上移${card.name}`" :disabled="saving || index === 0" @click="moveStep('inventory', card.id, -1)"><IconArrowUp :size="15" /></button><button type="button" :aria-label="`下移${card.name}`" :disabled="saving || index === displayedCards.length - 1" @click="moveStep('inventory', card.id, 1)"><IconArrowDown :size="15" /></button></div>
        <div class="category-heading"><span>{{ card.name.slice(0, 1) }}</span><div><strong>{{ card.name }}</strong><small>{{ card.trackingLabel }}</small></div><button v-if="!editingOrder" class="asset-card-pin" type="button" :class="{ active: globalKeys.includes(`category:${card.id}`) || preferences.personalPinnedKeys.includes(`category:${card.id}`) }" :aria-label="globalKeys.includes(`category:${card.id}`) ? `${card.name}已全置顶` : `${preferences.personalPinnedKeys.includes(`category:${card.id}`) ? '取消个人置顶' : '个人置顶'}${card.name}`" :aria-pressed="globalKeys.includes(`category:${card.id}`) || preferences.personalPinnedKeys.includes(`category:${card.id}`)" :disabled="!ready || saving || globalKeys.includes(`category:${card.id}`)" @click="togglePersonalPin(`category:${card.id}`)"><IconPin :size="17" /></button></div>
        <span v-if="card.status" class="borrow-access-pill" :class="{ denied: !['可借用', '部分规格可借'].includes(card.status) }">{{ card.status }}</span>
        <div class="category-stock-total"><strong>{{ card.availableQuantity }}</strong><span>/ {{ card.totalQuantity }} 件可用</span></div><p class="category-fit-summary">{{ card.summary }}</p>
        <div class="category-card-footer"><span v-if="card.noteCount" class="category-note-count">{{ card.noteCount }} 条待处理备注</span><span v-else class="muted">{{ card.variantCount ? '点击查看全部规格' : '尚未建立规格' }}</span><button class="secondary-button compact" data-tutorial="asset-open-specs" type="button" :disabled="editingOrder" @click="emit('category', card.id)">查看规格 →</button></div>
      </article>
    </div>
    <p v-if="!displayedCards.length" class="inventory-display-empty">{{ cards.length ? '没有匹配的物资类别，请调整搜索条件。' : '尚未建立物资类别。' }}</p>
  </section>

  <div v-if="pinOpen" class="modal-backdrop" @click.self="closePinSettings" @keydown.esc.prevent="closePinSettings">
    <section class="modal-card wide asset-pin-modal" role="dialog" aria-modal="true" aria-label="物资置顶设置">
      <div class="modal-heading"><div><p class="eyebrow">库存显示</p><h3>物资置顶设置</h3><p class="modal-subtitle">选择置顶物资，并拖动或使用上下按钮排序。</p></div><button type="button" :disabled="saving" aria-label="关闭置顶设置" @click="closePinSettings">×</button></div>
      <div class="asset-pin-scope-tabs"><button type="button" :class="{ active: pinScope === 'personal' }" :disabled="saving" @click="setPinScope('personal')">个人置顶</button><button v-if="canManageGlobalPins" type="button" :class="{ active: pinScope === 'global' }" :disabled="saving" @click="setPinScope('global')">全置顶</button></div>
      <div v-if="error" class="alert error" role="alert">{{ error }}<button type="button" :disabled="saving || loading" @click="loadSettings">重新加载显示设置</button></div>
      <p class="form-note">{{ pinScope === 'global' ? '对所有可查看物资管理的账号生效，显示在个人置顶之前。全置顶内容及顺序仅由主席团和现任后勤组长修改。' : '只保存到你的账号。全置顶会固定显示在前，不能在此取消或调整顺序。' }}</p>
      <div class="asset-pin-layout"><div><label class="field-label"><span>搜索可置顶物资</span><input v-model="pinSearch" type="search" :disabled="saving" placeholder="类别或汇总名称" /></label><div class="asset-pin-options"><label v-for="item in filteredPinOptions" :key="item.key" class="check-label"><input type="checkbox" :checked="pinScope === 'personal' && globalKeys.includes(item.key) || (pinScope === 'global' ? globalDraft : personalDraft).includes(item.key)" :disabled="saving || pinScope === 'personal' && globalKeys.includes(item.key)" @change="toggleDraft(item.key, ($event.target as HTMLInputElement).checked)" /><span>{{ item.label }}<small v-if="pinScope === 'personal' && globalKeys.includes(item.key)">全置顶 · 已固定</small></span></label><p v-if="!filteredPinOptions.length" class="muted">没有匹配的物资</p></div></div>
        <div class="asset-pin-order"><h4>{{ pinScope === 'global' ? '全置顶顺序' : '个人置顶顺序' }}</h4><p v-if="pinScope === 'personal' && globalKeys.length" class="muted">{{ globalKeys.length }} 项全置顶固定在此列表之前。</p><article v-for="(key, index) in editablePinKeys" :key="key" :data-sort-kind="pinScope" :data-sort-key="key" :draggable="!saving" @dragstart="startDrag(pinScope, key, $event)" @dragend="dragged = null" @dragover.prevent @drop.prevent="drop(pinScope, key)"><button class="asset-drag-handle" type="button" :disabled="saving" :aria-label="`拖动置顶${optionsByKey.get(key)?.name}`" @pointerdown="pointerStart(pinScope, key, $event)"><IconGripVertical :size="17" /></button><strong>{{ optionsByKey.get(key)?.label }}</strong><button type="button" :disabled="saving || index === 0" :aria-label="`上移置顶${optionsByKey.get(key)?.name}`" @click="moveStep(pinScope, key, -1)"><IconArrowUp :size="15" /></button><button type="button" :disabled="saving || index === editablePinKeys.length - 1" :aria-label="`下移置顶${optionsByKey.get(key)?.name}`" @click="moveStep(pinScope, key, 1)"><IconArrowDown :size="15" /></button></article><p v-if="!editablePinKeys.length" class="muted">勾选左侧物资后在这里调整顺序。</p></div></div>
      <div class="modal-actions"><button class="secondary-button" type="button" :disabled="saving" @click="closePinSettings">取消</button><button class="primary-button" type="button" :disabled="saving || !ready" @click="savePins">{{ saving ? '保存中…' : pinScope === 'global' ? '保存全置顶及顺序' : '保存个人置顶及顺序' }}</button></div>
    </section>
  </div>
</template>
