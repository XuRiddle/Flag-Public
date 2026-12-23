import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { saveTrainingParticipants, type TrainingGroupMember } from './competition-groups';
import type { OrganizationAccessService } from './organization-access';
import type { ScoringConfigService } from './scoring-config.service';
import { applyPriorityTransfers, inspectSessionPriority, type SessionPriorityPlan } from './training-priority';
import { existingTrainingAttendanceSql, frozenTrainingRosterSql, openTrainingRosterSql, trainingAudienceSql } from './training-audience';
import type { TrainingMemberCategory } from './training-policy';
import type { AuthUser } from './types';

export type RosterKind = 'TRAINING' | 'TASK';
interface RosterSession {
  id: string; name: string; semester_id: string; semester_status: string; session_type: RosterKind;
  task_size: string | null; session_date: string; scheduled_at: string;
  target_group_id: string | null; target_squadron_id: string | null;
  target_member_category: TrainingMemberCategory | null; frozen: boolean;
  status: string; finalized_at: Date | null; revision: number;
}
interface AssignedMember extends TrainingGroupMember {
  hasAttendance: boolean; hasLeave: boolean;
}
interface SessionRosterPlan {
  session: RosterSession;
  priority: SessionPriorityPlan;
  addedIds: string[];
  removedIds: string[];
  editor: {
    name: string; sessionDate: string; revision: number; rosterRevision?: string; participantIds: string[];
    members: Array<TrainingGroupMember & { selectionDisabled: boolean; selectionNote?: string }>;
  };
  preview: {
    impactRevision: string; total: number; transferLeaveCount: number;
    added: Array<{ id: string; displayName: string; transfer?: string }>;
    removed: Array<{ id: string; displayName: string }>;
  };
}

export async function inspectSessionRoster(client: PoolClient, access: OrganizationAccessService, actor: AuthUser,
  id: string, kind: RosterKind, change?: { participantIds: string[]; expectedRevision: number; expectedRosterRevision?: string }): Promise<SessionRosterPlan> {
  const training = kind === 'TRAINING';
  const label = training ? '训练' : '任务';
  const session = (await client.query<RosterSession>(
    `SELECT ts.id, ts.name, ts.semester_id, s.status AS semester_status, ts.session_type, ts.task_size,
            ts.target_group_id, ts.target_squadron_id, ts.target_member_category, ${frozenTrainingRosterSql('ts')} AS frozen,
            TO_CHAR(ts.session_date,'YYYY-MM-DD') AS session_date,
            COALESCE(ts.scheduled_at, (ts.session_date + 1)::timestamp AT TIME ZONE 'Asia/Shanghai')::text AS scheduled_at,
            ts.status, ts.finalized_at, ts.revision
     FROM training_sessions ts JOIN semesters s ON s.id=ts.semester_id WHERE ts.id=$1 FOR UPDATE OF ts`, [id],
  )).rows[0];
  if (!session) throw new NotFoundException('场次不存在');
  await access.assertSessionScope(actor, 'attendance.manage', id, client);
  if (session.session_type !== kind) throw new BadRequestException('所选场次类型与名单不符');
  if (!training && !session.task_size) throw new BadRequestException('仅已指定名单的大任务和小任务可以调整人员');
  if (session.finalized_at || !['PLANNED', 'OPEN'].includes(session.status) || !['ACTIVE', 'REVIEW'].includes(session.semester_status)) {
    throw new BadRequestException(`${label}已关闭、取消、封账或学期已锁定，不能调整人员`);
  }
  if (change && change.expectedRevision !== session.revision) throw new ConflictException(`${label}名单或考勤已变化，请重新读取名单后再调整`);

  // 已保存名单保留原成员。旧训练首次调整沿用考勤页按集合时间解析的实际名单。
  const audience = session.frozen ? trainingAudienceSql('ts', 'u.id')
    : openTrainingRosterSql('ts', 'u', 'sm', existingTrainingAttendanceSql('ts', 'u.id'));
  const assigned = (await client.query<AssignedMember>(
    `SELECT u.id, u.username, u.display_name AS "displayName", COALESCE(sm.member_type,u.member_type) AS "memberType",
            COALESCE(sm.org_unit,u.org_unit) AS "orgUnit", sq.name AS "squadronName",
            ${existingTrainingAttendanceSql('ts','u.id')} AS "hasAttendance",
            EXISTS(SELECT 1 FROM leave_requests lr WHERE lr.user_id=u.id AND lr.status<>'CANCELLED'
                   AND (lr.training_session_id=ts.id OR (ts.session_type='TRAINING' AND lr.training_session_id IS NULL
                     AND lr.semester_id=ts.semester_id AND lr.training_date=ts.session_date))) AS "hasLeave"
     FROM training_sessions ts CROSS JOIN users u
     LEFT JOIN semester_memberships sm ON sm.semester_id=ts.semester_id AND sm.user_id=u.id
     LEFT JOIN squadron_memberships sqm ON sqm.user_id=u.id AND sqm.ended_at IS NULL
     LEFT JOIN squadrons sq ON sq.id=sqm.squadron_id
     WHERE ts.id=$1 AND ${audience} ORDER BY u.id`, [id],
  )).rows;
  const current = new Set(assigned.map(member => member.id));
  // 旧场次的归属变动不会递增场次版本，另核对打开窗口时的成员集合。
  const rosterRevision = session.frozen ? undefined : createHash('sha256').update(JSON.stringify([...current])).digest('hex');
  if (change && change.expectedRosterRevision !== rosterRevision) throw new ConflictException('本场名单已变化，请重新读取名单后再调整');
  const proposed = new Set(change ? change.participantIds.map(value => value.toLowerCase()) : current);
  if (change && (!proposed.size || proposed.size !== change.participantIds.length)) {
    throw new BadRequestException('请至少保留一名队员，名单不能重复');
  }
  const addedIds = [...proposed].filter(value => !current.has(value)).sort();
  const removed = assigned.filter(member => !proposed.has(member.id));
  if (change && !addedIds.length && !removed.length) throw new BadRequestException(`${label}名单未发生变化`);
  const locked = removed.filter(member => member.hasAttendance || member.hasLeave);
  if (locked.length) throw new BadRequestException(`${locked.map(member => member.displayName).join('、')}已有考勤或关联请假，不能移出本场${label}`);
  const scope = await access.managedUserIds(actor, 'attendance.manage', session.semester_id, client);
  if (scope && [...proposed].some(value => !scope.includes(value))) throw new ForbiddenException(`${label}名单包含管理范围以外的队员`);

  const priority = await inspectSessionPriority(client, {
    semesterId: session.semester_id, sessionDate: session.session_date, scheduledAt: session.scheduled_at,
    sessionType: kind, participantIds: addedIds, targetGroupId: session.target_group_id,
    targetSquadronId: session.target_squadron_id, targetMemberCategory: session.target_member_category,
  }, id);
  const candidates = priority.preview.members.filter(member => !current.has(member.id) && (!scope || scope.includes(member.id)));
  const additions = candidates.filter(member => proposed.has(member.id));
  // Publication can exclude unavailable members. An edit must save exactly the previewed choices or fail.
  const blocked = additions.filter(member => !member.selectable || member.conflict);
  if (blocked.length) throw new ConflictException(blocked.map(member => `${member.displayName}：${member.reason}`).join('；'));
  if (training && addedIds.length) {
    // 同日未绑定场次的请假只能通过已明确归属的优先级转入，不能因增员被另一场训练重复认领。
    const unbound = await client.query(
      `SELECT 1 FROM leave_requests WHERE semester_id=$1 AND training_date=$2::date AND training_session_id IS NULL
       AND status<>'CANCELLED' AND user_id=ANY($3::uuid[]) AND id<>ALL($4::uuid[]) LIMIT 1`,
      [session.semester_id, session.session_date, addedIds, priority.leaves.map(leave => leave.id)],
    );
    if (unbound.rowCount) throw new ConflictException('新增队员存在同日未绑定场次的请假，请先核对请假归属');
  }
  if (scope) {
    const sources = new Set(additions.flatMap(member => member.transferFrom.map(source => source.id)));
    for (const sourceId of sources) await access.assertSessionScope(actor, 'attendance.manage', sourceId, client);
  }
  const removedIds = removed.map(member => member.id);
  const impactRevision = createHash('sha256').update(JSON.stringify({
    id, revision: session.revision, assigned, addedIds, removedIds, priority: priority.revision,
  })).digest('hex');
  return {
    session, priority, addedIds, removedIds,
    editor: {
      name: session.name, sessionDate: session.session_date, revision: session.revision, rosterRevision, participantIds: [...current],
      members: [
        ...assigned.map(({ hasAttendance, hasLeave, ...member }) => ({ ...member,
          selectionDisabled: hasAttendance || hasLeave,
          selectionNote: hasLeave ? '有关联请假，须保留' : hasAttendance ? '已登记考勤，须保留' : training ? '原参训人员' : '原任务人员' })),
        ...candidates.map(({ id, username, displayName, memberType, orgUnit, squadronName, selectable, conflict, reason, transferFrom }) =>
          ({ id, username, displayName, memberType, orgUnit, squadronName, selectionDisabled: !selectable || conflict,
            selectionNote: !selectable || conflict || transferFrom.length ? reason : undefined })),
      ],
    },
    preview: {
      impactRevision, total: proposed.size,
      added: additions.map(({ id, displayName, reason, transferFrom }) => ({ id, displayName, transfer: transferFrom.length ? reason : undefined })),
      removed: removed.map(({ id, displayName }) => ({ id, displayName })),
      transferLeaveCount: priority.preview.transferLeaveCount,
    },
  };
}

export async function applySessionRoster(client: PoolClient, policies: ScoringConfigService, actorId: string,
  plan: SessionRosterPlan, impactRevision: string) {
  if (impactRevision !== plan.preview.impactRevision) throw new ConflictException('名单、排期或请假已变化，请重新预览');
  const { session, priority, addedIds, removedIds } = plan;
  const training = session.session_type === 'TRAINING';
  if (!session.frozen) await saveTrainingParticipants(client, session.id, plan.editor.participantIds);
  if (addedIds.length) {
    await applyPriorityTransfers(client, policies, actorId, session.id, priority);
    await client.query(`INSERT INTO training_session_participants(session_id,user_id)
      SELECT $1,user_id FROM unnest($2::uuid[]) AS item(user_id)`, [session.id, addedIds]);
  }
  if (removedIds.length) await client.query(
    'DELETE FROM training_session_participants WHERE session_id=$1 AND user_id=ANY($2::uuid[])', [session.id, removedIds]);
  await client.query('UPDATE training_sessions SET roster_frozen=TRUE, revision=revision+1, updated_at=NOW() WHERE id=$1', [session.id]);
  await client.query(`INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,details)
    VALUES($1,$2,'training_session',$3,$4::jsonb)`,
  [actorId, training ? 'attendance.training.roster.update' : 'attendance.task.roster.update', session.id,
    JSON.stringify({ previousRevision: session.revision, addedIds, removedIds,
    transferredLeaveIds: priority.leaves.map(leave => leave.id) })]);
  return { message: `${training ? '训练' : '任务'}名单已更新，共 ${plan.preview.total} 人，新增 ${addedIds.length} 人，移出 ${removedIds.length} 人` };
}
