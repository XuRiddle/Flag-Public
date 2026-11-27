import { ConflictException } from '@nestjs/common';
import type { PoolClient } from 'pg';

export async function assertNoManualIncident(client: PoolClient, semesterId: string, userId: string, date: string | Date, group: 'TRAINING' | 'TASK') {
  const existing = await client.query(`SELECT 1 FROM score_events e WHERE e.semester_id=$1 AND e.user_id=$2 AND e.occurred_on=$3::date
    AND e.source_type='manual_deduction' AND e.metadata->>'incidentGroup'=$4
    AND NOT EXISTS (SELECT 1 FROM score_events r WHERE r.reversed_event_id=e.id) LIMIT 1`, [semesterId, userId, date, group]);
  if (existing.rowCount) throw new ConflictException('该队员同日已有手工违纪扣分，请先由主席团撤销原扣分，再登记相关考勤或批准请假，避免重复计分');
}
