import type { MemberType } from './types';

export function isReserveSquadCandidate(memberType: MemberType, isActive: boolean) {
  return isActive && (memberType === 'reserve_first' || memberType === 'reserve_second');
}

export function canReviewJoinRequest(
  requestType: 'INVITATION' | 'APPLICATION',
  isTargetMember: boolean,
  managesSquad: boolean,
) {
  return requestType === 'INVITATION' ? isTargetMember : managesSquad;
}
