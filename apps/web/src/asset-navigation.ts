import type { LocationQuery } from 'vue-router';

export const assetPages = [
  { page: 'summary', path: '/assets', label: '物资汇总', title: '物资汇总与管理', description: '查看置顶库存和物资规格，维护库存台账、借用权限与共享备注。' },
  { page: 'borrow', path: '/asset-borrow', label: '物资借用', title: '物资借用与出库', description: '提交借用申请，办理审批与实际出库，查询借用申请历史。' },
  { page: 'return', path: '/asset-return', label: '物资归还', title: '物资归还与跟进', description: '查看待归还物资，提交或审批归还申请，核对入库并跟进归还期限。' },
] as const;

export type AssetPage = (typeof assetPages)[number]['page'];

export function legacyAssetRedirect(path: string, query: LocationQuery, hash: string) {
  if (path !== '/assets' && path !== '/assets/') return null;
  let destination = '';
  if (query.apply === 'uniform' || query.action === 'requests' || query.action === 'issue') {
    destination = '/asset-borrow';
  } else if (query.action === 'returns' || ['ALL', 'OVERDUE'].includes(String(query.loanStatus ?? '').toUpperCase())) {
    destination = '/asset-return';
  }
  return destination ? { path: destination, query, hash, replace: true } : null;
}
