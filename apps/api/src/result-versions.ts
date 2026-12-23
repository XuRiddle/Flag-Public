import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { DatabaseService } from './database.service';
import type { ScoreSummary } from './scoring-summary.service';
import { scoringChanges, type ScoreChange } from './score-recalculation';
import { calculateVolunteer, roundScore, type VolunteerPolicy } from './volunteer-policy';

export interface ResultRevision {
  id: string;
  number: number;
  policyVersion: string;
  changedMembers: number;
  createdAt: Date;
}
type Totals = ReturnType<typeof calculateVolunteer> & { addition: number; deduction: number };
export interface Edition {
  revisions: ResultRevision[];
  revisionId: string;
  config?: VolunteerPolicy;
  results?: Record<string, Totals>;
  adjustments: ScoreChange[];
}

export async function readEdition(db: Pick<DatabaseService,'query'>, term: string, requested?: string): Promise<Edition> {
  const revisions = (await db.query<ResultRevision>(`SELECT id,edition AS number,policy_version AS "policyVersion",
    changed_members AS "changedMembers", created_at AS "createdAt"
    FROM semester_result_versions WHERE semester_id=$1 ORDER BY edition DESC`,[term])).rows;
  const revisionId = requested ?? revisions[0]?.id ?? 'original';
  if (revisionId === 'original') return { revisions, revisionId, adjustments: [] };
  if (!revisions.some(r => r.id === revisionId)) throw new NotFoundException('该学期没有此结算版本');
  const {rows:[version]} = await db.query<Pick<Edition,'results'|'config'|'adjustments'>>(
    'SELECT policy_snapshot AS config, results, adjustments FROM semester_result_versions WHERE semester_id=$1 AND id=$2',
    [term,revisionId]);
  if (!version) throw new NotFoundException('结算版本不存在');
  return { ...version, revisions, revisionId };
}

// Always start with the untouched original settlement. Remove each original
// signed contribution from its own column, then include its replacement.
export function adjustedTotals(original: ScoreSummary[], policy: VolunteerPolicy, changes: ScoreChange[]) {
  const adjustments = new Map<string, { plus: number; minus: number }>();
  for (const row of changes) {
    const diff = adjustments.get(row.userId) ?? {plus:0, minus:0};
    diff.plus += Math.max(0,row.points) - Math.max(0,row.original);
    diff.minus += Math.min(0,row.points) - Math.min(0,row.original);
    adjustments.set(row.userId, diff);
  }
  const results: Record<string, Totals> = {};
  for (const member of original) {
    const diff = adjustments.get(member.id);
    const addition = roundScore(member.addition + (diff?.plus ?? 0));
    const deduction = roundScore(member.deduction + (diff?.minus ?? 0));
    results[member.id] = { addition, deduction,
      ...calculateVolunteer(policy, member.memberType, member.college, addition+deduction) };
  }
  return results;
}

export async function planEdition(client: PoolClient, actorId: string, target: string, original: ScoreSummary[],
  source: { semester: {id:string;name:string}; config: VolunteerPolicy; version:string }) {
  if (!original.length) throw new BadRequestException('该学期没有原始结算记录');
  const latest = await readEdition(client,target);
  const {changes,skippedRecords} = await scoringChanges(client,target,source.config,true);
  const results = adjustedTotals(original, source.config, changes);
  const rows = [];
  let oldHours = 0, newHours = 0;
  const previous = new Map(latest.adjustments.map(row=>[row.key,row.points]));
  let changedRecords = 0;
  for (const change of changes) {
    if (previous.get(change.key) !== change.points) changedRecords++;
    previous.delete(change.key);
  }
  changedRecords += previous.size;
  for (const member of original) {
    const before = latest.results?.[member.id] ?? member;
    const after = results[member.id];
    oldHours += before.volunteerHours;
    newHours += after.volunteerHours;
    if (before.score !== after.score || before.volunteerHours !== after.volunteerHours ||
        before.addition !== after.addition || before.deduction !== after.deduction ||
        before.coefficient !== after.coefficient || before.baseHours !== after.baseHours || before.baseScore !== after.baseScore) {
      rows.push({id:member.id,displayName:member.displayName,username:member.username,
        oldScore:before.score,newScore:after.score,oldHours:before.volunteerHours,newHours:after.volunteerHours});
    }
  }
  const token = createHash('sha256').update(JSON.stringify([
    actorId,target,source.semester.id,source.version,latest.revisionId,results,changes,skippedRecords,
  ])).digest('hex');
  const preview = {token,policyVersion:source.version,sourceName:source.semester.name,changedRecords,changedMembers:rows.length,
    skippedRecords,oldHours:roundScore(oldHours),newHours:roundScore(newHours),rows};
  return { preview, results, changes, number:(latest.revisions[0]?.number ?? 0)+1 };
}

export async function storeEdition(client: PoolClient, actorId: string, target: string,
  source: { semester: {id:string}; config: VolunteerPolicy; version:string },
  plan: Awaited<ReturnType<typeof planEdition>>, token: string) {
  if (plan.preview.token !== token) throw new ConflictException('制度或结算结果已更新，请重新预览');
  const {changedRecords,changedMembers,skippedRecords,oldHours,newHours}=plan.preview;
  if (!changedMembers && !changedRecords) throw new ConflictException('与最新结算结果一致，无需生成重复版本');
  const {rows:[row]} = await client.query<{id:string}>(`INSERT INTO semester_result_versions
    (semester_id,edition,source_semester_id,policy_version,policy_snapshot,results,adjustments,
     changed_members,changed_records,skipped_records,created_by)
    VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7::jsonb,$8,$9,$10,$11) RETURNING id`,
    [target,plan.number,source.semester.id,source.version,JSON.stringify(source.config),JSON.stringify(plan.results),
      JSON.stringify(plan.changes),changedMembers,changedRecords,skippedRecords,actorId]);
  await client.query(`INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,details)
    VALUES ($1,'semester.recalculate','semester',$2,$3::jsonb)`, [actorId,target,JSON.stringify({
      revisionId:row.id,edition:plan.number,sourceSemesterId:source.semester.id,policyVersion:source.version,
      changedMembers,changedRecords,skippedRecords,oldHours,newHours,
    })]);
  return { revisionId:row.id,message:`已生成第 ${plan.number} 版结算结果，原始结算和历次版本已保留` };
}
