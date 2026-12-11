import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { DatabaseService } from './database.service';
import { CURRENT_POLICY_VERSION } from './scoring-policy';
import { defaultVolunteerPolicy, validateVolunteerPolicy, type VolunteerPolicy } from './volunteer-policy';
import { defaultTrainingInfo } from './training-policy';
import { defaultTaskRewards } from './task-policy';
import { awardSpecialTrainingAttendance } from './special-training-reward';

@Injectable()
export class ScoringConfigService {
  constructor(private readonly db: DatabaseService) {}

  async get(semesterId: string, runner: Pick<DatabaseService, 'query'> = this.db) {
    const semester = (await runner.query(`SELECT id,name,status,closed_at AS "closedAt",base_volunteer_hours::float8 AS "baseHours",
      TO_CHAR(starts_on,'YYYY-MM-DD') AS "startsOn",TO_CHAR(ends_on,'YYYY-MM-DD') AS "endsOn"
      FROM semesters WHERE id=$1`, [semesterId])).rows[0];
    if (!semester) throw new NotFoundException('学期不存在');
    const saved = (await runner.query<{ version: string; config: VolunteerPolicy }>(
      'SELECT version,config FROM semester_scoring_policies WHERE semester_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1', [semesterId])).rows[0];
    const config = saved ? { ...saved.config, trainingDefaults: saved.config.trainingDefaults ?? defaultTrainingInfo(),
      taskRewards: saved.config.taskRewards ?? defaultTaskRewards(),
      specialTrainingReward: saved.config.specialTrainingReward ?? null } : defaultVolunteerPolicy(semester.baseHours);
    return { semester, version: saved?.version ?? CURRENT_POLICY_VERSION, config };
  }

  async current() {
    const current = (await this.db.query<{ id: string }>('SELECT id FROM semesters WHERE is_active=TRUE')).rows[0];
    if (!current) throw new BadRequestException('当前没有启用的学期');
    return this.get(current.id);
  }

  async saveTraining(semesterId: string, actorId: string, expectedVersion: string, defaults: unknown, penalties: unknown) {
    const previous = await this.get(semesterId);
    if (previous.version !== expectedVersion) throw new ConflictException('配置已更新，请重新读取后保存');
    if (!penalties || typeof penalties !== 'object' || Array.isArray(penalties)
      || Object.keys(penalties).length !== 2 || !Object.hasOwn(penalties, 'WEEKDAY_LEAVE') || !Object.hasOwn(penalties, 'WEEKEND_LEAVE')) throw new BadRequestException('请填写小训练和大训练的请假扣分');
    return this.save(semesterId, actorId, expectedVersion, {
      ...previous.config, trainingDefaults: defaults,
      penalties: { ...previous.config.penalties, ...penalties },
    });
  }

  async save(semesterId: string, actorId: string, expectedVersion: string, value: unknown) {
    return this.db.transaction(async (client) => {
      const semester = (await client.query('SELECT status FROM semesters WHERE id=$1 FOR UPDATE', [semesterId])).rows[0];
      if (!semester) throw new NotFoundException('学期不存在');
      if (semester.status === 'CLOSED') throw new BadRequestException('已封账学期的配置已锁定');
      const previous = await this.get(semesterId, client);
      if (previous.version !== expectedVersion) throw new ConflictException('配置已被其他主席团成员修改，请刷新后再保存');
      let config: VolunteerPolicy;
      const candidate = value && typeof value === 'object' && !Array.isArray(value)
        ? { trainingDefaults: previous.config.trainingDefaults, taskRewards: previous.config.taskRewards,
          specialTrainingReward: previous.config.specialTrainingReward, ...value } : value;
      try { config = validateVolunteerPolicy(candidate); } catch (error) { throw new BadRequestException((error as Error).message); }
      const version = await this.insert(client, semesterId, config, actorId);
      await client.query('UPDATE semesters SET base_volunteer_hours=$2 WHERE id=$1', [semesterId, config.fullHours]);
      const awardedSpecialAttendances = await awardSpecialTrainingAttendance(client, {
        semesterId, actorId, points: config.specialTrainingReward, version,
      });
      await client.query(`INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,details)
        VALUES ($1,'scoring.policy.update','semester',$2,$3::jsonb)`, [actorId, semesterId, JSON.stringify({
          previousVersion: previous.version, version, config, awardedSpecialAttendances,
        })]);
      return { version, message: awardedSpecialAttendances
        ? `配置已生效，已为 ${awardedSpecialAttendances} 条特殊训练正常出勤补记加分` : '志愿时长配置已生效' };
    });
  }

  private async insert(client: Pick<DatabaseService, 'query'>, semesterId: string, config: VolunteerPolicy, actorId: string | null) {
    const version = `cfg-${randomUUID()}`;
    await client.query('INSERT INTO semester_scoring_policies(semester_id,version,config,created_by) VALUES ($1,$2,$3::jsonb,$4)', [semesterId, version, JSON.stringify(config), actorId]);
    return version;
  }

  async inherit(client: PoolClient, sourceId: string | null, targetId: string, fullHours: number, actorId: string) {
    if (!sourceId) return;
    const previous = await this.get(sourceId, client);
    await this.insert(client, targetId, { ...previous.config, fullHours }, actorId);
  }
}
