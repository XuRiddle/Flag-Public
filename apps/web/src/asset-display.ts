export type AssetSortMode = 'INITIAL' | 'CREATED' | 'CUSTOM';
export interface AssetDisplayPreferences { sortMode: AssetSortMode; customCategoryIds: string[]; personalPinnedKeys: string[]; version: number }
export interface InventoryCard { id: string; name: string; createdAt: string; trackingLabel: string; searchText: string;
  status: string; availableQuantity: number; totalQuantity: number; summary: string; noteCount: number; variantCount: number }
export interface OverviewCard { key: string; name: string; availableQuantity: number; totalQuantity: number; variantCount: number; categories: unknown[] }
const initials = new Intl.Collator('zh-CN-u-co-pinyin', { numeric: true, sensitivity: 'base' });
export function sortInventoryCards<T extends Pick<InventoryCard, 'id' | 'name' | 'createdAt'>>(cards: T[], mode: AssetSortMode, customIds: string[]) {
  const ranks = new Map(customIds.map((id, index) => [id, index]));
  return [...cards].sort((a, b) => {
    const rank = mode === 'CUSTOM' ? (ranks.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (ranks.get(b.id) ?? Number.MAX_SAFE_INTEGER)
      : mode === 'CREATED' ? (Date.parse(a.createdAt) || 0) - (Date.parse(b.createdAt) || 0) : 0;
    return rank || initials.compare(a.name, b.name) || a.id.localeCompare(b.id);
  });
}
export function moveAssetKey(keys: string[], from: string, to: string) {
  const source = keys.indexOf(from), target = keys.indexOf(to);
  if (source < 0 || target < 0 || source === target) return [...keys];
  const next = [...keys]; next.splice(source, 1); next.splice(target, 0, from); return next;
}
export function effectivePinnedKeys(globalKeys: string[], personalKeys: string[], availableKeys: Set<string>) {
  return [...new Set([...globalKeys, ...personalKeys])].filter((key) => availableKeys.has(key));
}
