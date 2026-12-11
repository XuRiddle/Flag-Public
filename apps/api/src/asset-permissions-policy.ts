import { isGlobalCapability } from './organization-access';
import { canReadTeam } from './observer-policy';
import type { AuthUser } from './types';

export interface AssetPermissions {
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
  directIssueScope: 'ALL' | 'NON_UNIFORM' | 'NONE';
}

export function assetPermissions(user: AuthUser): AssetPermissions {
  const configured = user.globalCapabilities !== undefined;
  const admin = user.role === 'admin';
  const has = (capability: AuthUser['capabilities'][number]) =>
    user.role !== 'observer' && (admin && !configured || user.capabilities.includes(capability));
  const canMaintainInventory = admin || has('asset.uniform.dispatch');
  const canManageStock = configured ? isGlobalCapability(user,'asset.stock.manage') : canMaintainInventory && has('asset.stock.manage');
  const canManageCatalog = configured ? isGlobalCapability(user,'asset.catalog.manage') : canMaintainInventory && has('asset.catalog.manage');
  const canIssueNonUniform = configured ? isGlobalCapability(user,'asset.non_uniform.issue') : has('asset.non_uniform.issue');
  const canDispatchUniform = has('asset.uniform.dispatch');

  return {
    canReviewUniform: has('asset.uniform.review'),
    canDispatchUniform,
    canManageReturns: configured ? has('asset.loan.return.manage') || isGlobalCapability(user,'asset.non_uniform.return_issued')
      : has('asset.loan.return.manage') && (canDispatchUniform || (!has('asset.uniform.review') && canIssueNonUniform)),
    canProposeCategory: has('asset.category.propose') && !canMaintainInventory,
    canReviewCategory: has('asset.category.review'),
    canManageCatalog,
    canManageStock,
    canManageNotes: has('asset.note.manage'),
    canDirectIssue: canManageStock || canIssueNonUniform,
    canConsumeNonUniform: canManageStock || has('asset.non_uniform.consume'),
    canViewMovements: canManageStock
      || (configured ? isGlobalCapability(user,'asset.loan.read.managed') : has('asset.loan.read.managed'))
      || canReadTeam(user),
    directIssueScope: (configured ? isGlobalCapability(user,'asset.uniform.dispatch') : admin || canDispatchUniform)
      ? 'ALL'
      : canManageStock || canIssueNonUniform
        ? 'NON_UNIFORM'
        : 'NONE',
  };
}

export function canActOnUniformRequest(
  user: AuthUser,
  assigned: boolean,
  routingType: 'LOGISTICS_GROUP' | 'LEGACY_RELATION',
  action: 'review' | 'dispatch',
) {
  if (user.role === 'observer') return false;
  if (user.role === 'admin') return true;
  if (!assigned) return false;
  // 旧版审批关系只为历史数据兼容保留，不再授予已停用的 leader 角色任何权限。
  if (routingType === 'LEGACY_RELATION') return false;
  return action === 'review'
    ? user.capabilities.includes('asset.uniform.review')
    : user.capabilities.includes('asset.uniform.dispatch');
}

export function canSelfProcessUniformRequest(user: AuthUser, containsNonUniform = false) {
  return user.role !== 'observer' && (user.role === 'admin'
    || user.capabilities.includes('asset.uniform.self_dispatch')
      && (!containsNonUniform || user.capabilities.includes('asset.uniform.dispatch')));
}

export function canManageLoanRecord(
  user: AuthUser,
  issuedByUser: boolean,
  containsUniform: boolean,
) {
  if (user.role === 'observer') return false;
  if (user.globalCapabilities !== undefined) return isGlobalCapability(user,'asset.loan.return.manage')
    || issuedByUser && !containsUniform && isGlobalCapability(user,'asset.non_uniform.return_issued');
  if (user.role === 'admin') return true;
  if (user.capabilities.includes('asset.uniform.review')) {
    return user.capabilities.includes('asset.uniform.dispatch')
      && user.capabilities.includes('asset.loan.return.manage');
  }
  return issuedByUser
    && !containsUniform
    && user.capabilities.includes('asset.non_uniform.issue')
    && user.capabilities.includes('asset.loan.return.manage');
}
