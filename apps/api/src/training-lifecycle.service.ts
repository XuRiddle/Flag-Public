import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { assertNoManualIncident } from './deduction-duplicates';
import { DatabaseService } from './database.service';
import { ScoringConfigService } from './scoring-config.service';
import { hasPendingSessionLeaves, settleSession } from './session-settlement';
import { frozenTrainingRosterSql, trainingAudienceSql } from './training-audience';
import { outsideDeparturePeriodSql } from './member-departure';
import type { TrainingLeaveRule, TrainingPeriod } from './training-policy';
import type { MemberType } from './types';
import { snapshotLeavePoints, trainingLeaveRule } from './volunteer-policy';

interface SessionRow {
  id: string; semester_id: string; session_date: string; training_period: TrainingPeriod;
  name: string; status: string; session_type: string; finalized_at: string | null;
  semester_status: string; closed_at: string | null; created_by: string | null;
  leave_rule_snapshot: TrainingLeaveRule | null;
}

interface UnrecordedMember {
  id: string; member_type: MemberType; leave_type: string | null;
  leave_rule_snapshot: TrainingLeaveRule | null; reviewed_by: string | null;
}

const endOfTrainingDay = "((ts.session_date + 1)::timestamp AT TIME ZONE 'Asia/Shanghai')";
const autoCloseAt = "((ts.session_date + 4)::timestamp AT TIME ZONE 'Asia/Shanghai')";

@Injectable()
export class TrainingLifecycleService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(TrainingLifecycleService.name);
  private timer: ReturnType<typeof setInterval> | undefined;
  private running = false;
  private readonly failures = new Map<string, string>();

  constructor(private readonly db: DatabaseService, private readonly policies: ScoringConfigService) {}

  onApplicationBootstrap() {
    // Integration tests call runDue explicitly against their disposable database.
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => { void this.runDue(); }, 60_000);
    this.timer.unref();
    void this.runDue();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async runDue() {
    if (this.running) return;
    this.running = true;
    try {
      for (const mode of ['close', 'seal'] as const) {
        let cursor: string | null = null;
        while (true) {
          const rows: { rows: { id: string }[] } = await this.db.query<{ id: string }>(
            `SELECT ts.id FROM training_sessions ts JOIN semesters s ON s.id = ts.semester_id
             WHERE ts.session_type = 'TRAINING' AND ts.finalized_at IS NULL
               AND s.status IN ('ACTIVE', 'REVIEW')
               AND ($1::uuid IS NULL OR ts.id > $1::uuid)
               AND ${mode === 'close'
                ? `ts.status IN ('PLANNED', 'OPEN') AND ${autoCloseAt} <= NOW()`
                : `ts.status = 'CLOSED' AND ts.closed_at <= NOW() - INTERVAL '7 days'
                   AND ${endOfTrainingDay} <= NOW()`}
             ORDER BY ts.id LIMIT 100`, [cursor],
          );
          if (!rows.rows.length) break;
          for (const row of rows.rows) await this.process(row.id, mode);
          cursor = rows.rows[rows.rows.length - 1].id;
        }
      }
    } catch (error) {
      this.logger.error(`训练场次定时检查失败：${(error as Error).message}`);
    } finally {
      this.running = false;
    }
  }

  private async process(id: string, mode: 'close' | 'seal') {
    const key = `${mode}:${id}`;
    try {
      const changed = await this.db.transaction(async (client) => {
        // Attendance, leave and semester writes use this same lock order.
        await client.query(`SELECT s.id FROM semesters s JOIN training_sessions ts ON ts.semester_id = s.id
          WHERE ts.id = $1 FOR UPDATE OF s`, [id]);
        const session = (await client.query<SessionRow>(
          `SELECT ts.*, TO_CHAR(ts.session_date, 'YYYY-MM-DD') AS session_date,
                  s.status AS semester_status
           FROM training_sessions ts JOIN semesters s ON s.id = ts.semester_id
           WHERE ts.id = $1 FOR UPDATE OF ts`, [id],
        )).rows[0];
        if (!session || session.session_type !== 'TRAINING' || session.finalized_at
          || !['ACTIVE', 'REVIEW'].includes(session.semester_status)) return false;
        const due = await client.query<{ due: boolean }>(
          mode === 'close'
            ? `SELECT ${autoCloseAt} <= NOW() AS due FROM training_sessions ts WHERE ts.id = $1`
            : `SELECT ts.closed_at <= NOW() - INTERVAL '7 days'
                AND ${endOfTrainingDay} <= NOW() AS due FROM training_sessions ts WHERE ts.id = $1`, [id],
        );
        if (!due.rows[0]?.due) return false;
        if (mode === 'close') {
          if (!['PLANNED', 'OPEN'].includes(session.status)) return false;
          await this.close(client, session);
        } else {
          if (session.status !== 'CLOSED' || !session.closed_at || await hasPendingSessionLeaves(client, id)) return false;
          await settleSession(client, id, null);
          await client.query(`INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
            VALUES (NULL, 'attendance.session.auto_finalize', 'training_session', $1, $2::jsonb)`,
          [id, JSON.stringify({ automatic: true, closedAt: session.closed_at })]);
        }
        return true;
      });
      if (changed) this.logger.log(`训练场次已自动${mode === 'close' ? '保存并关闭' : '封账'}：${id}`);
      this.failures.delete(key);
    } catch (error) {
      const message = (error as Error).message;
      if (this.failures.get(key) !== message) this.logger.warn(`训练场次自动${mode === 'close' ? '关闭' : '封账'}失败 ${id}：${message}`);
      this.failures.set(key, message);
    }
  }

  private async close(client: PoolClient, session: SessionRow) {
    const ambiguous = await client.query(
      `SELECT 1 FROM leave_requests lr JOIN training_sessions ts ON ts.id = $1
       WHERE lr.semester_id = ts.semester_id AND lr.training_date = ts.session_date
         AND lr.training_session_id IS NULL AND lr.status = 'APPROVED'
         AND ${trainingAudienceSql('ts', 'lr.user_id')}
         AND EXISTS (SELECT 1 FROM training_sessions other
           WHERE other.id <> ts.id AND other.semester_id = ts.semester_id
             AND other.session_date = ts.session_date AND other.session_type = 'TRAINING'
             AND other.status <> 'CANCELLED' AND ${trainingAudienceSql('other', 'lr.user_id')})
       LIMIT 1`, [session.id],
    );
    if (ambiguous.rowCount) throw new Error('存在同日归属不明确的旧版已批准请假，请先核对场次关联');
    const policy = await this.policies.get(session.semester_id, client);
    const members = await client.query<UnrecordedMember>(
      `SELECT u.id, sm.member_type, approved.leave_type, approved.leave_rule_snapshot, approved.reviewed_by
       FROM training_sessions ts
       JOIN semester_memberships sm ON sm.semester_id = ts.semester_id
       JOIN users u ON u.id = sm.user_id
       LEFT JOIN attendance_records ar ON ar.session_id = ts.id AND ar.user_id = u.id
       LEFT JOIN LATERAL (
         SELECT lr.leave_type, lr.leave_rule_snapshot, lr.reviewed_by
         FROM leave_requests lr WHERE lr.user_id = u.id AND lr.status = 'APPROVED'
           AND (lr.training_session_id = ts.id OR
             (lr.training_session_id IS NULL AND lr.semester_id = ts.semester_id
               AND lr.training_date = ts.session_date))
         ORDER BY (lr.training_session_id = ts.id) DESC, lr.updated_at DESC LIMIT 1
       ) approved ON TRUE
       WHERE ts.id = $1 AND ar.id IS NULL
         AND (${frozenTrainingRosterSql('ts')} OR (sm.is_active = TRUE AND u.is_active = TRUE
           AND sm.member_type IN ('reserve_first', 'reserve_second', 'formal')
           AND (u.joined_on IS NULL OR u.joined_on <= ts.session_date)
           AND (u.left_on IS NULL OR u.left_on >= ts.session_date)))
         AND ${trainingAudienceSql('ts', 'u.id')} AND ${outsideDeparturePeriodSql('ts', 'u.id', true)}
       ORDER BY u.id`, [session.id],
    );
    let defaultedCount = 0;
    for (const member of members.rows) {
      const approved = Boolean(member.leave_type);
      const rule = approved
        ? member.leave_rule_snapshot ?? session.leave_rule_snapshot
          ?? trainingLeaveRule(policy.config, policy.version, session.training_period)
        : null;
      const points = rule ? snapshotLeavePoints(rule, member.member_type, member.leave_type!) : 0;
      if (points) await assertNoManualIncident(client, session.semester_id, member.id, session.session_date, 'TRAINING');
      await client.query(
        `INSERT INTO attendance_records(session_id, user_id, status, notes, recorded_by,
           score_points, policy_version, notified_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (session_id, user_id) DO NOTHING`,
        [session.id, member.id, approved ? 'LEAVE_APPROVED' : 'PRESENT',
          approved ? '请假审批自动同步' : '到期自动保存，未人工登记，默认正常出勤',
          session.created_by ?? member.reviewed_by ?? member.id, points, rule?.version ?? policy.version,
          approved ? new Date() : null],
      );
      defaultedCount++;
    }
    await client.query(`UPDATE training_sessions SET status = 'CLOSED', closed_at = NOW(),
      updated_at = NOW(), revision = revision + 1 WHERE id = $1`, [session.id]);
    await client.query(`INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
      VALUES (NULL, 'attendance.session.auto_close', 'training_session', $1, $2::jsonb)`,
    [session.id, JSON.stringify({ automatic: true, defaultedCount })]);
  }
}
