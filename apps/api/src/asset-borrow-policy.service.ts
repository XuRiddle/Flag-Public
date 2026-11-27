import { ForbiddenException, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DatabaseService } from './database.service';
import type { AuthUser } from './types';

export const BORROW_MEMBER_TYPES = ['formal', 'reserve_first', 'reserve_second', 'retained'] as const;
export const BORROW_DUTY_GROUPS = ['TRAINING', 'LOGISTICS', 'PUBLICITY', 'PRESIDIUM'] as const;
export type BorrowMode = 'OPEN' | 'RESTRICTED' | 'PAUSED';
export type BorrowReason = 'ALLOWED' | 'NO_ACTIVE_MEMBERSHIP' | 'INACTIVE' | 'CONSUMABLE'
  | 'PAUSED' | 'PERSON_DENIED' | 'RESTRICTED';

export interface BorrowMember {
  id: string;
  username: string;
  displayName: string;
  memberType: string;
  dutyGroup: string | null;
  positionCodes: string[];
  specialAccess: boolean;
  semesterId: string;
}

export interface BorrowRule {
  mode: BorrowMode;
  allowedMemberTypes: string[];
  allowedDutyGroups: string[];
  allowedPositionCodes: string[];
}

export interface BorrowEligibility {
  allowed: boolean;
  canRequest: boolean;
  reason: BorrowReason;
  categoryName: string;
}

export interface BorrowPolicyRecord extends BorrowRule {
  id: string;
  categoryId: string;
  variantId: string | null;
  resumeMode: BorrowMode | 'INHERIT';
  exceptions: Array<{ userId: string; effect: 'ALLOW' | 'DENY'; expiresAt: string | null }>;
}

export function decideBorrowEligibility(
  member: Pick<BorrowMember, 'memberType' | 'dutyGroup' | 'positionCodes' | 'specialAccess'> | null,
  rule: BorrowRule,
  exception: 'ALLOW' | 'DENY' | null,
  active = true,
  consumable = false,
): { allowed: boolean; reason: BorrowReason } {
  if (!active) return { allowed: false, reason: 'INACTIVE' };
  if (consumable) return { allowed: false, reason: 'CONSUMABLE' };
  if (!member) return { allowed: false, reason: 'NO_ACTIVE_MEMBERSHIP' };
  if (member.specialAccess) return { allowed: true, reason: 'ALLOWED' };
  if (rule.mode === 'PAUSED') return { allowed: false, reason: 'PAUSED' };
  if (exception === 'DENY') return { allowed: false, reason: 'PERSON_DENIED' };
  if (exception === 'ALLOW' || rule.mode === 'OPEN'
    || rule.allowedMemberTypes.includes(member.memberType)
    || Boolean(member.dutyGroup && rule.allowedDutyGroups.includes(member.dutyGroup))
    || member.positionCodes.some((code) => rule.allowedPositionCodes.includes(code))) {
    return { allowed: true, reason: 'ALLOWED' };
  }
  return { allowed: false, reason: 'RESTRICTED' };
}

@Injectable()
export class AssetBorrowPolicyService {
  constructor(private readonly db: DatabaseService) {}

  async canManage(user: AuthUser): Promise<boolean> {
    if (user.role === 'admin') return true;
    if (user.role === 'observer') return false;
    const result = await this.db.query(
      `SELECT 1 FROM member_position_assignments assignment
       JOIN semesters semester ON semester.id = assignment.semester_id
         AND semester.is_active = TRUE
       JOIN semester_memberships membership ON membership.semester_id = assignment.semester_id
         AND membership.user_id = assignment.user_id
       JOIN organization_positions position ON position.code = assignment.position_code
         AND position.is_active = TRUE
       WHERE assignment.user_id = $1 AND assignment.position_code = 'LOGISTICS_LEAD'
         AND assignment.ended_at IS NULL AND assignment.started_at <= NOW()
         AND membership.is_active = TRUE
         AND membership.member_type = 'formal' AND membership.duty_group = 'LOGISTICS'
       LIMIT 1`,
      [user.id],
    );
    return Boolean(result.rowCount);
  }

  async assertCanManage(user: AuthUser) {
    if (!(await this.canManage(user))) {
      throw new ForbiddenException('只有主席团和现任后勤组组长可以修改借用权限');
    }
  }

  async activeMembers(client: PoolClient): Promise<BorrowMember[]> {
    const result = await client.query<BorrowMember>(
      `SELECT account.id, account.username, account.display_name AS "displayName",
              membership.member_type AS "memberType", membership.duty_group AS "dutyGroup",
              ARRAY(SELECT assignment.position_code FROM member_position_assignments assignment
                JOIN organization_positions position ON position.code = assignment.position_code
                  AND position.is_active = TRUE
                WHERE assignment.user_id = account.id AND assignment.semester_id = membership.semester_id
                  AND assignment.ended_at IS NULL AND assignment.started_at <= NOW()
                ORDER BY assignment.position_code) AS "positionCodes",
              EXISTS(SELECT 1 FROM asset_borrow_special_access special
                WHERE special.semester_id = membership.semester_id
                  AND (special.user_id IS NULL OR special.user_id = account.id)
                  AND special.revoked_at IS NULL
                  AND (NOW() AT TIME ZONE 'Asia/Shanghai')::date BETWEEN special.starts_on AND special.ends_on
              ) AS "specialAccess",
              membership.semester_id AS "semesterId"
       FROM users account
       JOIN semester_memberships membership ON membership.user_id = account.id
         AND membership.is_active = TRUE
       JOIN semesters semester ON semester.id = membership.semester_id
         AND semester.is_active = TRUE
       WHERE account.is_active = TRUE AND account.role <> 'observer'
         AND membership.member_type = ANY($1::varchar[])
       ORDER BY account.display_name, account.username`,
      [[...BORROW_MEMBER_TYPES]],
    );
    return result.rows;
  }

  async member(client: PoolClient, userId: string): Promise<BorrowMember | null> {
    const result = await client.query<BorrowMember>(
      `SELECT account.id, account.username, account.display_name AS "displayName",
              membership.member_type AS "memberType", membership.duty_group AS "dutyGroup",
              ARRAY(SELECT assignment.position_code FROM member_position_assignments assignment
                JOIN organization_positions position ON position.code = assignment.position_code
                  AND position.is_active = TRUE
                WHERE assignment.user_id = account.id AND assignment.semester_id = membership.semester_id
                  AND assignment.ended_at IS NULL AND assignment.started_at <= NOW()
                ORDER BY assignment.position_code) AS "positionCodes",
              EXISTS(SELECT 1 FROM asset_borrow_special_access special
                WHERE special.semester_id = membership.semester_id
                  AND (special.user_id IS NULL OR special.user_id = account.id)
                  AND special.revoked_at IS NULL
                  AND (NOW() AT TIME ZONE 'Asia/Shanghai')::date BETWEEN special.starts_on AND special.ends_on
              ) AS "specialAccess",
              membership.semester_id AS "semesterId"
       FROM users account
       JOIN semester_memberships membership ON membership.user_id = account.id
         AND membership.is_active = TRUE
       JOIN semesters semester ON semester.id = membership.semester_id
         AND semester.is_active = TRUE
       WHERE account.id = $1 AND account.is_active = TRUE AND account.role <> 'observer'
         AND membership.member_type = ANY($2::varchar[])
       LIMIT 1`,
      [userId, [...BORROW_MEMBER_TYPES]],
    );
    return result.rows[0] ?? null;
  }

  async policies(client: PoolClient): Promise<BorrowPolicyRecord[]> {
    const result = await client.query<BorrowPolicyRecord>(
      `SELECT policy.id, policy.category_id AS "categoryId", policy.variant_id AS "variantId",
              policy.mode, policy.resume_mode AS "resumeMode", policy.allowed_member_types AS "allowedMemberTypes",
              policy.allowed_duty_groups AS "allowedDutyGroups",
              policy.allowed_position_codes AS "allowedPositionCodes",
              COALESCE((SELECT json_agg(json_build_object(
                'userId', exception.user_id, 'effect', exception.effect,
                'expiresAt', exception.expires_at) ORDER BY account.display_name)
                FROM asset_borrow_policy_exceptions exception
                JOIN users account ON account.id = exception.user_id
                JOIN semesters semester ON semester.id = exception.semester_id
                  AND semester.is_active = TRUE
                JOIN semester_memberships membership ON membership.semester_id = exception.semester_id
                  AND membership.user_id = exception.user_id AND membership.is_active = TRUE
                WHERE exception.policy_id = policy.id
                  AND account.is_active = TRUE AND account.role <> 'observer'
                  AND membership.member_type = ANY($1::varchar[])
                  AND (exception.expires_at IS NULL OR exception.expires_at > NOW())
              ), '[]'::json) AS exceptions
       FROM asset_borrow_policies policy
       JOIN asset_categories category ON category.id = policy.category_id
       WHERE category.is_active = TRUE
       ORDER BY policy.category_id, policy.variant_id NULLS FIRST`,
      [[...BORROW_MEMBER_TYPES]],
    );
    return result.rows;
  }

  async eligibilityForUser(
    client: PoolClient,
    userId: string,
    variantIds: string[],
    lockCategories = false,
  ): Promise<Map<string, BorrowEligibility>> {
    const access = new Map<string, BorrowEligibility>();
    if (!variantIds.length) return access;
    if (lockCategories) {
      // Policy changes take FOR UPDATE on the same category rows, so an in-flight
      // issuance cannot race a rule change between eligibility and stock updates.
      await client.query(
        `SELECT category.id FROM asset_categories category
         JOIN asset_variants variant ON variant.category_id = category.id
         WHERE variant.id = ANY($1::uuid[])
         ORDER BY category.id, variant.id FOR SHARE OF category`,
        [variantIds],
      );
    }
    const member = await this.member(client, userId);
    if (lockCategories && member?.specialAccess) {
      // Hold the active grant until the surrounding issuance transaction ends,
      // so revocation cannot take effect between eligibility and stock writes.
      const grants = await client.query(
        `SELECT id FROM asset_borrow_special_access
         WHERE semester_id = $1 AND (user_id IS NULL OR user_id = $2)
           AND revoked_at IS NULL
           AND (NOW() AT TIME ZONE 'Asia/Shanghai')::date BETWEEN starts_on AND ends_on
         ORDER BY id FOR SHARE`,
        [member.semesterId, userId],
      );
      member.specialAccess = Boolean(grants.rowCount);
    }
    const result = await client.query<{
      id: string; category_name: string; tracking_mode: string; overview_group: string | null;
      active: boolean; mode: BorrowMode; allowed_member_types: string[];
      allowed_duty_groups: string[]; allowed_position_codes: string[];
      effect: 'ALLOW' | 'DENY' | null;
    }>(
      `SELECT variant.id, category.name AS category_name, category.tracking_mode, category.overview_group,
              variant.is_active AND category.is_active AS active,
              COALESCE(variant_policy.mode, category_policy.mode, 'OPEN') AS mode,
              COALESCE(variant_policy.allowed_member_types, category_policy.allowed_member_types, '{}'::varchar[]) AS allowed_member_types,
              COALESCE(variant_policy.allowed_duty_groups, category_policy.allowed_duty_groups, '{}'::varchar[]) AS allowed_duty_groups,
              COALESCE(variant_policy.allowed_position_codes, category_policy.allowed_position_codes, '{}'::varchar[]) AS allowed_position_codes,
              exception.effect
       FROM asset_variants variant
       JOIN asset_categories category ON category.id = variant.category_id
       LEFT JOIN asset_borrow_policies variant_policy ON variant_policy.variant_id = variant.id
       LEFT JOIN asset_borrow_policies category_policy ON category_policy.category_id = category.id
         AND category_policy.variant_id IS NULL
       LEFT JOIN asset_borrow_policy_exceptions exception
         ON exception.policy_id = COALESCE(variant_policy.id, category_policy.id)
         AND exception.user_id = $2 AND exception.semester_id = $3
         AND (exception.expires_at IS NULL OR exception.expires_at > NOW())
       WHERE variant.id = ANY($1::uuid[])`,
      [variantIds, userId, member?.semesterId ?? null],
    );
    for (const row of result.rows) {
      const eligibility = decideBorrowEligibility(member, {
        mode: row.mode,
        allowedMemberTypes: row.allowed_member_types,
        allowedDutyGroups: row.allowed_duty_groups,
        allowedPositionCodes: row.allowed_position_codes,
      }, row.effect, row.active, row.tracking_mode === 'CONSUMABLE');
      access.set(row.id, {
        ...eligibility,
        canRequest: eligibility.allowed && (row.overview_group === '礼服' || Boolean(member?.specialAccess)),
        categoryName: row.category_name,
      });
    }
    return access;
  }

  async assertEligible(client: PoolClient, userId: string, variantIds: string[], forRequest = false) {
    const access = await this.eligibilityForUser(client, userId, variantIds, true);
    for (const id of variantIds) {
      const result = access.get(id);
      if (!result?.allowed || forRequest && !result.canRequest) {
        const suffix = result?.allowed && forRequest ? '申请非礼服物资需要有效的特殊借用授权'
          : result?.reason === 'PAUSED' ? '已暂停借用'
            : result?.reason === 'NO_ACTIVE_MEMBERSHIP' ? '借用人不是当前学期的在队成员'
            : '当前借用人无借用权限';
        throw new ForbiddenException(`${result?.categoryName ?? '所选物资'}：${suffix}`);
      }
    }
  }
}
