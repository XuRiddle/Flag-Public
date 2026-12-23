import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { assertNoManualIncident } from './deduction-duplicates';
import type { ScoringConfigService } from './scoring-config.service';
import { trainingAudienceSql } from './training-audience';
import { publicationAudience } from './training-priority';
import { competitionGroupAudience, eligibleTrainingGroupMembers, saveTrainingParticipants, trainingGroupConflicts, validateGroupTrainingScope } from './competition-groups';
import { trainingLeaveRule, snapshotLeavePoints } from './volunteer-policy';
import { trainingMemberMatchesCategory, type TrainingLeaveRule, type TrainingMemberCategory, type TrainingPeriod } from './training-policy';
import type { MemberType } from './types';

interface TrainingRow {
  id: string; semester_id: string; session_date: string; training_period: TrainingPeriod;
  name: string; status: string; session_type: string; semester_status: string; finalized_at: string | null;
  target_squadron_id: string | null; scheduled_at: string | null; revision: number;
  target_member_category: TrainingMemberCategory | null;
  target_group_id: string | null; target_group_name: string | null;
  leave_rule_snapshot: TrainingLeaveRule | null;
}
interface AffectedLeave {
  id: string; user_id: string; display_name: string; status: 'PENDING' | 'APPROVED';
  leave_type: string; member_type: MemberType; training_session_id: string | null;
  updated_at: string;
}
interface ExcludedRecord {
  id: string; user_id: string; status: string; notes: string | null;
  score_event_id: string | null; updated_at: string;
}
export interface TransferOption {
  id: string; name: string; sessionDate: string; trainingPeriod: TrainingPeriod;
  targetSquadronName: string | null; targetGroupName: string | null; revision: number;
}

async function transferOptions(client: PoolClient, source: TrainingRow, leaves: AffectedLeave[]): Promise<TransferOption[]> {
  if (!leaves.length) return [];
  const userIds = [...new Set(leaves.map((item) => item.user_id))];
  const leaveIds = leaves.map((item) => item.id);
  const result = await client.query<TransferOption>(
    `SELECT candidate.id, candidate.name, candidate.revision, TO_CHAR(candidate.session_date, 'YYYY-MM-DD') AS "sessionDate",
            candidate.training_period AS "trainingPeriod", squadron.name AS "targetSquadronName", candidate.target_group_name AS "targetGroupName"
     FROM training_sessions candidate
     LEFT JOIN squadrons squadron ON squadron.id = candidate.target_squadron_id
     WHERE candidate.id <> $1 AND candidate.semester_id = $2 AND candidate.session_type = 'TRAINING'
       AND candidate.status IN ('PLANNED', 'OPEN') AND candidate.finalized_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM unnest($3::uuid[]) AS person(user_id)
         WHERE NOT ${trainingAudienceSql('candidate', 'person.user_id')}
           OR EXISTS (SELECT 1 FROM leave_requests existing
             WHERE existing.user_id = person.user_id AND existing.status <> 'CANCELLED'
               AND existing.id <> ALL($4::uuid[])
               AND (existing.training_session_id = candidate.id OR
                 (existing.training_session_id IS NULL AND existing.semester_id = candidate.semester_id
                   AND existing.training_date = candidate.session_date)))
           OR EXISTS (SELECT 1 FROM attendance_records record
             WHERE record.session_id = candidate.id AND record.user_id = person.user_id))
     ORDER BY candidate.session_date, candidate.scheduled_at NULLS LAST, candidate.id`,
    [source.id, source.semester_id, userIds, leaveIds],
  );
  return result.rows;
}

export async function inspectTrainingAudienceChange(client: PoolClient, id: string, targetSquadronId: string | null,
  targetGroupId: string | null = null, participantIds?: string[]) {
  const source = (await client.query<TrainingRow>(
    `SELECT ts.id, ts.semester_id, TO_CHAR(ts.session_date, 'YYYY-MM-DD') AS session_date,
            ts.training_period, ts.name, ts.status, ts.session_type, s.status AS semester_status, ts.finalized_at,
            ts.target_squadron_id, ts.target_group_id, ts.target_group_name, ts.target_member_category, ts.scheduled_at, ts.revision, ts.leave_rule_snapshot
     FROM training_sessions ts JOIN semesters s ON s.id = ts.semester_id
     WHERE ts.id = $1 FOR UPDATE OF ts`, [id],
  )).rows[0];
  if (!source) throw new NotFoundException('训练场次不存在');
  if (source.session_type !== 'TRAINING') throw new BadRequestException('仅训练场次可调整人员范围');
  if (!['ACTIVE', 'REVIEW'].includes(source.semester_status) || !['PLANNED', 'OPEN'].includes(source.status)
    || source.finalized_at) throw new BadRequestException('当前场次已关闭、取消或封账，不能调整人员范围');
  validateGroupTrainingScope(targetGroupId, targetSquadronId, source.training_period);
  const currentParticipants = (await client.query<{ user_id: string }>(
    'SELECT user_id FROM training_session_participants WHERE session_id = $1 ORDER BY user_id', [id],
  )).rows.map((item) => item.user_id);
  let groupName: string | null = null;
  let groupRevision: number | null = null;
  let proposedIds: string[] = [];
  if (targetGroupId) {
    if (participantIds === undefined) {
      const group = (await competitionGroupAudience(client, source.semester_id, targetGroupId))!;
      const eligible = new Set(group.members.filter(member => trainingMemberMatchesCategory(member.memberType, source.target_member_category)).map(member => member.id));
      proposedIds = group.memberIds.filter(memberId => eligible.has(memberId));
      groupName = group.name; groupRevision = group.revision;
    } else {
      const group = (await client.query<{ name: string; status: string; revision: number }>(
        'SELECT name, status, revision FROM competition_groups WHERE id = $1 AND semester_id = $2',
        [targetGroupId, source.semester_id],
      )).rows[0];
      if (!group || (group.status !== 'ACTIVE' && source.target_group_id !== targetGroupId)) throw new BadRequestException('所选备赛小组不存在或已归档、封存、删除');
      proposedIds = [...new Set(participantIds)].sort();
      if (!proposedIds.length || proposedIds.length !== participantIds.length) throw new BadRequestException('参训名单不能为空或重复');
      const eligible = new Set((await eligibleTrainingGroupMembers(client, source.semester_id, proposedIds))
        .filter(member => trainingMemberMatchesCategory(member.memberType, source.target_member_category)).map(member => member.id));
      if (source.target_group_id === targetGroupId) currentParticipants.forEach((memberId) => eligible.add(memberId));
      if (proposedIds.some((memberId) => !eligible.has(memberId))) throw new BadRequestException('参训名单存在跨学期、停用或不适用的新增队员');
      groupName = group.name; groupRevision = group.revision;
    }
    if (source.target_group_id === targetGroupId) groupName = source.target_group_name;
  } else {
    const audience = await publicationAudience(client, { semesterId: source.semester_id, sessionDate: source.session_date,
      sessionType: 'TRAINING', scheduledAt: source.scheduled_at ?? `${source.session_date}T23:59:59+08:00`,
      targetSquadronId, participantIds, targetMemberCategory: source.target_member_category });
    proposedIds = audience.requestedIds;
  }
  if (source.target_member_category && !proposedIds.length) throw new BadRequestException('所选范围内没有符合参训身份的队员');
  if (source.target_squadron_id === targetSquadronId && source.target_group_id === targetGroupId
    && JSON.stringify(currentParticipants) === JSON.stringify(proposedIds)) throw new BadRequestException('人员范围未发生变化');
  if (targetSquadronId) {
    const squadron = await client.query(`SELECT 1 FROM squadrons WHERE id = $1 AND status = 'ACTIVE'`, [targetSquadronId]);
    if (!squadron.rowCount) throw new BadRequestException('所选中队不存在或已归档');
  }
  if (source.training_period !== 'SPECIAL') {
    const overlap = await client.query(
      `SELECT 1 FROM training_sessions other
       WHERE other.id <> $1 AND other.semester_id = $2 AND other.session_date = $3::date
         AND other.session_type = 'TRAINING' AND other.status <> 'CANCELLED'
         AND other.training_period IN ('WEEKDAY', 'WEEKEND')
         AND ($4::uuid IS NULL OR other.target_squadron_id IS NULL OR other.target_squadron_id = $4)
         AND ($5::text IS NULL OR other.target_member_category IS NULL OR other.target_member_category=$5)
       LIMIT 1`, [id, source.semester_id, source.session_date, targetSquadronId, source.target_member_category],
    );
    if (overlap.rowCount) throw new ConflictException('调整后将与同日已有训练的发布范围冲突');
  } else if (!targetGroupId) {
    const duplicate = await client.query(
      `SELECT 1 FROM training_sessions other
       WHERE other.id <> $1 AND other.semester_id = $2 AND other.session_date = $3::date
         AND other.session_type = 'TRAINING' AND other.status <> 'CANCELLED'
         AND other.training_period = 'SPECIAL' AND other.target_group_id IS NULL AND other.name = $4
         AND other.scheduled_at IS NOT DISTINCT FROM $5::timestamptz
         AND ($6::uuid IS NULL OR other.target_squadron_id IS NULL OR other.target_squadron_id = $6)
         AND ($7::text IS NULL OR other.target_member_category IS NULL OR other.target_member_category=$7)
       LIMIT 1`, [id, source.semester_id, source.session_date, source.name, source.scheduled_at, targetSquadronId, source.target_member_category],
    );
    if (duplicate.rowCount) throw new ConflictException('调整后将与同日同名同时间的特殊训练重复');
  }
  const conflicts = await trainingGroupConflicts(client, { semesterId: source.semester_id, sessionDate: source.session_date,
    scheduledAt: source.scheduled_at, targetSquadronId, targetGroupId, memberIds: proposedIds, excludeId: id });
  if (conflicts.length) throw new ConflictException(`调整后参训人员在相同集合时间已有场次：${conflicts.map((item) => item.name).join('、')}`);

  const unboundNewLeave = await client.query(
    `SELECT 1 FROM leave_requests lr JOIN training_sessions source ON source.id = $1
     CROSS JOIN LATERAL (SELECT $2::uuid AS target_squadron_id, $3::uuid AS target_group_id, NULL::text AS task_size, TRUE AS roster_frozen, source.scheduled_at, source.session_date) proposed
     WHERE lr.training_session_id IS NULL AND lr.semester_id = source.semester_id
       AND lr.training_date = source.session_date AND lr.status IN ('PENDING', 'APPROVED')
       AND NOT ${trainingAudienceSql('source', 'lr.user_id')}
       AND ${trainingAudienceSql('proposed', 'lr.user_id', '$4')} LIMIT 1`, [id, targetSquadronId, targetGroupId, proposedIds],
  );
  if (unboundNewLeave.rowCount) {
    throw new ConflictException('扩大范围后会覆盖未绑定场次的旧请假，请先核对请假归属');
  }

  const leaves = (await client.query<AffectedLeave>(
    `SELECT lr.id, lr.user_id, u.display_name, lr.status, lr.leave_type,
            COALESCE(sm.member_type, u.member_type) AS member_type,
            lr.training_session_id, lr.updated_at
     FROM leave_requests lr
     JOIN users u ON u.id = lr.user_id
     LEFT JOIN semester_memberships sm ON sm.user_id = lr.user_id AND sm.semester_id = lr.semester_id
     JOIN training_sessions source ON source.id = $1
     CROSS JOIN LATERAL (SELECT $2::uuid AS target_squadron_id, $3::uuid AS target_group_id, NULL::text AS task_size, TRUE AS roster_frozen, source.scheduled_at, source.session_date) proposed
     WHERE lr.status IN ('PENDING', 'APPROVED')
       AND (lr.training_session_id = source.id OR
         (lr.training_session_id IS NULL AND lr.semester_id = source.semester_id
           AND lr.training_date = source.session_date AND ${trainingAudienceSql('source', 'lr.user_id')}))
       AND NOT ${trainingAudienceSql('proposed', 'lr.user_id', '$4')}
     ORDER BY lr.id FOR UPDATE OF lr`, [id, targetSquadronId, targetGroupId, proposedIds],
  )).rows;
  const legacyIds = leaves.filter((item) => !item.training_session_id).map((item) => item.id);
  if (legacyIds.length) {
    const ambiguous = await client.query(
      `SELECT 1 FROM leave_requests lr JOIN training_sessions source ON source.id = $1
       WHERE lr.id = ANY($2::uuid[]) AND EXISTS (
         SELECT 1 FROM training_sessions other WHERE other.id <> source.id
           AND other.semester_id = source.semester_id AND other.session_date = source.session_date
           AND other.session_type = 'TRAINING' AND other.status <> 'CANCELLED'
           AND ${trainingAudienceSql('other', 'lr.user_id')}) LIMIT 1`, [id, legacyIds],
    );
    if (ambiguous.rowCount) throw new ConflictException('存在未绑定场次且同日归属不明确的旧请假，请先核对关联');
  }
  const records = (await client.query<ExcludedRecord>(
    `SELECT ar.id, ar.user_id, ar.status, ar.notes, ar.score_event_id, ar.updated_at
     FROM attendance_records ar JOIN training_sessions source ON source.id = $1
     CROSS JOIN LATERAL (SELECT $2::uuid AS target_squadron_id, $3::uuid AS target_group_id, NULL::text AS task_size, TRUE AS roster_frozen, source.scheduled_at, source.session_date) proposed
     WHERE ar.session_id = source.id AND NOT ${trainingAudienceSql('proposed', 'ar.user_id', '$4')}
     ORDER BY ar.id FOR UPDATE OF ar`, [id, targetSquadronId, targetGroupId, proposedIds],
  )).rows;
  const approvedUsers = new Set(leaves.filter((item) => item.status === 'APPROVED').map((item) => item.user_id));
  if (records.some((item) => item.status !== 'LEAVE_APPROVED' || item.notes !== '请假审批自动同步'
    || item.score_event_id || !approvedUsers.has(item.user_id))) {
    throw new BadRequestException('移出范围的队员已有人工考勤或已入账记录，请先核对考勤，不能自动调整');
  }
  const destinations = await transferOptions(client, source, leaves);
  const impactRevision = createHash('sha256').update(JSON.stringify({
    id: source.id, revision: source.revision, targetSquadronId, targetGroupId, groupName, groupRevision, proposedIds,
    leaves: leaves.map(({ id: leaveId, status, updated_at }) => ({ id: leaveId, status, updated_at })),
    records: records.map(({ id: recordId, status, updated_at }) => ({ id: recordId, status, updated_at })),
    destinations,
  })).digest('hex');
  const previewMembers = targetGroupId ? (await client.query<{ id: string; displayName: string }>(
    'SELECT id, display_name AS "displayName" FROM users WHERE id = ANY($1::uuid[]) ORDER BY id', [proposedIds],
  )).rows : [];
  return { source, targetSquadronId, targetGroupId, groupName, proposedIds, leaves, records, destinations, impactRevision,
    preview: { impactRevision, sessionRevision: source.revision, members: previewMembers,
      affectedLeaves: leaves.map((item) => ({ id: item.id, userId: item.user_id, name: item.display_name, status: item.status })),
      transferOptions: destinations } };
}

async function reverseOutstandingLeaveScores(client: PoolClient, actorId: string, leaveIds: string[], sessionId: string) {
  if (!leaveIds.length) return;
  await client.query(
    `INSERT INTO score_events(user_id, semester_id, source_type, source_id, event_type, points,
       description, policy_version, occurred_on, created_by, reversed_event_id, metadata)
     SELECT e.user_id, e.semester_id, 'session_audience_change', e.source_id, 'LEAVE_REVERSAL',
       -e.points, '训练人员范围调整，冲销原请假计分', e.policy_version, e.occurred_on, $2, e.id,
       jsonb_build_object('trainingSessionId', $3::uuid)
     FROM score_events e WHERE e.source_type = 'leave_request' AND e.source_id = ANY($1::uuid[])
       AND e.points <> 0 AND e.reversed_event_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM score_events reversal WHERE reversal.reversed_event_id = e.id)`,
    [leaveIds, actorId, sessionId],
  );
}

export async function applyTrainingAudienceChange(
  client: PoolClient, policies: ScoringConfigService, actorId: string,
  plan: Awaited<ReturnType<typeof inspectTrainingAudienceChange>>,
  resolution: 'CANCEL' | 'TRANSFER' | undefined, transferSessionId: string | undefined,
) {
  const { source, leaves, records, destinations } = plan;
  if (leaves.length && !resolution) throw new BadRequestException('受影响队员已有请假，请选择取消或转移');
  if (!leaves.length && resolution) throw new BadRequestException('没有需要处理的请假');
  let destination: TrainingRow | undefined;
  if (resolution === 'TRANSFER') {
    if (!transferSessionId || !destinations.some((item) => item.id === transferSessionId)) {
      throw new BadRequestException('转入场次不可用，须包含所有受影响队员且不能有重复请假或考勤');
    }
    destination = (await client.query<TrainingRow>(
      `SELECT ts.*, TO_CHAR(ts.session_date, 'YYYY-MM-DD') AS session_date
       FROM training_sessions ts WHERE ts.id = $1 FOR UPDATE`, [transferSessionId],
    )).rows[0];
    if (!destination) throw new NotFoundException('转入场次不存在');
  } else if (transferSessionId) {
    throw new BadRequestException('仅转移请假时可指定转入场次');
  }
  const leaveIds = leaves.map((item) => item.id);
  await reverseOutstandingLeaveScores(client, actorId, leaveIds, source.id);
  if (records.length) await client.query('DELETE FROM attendance_records WHERE id = ANY($1::uuid[])', [records.map((item) => item.id)]);
  if (resolution === 'CANCEL') {
    await client.query(
      `UPDATE leave_requests SET status = 'CANCELLED', review_note = CONCAT_WS(E'\n', NULLIF(review_note, ''),
         '训练人员范围调整：本场请假已取消'), reviewed_by = $2, reviewed_at = NOW(), updated_at = NOW()
       WHERE id = ANY($1::uuid[])`, [leaveIds, actorId],
    );
    await client.query(
      `UPDATE leave_cancellation_requests SET status = 'CANCELLED',
         review_note = '训练人员范围调整：原请假已取消', reviewed_by = $2,
         reviewed_at = NOW(), updated_at = NOW()
       WHERE leave_request_id = ANY($1::uuid[]) AND status = 'PENDING'`, [leaveIds, actorId],
    );
  } else if (resolution === 'TRANSFER' && destination) {
    const policy = await policies.get(source.semester_id, client);
    const rule = destination.leave_rule_snapshot ?? trainingLeaveRule(policy.config, policy.version, destination.training_period);
    for (const leave of leaves) {
      await client.query(
        `UPDATE leave_requests SET training_session_id = $2, training_date = $3::date,
           training_period = $4, leave_rule_snapshot = $5::jsonb, updated_at = NOW()
         WHERE id = $1`,
        [leave.id, destination.id, destination.session_date, destination.training_period, JSON.stringify(rule)],
      );
      if (leave.status !== 'APPROVED') continue;
      const points = snapshotLeavePoints(rule, leave.member_type, leave.leave_type);
      await assertNoManualIncident(client, source.semester_id, leave.user_id, destination.session_date, 'TRAINING');
      await client.query(
        `INSERT INTO attendance_records(session_id, user_id, status, notes, recorded_by, score_points, policy_version, notified_at)
         VALUES ($1, $2, 'LEAVE_APPROVED', '请假审批自动同步', $3, $4, $5, NOW())`,
        [destination.id, leave.user_id, actorId, points, rule.version],
      );
    }
  }
  await client.query(
    `UPDATE training_sessions SET target_squadron_id = $2, target_group_id = $3, target_group_name = $4, roster_frozen = TRUE,
       updated_at = NOW(), revision = revision + 1 WHERE id = $1`,
    [source.id, plan.targetSquadronId, plan.targetGroupId, plan.groupName],
  );
  await saveTrainingParticipants(client, source.id, plan.proposedIds);
  await client.query(
    `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
     VALUES ($1, 'attendance.session.update', 'training_session', $2, $3::jsonb)`,
    [actorId, source.id, JSON.stringify({ changedFields: ['targetSquadronId', 'targetGroupId', 'participantIds'],
      previousTargetSquadronId: source.target_squadron_id,
      targetSquadronId: plan.targetSquadronId,
      previousTargetGroupId: source.target_group_id, targetGroupId: plan.targetGroupId, participantIds: plan.proposedIds,
      leaveResolution: resolution ?? null, affectedLeaveIds: leaveIds,
      transferSessionId: destination?.id ?? null })],
  );
  return { affectedLeaveCount: leaves.length,
    message: resolution === 'CANCEL' ? `发布对象已更新，已取消 ${leaves.length} 条受影响请假`
      : resolution === 'TRANSFER' ? `发布对象已更新，已转移 ${leaves.length} 条请假及对应预扣考勤`
        : '发布对象已更新' };
}
