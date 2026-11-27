import type { MemberType, UserRole } from './types';
export interface DeductionMember {
  id: string; role: UserRole; memberType: MemberType; dutyGroup: string | null;
  positions: string[]; squadIds: string[]; managedSquadIds: string[];
}

// 仅由实时组织数据授予权限；“可查看分队”不等于可扣分。
export function canDeductMember(actor: DeductionMember, target: DeductionMember) {
  if (actor.id === target.id || target.role === 'admin' || target.dutyGroup === 'PRESIDIUM') return false;
  if (actor.role === 'admin') return true;
  if (actor.memberType !== 'formal') return false;
  if (actor.dutyGroup === 'TRAINING' && target.dutyGroup === 'TRAINING') {
    if (actor.positions.includes('SABER_BEARER')) return !target.positions.includes('SABER_BEARER');
    if (actor.positions.includes('SQUAD_CAPTAIN') && target.memberType.startsWith('reserve_')) {
      return target.squadIds.some((id) => actor.managedSquadIds.includes(id));
    }
  }
  return actor.dutyGroup === 'LOGISTICS' && actor.positions.includes('LOGISTICS_LEAD')
    && target.dutyGroup === 'LOGISTICS' && !target.positions.includes('LOGISTICS_LEAD');
}
