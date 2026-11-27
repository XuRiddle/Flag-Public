import type { PoolClient } from 'pg';
import { BadRequestException } from '@nestjs/common';
import type { PositionCode } from './organization-policy';

export async function replaceMemberPositions(client: PoolClient, semesterId: string, userId: string, actorId: string, positions: readonly PositionCode[]) {
  const active = await client.query('SELECT code FROM organization_positions WHERE code=ANY($1::varchar[]) AND is_active=TRUE FOR SHARE', [positions]);
  if (active.rows.length !== new Set(positions).size) throw new BadRequestException('部分职务已停用，请重新选择');
  await client.query(`UPDATE member_position_assignments SET ended_at=NOW(),ended_by=$3
    WHERE semester_id=$1 AND user_id=$2 AND ended_at IS NULL AND NOT(position_code=ANY($4::varchar[]))`, [semesterId,userId,actorId,positions]);
  for (const position of positions) await client.query(`INSERT INTO member_position_assignments(semester_id,user_id,position_code,assigned_by)
    VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [semesterId,userId,position,actorId]);
}

export async function endIneligibleSquadAssignments(client: PoolClient, semesterId: string, userId: string, actorId: string) {
  await client.query(`UPDATE training_squad_captains tsc SET ended_at=NOW(),ended_by=$3
    FROM training_squads ts WHERE ts.id=tsc.squad_id AND ts.semester_id=$1 AND tsc.user_id=$2 AND tsc.ended_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM eligible_training_squad_captains valid WHERE valid.id=tsc.id)`, [semesterId,userId,actorId]);
}
