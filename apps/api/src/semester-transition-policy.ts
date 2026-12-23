import type { MemberType, UserRole } from './types';
import {
  organizationProfileError,
  type DutyGroup,
} from './organization-policy';

export function nextSemesterSuggestion(sourceName: string, endsOn: string, baseHours: number) {
  const date = new Date(endsOn + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() + 1);
  const firstDay = date.toISOString().slice(0, 10);
  const year = date.getUTCFullYear();
  const spring = sourceName.includes('秋季') || (!sourceName.includes('春季') && date.getUTCMonth() < 6);
  if (spring) {
    // An autumn term may finish in December or in the following January.
    const y = firstDay <= `${year}-07-15` ? year : year + 1;
    return {
      name: sourceName.includes('秋季学期') ? sourceName.replace('秋季学期', '春季学期') : `${y - 1}—${y}学年春季学期`,
      startsOn: firstDay > `${y}-02-20` ? firstDay : `${y}-02-20`,
      endsOn: `${y}-07-15`, baseHours,
    };
  }
  return {
    name: `${year}—${year + 1}学年秋季学期`,
    startsOn: firstDay > `${year}-08-20` ? firstDay : `${year}-08-20`,
    endsOn: `${year + 1}-01-20`, baseHours,
  };
}

export const TRANSITION_KINDS = ['CONTINUE', 'PROMOTE', 'DEMOTE', 'RETAIN', 'RETIRE'] as const;
export type TransitionKind = (typeof TRANSITION_KINDS)[number];

export interface TransitionTargetProfile {
  memberType: MemberType;
  role: UserRole;
  dutyGroup: DutyGroup | null;
  positionCodes: readonly string[];
  isActive: boolean;
  primaryDepartmentId?: string | null;
}

const memberRank: Record<MemberType, number> = {
  retired: 0,
  reserve_first: 1,
  reserve_second: 2,
  formal: 3,
  retained: 4,
};

export function transitionKind(
  sourceMemberType: MemberType,
  targetMemberType: MemberType,
  targetIsActive: boolean,
): TransitionKind {
  if (!targetIsActive || targetMemberType === 'retired') return 'RETIRE';
  if (targetMemberType === 'retained' && sourceMemberType !== 'retained') return 'RETAIN';
  if (sourceMemberType === targetMemberType || (sourceMemberType.startsWith('reserve') && targetMemberType.startsWith('reserve'))) return 'CONTINUE';
  return memberRank[targetMemberType] > memberRank[sourceMemberType] ? 'PROMOTE' : 'DEMOTE';
}

export function transitionProfileError(profile: TransitionTargetProfile): string | null {
  if (profile.memberType === 'retired' && profile.isActive) return '已退队人员不能保持账号启用';
  if (profile.memberType !== 'retired' && !profile.isActive) return '停用账号时必须把下一学期身份设为已退队';
  if (!profile.isActive && profile.positionCodes.length) return '已退队人员不能分配下一学期岗位';
  if (profile.memberType === 'retired' && profile.role !== 'member') return '已退队账号必须降为普通队员角色';
  if (new Set(profile.positionCodes).size !== profile.positionCodes.length) return '同一岗位不能重复分配';
  return organizationProfileError(
    profile.role,
    profile.memberType,
    profile.dutyGroup,
    profile.positionCodes,
    profile.primaryDepartmentId,
  );
}

export function transitionSummary(
  rows: ReadonlyArray<{
    sourceMemberType: MemberType;
    target: TransitionTargetProfile;
    sourceRole: UserRole;
    sourcePositionCodes: readonly string[];
  }>,
) {
  const counts: Record<TransitionKind, number> = {
    CONTINUE: 0,
    PROMOTE: 0,
    DEMOTE: 0,
    RETAIN: 0,
    RETIRE: 0,
  };
  let roleChanges = 0;
  let positionAssignments = 0;
  let positionRemovals = 0;
  for (const row of rows) {
    counts[transitionKind(row.sourceMemberType, row.target.memberType, row.target.isActive)] += 1;
    if (row.sourceRole !== row.target.role) roleChanges += 1;
    const source = new Set(row.sourcePositionCodes);
    const target = new Set(row.target.positionCodes);
    positionAssignments += [...target].filter((code) => !source.has(code)).length;
    positionRemovals += [...source].filter((code) => !target.has(code)).length;
  }
  return { ...counts, roleChanges, positionAssignments, positionRemovals, total: rows.length };
}
