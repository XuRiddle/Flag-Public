import type { MemberType } from './types';

export const LEAVE_ROUTING_TYPES = [
  'SQUAD_CAPTAINS',
  'SABER_BEARERS',
  'SABER_PEERS_OR_COMMAND',
  'LEGACY_RELATION',
  'COMPETITION_PRESIDIUM',
  'UNASSIGNED_RESERVE_SABERS',
] as const;

export type LeaveRoutingType = (typeof LEAVE_ROUTING_TYPES)[number];

export type LeaveApproverType =
  | 'SQUAD_CAPTAIN'
  | 'SABER_BEARER'
  | 'CAPTAIN'
  | 'COACH'
  | 'PRESIDIUM'
  | 'POSITION'
  | 'LEGACY_RELATION';

export function organizationLeaveRoutingType(
  memberType: MemberType,
  isSaberBearer: boolean,
  hasSquad = true,
): LeaveRoutingType | null {
  if (memberType === 'reserve_first' || memberType === 'reserve_second') {
    return hasSquad ? 'SQUAD_CAPTAINS' : 'UNASSIGNED_RESERVE_SABERS';
  }
  if (memberType === 'formal') {
    return isSaberBearer ? 'SABER_PEERS_OR_COMMAND' : 'SABER_BEARERS';
  }
  return null;
}

export function canReviewRoutedLeave(
  isAdmin: boolean,
  isEligibleApprover: boolean,
  isApplicant: boolean,
  routingType?: LeaveRoutingType,
) {
  return !isApplicant && ((isAdmin && routingType !== 'UNASSIGNED_RESERVE_SABERS') || isEligibleApprover);
}

export function leaveRoutingLabel(routingType: LeaveRoutingType) {
  const labels: Record<LeaveRoutingType, string> = {
    SQUAD_CAPTAINS: '所在分队的分队长',
    SABER_BEARERS: '当学期刀手',
    SABER_PEERS_OR_COMMAND: '其他刀手、大队长或教练员',
    LEGACY_RELATION: '旧版指定审批关系（历史兼容）',
    COMPETITION_PRESIDIUM: '主席团级别账号',
    UNASSIGNED_RESERVE_SABERS: '当学期刀手（未加入分队）',
  };
  return labels[routingType];
}
