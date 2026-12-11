import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, NotFoundException,
  Post, Put, Query, UseGuards } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { AppAuthGuard, CurrentUser } from './auth';
import { AssetBorrowPolicyService, BORROW_DUTY_GROUPS, BORROW_MEMBER_TYPES,
  decideBorrowEligibility, type BorrowMember, type BorrowMode, type BorrowPolicyRecord } from './asset-borrow-policy.service';
import { DatabaseService } from './database.service';
import { assetPermissions } from './asset-permissions-policy';
import type { AuthUser } from './types';

interface PolicyInput {
  categoryId: string;
  variantId?: string | null;
  mode: BorrowMode | 'INHERIT';
  allowedMemberTypes?: string[];
  allowedDutyGroups?: string[];
  allowedPositionCodes?: string[];
  exceptions?: Array<{ userId: string; effect: 'ALLOW' | 'DENY'; expiresAt?: string | null }>;
  reason?: string;
}

interface BatchTarget { categoryId: string; variantId?: string | null }
interface BatchInput { targets: BatchTarget[]; action: 'PAUSE' | 'RESUME'; reason?: string; expectedRevision?: string }
interface BatchChange { categoryId: string; variantId: string | null; categoryName: string; variantLabel: string | null;
  before: BorrowPolicyRecord | null; mode: BorrowMode | 'INHERIT'; resumeMode: BorrowMode | 'INHERIT'; changed: boolean }

export function normalizeBatchPolicy(input: BatchInput) {
  if (!input || !['PAUSE', 'RESUME'].includes(input.action) || !Array.isArray(input.targets)
    || input.targets.length === 0 || input.targets.length > 500
    || input.targets.some((target) => !target || !isUUID(target.categoryId)
      || target.variantId != null && !isUUID(target.variantId))) throw new BadRequestException('请选择有效的类别或规格，单次最多 500 项');
  const targets = input.targets.map((target) => ({ categoryId: target.categoryId, variantId: target.variantId ?? null }));
  if (new Set(targets.map((target) => `${target.categoryId}:${target.variantId ?? ''}`)).size !== targets.length) {
    throw new BadRequestException('批量借用规则中存在重复目标');
  }
  if (input.reason !== undefined && (typeof input.reason !== 'string' || input.reason.trim().length > 300)) throw new BadRequestException('修改原因最多填写 300 字');
  return { targets: targets.sort((a, b) => a.categoryId.localeCompare(b.categoryId) || (a.variantId ?? '').localeCompare(b.variantId ?? '')),
    action: input.action, reason: input.reason?.trim() || null };
}

function normalizePolicy(input: PolicyInput, saving: boolean) {
  if (!input || !isUUID(input.categoryId)
    || (input.variantId !== undefined && input.variantId !== null && !isUUID(input.variantId))) {
    throw new BadRequestException('请选择有效的物资类别和规格');
  }
  if (!['OPEN', 'RESTRICTED', 'PAUSED', 'INHERIT'].includes(input.mode)
    || (input.mode === 'INHERIT' && !input.variantId)) {
    throw new BadRequestException('借用范围设置无效');
  }
  const memberTypes = input.allowedMemberTypes ?? [];
  const dutyGroups = input.allowedDutyGroups ?? [];
  const positionCodes = input.allowedPositionCodes ?? [];
  const exceptions = input.exceptions ?? [];
  if (!Array.isArray(memberTypes) || memberTypes.some((item) => !BORROW_MEMBER_TYPES.includes(item as typeof BORROW_MEMBER_TYPES[number]))
    || new Set(memberTypes).size !== memberTypes.length
    || !Array.isArray(dutyGroups) || dutyGroups.some((item) => !BORROW_DUTY_GROUPS.includes(item as typeof BORROW_DUTY_GROUPS[number]))
    || new Set(dutyGroups).size !== dutyGroups.length
    || !Array.isArray(positionCodes) || positionCodes.length > 100
    || positionCodes.some((item) => typeof item !== 'string' || !/^[A-Z0-9_]{1,40}$/.test(item))
    || new Set(positionCodes).size !== positionCodes.length
    || !Array.isArray(exceptions) || exceptions.length > 500) {
    throw new BadRequestException('允许借用的身份、组别、职务或个人名单无效');
  }
  const seen = new Set<string>();
  for (const item of exceptions) {
    if (!item || !isUUID(item.userId) || !['ALLOW', 'DENY'].includes(item.effect)
      || seen.has(item.userId)) {
      throw new BadRequestException('个人例外名单含无效或重复的队员');
    }
    seen.add(item.userId);
    if (item.expiresAt && (typeof item.expiresAt !== 'string'
      || !Number.isFinite(Date.parse(item.expiresAt))
      || Date.parse(item.expiresAt) <= Date.now())) {
      throw new BadRequestException('临时权限到期时间必须晚于当前时间');
    }
  }
  if (input.mode === 'RESTRICTED' && !memberTypes.length && !dutyGroups.length && !positionCodes.length
    && !exceptions.some((item) => item.effect === 'ALLOW')) {
    throw new BadRequestException('指定范围内至少选择一种身份、组别、职务或允许借用的队员；如要全部停借，请选择暂停借用');
  }
  if (saving && input.reason !== undefined
    && (typeof input.reason !== 'string' || input.reason.trim().length > 300)) {
    throw new BadRequestException('修改原因最多填写 300 字');
  }
  return {
    memberTypes: input.mode === 'INHERIT' ? [] : memberTypes,
    dutyGroups: input.mode === 'INHERIT' ? [] : dutyGroups,
    positionCodes: input.mode === 'INHERIT' ? [] : positionCodes,
    exceptions: input.mode === 'INHERIT' ? [] : exceptions,
    reason: typeof input.reason === 'string' ? input.reason.trim() || null : null,
  };
}

async function validatePositionCodes(client: PoolClient, codes: string[]) {
  if (!codes.length) return;
  const result = await client.query('SELECT code FROM organization_positions WHERE code=ANY($1::varchar[]) FOR SHARE',[codes]);
  if (result.rows.length !== codes.length) throw new BadRequestException('部分职务已不存在，请重新选择。');
}

function validateExceptionMembers(exceptions: Array<{ userId: string }>, members: BorrowMember[]) {
  const memberIds = new Set(members.map((member) => member.id));
  if (exceptions.some((exception) => !memberIds.has(exception.userId))) {
    throw new BadRequestException('个人例外仅能选择当前学期的在队成员');
  }
}

@Controller('assets/borrow-policies')
@UseGuards(AppAuthGuard)
export class AssetBorrowPolicyController {
  constructor(
    private readonly db: DatabaseService,
    private readonly policy: AssetBorrowPolicyService,
  ) {}

  @Get()
  async list(@CurrentUser() user: AuthUser) {
    await this.policy.assertCanManage(user);
    return this.db.transaction(async (client) => ({
      policies: await this.policy.policies(client),
      members: await this.policy.activeMembers(client),
    }));
  }

  @Get('eligibility')
  async borrowerEligibility(@CurrentUser() user: AuthUser, @Query('username') username: string) {
    if (!assetPermissions(user).canDirectIssue) {
      throw new ForbiddenException('当前账号无权查询代办借用资格');
    }
    if (!username?.trim()) throw new BadRequestException('请选择借用人');
    return this.db.transaction(async (client) => {
      const borrower = await client.query<{ id: string }>(
        'SELECT id FROM users WHERE username = $1 AND is_active = TRUE', [username.trim()],
      );
      if (!borrower.rows[0]) throw new NotFoundException('未找到借用人账号');
      const variants = await client.query<{ id: string }>(
        `SELECT variant.id FROM asset_variants variant
         JOIN asset_categories category ON category.id = variant.category_id
         WHERE variant.is_active = TRUE AND category.is_active = TRUE
           AND category.tracking_mode <> 'CONSUMABLE'`,
      );
      const access = await this.policy.eligibilityForUser(client, borrower.rows[0].id,
        variants.rows.map((item) => item.id));
      return Object.fromEntries(access);
    });
  }

  private async prepareBatch(client: PoolClient, input: BatchInput, saving: boolean) {
    const next = normalizeBatchPolicy(input);
    const ids = [...new Set(next.targets.map((target) => target.categoryId))].sort();
    const categories = (await client.query<{ id: string; name: string; tracking_mode: string }>(
      `SELECT id, name, tracking_mode FROM asset_categories WHERE id = ANY($1::uuid[]) AND is_active = TRUE
       ORDER BY id FOR ${saving ? 'UPDATE' : 'SHARE'}`, [ids])).rows;
    if (categories.length !== ids.length) throw new NotFoundException('所选类别已删除，请刷新后重试');
    if (categories.some((category) => category.tracking_mode === 'CONSUMABLE')) throw new BadRequestException('消耗品不适用借用权限');
    const variants = (await client.query<{ id: string; category_id: string; label: string }>(
      'SELECT id, category_id, label FROM asset_variants WHERE category_id = ANY($1::uuid[]) AND is_active = TRUE ORDER BY id', [ids])).rows;
    if (next.targets.some((target) => target.variantId && !variants.some((variant) => variant.id === target.variantId && variant.category_id === target.categoryId))) {
      throw new NotFoundException('所选规格不存在或已删除，请刷新后重试');
    }
    const existing = (await this.policy.policies(client)).filter((policy) => ids.includes(policy.categoryId));
    const targets = new Map(next.targets.map((target) => [`${target.categoryId}:${target.variantId ?? ''}`, target]));
    // An entire-category toggle includes explicit overrides; inherit-only variants stay inherited.
    for (const target of next.targets.filter((item) => !item.variantId)) {
      for (const override of existing.filter((policy) => policy.categoryId === target.categoryId && policy.variantId
        && variants.some((variant) => variant.id === policy.variantId))) {
        targets.set(`${override.categoryId}:${override.variantId}`, { categoryId: override.categoryId, variantId: override.variantId });
      }
    }
    const changes: BatchChange[] = [...targets.values()].map((target) => {
      const before = existing.find((policy) => policy.categoryId === target.categoryId && policy.variantId === target.variantId) ?? null;
      const mode = next.action === 'PAUSE' ? 'PAUSED' : before?.mode === 'PAUSED' ? before.resumeMode : before?.mode ?? 'INHERIT';
      return { ...target, categoryName: categories.find((category) => category.id === target.categoryId)!.name,
        variantLabel: variants.find((variant) => variant.id === target.variantId)?.label ?? null, before, mode,
        resumeMode: before?.mode === 'PAUSED' ? before.resumeMode : before?.mode ?? (target.variantId ? 'INHERIT' : 'OPEN'),
        changed: next.action === 'PAUSE' ? before?.mode !== 'PAUSED' : before?.mode === 'PAUSED' };
    });
    const revision = createHash('sha256').update(JSON.stringify({ targets: next.targets, action: next.action, categories, variants, existing })).digest('hex');
    return { next, changes, existing, revision };
  }

  @Post('batch/preview')
  async previewBatch(@CurrentUser() user: AuthUser, @Body() input: BatchInput) {
    await this.policy.assertCanManage(user);
    return this.db.transaction(async (client) => {
      const batch = await this.prepareBatch(client, input, false), members = await this.policy.activeMembers(client);
      const after = new Map(batch.existing.map((policy) => [`${policy.categoryId}:${policy.variantId ?? ''}`, policy]));
      for (const change of batch.changes.filter((item) => item.changed)) {
        const key = `${change.categoryId}:${change.variantId ?? ''}`;
        if (change.mode === 'INHERIT') after.delete(key);
        else after.set(key, { ...(change.before ?? { id: '', categoryId: change.categoryId, variantId: change.variantId,
          allowedMemberTypes: [], allowedDutyGroups: [], allowedPositionCodes: [], exceptions: [] }),
          mode: change.mode, resumeMode: change.resumeMode });
      }
      const ruleFor = (categoryId: string, variantId: string | null) => after.get(`${categoryId}:${variantId ?? ''}`)
        ?? after.get(`${categoryId}:`) ?? { mode: 'OPEN' as const, allowedMemberTypes: [], allowedDutyGroups: [], allowedPositionCodes: [], exceptions: [] };
      const eligible = (categoryId: string, variantId: string | null, member: BorrowMember | null) => {
        const rule = ruleFor(categoryId, variantId);
        return decideBorrowEligibility(member, rule, rule.exceptions.find((item) => item.userId === member?.id)?.effect ?? null).allowed;
      };
      const requests = (await client.query<{ request_id: string; requester_id: string; category_id: string; variant_id: string; overview_group: string | null }>(
        `SELECT DISTINCT request.id AS request_id, request.requester_id, variant.category_id,
          variant.id AS variant_id, category.overview_group FROM asset_loan_requests request
          JOIN asset_loan_request_items item ON item.request_id = request.id
          JOIN asset_variants variant ON variant.id = item.variant_id
          JOIN asset_categories category ON category.id = variant.category_id
          WHERE request.status IN ('PENDING', 'APPROVED') AND variant.category_id = ANY($1::uuid[])`,
        [[...new Set(batch.next.targets.map((target) => target.categoryId))]])).rows;
      const byId = new Map(members.map((member) => [member.id, member]));
      const blocked = requests.filter((request) => batch.next.targets.some((target) => target.categoryId === request.category_id
        && (!target.variantId || target.variantId === request.variant_id))).filter((request) => {
        const member = byId.get(request.requester_id) ?? null;
        return request.overview_group !== '礼服' && !member?.specialAccess || !eligible(request.category_id, request.variant_id, member);
      });
      return { revision: batch.revision, memberCount: members.length, changedPolicyCount: batch.changes.filter((change) => change.changed).length,
        blockedRequestCount: new Set(blocked.map((request) => request.request_id)).size,
        targets: batch.changes.map((change) => ({ categoryId: change.categoryId, variantId: change.variantId,
          categoryName: change.categoryName, variantLabel: change.variantLabel, mode: change.mode, changed: change.changed,
          eligibleCount: members.filter((member) => eligible(change.categoryId, change.variantId, member)).length })) };
    });
  }

  @Put('batch')
  async saveBatch(@CurrentUser() user: AuthUser, @Body() input: BatchInput) {
    await this.policy.assertCanManage(user);
    if (!input || typeof input.expectedRevision !== 'string' || !/^[a-f0-9]{64}$/.test(input.expectedRevision)) throw new BadRequestException('请先预览批量设置的影响');
    const changedCount = await this.db.transaction(async (client) => {
      const batch = await this.prepareBatch(client, input, true);
      if (batch.revision !== input.expectedRevision) throw new ConflictException('借用规则已变化，请重新预览后保存');
      const changes = batch.changes.filter((change) => change.changed);
      for (const change of changes) {
        if (change.mode === 'INHERIT') {
          await client.query('DELETE FROM asset_borrow_policies WHERE id = $1', [change.before!.id]);
        } else if (change.before) {
          await client.query('UPDATE asset_borrow_policies SET mode = $1, resume_mode = $2, updated_by = $3, updated_at = NOW() WHERE id = $4',
            [change.mode, change.resumeMode, user.id, change.before.id]);
        } else {
          await client.query(`INSERT INTO asset_borrow_policies(category_id, variant_id, mode, resume_mode, updated_by)
            VALUES ($1, $2, $3, $4, $5)`, [change.categoryId, change.variantId, change.mode, change.resumeMode, user.id]);
        }
        await client.query(`INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
          VALUES ($1, 'asset.borrow_policy.update', 'asset_category', $2, $3::jsonb)`,
          [user.id, change.categoryId, JSON.stringify({ variantId: change.variantId, before: change.before,
            after: change.mode === 'INHERIT' ? null : { mode: change.mode, resumeMode: change.resumeMode },
            batchAction: batch.next.action, reason: batch.next.reason })]);
      }
      return changes.length;
    });
    return { message: `已批量${input.action === 'PAUSE' ? '暂停' : '恢复'} ${changedCount} 条借用规则；待出库申请会重新核验`, changedCount };
  }

  @Post('preview')
  async preview(@CurrentUser() user: AuthUser, @Body() input: PolicyInput) {
    await this.policy.assertCanManage(user);
    const next = normalizePolicy(input, false);
    return this.db.transaction(async (client) => {
      await validatePositionCodes(client,next.positionCodes);
      const category = await client.query<{ tracking_mode: string }>(
        'SELECT tracking_mode FROM asset_categories WHERE id = $1 AND is_active = TRUE', [input.categoryId],
      );
      if (!category.rows[0]) throw new NotFoundException('物资类别不存在');
      if (category.rows[0].tracking_mode === 'CONSUMABLE') {
        throw new BadRequestException('消耗品不适用借用权限');
      }
      if (input.variantId) {
        const variant = await client.query(
          'SELECT 1 FROM asset_variants WHERE id = $1 AND category_id = $2 AND is_active = TRUE',
          [input.variantId, input.categoryId],
        );
        if (!variant.rowCount) throw new NotFoundException('物资规格不存在');
      }
      const existing = await this.policy.policies(client);
      const inherited = existing.find((item) => item.categoryId === input.categoryId && !item.variantId);
      const rule = input.mode === 'INHERIT'
        ? inherited ?? { mode: 'OPEN' as const, allowedMemberTypes: [], allowedDutyGroups: [],
          allowedPositionCodes: [], exceptions: [] }
        : { mode: input.mode, allowedMemberTypes: next.memberTypes,
          allowedDutyGroups: next.dutyGroups, allowedPositionCodes: next.positionCodes,
          exceptions: next.exceptions };
      const members = await this.policy.activeMembers(client);
      validateExceptionMembers(next.exceptions, members);
      const exceptionMap = new Map(rule.exceptions.map((item) => [item.userId, item.effect]));
      const eligibleCount = members.filter((member) => decideBorrowEligibility(member, rule,
        exceptionMap.get(member.id) ?? null).allowed).length;
      const requests = await client.query<{ request_id: string; requester_id: string; overview_group: string | null }>(
        `SELECT DISTINCT request.id AS request_id, request.requester_id, category.overview_group
         FROM asset_loan_requests request
         JOIN asset_loan_request_items item ON item.request_id = request.id
         JOIN asset_variants variant ON variant.id = item.variant_id
         JOIN asset_categories category ON category.id = variant.category_id
         LEFT JOIN asset_borrow_policies override_policy ON override_policy.variant_id = variant.id
         WHERE request.status IN ('PENDING', 'APPROVED')
           AND variant.category_id = $1
           AND ($2::uuid IS NOT NULL AND variant.id = $2
             OR $2::uuid IS NULL AND override_policy.id IS NULL)`,
        [input.categoryId, input.variantId ?? null],
      );
      const byId = new Map(members.map((member) => [member.id, member]));
      const blockedRequestCount = new Set(requests.rows.filter((request) =>
        request.overview_group !== '礼服' && !byId.get(request.requester_id)?.specialAccess
        || !decideBorrowEligibility(
        byId.get(request.requester_id) ?? null, rule,
        exceptionMap.get(request.requester_id) ?? null,
      ).allowed).map((request) => request.request_id)).size;
      return { eligibleCount, memberCount: members.length, blockedRequestCount };
    });
  }

  @Put()
  async save(@CurrentUser() user: AuthUser, @Body() input: PolicyInput) {
    await this.policy.assertCanManage(user);
    const next = normalizePolicy(input, true);
    await this.db.transaction(async (client) => {
      await validatePositionCodes(client,next.positionCodes);
      const category = await client.query<{ tracking_mode: string }>(
        'SELECT tracking_mode FROM asset_categories WHERE id = $1 AND is_active = TRUE FOR UPDATE',
        [input.categoryId],
      );
      if (!category.rows[0]) throw new NotFoundException('物资类别不存在');
      if (category.rows[0].tracking_mode === 'CONSUMABLE') {
        throw new BadRequestException('消耗品不适用借用权限');
      }
      if (input.variantId) {
        const variant = await client.query(
          'SELECT 1 FROM asset_variants WHERE id = $1 AND category_id = $2 AND is_active = TRUE',
          [input.variantId, input.categoryId],
        );
        if (!variant.rowCount) throw new NotFoundException('物资规格不存在');
      }
      const existing = (await this.policy.policies(client)).find((item) =>
        item.categoryId === input.categoryId && item.variantId === (input.variantId ?? null));
      const before = existing ? { mode: existing.mode, allowedMemberTypes: existing.allowedMemberTypes,
        allowedDutyGroups: existing.allowedDutyGroups, allowedPositionCodes: existing.allowedPositionCodes,
        exceptions: existing.exceptions } : null;
      const resumeMode = input.mode === 'PAUSED'
        ? existing?.mode === 'PAUSED' ? existing.resumeMode : existing?.mode ?? (input.variantId ? 'INHERIT' : 'OPEN')
        : input.mode;
      let policyId: string | null = existing?.id ?? null;
      if (input.mode === 'INHERIT') {
        if (policyId) await client.query('DELETE FROM asset_borrow_policies WHERE id = $1', [policyId]);
      } else {
        if (policyId) {
          await client.query(
            `UPDATE asset_borrow_policies SET mode = $1, allowed_member_types = $2,
               allowed_duty_groups = $3, allowed_position_codes = $4,
               updated_by = $5, resume_mode = $7, updated_at = NOW() WHERE id = $6`,
            [input.mode, next.memberTypes, next.dutyGroups, next.positionCodes, user.id, policyId, resumeMode],
          );
        } else {
          const created = await client.query<{ id: string }>(
            `INSERT INTO asset_borrow_policies(category_id, variant_id, mode,
               allowed_member_types, allowed_duty_groups, allowed_position_codes, updated_by, resume_mode)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
            [input.categoryId, input.variantId ?? null, input.mode,
              next.memberTypes, next.dutyGroups, next.positionCodes, user.id, resumeMode],
          );
          policyId = created.rows[0].id;
        }
        await client.query('DELETE FROM asset_borrow_policy_exceptions WHERE policy_id = $1', [policyId]);
        if (next.exceptions.length) {
          const members = await this.policy.activeMembers(client);
          validateExceptionMembers(next.exceptions, members);
          const semesterId = members[0]?.semesterId;
          if (!semesterId) throw new BadRequestException('当前没有开放中的学期，不能设置个人例外');
          for (const exception of next.exceptions) {
            await client.query(
              `INSERT INTO asset_borrow_policy_exceptions(policy_id, user_id, semester_id, effect, expires_at)
               VALUES ($1, $2, $3, $4, $5)`,
              [policyId, exception.userId, semesterId, exception.effect,
                exception.expiresAt ? new Date(exception.expiresAt) : null],
            );
          }
        }
      }
      await client.query(
        `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
         VALUES ($1, 'asset.borrow_policy.update', 'asset_category', $2, $3::jsonb)`,
        [user.id, input.categoryId, JSON.stringify({ variantId: input.variantId ?? null,
          before, after: input.mode === 'INHERIT' ? null : {
            mode: input.mode, allowedMemberTypes: next.memberTypes,
            allowedDutyGroups: next.dutyGroups, allowedPositionCodes: next.positionCodes,
            exceptions: next.exceptions,
          }, reason: next.reason })],
      );
    });
    return { message: '借用权限已更新；未出库申请将在审批或出库时重新核验' };
  }
}
