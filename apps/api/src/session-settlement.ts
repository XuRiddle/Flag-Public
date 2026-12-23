import { BadRequestException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { assertNoManualIncident } from './deduction-duplicates';
import { attendanceLabels, type AttendanceStatus } from './scoring-policy';
import { trainingAudienceSql } from './training-audience';
import { outsideDeparturePeriodSql } from './member-departure';
import { taskSizeLabels, type TaskSize } from './task-policy';
import { awardSpecialTrainingAttendance } from './special-training-reward';

// Call after locking the semester, like all other attendance/leave mutations.
export async function assertLeaveSessionMutable(client: PoolClient, leaveId: string) {
  const locked = await client.query(`SELECT ts.finalized_at, ts.status FROM training_sessions ts
    JOIN leave_requests lr ON lr.training_session_id = ts.id OR
      (lr.training_session_id IS NULL AND ts.session_type='TRAINING' AND lr.semester_id = ts.semester_id AND lr.training_date = ts.session_date
       AND ts.status <> 'CANCELLED' AND ${trainingAudienceSql('ts', 'lr.user_id')})
    WHERE lr.id = $1 AND (ts.finalized_at IS NOT NULL OR ts.status = 'CANCELLED')`, [leaveId]);
  if (locked.rowCount) throw new BadRequestException('关联场次已封账或取消，不能修改请假记录');
}

export async function hasPendingSessionLeaves(client: PoolClient, id: string) {
  const pending = await client.query(`SELECT 1 FROM leave_requests lr JOIN training_sessions ts ON ts.id = $1
    WHERE (lr.training_session_id = ts.id OR
      (lr.training_session_id IS NULL AND ts.session_type='TRAINING' AND lr.semester_id = ts.semester_id AND lr.training_date = ts.session_date
       AND ${trainingAudienceSql('ts', 'lr.user_id')}))
    AND (lr.status = 'PENDING' OR EXISTS (SELECT 1 FROM leave_cancellation_requests cr
      WHERE cr.leave_request_id = lr.id AND cr.status = 'PENDING'))
    AND ${outsideDeparturePeriodSql('ts', 'lr.user_id', true)} LIMIT 1`, [id]);
  return Boolean(pending.rowCount);
}

export async function settleSession(client: PoolClient, id: string, actorId: string | null) {
  const incompleteTask = await client.query(`SELECT 1 FROM training_sessions ts WHERE ts.id = $1 AND ts.task_size IS NOT NULL
    AND EXISTS (SELECT 1 FROM training_session_participants tp WHERE tp.session_id = ts.id
      AND ${outsideDeparturePeriodSql('ts', 'tp.user_id', true)}
      AND NOT EXISTS (SELECT 1 FROM attendance_records ar WHERE ar.session_id = ts.id AND ar.user_id = tp.user_id))`, [id]);
  if (incompleteTask.rowCount) throw new BadRequestException('请登记全部出任务人员的考勤后再封账');
  if (await hasPendingSessionLeaves(client, id)) {
    throw new BadRequestException('本场仍有待审批的请假或销假，请先处理后再封账');
  }
  const records = await client.query<{
    id: string; user_id: string; status: AttendanceStatus; score_points: string; policy_version: string;
    semester_id: string; session_date: string; session_type: 'TRAINING' | 'TASK'; name: string;
    task_size: TaskSize | null; training_period:string;
  }>(`SELECT ar.*, ts.semester_id, ts.session_date, ts.session_type, ts.name, ts.task_size, ts.training_period
    FROM attendance_records ar JOIN training_sessions ts ON ts.id = ar.session_id
    WHERE ts.id = $1 AND ar.score_points <> 0 AND ar.score_event_id IS NULL
      AND ${outsideDeparturePeriodSql('ts', 'ar.user_id')}
    ORDER BY ar.id FOR UPDATE OF ar`, [id]);
  for (const record of records.rows) {
    if (record.status !== 'PRESENT') await assertNoManualIncident(client, record.semester_id, record.user_id, record.session_date, record.session_type);
    const eventType = record.status !== 'PRESENT' ? record.status : record.task_size ? `TASK_${record.task_size}_PRESENT`
      : record.training_period === 'SPECIAL' ? 'SPECIAL_TRAINING_PRESENT' : record.status;
    const statusLabel = record.task_size && record.status === 'PRESENT' ? `${taskSizeLabels[record.task_size]}正常出任务` : attendanceLabels[record.status];
    const event = await client.query<{ id: string }>(`INSERT INTO score_events(
      user_id, semester_id, source_type, source_id, event_type, points,
      description, policy_version, occurred_on, created_by, metadata)
      VALUES ($1, $2, 'attendance_record', $3, $4, $5, $6, $7, $8, $9, $10::jsonb) RETURNING id`,
    [record.user_id, record.semester_id, record.id, eventType, record.score_points,
      `${record.name}：${statusLabel}（场次封账）`, record.policy_version,
      record.session_date, actorId, JSON.stringify({ sessionType: record.session_type, taskSize: record.task_size, trainingSessionId: id })]);
    await client.query('UPDATE attendance_records SET score_event_id = $2 WHERE id = $1', [record.id, event.rows[0].id]);
  }
  const { rows: [session] } = await client.query<{ semester_id: string; session_type: string; training_period: string }>(
    `UPDATE training_sessions SET finalized_at=NOW(),finalized_by=$2,updated_at=NOW(),revision=revision+1
     WHERE id=$1 RETURNING semester_id,session_type,training_period`, [id, actorId],
  );
  if (session?.session_type === 'TRAINING' && session.training_period === 'SPECIAL') {
    const { rows: [policy] } = await client.query<{ points: number | null; version: string }>(
      `SELECT (config->>'specialTrainingReward')::float8 AS points,version FROM semester_scoring_policies
       WHERE semester_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1`, [session.semester_id],
    );
    if (policy) await awardSpecialTrainingAttendance(client, {
      semesterId: session.semester_id, sessionId: id, actorId, points: policy.points, version: policy.version,
    });
  }
}
