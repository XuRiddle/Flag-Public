import { BadRequestException, ConflictException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { DatabaseService } from './database.service';
import { frozenTrainingRosterSql, trainingAudienceSql } from './training-audience';
import type { MemberType } from './types';

type Runner = Pick<DatabaseService, 'query'>;
export interface TrainingGroupMember {
  id: string; username: string; displayName: string; memberType: MemberType;
  orgUnit: string | null; squadronName: string | null;
}

export async function eligibleTrainingGroupMembers(runner: Runner, semesterId: string, ids?: string[], sessionDate?: string,
  includeRetained = true) {
  return (await runner.query<TrainingGroupMember>(
    `SELECT u.id, u.username, u.display_name AS "displayName", sm.member_type AS "memberType",
            sm.org_unit AS "orgUnit", sq.name AS "squadronName"
     FROM users u JOIN semester_memberships sm ON sm.user_id = u.id AND sm.semester_id = $1
     LEFT JOIN squadron_memberships sqm ON sqm.user_id = u.id AND sqm.ended_at IS NULL
     LEFT JOIN squadrons sq ON sq.id = sqm.squadron_id
     WHERE u.is_active = TRUE AND u.role <> 'observer' AND sm.is_active = TRUE
       AND (sm.member_type IN ('reserve_first', 'reserve_second', 'formal')
         OR ($4::boolean AND sm.member_type = 'retained'))
       AND (u.joined_on IS NULL OR u.joined_on <= COALESCE($3::date, (NOW() AT TIME ZONE 'Asia/Shanghai')::date))
       AND (u.left_on IS NULL OR u.left_on >= COALESCE($3::date, (NOW() AT TIME ZONE 'Asia/Shanghai')::date))
       AND ($2::uuid[] IS NULL OR u.id = ANY($2::uuid[]))
     ORDER BY u.id`, [semesterId, ids ?? null, sessionDate ?? null, includeRetained],
  )).rows;
}

export async function competitionGroupAudience(runner: Runner, semesterId: string, groupId?: string | null) {
  if (!groupId) return null;
  const group = (await runner.query<{ id: string; name: string; revision: number }>(
    `SELECT id, name, revision FROM competition_groups
     WHERE id = $1 AND semester_id = $2 AND status = 'ACTIVE'`, [groupId, semesterId],
  )).rows[0];
  if (!group) throw new BadRequestException('所选备赛小组不属于当前学期、已归档、封存、删除或不存在');
  const stored = (await runner.query<{ user_id: string }>(
    'SELECT user_id FROM competition_group_members WHERE group_id = $1 ORDER BY user_id', [groupId],
  )).rows;
  if (!stored.length) throw new BadRequestException('备赛小组尚未添加成员，请先管理小组成员');
  const members = await eligibleTrainingGroupMembers(runner, semesterId, stored.map((item) => item.user_id));
  if (members.length !== stored.length) throw new BadRequestException('备赛小组存在停用、离队或身份不适用的成员，请先调整小组成员');
  const audienceRevision = createHash('sha256').update(JSON.stringify({ group, members })).digest('hex');
  return { ...group, members, memberIds: members.map((item) => item.id), audienceRevision };
}

export function validateGroupTrainingScope(groupId: string | null | undefined, squadronId: string | null | undefined, period: string) {
  if (!groupId) return;
  if (squadronId) throw new BadRequestException('备赛小组与中队不能同时作为发布对象');
  if (period !== 'SPECIAL') throw new BadRequestException('备赛小组仅支持发布特殊训练');
}

export function assertAudienceRevision(expected: string | undefined, actual: string | undefined) {
  if (expected !== undefined && expected !== actual) throw new ConflictException('发布对象或成员名单已变化，请重新预览后发布');
}

export async function saveTrainingParticipants(client: PoolClient, sessionId: string, ids: string[]) {
  await client.query('DELETE FROM training_session_participants WHERE session_id = $1', [sessionId]);
  if (ids.length) await client.query(
    `INSERT INTO training_session_participants(session_id, user_id)
     SELECT $1, member_id FROM unnest($2::uuid[]) AS member_id`, [sessionId, ids],
  );
}

export async function trainingGroupConflicts(runner: Runner, scope: {
  semesterId: string; sessionDate: string; scheduledAt: string | null;
  targetSquadronId?: string | null; targetGroupId?: string | null; memberIds?: string[]; excludeId?: string;
}) {
  if (!scope.scheduledAt) return [];
  // Frozen group/task rosters check actual people at the exact gathering time.
  return (await runner.query<{ id: string; name: string }>(
    `SELECT other.id, other.name FROM training_sessions other
     WHERE other.semester_id = $1 AND other.session_date = $2::date
       AND other.scheduled_at = $3::timestamptz AND other.status <> 'CANCELLED'
       AND ($4::uuid IS NULL OR other.id <> $4)
       AND ($5::boolean OR ${frozenTrainingRosterSql('other')})
       AND EXISTS (
         SELECT 1 FROM users u JOIN semester_memberships sm ON sm.user_id = u.id AND sm.semester_id = $1
         WHERE (($5::boolean AND u.id = ANY($6::uuid[])) OR
           (NOT $5::boolean AND u.is_active = TRUE AND sm.is_active = TRUE
            AND sm.member_type IN ('reserve_first', 'reserve_second', 'formal')
            AND (u.joined_on IS NULL OR u.joined_on <= $2::date)
            AND (u.left_on IS NULL OR u.left_on >= $2::date)
            AND ($7::uuid IS NULL OR EXISTS (SELECT 1 FROM squadron_memberships sqm
              WHERE sqm.user_id = u.id AND sqm.squadron_id = $7 AND sqm.joined_at <= $3::timestamptz
                AND (sqm.ended_at IS NULL OR sqm.ended_at > $3::timestamptz)))))
           AND ${trainingAudienceSql('other', 'u.id')})
     ORDER BY other.id`,
    [scope.semesterId, scope.sessionDate, scope.scheduledAt, scope.excludeId ?? null,
      Boolean(scope.targetGroupId || scope.memberIds !== undefined), scope.memberIds ?? [], scope.targetSquadronId ?? null],
  )).rows;
}
