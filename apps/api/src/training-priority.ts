import { BadRequestException, ConflictException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { DatabaseService } from './database.service';
import { eligibleTrainingGroupMembers, saveTrainingParticipants } from './competition-groups';
import { frozenTrainingRosterSql, trainingAudienceSql } from './training-audience';
import { outsideDepartureAtSql, outsideDeparturePeriodSql } from './member-departure';
import type { ScoringConfigService } from './scoring-config.service';
import type { MemberType } from './types';
import { trainingMemberMatchesCategory, type TrainingLeaveRule, type TrainingMemberCategory, type TrainingPeriod } from './training-policy';
import { snapshotLeavePoints, trainingLeaveRule } from './volunteer-policy';
import { assertNoManualIncident } from './deduction-duplicates';
import { taskLeaveRule, type TaskRule } from './task-policy';

type Runner = Pick<DatabaseService, 'query'>;
export const sessionPriority = (type: string, groupId?: string | null) => type === 'TASK' ? 3 : groupId ? 2 : 1;
export const priorityLabel = (priority: number) => priority === 3 ? '任务' : priority === 2 ? '备赛小组训练' : '普通训练';
export interface PublicationScope {
  semesterId: string; sessionDate: string; scheduledAt: string; endsAt?: string | null; sessionType: string;
  targetSquadronId?: string | null; targetGroupId?: string | null; participantIds?: string[];
  targetMemberCategory?: TrainingMemberCategory | null;
  defaultMemberIds?: string[];
}
interface Overlap {
  id: string; name: string; session_type: string; target_group_id: string | null; status: string;
  finalized_at: string | null; revision: number; roster_frozen: boolean; memberIds: string[];
}
interface MovingLeave {
  id: string; user_id: string; source_id: string; training_session_id: string | null;
  status: string; leave_type: string; member_type: MemberType; updated_at: string;
  training_period: TrainingPeriod; leave_rule_snapshot: TrainingLeaveRule | null;
  reviewed_by: string | null; reviewed_at: string | null; legacyOwners: number;
}
interface RecordRow { id: string; session_id: string; user_id: string; status: string; notes: string | null; score_event_id: string | null; updated_at: string }

export async function publicationAudience(runner: Runner, scope: PublicationScope) {
  const eligible = (await eligibleTrainingGroupMembers(runner, scope.semesterId, undefined, scope.sessionDate, Boolean(scope.targetGroupId)))
    .filter(member => trainingMemberMatchesCategory(member.memberType, scope.targetMemberCategory));
  const allowedIds = (await runner.query<{ id: string }>(`SELECT id FROM users u
    WHERE u.id=ANY($1::uuid[]) AND ${outsideDepartureAtSql('$2::timestamptz', 'u.id', true)}`,
    [eligible.map((member) => member.id), scope.scheduledAt])).rows;
  const eligibleIds = new Set(allowedIds.map((item) => item.id));
  const candidates = eligible.filter((member) => eligibleIds.has(member.id));
  const allowed = new Set(candidates.map(member => member.id));
  let defaults = scope.defaultMemberIds;
  if (!defaults) {
    const rows = await runner.query<{ id: string }>(`SELECT u.id FROM users u WHERE u.id=ANY($1::uuid[])
      AND ($2::uuid IS NULL OR EXISTS (SELECT 1 FROM squadron_memberships sqm
        WHERE sqm.user_id=u.id AND sqm.squadron_id=$2 AND sqm.joined_at<=$3::timestamptz
          AND (sqm.ended_at IS NULL OR sqm.ended_at>$3::timestamptz)))`,
    [candidates.map(member => member.id), scope.targetSquadronId ?? null, scope.scheduledAt]);
    defaults = rows.rows.map(row => row.id);
  }
  const requested = scope.participantIds ?? defaults.filter(id => allowed.has(id));
  if (new Set(requested).size !== requested.length || requested.some(id => !allowed.has(id))) {
    throw new BadRequestException(scope.targetMemberCategory ? '参训名单包含重复或不符合参训身份的队员，请重新预览'
      : '参训名单存在重复、停用、离队或不属于当前学期的队员，请重新预览');
  }
  return { candidates, requestedIds: [...requested].sort() };
}

export async function inspectSessionPriority(runner: Runner, scope: PublicationScope, excludeSessionId?: string) {
  const { candidates, requestedIds } = await publicationAudience(runner, scope);
  const priority = sessionPriority(scope.sessionType, scope.targetGroupId);
  const overlaps = (await runner.query<Overlap>(`SELECT other.id,other.name,other.session_type,other.target_group_id,
    other.status,other.finalized_at,other.revision,other.roster_frozen,
    ARRAY(SELECT tp.user_id FROM training_session_participants tp
      WHERE tp.session_id=other.id AND ${frozenTrainingRosterSql('other')} AND ${outsideDeparturePeriodSql('other', 'tp.user_id', true)}
      UNION
      SELECT u.id FROM users u LEFT JOIN semester_memberships sm ON sm.user_id=u.id AND sm.semester_id=other.semester_id
      WHERE NOT ${frozenTrainingRosterSql('other')} AND ${outsideDeparturePeriodSql('other', 'u.id', true)} AND (
          (u.is_active AND sm.is_active AND sm.member_type IN ('reserve_first','reserve_second','formal')
            AND (u.joined_on IS NULL OR u.joined_on<=other.session_date)
            AND (u.left_on IS NULL OR u.left_on>=other.session_date) AND ${trainingAudienceSql('other', 'u.id')})
          OR EXISTS(SELECT 1 FROM attendance_records ar WHERE ar.session_id=other.id AND ar.user_id=u.id)) ORDER BY 1) AS "memberIds"
    FROM training_sessions other WHERE other.semester_id=$1 AND other.session_date=$2::date
      AND other.scheduled_at=$3::timestamptz AND other.status<>'CANCELLED'
      AND other.id IS DISTINCT FROM $4::uuid ORDER BY other.id`,
  [scope.semesterId, scope.sessionDate, scope.scheduledAt, excludeSessionId ?? null])).rows;
  const sourceIds: string[] = [];
  const overlapsByMember = new Map<string, { session: Overlap; priority: number }[]>();
  for (const session of overlaps) {
    const entry = { session, priority: sessionPriority(session.session_type, session.target_group_id) };
    if (entry.priority < priority) sourceIds.push(session.id);
    for (const id of session.memberIds) {
      const existing = overlapsByMember.get(id);
      if (existing) existing.push(entry);
      else overlapsByMember.set(id, [entry]);
    }
  }
  const leaves = sourceIds.length ? (await runner.query<MovingLeave>(`SELECT lr.id,lr.user_id,source.id AS source_id,
    lr.training_session_id,lr.status,lr.leave_type,lr.updated_at,lr.training_period,lr.leave_rule_snapshot,lr.reviewed_by,lr.reviewed_at,
    COALESCE(sm.member_type,u.member_type) AS member_type,
    (SELECT COUNT(*)::int FROM training_sessions owner WHERE owner.semester_id=lr.semester_id AND owner.session_date=lr.training_date
      AND owner.session_type='TRAINING' AND owner.status<>'CANCELLED' AND ${trainingAudienceSql('owner', 'lr.user_id')}) AS "legacyOwners"
    FROM training_sessions source JOIN leave_requests lr ON lr.training_session_id=source.id OR
      (lr.training_session_id IS NULL AND lr.semester_id=source.semester_id AND lr.training_date=source.session_date
        AND source.session_type='TRAINING' AND ${trainingAudienceSql('source', 'lr.user_id')})
    JOIN users u ON u.id=lr.user_id LEFT JOIN semester_memberships sm ON sm.user_id=u.id AND sm.semester_id=lr.semester_id
    WHERE source.id=ANY($1::uuid[]) AND lr.status IN ('PENDING','APPROVED','REJECTED') ORDER BY source.id,lr.id`, [sourceIds])).rows : [];
  const records = sourceIds.length ? (await runner.query<RecordRow>(`SELECT id,session_id,user_id,status,notes,score_event_id,updated_at
    FROM attendance_records WHERE session_id=ANY($1::uuid[]) ORDER BY id`, [sourceIds])).rows : [];
  const cancellations = leaves.length ? (await runner.query(`SELECT id,status,updated_at FROM leave_cancellation_requests
    WHERE leave_request_id=ANY($1::uuid[]) ORDER BY id`, [leaves.map(leave => leave.id)])).rows : [];
  const leavesByMember = new Map<string, MovingLeave[]>();
  for (const leave of leaves) {
    const existing = leavesByMember.get(leave.user_id);
    if (existing) existing.push(leave);
    else leavesByMember.set(leave.user_id, [leave]);
  }
  const membersWithManualAttendance = new Set<string>();
  for (const row of records) {
    const memberLeaves = leavesByMember.get(row.user_id);
    if (row.status !== 'LEAVE_APPROVED' || row.notes !== '请假审批自动同步' || row.score_event_id
      || !memberLeaves?.some(leave => leave.source_id === row.session_id && leave.status === 'APPROVED')) {
      membersWithManualAttendance.add(row.user_id);
    }
  }
  const requested = new Set(requestedIds);
  const members = candidates.map(member => {
    const higher: Overlap[] = [], equal: Overlap[] = [], lower: Overlap[] = [];
    let protectedRecord = false;
    for (const entry of overlapsByMember.get(member.id) ?? []) {
      if (entry.priority > priority) higher.push(entry.session);
      else if (entry.priority === priority) equal.push(entry.session);
      else lower.push(entry.session);
      if (entry.session.finalized_at || entry.session.status === 'CLOSED') protectedRecord = true;
    }
    const memberLeaves = leavesByMember.get(member.id) ?? [];
    const manual = membersWithManualAttendance.has(member.id);
    const ambiguous = memberLeaves.length > 1 || memberLeaves.some(leave => !leave.training_session_id && leave.legacyOwners !== 1);
    const selectable = !higher.length && !protectedRecord && !manual && !ambiguous;
    const selected = requested.has(member.id) && selectable;
    const reason = protectedRecord ? '相同时间已有关闭或封账场次，须先核对历史记录'
      : higher.length ? `已安排更高优先级：${higher.map(row => row.name).join('、')}`
        : manual ? '原场次已有人工考勤或已入账记录，不能自动转移'
          : ambiguous ? '存在多条有效请假或旧请假归属不明确，须先核对'
            : equal.length ? `同优先级冲突：${equal.map(row => row.name).join('、')}；可取消勾选此成员`
              : lower.length ? `将从 ${lower.map(row => row.name).join('、')} 转入${memberLeaves.length ? `，同步转移${memberLeaves[0].status === 'APPROVED' ? '已批准' : memberLeaves[0].status === 'REJECTED' ? '已驳回' : '待审批'}请假` : ''}`
                : '可以参加本场';
    return { ...member, selected, selectable, reason, conflict: equal.length > 0,
      transferFrom: lower.map(row => ({ id: row.id, name: row.name })), leaveCount: memberLeaves.length };
  });
  const participantIds = members.filter(member => member.selected).map(member => member.id).sort();
  const selectedIds = new Set(participantIds);
  const conflicts = members.filter(member => member.selected && member.conflict).map(member => `${member.displayName}：${member.reason}`);
  const transferring = members.filter(member => member.selected && member.transferFrom.length > 0);
  const movingLeaves = leaves.filter(leave => selectedIds.has(leave.user_id));
  const revision = createHash('sha256').update(JSON.stringify({ scope: { ...scope, participantIds: undefined, defaultMemberIds: undefined },
    candidates, participantIds, overlaps, leaves, records, cancellations })).digest('hex');
  return { overlaps, leaves: movingLeaves, records, participantIds, revision,
    preview: { revision, priority, priorityLabel: priorityLabel(priority), members, participantIds,
      selectedCount: participantIds.length, excludedCount: requestedIds.length - selectedIds.size,
      transferCount: transferring.length, transferLeaveCount: movingLeaves.length,
      conflict: conflicts.length > 0 || !participantIds.length,
      messages: conflicts.length ? conflicts : participantIds.length ? [] : ['没有可参训成员，请调整人员或集合时间'] } };
}
export type SessionPriorityPlan = Awaited<ReturnType<typeof inspectSessionPriority>>;

export function assertPriorityRevision(expected: string | undefined, plan: SessionPriorityPlan) {
  if (expected !== undefined && expected !== plan.revision) throw new ConflictException('参训名单、冲突场次或请假已变化，请重新预览后发布');
  if (plan.preview.conflict) throw new ConflictException(plan.preview.messages.join('；'));
}

export async function applySessionPriority(client: PoolClient, policies: ScoringConfigService, actorId: string,
  destinationId: string, plan: SessionPriorityPlan) {
  await applyPriorityTransfers(client, policies, actorId, destinationId, plan);
  await saveTrainingParticipants(client,destinationId,plan.participantIds);
  await client.query('UPDATE training_sessions SET roster_frozen=TRUE WHERE id=$1', [destinationId]);
}

// A roster edit applies the priority rule only to new arrivals, never to retained members.
export async function applyPriorityTransfers(client: PoolClient, policies: ScoringConfigService, actorId: string,
  destinationId: string, plan: SessionPriorityPlan) {
  const destination = (await client.query<{ semester_id: string; session_date: string; session_type: 'TRAINING' | 'TASK'; training_period: TrainingPeriod;
    leave_rule_snapshot: TrainingLeaveRule | null; task_rule_snapshot: TaskRule | null }>(
    `SELECT *,TO_CHAR(session_date,'YYYY-MM-DD') AS session_date FROM training_sessions WHERE id=$1`, [destinationId])).rows[0];
  const selectedIds = new Set(plan.participantIds);
  for (const source of plan.overlaps) {
    const removed = source.memberIds.filter(id => selectedIds.has(id));
    if (!removed.length) continue;
    // The inspection already rejected equal/higher priority and protected history.
    if (!source.roster_frozen) await saveTrainingParticipants(client, source.id, source.memberIds);
    await client.query('DELETE FROM training_session_participants WHERE session_id=$1 AND user_id=ANY($2::uuid[])', [source.id, removed]);
    await client.query(`UPDATE training_sessions SET roster_frozen=TRUE,revision=revision+1,updated_at=NOW() WHERE id=$1`, [source.id]);
    await client.query(`DELETE FROM attendance_records WHERE session_id=$1 AND user_id=ANY($2::uuid[])`, [source.id, removed]);
    await client.query(`INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,details)
      VALUES($1,'attendance.priority.transfer','training_session',$2,$3::jsonb)`,
    [actorId,source.id,JSON.stringify({ destinationId,removedMemberIds:removed })]);
  }
  const policy = plan.leaves.length ? await policies.get(destination.semester_id, client) : null;
  for (const leave of plan.leaves) {
    const rule: TrainingLeaveRule = destination.session_type === 'TASK'
      ? taskLeaveRule(destination.task_rule_snapshot!)
      : destination.leave_rule_snapshot ?? trainingLeaveRule(policy!.config, policy!.version, destination.training_period);
    // Preserve the request identity, decision, reviewer and cancellation requests.
    // Tasks retain the original training-period classification and apply the frozen exception score.
    await client.query(`UPDATE leave_requests SET training_session_id=$2,training_date=$3::date,
      training_period=$4,leave_rule_snapshot=$5::jsonb,updated_at=NOW() WHERE id=$1`,
    [leave.id,destinationId,destination.session_date,destination.session_type === 'TASK' ? leave.training_period : destination.training_period,JSON.stringify(rule)]);
    await client.query(`INSERT INTO score_events(user_id,semester_id,source_type,source_id,event_type,points,description,
      policy_version,occurred_on,created_by,reversed_event_id,metadata)
      SELECT user_id,semester_id,'session_priority_transfer',source_id,'LEAVE_REVERSAL',-points,'优先级转移，冲销原场次请假计分',
        policy_version,occurred_on,$2,id,jsonb_build_object('destinationId',$3::uuid)
      FROM score_events e WHERE source_type='leave_request' AND source_id=$1 AND points<>0 AND reversed_event_id IS NULL
        AND NOT EXISTS(SELECT 1 FROM score_events reversal WHERE reversal.reversed_event_id=e.id)`, [leave.id,actorId,destinationId]);
    if (leave.status === 'APPROVED') {
      const points = snapshotLeavePoints(rule,leave.member_type,leave.leave_type);
      if (points) await assertNoManualIncident(client,destination.semester_id,leave.user_id,destination.session_date,destination.session_type);
      await client.query(`INSERT INTO attendance_records(session_id,user_id,status,notes,recorded_by,score_points,policy_version,notified_at)
        VALUES($1,$2,'LEAVE_APPROVED','请假审批自动同步',$3,$4,$5,NOW())`, [destinationId,leave.user_id,actorId,points,rule.version]);
    }
    await client.query(`INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,details)
      VALUES($1,'leave.priority_transfer','leave_request',$2,$3::jsonb)`, [actorId,leave.id,JSON.stringify({
      sourceId:leave.source_id,destinationId,status:leave.status,previousRule:leave.leave_rule_snapshot,
      destinationRule:rule,reviewedBy:leave.reviewed_by,reviewedAt:leave.reviewed_at })]);
  }
}
