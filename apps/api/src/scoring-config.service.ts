import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { DatabaseService } from './database.service';
import { CURRENT_POLICY_VERSION } from './scoring-policy';
import { defaultVolunteerPolicy, validateVolunteerPolicy, type VolunteerPolicy } from './volunteer-policy';
import { retainTrainingPeriods, TRAINING_MEMBER_CATEGORIES, validateTrainingDefaults } from './training-policy';
import { mergeScoreSections } from './score-settings';
import { revalueCurrent } from './score-recalculation';

@Injectable()
export class ScoringConfigService {
  constructor(private readonly db: DatabaseService) {}

  async get(semesterId: string, runner: Pick<DatabaseService, 'query'> = this.db) {
    const semester = (await runner.query<{id:string;name:string;status:string;closedAt:Date|null;baseHours:number;startsOn:string;endsOn:string}>(
      `SELECT id,name,status,closed_at AS "closedAt",base_volunteer_hours::float8 AS "baseHours",
      TO_CHAR(starts_on,'YYYY-MM-DD') AS "startsOn",TO_CHAR(ends_on,'YYYY-MM-DD') AS "endsOn"
      FROM semesters WHERE id=$1`, [semesterId])).rows[0];
    if (!semester) throw new NotFoundException('学期不存在');
    const saved = (await runner.query<{ version: string; config: VolunteerPolicy }>(
      'SELECT version,config FROM semester_scoring_policies WHERE semester_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1', [semesterId])).rows[0];
    const config = { ...defaultVolunteerPolicy(semester.baseHours), ...saved?.config };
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
    // This legacy endpoint accepts deduction amounts, not the signed editor format.
    const oldSpecial = previous.config.trainingDefaults.specialLeavePenalty;
    try { validateTrainingDefaults(defaults, oldSpecial.reserve < 0 || oldSpecial.other < 0); }
    catch (error) { throw new BadRequestException((error as Error).message); }
    return this.save(semesterId, actorId, expectedVersion, {
      ...previous.config, trainingDefaults: defaults,
      penalties: { ...previous.config.penalties, ...penalties },
    });
  }

  save(semesterId: string, actorId: string, expectedVersion: string, value: unknown) {
    return this.persist(semesterId, actorId, expectedVersion, { value });
  }

  saveSections(semesterId: string, actorId: string, expectedVersion: string, sections: Record<string, unknown>) {
    return this.persist(semesterId, actorId, expectedVersion, { sections });
  }

  private async persist(semesterId: string, actorId: string, expectedVersion: string,
    { value, sections }: { value: unknown; sections?: never } | { value?: never; sections: Record<string, unknown> }) {
    return this.db.transaction(async (client) => {
      const semester = (await client.query('SELECT status,is_active FROM semesters WHERE id=$1 FOR UPDATE', [semesterId])).rows[0];
      if (!semester) throw new NotFoundException('学期不存在');
      if (sections && !semester.is_active) throw new ConflictException('当前学期已切换，请重新读取设置');
      if (semester.status === 'CLOSED') throw new BadRequestException('已封账学期的配置已锁定');
      const previous = await this.get(semesterId, client);
      if (previous.version !== expectedVersion) throw new ConflictException('配置已被其他主席团成员修改，请刷新后再保存');
      let config: VolunteerPolicy;
      let candidate = value;
      if (sections) {
        try { candidate = mergeScoreSections(previous.config, sections); }
        catch (error) { throw new BadRequestException((error as Error).message); }
      } else if (value && typeof value === 'object' && !Array.isArray(value)) {
        const { trainingDefaults: incomingDefaults = previous.config.trainingDefaults, ...rest } = value as Record<string, unknown>;
        const existingProfiles = previous.config.trainingDefaults.byMemberCategory;
        // Older settings clients can still save the shared schedule after independent profiles are configured.
        const trainingDefaults = existingProfiles && incomingDefaults && typeof incomingDefaults === 'object'
          && !Array.isArray(incomingDefaults) && !Object.hasOwn(incomingDefaults, 'byMemberCategory')
          ? { ...incomingDefaults, byMemberCategory: existingProfiles } : incomingDefaults;
        const { taskRewards, taskExceptions, normalTrainingScores, specialTrainingReward, manualScores, achievementFactors } = previous.config;
        candidate = { taskRewards, ...(taskExceptions ? { taskExceptions } : {}), normalTrainingScores, specialTrainingReward,
          manualScores, achievementFactors, ...rest, trainingDefaults };
      }
      try {
        config = validateVolunteerPolicy(candidate);
        // Older clients may omit period choices and durations when editing another setting.
        retainTrainingPeriods(config.trainingDefaults, previous.config.trainingDefaults);
        for (const category of TRAINING_MEMBER_CATEGORIES) {
          const schedule = config.trainingDefaults.byMemberCategory?.[category];
          if (schedule) retainTrainingPeriods(schedule, previous.config.trainingDefaults.byMemberCategory?.[category]);
        }
      } catch (error) { throw new BadRequestException((error as Error).message); }
      const version = await this.insert(client, semesterId, config, actorId);
      await client.query('UPDATE semesters SET base_volunteer_hours=$2 WHERE id=$1', [semesterId, config.fullHours]);
      const recalculation = ['ACTIVE', 'REVIEW'].includes(semester.status)
        ? await revalueCurrent(client, semesterId, actorId, version, previous.config, config)
        : { changedRecords: 0, skippedRecords: 0, awardedSpecialAttendances: 0 };
      await client.query(`INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,details)
        VALUES ($1,'scoring.policy.update','semester',$2,$3::jsonb)`, [actorId, semesterId, JSON.stringify({
          previousVersion: previous.version, version, config, ...recalculation, sections: sections && Object.keys(sections),
        })]);
      let message = '设置已保存';
      if (recalculation.changedRecords) message += `，本学期已更新 ${recalculation.changedRecords} 条计分记录`;
      if (recalculation.awardedSpecialAttendances) message += `，其中特殊训练补记${config.specialTrainingReward! > 0 ? '加分' : '减分'} ${recalculation.awardedSpecialAttendances} 条`;
      if (recalculation.skippedRecords) message += `。${recalculation.skippedRecords} 条历史依据不完整，保留原分值`;
      return { version, ...recalculation, message };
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
