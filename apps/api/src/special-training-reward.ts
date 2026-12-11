import type { PoolClient } from 'pg';
import { outsideDeparturePeriodSql } from './member-departure';

interface SpecialTrainingReward {
  semesterId: string;
  sessionId?: string;
  actorId: string | null;
  points: number | null;
  version: string;
}

export async function awardSpecialTrainingAttendance(client: PoolClient, reward: SpecialTrainingReward) {
  if (!reward.points) return 0;

  // Lock each eligible attendance row until its score event is linked.
  const result = await client.query(`WITH eligible AS (
    SELECT ar.id,ar.user_id,ts.id AS session_id,ts.name,ts.session_date
    FROM attendance_records ar JOIN training_sessions ts ON ts.id=ar.session_id
    WHERE ts.semester_id=$1 AND ($2::uuid IS NULL OR ts.id=$2)
      AND ts.session_type='TRAINING' AND ts.training_period='SPECIAL' AND ts.status='CLOSED' AND ts.finalized_at IS NOT NULL
      AND ar.status='PRESENT' AND ar.score_points=0 AND ar.score_event_id IS NULL
      AND ${outsideDeparturePeriodSql('ts', 'ar.user_id')}
    ORDER BY ar.id FOR UPDATE OF ar
  ), awards AS (
    INSERT INTO score_events(user_id,semester_id,source_type,source_id,event_type,points,description,policy_version,
      occurred_on,created_by,metadata)
    SELECT user_id,$1,'attendance_record',id,'SPECIAL_TRAINING_PRESENT',$3,name || '：特殊训练正常出勤',
      $4,session_date,$5,jsonb_build_object('sessionType','TRAINING','trainingPeriod','SPECIAL','trainingSessionId',session_id)
    FROM eligible RETURNING id,source_id
  )
  UPDATE attendance_records ar SET score_points=$3,score_event_id=awards.id,policy_version=$4
  FROM awards WHERE ar.id=awards.source_id`, [reward.semesterId,reward.sessionId ?? null,reward.points,reward.version,reward.actorId]);
  return result.rowCount ?? 0;
}
