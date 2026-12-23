import { BadRequestException, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { TaskSize } from './task-policy';
import { trainingAudienceSql } from './training-audience';

export async function sessionDeletionSnapshot(client: PoolClient, id: string) {
  // All training and leave writes lock the semester before their business rows.
  await client.query(
    `SELECT s.id FROM semesters s JOIN training_sessions ts ON ts.semester_id = s.id
     WHERE ts.id = $1 FOR UPDATE OF s`, [id],
  );
  const session = (await client.query<{
    id: string; semester_id: string; name: string; session_date: string;
    training_period: string; session_type: 'TRAINING' | 'TASK'; task_size: TaskSize | null;
    status: string; semester_status: string; finalized_at: string | null;
  }>(
    `SELECT ts.*, TO_CHAR(ts.session_date, 'YYYY-MM-DD') AS session_date, s.status AS semester_status
     FROM training_sessions ts JOIN semesters s ON s.id = ts.semester_id
     WHERE ts.id = $1 FOR UPDATE OF ts`, [id],
  )).rows[0];
  if (!session) throw new NotFoundException('场次不存在或已被删除');
  if (session.finalized_at) throw new BadRequestException('场次已封账，不能取消或彻底抹除');
  if (!['ACTIVE', 'REVIEW'].includes(session.semester_status)) {
    throw new BadRequestException('仅可取消或抹除进行中或结算复核学期的场次');
  }

  const isTask = session.session_type === 'TASK';
  const participants = isTask ? (await client.query<{ user_id: string }>(
    'SELECT user_id FROM training_session_participants WHERE session_id = $1 ORDER BY user_id FOR UPDATE', [id],
  )).rows : undefined;

  // The old workflow matched by date, even when a leave's recorded type was wrong.
  // Only absorb those requests when no other training can own that date.
  const leaves = (await client.query<{ id: string }>(
    `SELECT lr.* FROM leave_requests lr
     JOIN training_sessions ts ON ts.id = $1
     WHERE (lr.training_session_id = $1 OR ($5 = 'TRAINING' AND
       lr.training_session_id IS NULL AND lr.semester_id = $2
       AND lr.training_date = $3::date
       AND ${trainingAudienceSql('ts', 'lr.user_id')}
       AND NOT EXISTS (
         SELECT 1 FROM training_sessions other
         WHERE other.id <> $1 AND other.semester_id = $2 AND other.session_date = $3::date
           AND other.session_type = 'TRAINING'
           AND (other.status <> 'CANCELLED' OR $4 = 'CANCELLED')
           AND ${trainingAudienceSql('other', 'lr.user_id')}
       )
     )) ORDER BY lr.id FOR UPDATE OF lr`,
    [id, session.semester_id, session.session_date, session.status, session.session_type],
  )).rows;
  const leaveIds = leaves.map((row) => row.id);
  const cancellations = (await client.query<{ id: string }>(
    `SELECT * FROM leave_cancellation_requests WHERE leave_request_id = ANY($1::uuid[])
     ORDER BY id FOR UPDATE`, [leaveIds],
  )).rows;
  const attendance = (await client.query<{ id: string; score_points: string }>(
    'SELECT * FROM attendance_records WHERE session_id = $1 ORDER BY id FOR UPDATE', [id],
  )).rows;
  const scores = (await client.query<{ id: string; source_type: string; points: string }>(
    `SELECT e.* FROM score_events e
     WHERE ((e.source_type = 'leave_request' AND e.source_id = ANY($1::uuid[]))
         OR (e.source_type = 'attendance_record' AND e.source_id = ANY($2::uuid[])))
       AND e.points < 0 AND e.reversed_event_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM score_events reversal WHERE reversal.reversed_event_id = e.id)
     ORDER BY e.id FOR UPDATE OF e`, [leaveIds, attendance.map((row) => row.id)],
  )).rows;
  const refund = (type: string) => Number(scores.filter((row) => row.source_type === type)
    .reduce((sum, row) => sum - Number(row.points), 0).toFixed(2));
  const points = attendance.map((row) => Number(row.score_points));
  const pendingReward = Number(points.reduce((sum, value) => sum + Math.max(0, value), 0).toFixed(2));
  const pendingDeduction = Number(points.reduce((sum, value) => sum - Math.min(0, value), 0).toFixed(2));
  const preview = {
    sessionId: id, name: session.name, sessionDate: session.session_date, sessionType: session.session_type,
    trainingPeriod: session.training_period,
    leaveCount: leaves.length, cancellationCount: cancellations.length, attendanceCount: attendance.length,
    leaveRefundPoints: refund('leave_request'), attendanceRefundPoints: refund('attendance_record'),
    pendingDeduction,
    ...(isTask || pendingReward ? { pendingReward } : {}),
    ...(participants ? { taskSize: session.task_size, participantCount: participants.length } : {}),
    revision: createHash('sha256').update(JSON.stringify({ session, leaves, cancellations, attendance, scores, participants })).digest('hex'),
  };
  return { session, leaveIds, attendanceIds: attendance.map((row) => row.id), cancellationIds: cancellations.map((row) => row.id), scoreIds: scores.map((row) => row.id), preview };
}

export async function refundSessionScores(
  client: PoolClient, actorId: string, snapshot: Awaited<ReturnType<typeof sessionDeletionSnapshot>>,
  source: 'session_deletion' | 'session_cancellation',
) {
  const { session, scoreIds } = snapshot;
  // Preserve the original policy and exact numeric amount, with one compensating
  // event per outstanding deduction. Already reversed events never enter this set.
  await client.query(
    `INSERT INTO score_events(
       user_id, semester_id, source_type, source_id, event_type, points,
       description, policy_version, occurred_on, created_by, reversed_event_id, metadata
     ) SELECT e.user_id, e.semester_id, $4, e.source_id,
       CASE WHEN e.source_type = 'leave_request' THEN 'LEAVE_REVERSAL' ELSE 'ATTENDANCE_REVERSAL' END,
       -e.points, $5::text || CASE WHEN e.source_type = 'leave_request'
         THEN '，返还请假扣分' ELSE '，返还考勤扣分' END,
       e.policy_version, e.occurred_on, $2, e.id, $3::jsonb
     FROM score_events e WHERE e.id = ANY($1::uuid[])`,
    [scoreIds, actorId, JSON.stringify({ trainingSessionId: session.id, name: session.name, sessionDate: session.session_date }),
      source, session.session_type === 'TASK' ? '取消任务' : '取消训练'],
  );
}

export async function deleteAttendanceSession(
  client: PoolClient, actorId: string, snapshot: Awaited<ReturnType<typeof sessionDeletionSnapshot>>,
) {
  const { session, leaveIds, cancellationIds, attendanceIds, preview } = snapshot;
  await refundSessionScores(client, actorId, snapshot, 'session_deletion');
  const markers = await client.query(
    `DELETE FROM notification_reads
     WHERE (split_part(item_key, ':', 1) = 'leave' AND split_part(item_key, ':', 2) = ANY($1::text[]))
        OR (split_part(item_key, ':', 1) = 'leave-cancellation' AND split_part(item_key, ':', 2) = ANY($2::text[]))
        OR (split_part(item_key, ':', 1) = 'attendance' AND split_part(item_key, ':', 2) = ANY($3::text[]))`,
    [leaveIds, cancellationIds, attendanceIds],
  );
  // The existing foreign keys cascade approval assignments, attendance and published rosters.
  await client.query('DELETE FROM leave_cancellation_requests WHERE id = ANY($1::uuid[])', [cancellationIds]);
  await client.query('DELETE FROM leave_requests WHERE id = ANY($1::uuid[])', [leaveIds]);
  await client.query('DELETE FROM training_sessions WHERE id = $1', [session.id]);
  await client.query(
    `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
     VALUES ($1, 'attendance.session.delete', 'training_session', $2, $3::jsonb)`,
    [actorId, session.id, JSON.stringify({
      name: session.name, sessionDate: session.session_date, sessionType: session.session_type, trainingPeriod: session.training_period,
      semesterId: session.semester_id, previousStatus: session.status,
      leaveCount: preview.leaveCount, cancellationCount: preview.cancellationCount,
      attendanceCount: preview.attendanceCount, leaveRefundPoints: preview.leaveRefundPoints,
      attendanceRefundPoints: preview.attendanceRefundPoints, readMarkerCount: markers.rowCount,
      participantCount: preview.participantCount,
    })],
  );
  return {
    deletedLeaves: preview.leaveCount, deletedCancellations: preview.cancellationCount,
    deletedAttendance: preview.attendanceCount,
    ...(session.session_type === 'TASK' ? { deletedParticipants: preview.participantCount } : {}),
    leaveRefundPoints: preview.leaveRefundPoints, attendanceRefundPoints: preview.attendanceRefundPoints,
    message: session.session_type === 'TASK' ? '任务、发布名单及考勤记录已彻底抹除，待入账加减分已清除。'
      : `训练已彻底抹除，已移除 ${preview.leaveCount} 条请假、${preview.cancellationCount} 条销假和 ${preview.attendanceCount} 条考勤记录。清除待入账加分 ${preview.pendingReward ?? 0} 分、待入账扣分 ${preview.pendingDeduction} 分，返还原扣分 ${preview.leaveRefundPoints + preview.attendanceRefundPoints} 分。`,
  };
}
