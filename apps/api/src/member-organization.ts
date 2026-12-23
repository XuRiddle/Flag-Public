import type { PoolClient } from 'pg';
import { BadRequestException } from '@nestjs/common';
import type { PositionCode } from './organization-policy';
import { POSITION_CODES } from './organization-policy';
import { loadOrganizationDepartments } from './organization-directory';
import { departmentIsUsable } from './organization-appointments.policy';
import { openDepartureSql } from './member-departure';

export const currentAppointmentTermSql = `(assignment.semester_id IS NULL OR EXISTS (
  SELECT 1 FROM semesters semester WHERE semester.id=assignment.semester_id AND semester.is_active=TRUE AND semester.status IN ('ACTIVE','REVIEW')
))`;

export const currentPositionHoldersSql = `SELECT DISTINCT assignment.position_code, assignment.user_id
  FROM effective_organization_position_assignments assignment
  JOIN users account ON account.id=assignment.user_id
  WHERE ${currentAppointmentTermSql}
    AND account.member_type<>'retired' AND NOT ${openDepartureSql('account.id')}
    AND NOT EXISTS (SELECT 1 FROM semester_memberships member JOIN semesters semester ON semester.id=member.semester_id
      WHERE member.user_id=account.id AND member.member_type='retired' AND semester.is_active)`;

export async function replaceMemberPositions(client: PoolClient, semesterId: string, userId: string, actorId: string, positions: readonly PositionCode[], options: { replaceCustom?: boolean } = {}) {
  const departments = await loadOrganizationDepartments(client);
  const existing = (await client.query<{position_code:string;semester_id:string|null}>(`SELECT position_code,semester_id FROM member_position_assignments
    WHERE user_id=$1 AND (semester_id=$2 OR semester_id IS NULL) AND ended_at IS NULL FOR UPDATE`,[userId,semesterId])).rows;
  const desired = [...new Set([...positions,...existing.filter(item=>item.semester_id===null||!options.replaceCustom&&!POSITION_CODES.some(code=>code===item.position_code)).map(item=>item.position_code)])];
  const added = desired.filter(code=>!existing.some(item=>item.position_code===code));
  const active = added.length ? await client.query<{code:string;department_id:string}>('SELECT code,department_id FROM organization_positions WHERE code=ANY($1::varchar[]) AND is_active=TRUE FOR SHARE', [added]) : {rows:[]};
  if (active.rows.length !== added.length || active.rows.some(item=>!departmentIsUsable(departments,item.department_id))) throw new BadRequestException('部分职务或其部门已停用，请重新选择');
  await client.query(`UPDATE member_position_assignments SET ended_at=GREATEST(NOW(),started_at),ended_by=$3
    WHERE semester_id=$1 AND user_id=$2 AND ended_at IS NULL AND NOT(position_code=ANY($4::varchar[]))`, [semesterId,userId,actorId,desired]);
  for (const position of added) await client.query(`INSERT INTO member_position_assignments(semester_id,user_id,position_code,assigned_by)
    VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [semesterId,userId,position,actorId]);
}

export async function endIneligibleSquadAssignments(client: PoolClient, semesterId: string, userId: string, actorId: string) {
  await client.query(`UPDATE training_squad_captains tsc SET ended_at=NOW(),ended_by=$3
    FROM training_squads ts WHERE ts.id=tsc.squad_id AND ts.semester_id=$1 AND tsc.user_id=$2 AND tsc.ended_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM eligible_training_squad_captains valid WHERE valid.id=tsc.id)`, [semesterId,userId,actorId]);
}

/** The legacy formal-training enrollment always included a read-only squad entry.
 * Modern appointments instead select grants explicitly in the organization UI.
 */
export async function addLegacyTrainingReadPosition(
  client: Pick<PoolClient,'query'>, semesterId: string, userId: string, actorId: string,
) {
  await client.query(`
    INSERT INTO member_position_assignments(semester_id,user_id,position_code,assigned_by)
    SELECT $1,$2,position.code,$3
    FROM organization_positions position
    JOIN organization_departments department ON department.id=position.department_id
    WHERE position.code='TRAINING_MEMBER' AND position.is_active AND department.is_active
    ON CONFLICT DO NOTHING`,[semesterId,userId,actorId]);
}
