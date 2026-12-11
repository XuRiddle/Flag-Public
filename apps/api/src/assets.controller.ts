import { OrganizationAccessService, isGlobalCapability } from './organization-access';
import { canReadTeam } from './observer-policy';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  isUUID,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import type { PoolClient } from 'pg';
import { AppAuthGuard, CurrentUser } from './auth';
import { AssetBorrowPolicyService } from './asset-borrow-policy.service';
import {
  assetPermissions,
  canActOnUniformRequest,
  canManageLoanRecord,
  canSelfProcessUniformRequest,
} from './asset-permissions-policy';
import { DatabaseService } from './database.service';
import { shanghaiToday } from './date-utils';
import type { AuthUser } from './types';

interface LoanItemInput {
  variantId: string;
  quantity: number;
}

type AssetFit = 'UNSPECIFIED' | 'MEN' | 'WOMEN' | 'UNISEX';

function validateCategorySettings(dto: {
  trackingMode: CreateCategoryDto['trackingMode'];
  allowPartialReturn: boolean;
  overviewGroup?: '礼服' | null;
}) {
  if (dto.trackingMode === 'CONSUMABLE' && dto.allowPartialReturn) {
    throw new BadRequestException('消耗品不能设置分批归还');
  }
  if (dto.trackingMode === 'CONSUMABLE' && dto.overviewGroup === '礼服') {
    throw new BadRequestException('礼服借还类别不能设置为消耗品');
  }
}

function variantDisplayLabelSql(alias: string) {
  return `CONCAT_WS(' · ', CASE ${alias}.fit
    WHEN 'MEN' THEN '男款' WHEN 'WOMEN' THEN '女款'
    WHEN 'UNISEX' THEN '通用' ELSE NULL END, ${alias}.label)`;
}

class CreateLoanDto {
  @IsString()
  @MinLength(3)
  @MaxLength(50)
  borrowerUsername!: string;

  @IsString()
  @MinLength(2)
  @MaxLength(200)
  purpose!: string;

  @IsOptional()
  @IsDateString()
  dueAt?: string;

  @IsArray()
  items!: LoanItemInput[];
}

class ReturnLoanDto {
  @IsArray()
  items!: Array<LoanItemInput & { damageNote?: string; disposition?: 'AVAILABLE' | 'DAMAGED' | 'LOST' }>;

  @IsOptional()
  @IsUUID()
  requestId?: string;
}

class CreateReturnRequestDto {
  @IsArray()
  items!: LoanItemInput[];

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

class ReviewReturnRequestDto {
  @IsIn(['APPROVED', 'REJECTED'])
  status!: 'APPROVED' | 'REJECTED';

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reviewNote?: string;
}

class SendLoanRemindersDto {
  @IsIn(['OVER_7', 'OVER_30', 'ALL', 'SELECTED'])
  mode!: 'OVER_7' | 'OVER_30' | 'ALL' | 'SELECTED';

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsUUID('4', { each: true })
  loanIds?: string[];
}

class CreateLoanRequestDto {
  @IsString()
  @MinLength(2)
  @MaxLength(200)
  purpose!: string;

  @IsOptional()
  @IsDateString()
  dueAt?: string;

  @IsArray()
  items!: LoanItemInput[];
}

class ReviewLoanRequestDto {
  @IsIn(['APPROVED', 'REJECTED'])
  status!: 'APPROVED' | 'REJECTED';

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reviewNote?: string;
}

class UpdateLoanDueDateDto {
  @IsDateString()
  dueDate!: string;

  @IsString()
  @MinLength(2)
  @MaxLength(300)
  reason!: string;
}

class CreateCategoryDto {
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name!: string;

  @IsIn(['SIZE_QUANTITY', 'INDIVIDUAL', 'CONSUMABLE'])
  trackingMode!: 'SIZE_QUANTITY' | 'INDIVIDUAL' | 'CONSUMABLE';

  @IsBoolean()
  allowPartialReturn!: boolean;

  @IsOptional()
  @IsBoolean()
  fitEnabled?: boolean;

  @IsOptional()
  @IsIn(['礼服'])
  overviewGroup?: '礼服';

  @IsOptional()
  @IsIn(['OPEN', 'PAUSED'])
  borrowMode?: 'OPEN' | 'PAUSED';
}

class UpdateCategorySettingsDto {
  @IsOptional()
  @IsIn(['SIZE_QUANTITY', 'INDIVIDUAL', 'CONSUMABLE'])
  trackingMode?: CreateCategoryDto['trackingMode'];

  @IsOptional()
  @IsBoolean()
  allowPartialReturn?: boolean;

  @IsOptional()
  @IsBoolean()
  fitEnabled?: boolean;

  @IsOptional()
  @IsIn(['礼服'])
  overviewGroup?: '礼服' | null;
}

class RenameCategoryDto {
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name!: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  expectedName?: string;
}

class ReclassifyVariantDto {
  @IsUUID()
  targetVariantId!: string;

  @IsInt()
  @Min(1)
  quantity!: number;

  @IsString()
  @MinLength(2)
  @MaxLength(300)
  reason!: string;
}

class CreateCategoryProposalDto extends CreateCategoryDto {
  @IsString()
  @MinLength(2)
  @MaxLength(500)
  reason!: string;
}

class ReviewCategoryProposalDto {
  @IsIn(['APPROVED', 'REJECTED'])
  status!: 'APPROVED' | 'REJECTED';

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reviewNote?: string;
}

class ConsumeAssetsDto {
  @IsString()
  @MinLength(2)
  @MaxLength(500)
  reason!: string;

  @IsArray()
  items!: LoanItemInput[];
}

class CreateVariantDto {
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  label!: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  itemCode?: string;

  @IsInt()
  @Min(0)
  initialQuantity!: number;

  @IsOptional()
  @IsIn(['UNSPECIFIED', 'MEN', 'WOMEN', 'UNISEX'])
  fit?: AssetFit;
}

class UpdateVariantDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  label?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  expectedLabel?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  itemCode?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @IsIn(['UNSPECIFIED', 'MEN', 'WOMEN', 'UNISEX'])
  fit?: AssetFit;
}

class CreateVariantNoteDto {
  @IsString()
  @MinLength(2)
  @MaxLength(500)
  content!: string;
}

class AdjustStockDto {
  @IsIn([
    'RESTOCK', 'MAINTENANCE_OUT', 'MAINTENANCE_IN',
    'WRITE_OFF_AVAILABLE', 'WRITE_OFF_UNAVAILABLE', 'OTHER_IN', 'OTHER_OUT',
  ])
  action!: 'RESTOCK' | 'MAINTENANCE_OUT' | 'MAINTENANCE_IN' | 'WRITE_OFF_AVAILABLE' | 'WRITE_OFF_UNAVAILABLE' | 'OTHER_IN' | 'OTHER_OUT';

  @IsInt()
  @Min(1)
  quantity!: number;

  @IsString()
  @MinLength(2)
  @MaxLength(500)
  reason!: string;
}

@Controller('assets')
@UseGuards(AppAuthGuard)
export class AssetsController {
  constructor(
    private readonly db: DatabaseService,
    private readonly borrowPolicy: AssetBorrowPolicyService,
  ) {}

  @Get('permissions')
  async permissions(@CurrentUser() user: AuthUser) {
    return { ...assetPermissions(user), canManageBorrowPolicy: await this.borrowPolicy.canManage(user) };
  }

  @Get('archived-categories')
  async archivedCategories(@CurrentUser() user: AuthUser) {
    if (!assetPermissions(user).canManageCatalog) {
      throw new ForbiddenException('当前账号无权维护物资类别');
    }
    const result = await this.db.query(
      `SELECT category.id, category.name, category.tracking_mode AS "trackingMode",
              category.archived_at AS "archivedAt", COUNT(variant.id)::integer AS "variantCount"
       FROM asset_categories category
       LEFT JOIN asset_variants variant ON variant.category_id = category.id
       WHERE category.is_active = FALSE
       GROUP BY category.id ORDER BY category.archived_at DESC NULLS LAST, category.name`,
    );
    return result.rows;
  }

  @Get()
  async inventory(@CurrentUser() user: AuthUser) {
    const result = await this.db.query<{
      category_id: string;
      category_name: string;
      tracking_mode: string;
      allow_partial_return: boolean;
      fit_enabled: boolean;
      overview_group: string | null;
      overview_order: number;
      created_at: string;
      variant_id: string | null;
      label: string | null;
      item_code: string | null;
      total_quantity: number;
      available_quantity: number;
      is_active: boolean;
      fit: AssetFit;
      serialized: boolean;
      notes: Array<{
        id: string;
        content: string;
        status: 'OPEN' | 'RESOLVED';
        authorName: string;
        authorUsername: string;
        createdAt: string;
        resolvedByName: string | null;
        resolvedAt: string | null;
      }>;
    }>(
      `SELECT c.id AS category_id, c.name AS category_name, c.tracking_mode,
              c.allow_partial_return, c.fit_enabled, c.overview_group, c.overview_order, c.created_at,
              v.id AS variant_id, v.label, v.item_code, v.fit, v.serialized,
              v.total_quantity, v.available_quantity, v.is_active,
              COALESCE((
                SELECT json_agg(json_build_object(
                  'id', note.id, 'content', note.content,
                  'status', note.status,
                  'authorName', author.display_name,
                  'authorUsername', author.username,
                  'createdAt', note.created_at,
                  'resolvedByName', resolver.display_name,
                  'resolvedAt', note.resolved_at
                ) ORDER BY note.created_at DESC, note.id DESC)
                FROM asset_variant_notes note
                JOIN users author ON author.id = note.created_by
                LEFT JOIN users resolver ON resolver.id = note.resolved_by
                WHERE note.variant_id = v.id AND note.status <> 'DELETED'
              ), '[]'::json) AS notes
       FROM asset_categories c
       LEFT JOIN asset_variants v ON v.category_id = c.id
         AND ($1::boolean = TRUE OR v.is_active = TRUE)
       WHERE c.is_active = TRUE
       ORDER BY c.name, v.label`,
      [assetPermissions(user).canManageCatalog],
    );

    const grouped = new Map<string, Record<string, unknown>>();
    for (const row of result.rows) {
      if (!grouped.has(row.category_id)) {
        grouped.set(row.category_id, {
          id: row.category_id,
          name: row.category_name,
          trackingMode: row.tracking_mode,
          allowPartialReturn: row.allow_partial_return,
          fitEnabled: row.fit_enabled,
          overviewGroup: row.overview_group,
          overviewOrder: row.overview_order,
          createdAt: row.created_at,
          variants: [],
        });
      }
      if (row.variant_id) {
        (grouped.get(row.category_id)!.variants as unknown[]).push({
          id: row.variant_id,
          label: row.label,
          itemCode: row.item_code,
          fit: row.fit,
          serialized: row.serialized,
          totalQuantity: row.total_quantity,
          availableQuantity: row.available_quantity,
          isActive: row.is_active,
          notes: row.notes,
        });
      }
    }
    const variantIds = result.rows.flatMap((row) => row.variant_id ? [row.variant_id] : []);
    const eligibility = await this.db.transaction((client) =>
      this.borrowPolicy.eligibilityForUser(client, user.id, variantIds));
    for (const category of grouped.values()) {
      for (const variant of category.variants as Array<Record<string, unknown>>) {
        variant.borrowEligibility = eligibility.get(variant.id as string)
          ?? { allowed: false, canRequest: false, reason: 'INACTIVE' };
      }
    }
    return [...grouped.values()];
  }

  @Get('stock-movements')
  async stockMovements(@CurrentUser() user: AuthUser, @Query('limit') limitValue?: string) {
    if (!assetPermissions(user).canViewMovements) {
      throw new ForbiddenException('只有后勤组和系统管理员可以查看完整库存流水');
    }
    const limit = Math.min(Math.max(Number.parseInt(limitValue ?? '80', 10) || 80, 1), 200);
    const result = await this.db.query(
      `SELECT m.id, m.movement_type AS "movementType",
              m.total_delta AS "totalDelta", m.available_delta AS "availableDelta",
              m.reason, m.source_type AS "sourceType", m.source_id AS "sourceId",
              m.created_at AS "createdAt", c.name AS "categoryName",
              ${variantDisplayLabelSql('v')} AS label,
              operator.display_name AS "operatorName"
       FROM asset_stock_movements m
       JOIN asset_variants v ON v.id = m.variant_id
       JOIN asset_categories c ON c.id = v.category_id
       LEFT JOIN users operator ON operator.id = m.operator_id
       ORDER BY m.created_at DESC, m.id DESC
       LIMIT $1`,
      [limit],
    );
    return result.rows;
  }

  @Post('categories')
  async createCategory(@CurrentUser() user: AuthUser, @Body() dto: CreateCategoryDto) {
    if (!assetPermissions(user).canManageCatalog) {
      throw new ForbiddenException('当前账号无权直接创建物资类别');
    }
    if (!dto.name.trim()) throw new BadRequestException('请输入物资类别名称');
    validateCategorySettings(dto);
    try {
      const id = await this.db.transaction(async (client) => {
        const result = await client.query<{ id: string }>(
          `INSERT INTO asset_categories(name, tracking_mode, allow_partial_return, fit_enabled, overview_group)
           VALUES ($1, $2, $3, $4, $5) RETURNING id`,
          [dto.name.trim(), dto.trackingMode, dto.allowPartialReturn,
            dto.fitEnabled ?? false, dto.overviewGroup ?? null],
        );
        await client.query(
          `INSERT INTO asset_borrow_policies(category_id, mode, updated_by)
           VALUES ($1, $2, $3)`,
          [result.rows[0].id, dto.borrowMode ?? 'OPEN', user.id],
        );
        await client.query(
          `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
           VALUES ($1, 'asset.category.create', 'asset_category', $2, $3::jsonb)`,
          [user.id, result.rows[0].id, JSON.stringify({ name: dto.name.trim() })],
        );
        return result.rows[0].id;
      });
      return { id, message: '物资类别创建成功' };
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw new ConflictException('物资类别名称已经存在');
      throw error;
    }
  }

  @Patch('categories/:id/name')
  async renameCategory(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: RenameCategoryDto,
  ) {
    if (!assetPermissions(user).canManageCatalog) {
      throw new ForbiddenException('当前账号无权重命名物资类别');
    }
    const name = dto.name.trim();
    if (!name) throw new BadRequestException('请输入物资类别名称');
    if (dto.expectedName !== undefined && typeof dto.expectedName !== 'string') {
      throw new BadRequestException('原物资名称无效，请刷新后重试');
    }
    try {
      const changed = await this.db.transaction(async (client) => {
        const result = await client.query<{ name: string }>(
          'SELECT name FROM asset_categories WHERE id = $1 AND is_active = TRUE FOR UPDATE', [id],
        );
        const current = result.rows[0];
        if (!current) throw new NotFoundException('物资类别不存在');
        if (current.name === name) return false;
        if (dto.expectedName !== undefined && dto.expectedName !== current.name) {
          throw new ConflictException('物资名称已被其他人修改，请刷新后重新命名');
        }
        // Change only the display name; stock, policies and history keep their existing IDs.
        await client.query('UPDATE asset_categories SET name = $1 WHERE id = $2', [name, id]);
        await client.query(
          `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
           VALUES ($1, 'asset.category.rename', 'asset_category', $2, $3::jsonb)`,
          [user.id, id, JSON.stringify({ before: current.name, after: name })],
        );
        return true;
      });
      return { id, name, message: changed ? '物资名称已更新' : '物资名称没有变化' };
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw new ConflictException('物资类别名称已经存在');
      throw error;
    }
  }

  @Patch('categories/:id')
  async updateCategorySettings(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: UpdateCategorySettingsDto,
  ) {
    if (!assetPermissions(user).canManageCatalog) {
      throw new ForbiddenException('当前账号无权维护物资类别');
    }
    if (Object.keys(dto).length === 0) throw new BadRequestException('没有需要更新的管理设置');
    let changed: boolean;
    try {
      changed = await this.db.transaction(async (client) => {
        const category = await client.query<{
          tracking_mode: CreateCategoryDto['trackingMode'];
          allow_partial_return: boolean;
          fit_enabled: boolean;
          overview_group: '礼服' | null;
        }>(
          `SELECT tracking_mode, allow_partial_return, fit_enabled, overview_group
           FROM asset_categories WHERE id = $1 AND is_active = TRUE FOR UPDATE`, [id],
        );
        const current = category.rows[0];
        if (!current) throw new NotFoundException('物资类别不存在');
        const next = {
          trackingMode: dto.trackingMode ?? current.tracking_mode,
          allowPartialReturn: dto.allowPartialReturn ?? current.allow_partial_return,
          fitEnabled: dto.fitEnabled ?? current.fit_enabled,
          overviewGroup: dto.overviewGroup === undefined ? current.overview_group : dto.overviewGroup,
        };
        validateCategorySettings(next);
        const modeChanged = next.trackingMode !== current.tracking_mode;
        const rulesChanged = modeChanged
          || next.allowPartialReturn !== current.allow_partial_return
          || next.overviewGroup !== current.overview_group;
        const fitChanged = next.fitEnabled !== current.fit_enabled;
        if (!rulesChanged && !fitChanged) return false;
        if (!next.fitEnabled && current.fit_enabled) {
          const classified = await client.query(
            "SELECT 1 FROM asset_variants WHERE category_id = $1 AND fit <> 'UNSPECIFIED' LIMIT 1", [id],
          );
          if (classified.rowCount) {
            throw new BadRequestException('请先将该类别所有规格改为待核验，再关闭版型区分');
          }
        }
        if (rulesChanged) {
          const obligations = await client.query<{ open_loan: boolean; open_request: boolean }>(
            `SELECT EXISTS (
               SELECT 1 FROM asset_loan_items item
               JOIN asset_loans loan ON loan.id = item.loan_id
               JOIN asset_variants variant ON variant.id = item.variant_id
               WHERE variant.category_id = $1 AND loan.status <> 'RETURNED'
                 AND item.quantity > item.returned_quantity
             ) AS open_loan, EXISTS (
               SELECT 1 FROM asset_loan_request_items item
               JOIN asset_loan_requests request ON request.id = item.request_id
               JOIN asset_variants variant ON variant.id = item.variant_id
               WHERE variant.category_id = $1 AND request.status IN ('PENDING', 'APPROVED')
             ) AS open_request`, [id],
          );
          if (obligations.rows[0].open_loan || obligations.rows[0].open_request) {
            throw new BadRequestException('该类别仍有未归还借用或待处理申请，请先完成后再修改流转规则');
          }
        }
        if (modeChanged) {
          const variants = await client.query<{ item_code: string | null; total_quantity: number; available_quantity: number }>(
            `SELECT item_code, total_quantity, available_quantity FROM asset_variants
             WHERE category_id = $1 ORDER BY id FOR UPDATE`, [id],
          );
          if (next.trackingMode === 'INDIVIDUAL' && variants.rows.some((variant) =>
            !variant.item_code?.trim() || variant.total_quantity > 1 || variant.available_quantity > 1)) {
            throw new BadRequestException('改为逐件编号前，每条规格都须有唯一编号且账面数量不超过 1');
          }
          await client.query('UPDATE asset_variants SET serialized = $1 WHERE category_id = $2',
            [next.trackingMode === 'INDIVIDUAL', id]);
        }
        await client.query(
          `UPDATE asset_categories SET tracking_mode = $1, allow_partial_return = $2,
              fit_enabled = $3, overview_group = $4 WHERE id = $5`,
          [next.trackingMode, next.allowPartialReturn, next.fitEnabled, next.overviewGroup, id],
        );
        await client.query(
          `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
           VALUES ($1, 'asset.category.update', 'asset_category', $2, $3::jsonb)`,
          [user.id, id, JSON.stringify({
            before: { trackingMode: current.tracking_mode, allowPartialReturn: current.allow_partial_return,
              fitEnabled: current.fit_enabled, overviewGroup: current.overview_group },
            after: next,
          })],
        );
        return true;
      });
    } catch (error) {
      if ((error as { code?: string }).code === '23505') {
        throw new ConflictException('该类别有重复的物资编号，不能改为逐件编号');
      }
      throw error;
    }
    return { message: changed ? '物资管理类型已更新' : '物资管理类型没有变化' };
  }

  @Delete('categories/:id')
  async archiveCategory(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    if (!assetPermissions(user).canManageCatalog) {
      throw new ForbiddenException('当前账号无权删除物资类别');
    }
    await this.db.transaction(async (client) => {
      const category = await client.query<{ name: string; is_active: boolean }>(
        'SELECT name, is_active FROM asset_categories WHERE id = $1 FOR UPDATE', [id],
      );
      if (!category.rows[0]) throw new NotFoundException('物资类别不存在');
      if (!category.rows[0].is_active) throw new BadRequestException('该类别已删除');
      const variants = await client.query<{ id: string; total_quantity: number; available_quantity: number }>(
        'SELECT id, total_quantity, available_quantity FROM asset_variants WHERE category_id = $1 ORDER BY id FOR UPDATE', [id],
      );
      await this.ensureVariantsCanBeArchived(client, variants.rows);
      await client.query(
        `UPDATE asset_variants SET suspended_by_category = is_active, is_active = FALSE, updated_at = NOW()
         WHERE category_id = $1`, [id],
      );
      await client.query('UPDATE asset_categories SET is_active = FALSE, archived_at = NOW() WHERE id = $1', [id]);
      await client.query(
        `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
         VALUES ($1, 'asset.category.archive', 'asset_category', $2, $3::jsonb)`,
        [user.id, id, JSON.stringify({ name: category.rows[0].name })],
      );
    });
    return { message: '类别已从当前目录移除，历史记录仍保留' };
  }

  @Get('category-proposals')
  async categoryProposals(@CurrentUser() user: AuthUser) {
    const permissions = assetPermissions(user);
    if (!permissions.canProposeCategory && !permissions.canReviewCategory && !canReadTeam(user)) {
      throw new ForbiddenException('当前账号无权查看物资类别提议');
    }
    const canReviewAll = permissions.canReviewCategory || canReadTeam(user);
    const result = await this.db.query(
      `SELECT proposal.id, proposal.name,
              proposal.tracking_mode AS "trackingMode",
              proposal.allow_partial_return AS "allowPartialReturn",
              proposal.fit_enabled AS "fitEnabled",
              proposal.overview_group AS "overviewGroup",
              proposal.reason, proposal.status,
              proposal.review_note AS "reviewNote",
              proposal.created_at AS "createdAt",
              proposal.reviewed_at AS "reviewedAt",
              proposal.category_id AS "categoryId",
              proposer.username AS "proposerUsername",
              proposer.display_name AS "proposerName",
              reviewer.display_name AS "reviewerName",
              ($3::boolean AND proposal.status = 'PENDING'
                AND proposal.proposed_by <> $1) AS "canReview"
       FROM asset_category_proposals proposal
       JOIN users proposer ON proposer.id = proposal.proposed_by
       LEFT JOIN users reviewer ON reviewer.id = proposal.reviewed_by
       WHERE ($2::boolean = TRUE OR proposal.proposed_by = $1)
       ORDER BY CASE proposal.status WHEN 'PENDING' THEN 0 ELSE 1 END,
                proposal.created_at DESC, proposal.id DESC`,
      [user.id, canReviewAll, permissions.canReviewCategory],
    );
    return result.rows;
  }

  @Post('category-proposals')
  async createCategoryProposal(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateCategoryProposalDto,
  ) {
    if (!assetPermissions(user).canProposeCategory) {
      throw new ForbiddenException('只有当前学期正式役队员可以提出新增物资类别');
    }
    const name = dto.name.trim();
    const reason = dto.reason.trim();
    validateCategorySettings(dto);
    try {
      const id = await this.db.transaction(async (client) => {
        const semester = await client.query<{ id: string }>(
          `SELECT id FROM semesters
           WHERE is_active = TRUE AND status = 'ACTIVE' LIMIT 1 FOR SHARE`,
        );
        if (!semester.rows[0]) throw new BadRequestException('当前没有开放中的学期');
        const existing = await client.query(
          'SELECT 1 FROM asset_categories WHERE is_active = TRUE AND LOWER(name) = LOWER($1)',
          [name],
        );
        if (existing.rowCount) throw new ConflictException('该物资类别已经存在');
        const proposal = await client.query<{ id: string }>(
          `INSERT INTO asset_category_proposals(
             semester_id, proposed_by, name, tracking_mode,
             allow_partial_return, fit_enabled, overview_group, reason
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
          [semester.rows[0].id, user.id, name, dto.trackingMode, dto.allowPartialReturn,
            dto.fitEnabled ?? false, dto.overviewGroup ?? null, reason],
        );
        await client.query(
          `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
           VALUES ($1, 'asset.category_proposal.create', 'asset_category_proposal', $2, $3::jsonb)`,
          [user.id, proposal.rows[0].id, JSON.stringify({ name, trackingMode: dto.trackingMode })],
        );
        return proposal.rows[0].id;
      });
      return { id, message: '物资类别提议已提交，等待后勤组审批' };
    } catch (error) {
      if ((error as { code?: string }).code === '23505') {
        throw new ConflictException('同名物资类别已有待审批提议');
      }
      throw error;
    }
  }

  @Patch('category-proposals/:id/review')
  async reviewCategoryProposal(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: ReviewCategoryProposalDto,
  ) {
    if (!assetPermissions(user).canReviewCategory) {
      throw new ForbiddenException('只有后勤组和系统管理员可以审批物资类别提议');
    }
    const reviewNote = dto.reviewNote?.trim() || null;
    if (dto.status === 'REJECTED' && !reviewNote) {
      throw new BadRequestException('驳回物资类别提议时必须填写原因');
    }
    try {
      const categoryId = await this.db.transaction(async (client) => {
        const result = await client.query<{
          proposed_by: string;
          name: string;
          tracking_mode: CreateCategoryDto['trackingMode'];
          allow_partial_return: boolean;
          fit_enabled: boolean;
          overview_group: string | null;
          status: string;
        }>(
          `SELECT proposed_by, name, tracking_mode, allow_partial_return,
                  fit_enabled, overview_group, status
           FROM asset_category_proposals WHERE id = $1 FOR UPDATE`,
          [id],
        );
        const proposal = result.rows[0];
        if (!proposal) throw new NotFoundException('物资类别提议不存在');
        if (proposal.status !== 'PENDING') throw new BadRequestException('该提议已经处理');
        if (proposal.proposed_by === user.id) {
          throw new ForbiddenException('为避免自批，提议人不能审批自己的提议');
        }

        let createdCategoryId: string | null = null;
        if (dto.status === 'APPROVED') {
          const category = await client.query<{ id: string }>(
            `INSERT INTO asset_categories(name, tracking_mode, allow_partial_return,
                                          fit_enabled, overview_group)
             VALUES ($1, $2, $3, $4, $5) RETURNING id`,
            [proposal.name, proposal.tracking_mode, proposal.allow_partial_return,
              proposal.fit_enabled, proposal.overview_group],
          );
          createdCategoryId = category.rows[0].id;
          await client.query(
            `INSERT INTO asset_borrow_policies(category_id, mode, updated_by)
             VALUES ($1, 'PAUSED', $2)`,
            [createdCategoryId, user.id],
          );
        }
        await client.query(
          `UPDATE asset_category_proposals
           SET status = $1, review_note = $2, reviewed_by = $3,
               reviewed_at = NOW(), category_id = $4, updated_at = NOW()
           WHERE id = $5`,
          [dto.status, reviewNote, user.id, createdCategoryId, id],
        );
        await client.query(
          `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
           VALUES ($1, 'asset.category_proposal.review', 'asset_category_proposal', $2, $3::jsonb)`,
          [user.id, id, JSON.stringify({ status: dto.status, categoryId: createdCategoryId })],
        );
        return createdCategoryId;
      });
      return {
        categoryId,
        message: dto.status === 'APPROVED'
          ? '物资类别提议已批准并建立类别；借用默认暂停，请主席团或后勤组组长设置开放范围'
          : '物资类别提议已驳回并保留记录',
      };
    } catch (error) {
      if ((error as { code?: string }).code === '23505') {
        throw new ConflictException('同名物资类别已经存在，不能重复批准');
      }
      throw error;
    }
  }

  @Post('categories/:id/variants')
  async createVariant(
    @CurrentUser() user: AuthUser,
    @Param('id') categoryId: string,
    @Body() dto: CreateVariantDto,
  ) {
    if (!assetPermissions(user).canManageCatalog) {
      throw new ForbiddenException('只有后勤组和系统管理员可以维护物资规格');
    }
    try {
      const id = await this.db.transaction(async (client) => {
        const category = await client.query<{ fit_enabled: boolean; tracking_mode: string }>(
          'SELECT fit_enabled, tracking_mode FROM asset_categories WHERE id = $1 AND is_active = TRUE FOR SHARE',
          [categoryId],
        );
        if (!category.rowCount) throw new NotFoundException('物资类别不存在');
        const fit = dto.fit ?? 'UNSPECIFIED';
        if (!category.rows[0].fit_enabled && fit !== 'UNSPECIFIED') {
          throw new BadRequestException('请先在类别中启用版型区分');
        }
        const serialized = category.rows[0].tracking_mode === 'INDIVIDUAL';
        if (serialized && (!dto.itemCode?.trim() || dto.initialQuantity > 1)) {
          throw new BadRequestException('逐件编号物资须填写唯一编号，每条初始数量只能为 0 或 1');
        }
        const variant = await client.query<{ id: string }>(
          `INSERT INTO asset_variants(
             category_id, label, item_code, total_quantity, available_quantity, fit, serialized
           ) VALUES ($1, $2, $3, $4, $4, $5, $6) RETURNING id`,
          [categoryId, dto.label.trim(), dto.itemCode?.trim() || null,
            dto.initialQuantity, fit, serialized],
        );
        await client.query(
          `INSERT INTO asset_stock_movements(
             variant_id, movement_type, total_delta, available_delta,
             reason, source_type, source_id, operator_id, semester_id
           ) VALUES ($1, 'INITIAL', $2, $2, '新规格初始建账', 'asset_variant', $1, $3,
                     (SELECT id FROM semesters WHERE is_active = TRUE LIMIT 1))`,
          [variant.rows[0].id, dto.initialQuantity, user.id],
        );
        await client.query(
          `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
           VALUES ($1, 'asset.variant.create', 'asset_variant', $2, $3::jsonb)`,
          [user.id, variant.rows[0].id, JSON.stringify({ label: dto.label.trim(),
            initialQuantity: dto.initialQuantity, fit, serialized })],
        );
        return variant.rows[0].id;
      });
      return { id, message: '物资规格创建成功' };
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw new ConflictException('该版型下的规格或单件编号已存在');
      throw error;
    }
  }

  @Patch('variants/:id')
  async updateVariant(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: UpdateVariantDto,
  ) {
    if (!assetPermissions(user).canManageCatalog) {
      throw new ForbiddenException('只有现任后勤组长和系统管理员可以维护物资规格');
    }
    if (dto.label === undefined && dto.itemCode === undefined && dto.isActive === undefined && dto.fit === undefined) {
      throw new BadRequestException('没有需要更新的字段');
    }
    if (dto.label !== undefined && (typeof dto.label !== 'string' || !dto.label.trim())) {
      throw new BadRequestException('请输入规格或单件名称');
    }
    if (dto.expectedLabel !== undefined && (typeof dto.expectedLabel !== 'string' || dto.label === undefined)) {
      throw new BadRequestException('请同时提交新规格名称和有效的原名称');
    }
    try {
      await this.db.transaction(async (client) => {
        const current = await client.query<{
          total_quantity: number; available_quantity: number; is_active: boolean;
          serialized: boolean; fit_enabled: boolean; label: string;
        }>(`SELECT variant.total_quantity, variant.available_quantity, variant.is_active,
                   variant.serialized, category.fit_enabled, variant.label
            FROM asset_variants variant
            JOIN asset_categories category ON category.id = variant.category_id
            WHERE variant.id = $1 AND category.is_active = TRUE FOR UPDATE OF variant`, [id]);
        if (!current.rows[0]) throw new NotFoundException('物资规格不存在');
        if (dto.label !== undefined) {
          if (!current.rows[0].is_active) throw new BadRequestException('已归档规格不能重命名');
          if (dto.expectedLabel !== undefined && dto.expectedLabel !== current.rows[0].label
            && dto.label.trim() !== current.rows[0].label) {
            throw new ConflictException('规格名称已被其他人修改，请刷新后重新命名');
          }
        }
        if (dto.fit && dto.fit !== 'UNSPECIFIED' && !current.rows[0].fit_enabled) {
          throw new BadRequestException('请先在类别中启用版型区分');
        }
        if (current.rows[0].serialized && dto.itemCode !== undefined && !dto.itemCode.trim()) {
          throw new BadRequestException('逐件编号物资不能清空编号');
        }
        if (dto.isActive === false) {
          await this.ensureVariantsCanBeArchived(client, [{ id, ...current.rows[0] }]);
        }
        await client.query(
          `UPDATE asset_variants
           SET label = COALESCE($1, label), item_code = CASE WHEN $2 THEN $3 ELSE item_code END,
               is_active = COALESCE($4, is_active), fit = COALESCE($5, fit), updated_at = NOW()
           WHERE id = $6`,
          [dto.label?.trim() || null, dto.itemCode !== undefined, dto.itemCode?.trim() || null,
            dto.isActive ?? null, dto.fit ?? null, id],
        );
        await client.query(
          `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
           VALUES ($1, 'asset.variant.update', 'asset_variant', $2, $3::jsonb)`,
          [user.id, id, JSON.stringify({ ...dto, ...(dto.label !== undefined
            ? { previousLabel: current.rows[0].label, label: dto.label.trim() } : {}) })],
        );
      });
      return { message: '物资规格更新成功' };
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw new ConflictException('该版型下的规格或单件编号已存在');
      throw error;
    }
  }

  @Delete('variants/:id')
  async archiveVariant(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    if (!assetPermissions(user).canManageCatalog) {
      throw new ForbiddenException('当前账号无权删除物资规格');
    }
    await this.db.transaction(async (client) => {
      const current = await client.query<{
        id: string; label: string; total_quantity: number; available_quantity: number; is_active: boolean;
      }>(
        `SELECT variant.id, variant.label, variant.total_quantity, variant.available_quantity, variant.is_active
         FROM asset_variants variant
         JOIN asset_categories category ON category.id = variant.category_id
         WHERE variant.id = $1 AND category.is_active = TRUE FOR UPDATE OF variant`, [id],
      );
      if (!current.rows[0]) throw new NotFoundException('物资规格不存在');
      if (!current.rows[0].is_active) throw new BadRequestException('该规格已删除');
      await this.ensureVariantsCanBeArchived(client, current.rows);
      await client.query('UPDATE asset_variants SET is_active = FALSE, updated_at = NOW() WHERE id = $1', [id]);
      await client.query(
        `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
         VALUES ($1, 'asset.variant.archive', 'asset_variant', $2, $3::jsonb)`,
        [user.id, id, JSON.stringify({ label: current.rows[0].label })],
      );
    });
    return { message: '规格已从当前目录移除，历史记录仍保留' };
  }

  @Post('variants/:id/notes')
  async createVariantNote(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: CreateVariantNoteDto,
  ) {
    if (!assetPermissions(user).canManageNotes) {
      throw new ForbiddenException('只有后勤组和系统管理员可以发布物资待办');
    }
    const content = dto.content.trim();
    if (content.length < 2) throw new BadRequestException('备注内容至少需要 2 个字符');
    const noteId = await this.db.transaction(async (client) => {
      const variant = await client.query('SELECT 1 FROM asset_variants WHERE id = $1', [id]);
      if (!variant.rows[0]) throw new NotFoundException('物资规格不存在');
      const note = await client.query<{ id: string }>(
        `INSERT INTO asset_variant_notes(variant_id, content, created_by)
         VALUES ($1, $2, $3) RETURNING id`,
        [id, content, user.id],
      );
      await client.query(
        `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
         VALUES ($1, 'asset.variant.note.create', 'asset_variant', $2, $3::jsonb)`,
        [user.id, id, JSON.stringify({ noteId: note.rows[0].id, content })],
      );
      return note.rows[0].id;
    });
    return { id: noteId, message: '物资备注已发布，所有队员均可查看' };
  }

  @Patch('notes/:noteId/resolve')
  async completeVariantNote(
    @CurrentUser() user: AuthUser,
    @Param('noteId') noteId: string,
  ) {
    if (!assetPermissions(user).canManageNotes) {
      throw new ForbiddenException('只有后勤组和系统管理员可以处理物资待办');
    }
    await this.db.transaction(async (client) => {
      const result = await client.query<{ variant_id: string; content: string; status: string }>(
        `SELECT variant_id, content, status FROM asset_variant_notes
         WHERE id = $1 FOR UPDATE`,
        [noteId],
      );
      const note = result.rows[0];
      if (!note || note.status === 'DELETED') throw new NotFoundException('该备注不存在或已经删除');
      if (note.status === 'RESOLVED') throw new BadRequestException('该备注已经处理');
      await client.query(
        `UPDATE asset_variant_notes
         SET status = 'RESOLVED', resolved_by = $1, resolved_at = NOW()
         WHERE id = $2`,
        [user.id, noteId],
      );
      await client.query(
        `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
         VALUES ($1, 'asset.variant.note.complete', 'asset_variant', $2, $3::jsonb)`,
        [user.id, note.variant_id, JSON.stringify({ noteId, content: note.content })],
      );
    });
    return { message: '备注已处理并保留在历史记录中' };
  }

  @Delete('notes/:noteId')
  async deleteVariantNote(
    @CurrentUser() user: AuthUser,
    @Param('noteId') noteId: string,
  ) {
    if (!assetPermissions(user).canManageNotes) {
      throw new ForbiddenException('只有后勤组和系统管理员可以删除物资待办');
    }
    await this.db.transaction(async (client) => {
      const result = await client.query<{ variant_id: string; content: string; status: string }>(
        `SELECT variant_id, content, status FROM asset_variant_notes
         WHERE id = $1 FOR UPDATE`,
        [noteId],
      );
      const note = result.rows[0];
      if (!note || note.status === 'DELETED') throw new NotFoundException('该备注不存在或已经删除');
      await client.query(
        `UPDATE asset_variant_notes
         SET status = 'DELETED', deleted_by = $1, deleted_at = NOW()
         WHERE id = $2`,
        [user.id, noteId],
      );
      await client.query(
        `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
         VALUES ($1, 'asset.variant.note.delete', 'asset_variant', $2, $3::jsonb)`,
        [user.id, note.variant_id, JSON.stringify({ noteId, content: note.content, previousStatus: note.status })],
      );
    });
    return { message: '备注已删除，原内容仍保留在审计日志中' };
  }

  @Post('variants/:id/adjust')
  async adjustStock(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: AdjustStockDto,
  ) {
    if (!assetPermissions(user).canManageStock) {
      throw new ForbiddenException('只有后勤组和系统管理员可以调整库存台账');
    }
    if (dto.reason.trim().length < 2) throw new BadRequestException('请填写至少 2 个字符的调整原因');
    const deltas = {
      RESTOCK: [dto.quantity, dto.quantity],
      MAINTENANCE_OUT: [0, -dto.quantity],
      MAINTENANCE_IN: [0, dto.quantity],
      WRITE_OFF_AVAILABLE: [-dto.quantity, -dto.quantity],
      WRITE_OFF_UNAVAILABLE: [-dto.quantity, 0],
      OTHER_IN: [dto.quantity, dto.quantity],
      OTHER_OUT: [-dto.quantity, -dto.quantity],
    }[dto.action];
    const [totalDelta, availableDelta] = deltas;
    await this.db.transaction(async (client) => {
      const current = await client.query<{ total_quantity: number; available_quantity: number; serialized: boolean }>(
        'SELECT total_quantity, available_quantity, serialized FROM asset_variants WHERE id = $1 AND is_active = TRUE FOR UPDATE',
        [id],
      );
      if (!current.rows[0]) throw new NotFoundException('物资规格不存在');
      if (dto.action === 'MAINTENANCE_IN' || dto.action === 'WRITE_OFF_UNAVAILABLE') {
        const outstanding = await client.query<{ quantity: string }>(
          `SELECT COALESCE(SUM(li.quantity - li.returned_quantity), 0)::text AS quantity
           FROM asset_loan_items li
           JOIN asset_loans loan ON loan.id = li.loan_id
           WHERE li.variant_id = $1 AND loan.status <> 'RETURNED'`,
          [id],
        );
        const unavailableForMaintenance = current.rows[0].total_quantity
          - current.rows[0].available_quantity
          - Number(outstanding.rows[0].quantity);
        if (dto.quantity > unavailableForMaintenance) {
          throw new BadRequestException('可修复或异常报废的非借出数量不足，请先核对借用记录');
        }
      }
      const nextTotal = current.rows[0].total_quantity + totalDelta;
      const nextAvailable = current.rows[0].available_quantity + availableDelta;
      if (nextTotal < 0 || nextAvailable < 0 || nextAvailable > nextTotal) {
        throw new BadRequestException('本次调整会导致库存数量不合理，请核对可用数量和在外数量');
      }
      if (current.rows[0].serialized && nextTotal > 1) {
        throw new BadRequestException('逐件编号物资每条最多代表 1 件；新增实物请建立新编号');
      }
      await client.query(
        `UPDATE asset_variants SET total_quantity = $1, available_quantity = $2, updated_at = NOW()
         WHERE id = $3`,
        [nextTotal, nextAvailable, id],
      );
      const movement = await client.query<{ id: string }>(
        `INSERT INTO asset_stock_movements(
           variant_id, movement_type, total_delta, available_delta, reason,
           source_type, source_id, operator_id, semester_id
         ) VALUES ($1, $2, $3, $4, $5, 'manual_adjustment', $1, $6,
                   (SELECT id FROM semesters WHERE is_active = TRUE LIMIT 1)) RETURNING id`,
        [id, dto.action, totalDelta, availableDelta, dto.reason.trim(), user.id],
      );
      await client.query(
        `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
         VALUES ($1, 'asset.stock.adjust', 'asset_stock_movement', $2, $3::jsonb)`,
        [user.id, movement.rows[0].id, JSON.stringify({ variantId: id, action: dto.action, quantity: dto.quantity, reason: dto.reason.trim() })],
      );
    });
    return { message: '库存调整已登记' };
  }

  @Post('variants/:id/reclassify')
  async reclassifyVariant(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: ReclassifyVariantDto,
  ) {
    const permissions = assetPermissions(user);
    if (!permissions.canManageCatalog || !permissions.canManageStock) {
      throw new ForbiddenException('当前账号无权迁移物资库存');
    }
    if (id === dto.targetVariantId) throw new BadRequestException('源规格和目标规格不能相同');
    if (dto.reason.trim().length < 2) throw new BadRequestException('请填写至少 2 个字符的核对依据');
    const transferId = await this.db.transaction(async (client) => {
      const category = await client.query<{ id: string; tracking_mode: string; fit_enabled: boolean }>(
        `SELECT category.id, category.tracking_mode, category.fit_enabled
         FROM asset_categories category
         JOIN asset_variants variant ON variant.category_id = category.id
         WHERE variant.id = $1 AND category.is_active = TRUE
         FOR SHARE OF category`, [id],
      );
      if (!category.rows[0]) throw new NotFoundException('源规格或类别不存在');
      if (category.rows[0].tracking_mode !== 'SIZE_QUANTITY' || !category.rows[0].fit_enabled) {
        throw new BadRequestException('只有已启用版型区分的规格数量类别可以拆分库存');
      }
      const variants = await client.query<{
        id: string; category_id: string; label: string; fit: AssetFit;
        serialized: boolean; available_quantity: number; is_active: boolean;
      }>(
        `SELECT id, category_id, label, fit, serialized, available_quantity, is_active
         FROM asset_variants WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`,
        [[id, dto.targetVariantId]],
      );
      const source = variants.rows.find((variant) => variant.id === id);
      const target = variants.rows.find((variant) => variant.id === dto.targetVariantId);
      if (!source || !target || !source.is_active || !target.is_active) {
        throw new NotFoundException('源规格或目标规格不存在');
      }
      if (source.category_id !== category.rows[0].id || target.category_id !== source.category_id
        || source.label !== target.label || source.fit !== 'UNSPECIFIED'
        || target.fit === 'UNSPECIFIED' || source.serialized || target.serialized) {
        throw new BadRequestException('只能把同类别同尺码的待核验库存转入已核对版型');
      }
      if (source.available_quantity < dto.quantity) {
        throw new BadRequestException('可转入数量不足；借出或送修中的物资须待归还或修复后再核对');
      }
      const reclassification = await client.query<{ id: string }>(
        `INSERT INTO asset_variant_reclassifications(
           source_variant_id, target_variant_id, quantity, reason, created_by
         ) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [id, dto.targetVariantId, dto.quantity, dto.reason.trim(), user.id],
      );
      await client.query(
        `UPDATE asset_variants
         SET total_quantity = total_quantity - $1, available_quantity = available_quantity - $1, updated_at = NOW()
         WHERE id = $2`, [dto.quantity, id],
      );
      await client.query(
        `UPDATE asset_variants
         SET total_quantity = total_quantity + $1, available_quantity = available_quantity + $1, updated_at = NOW()
         WHERE id = $2`, [dto.quantity, dto.targetVariantId],
      );
      for (const [variantId, movementType, delta] of [
        [id, 'RECLASSIFY_OUT', -dto.quantity],
        [dto.targetVariantId, 'RECLASSIFY_IN', dto.quantity],
      ] as const) {
        await client.query(
          `INSERT INTO asset_stock_movements(
             variant_id, movement_type, total_delta, available_delta, reason,
             source_type, source_id, operator_id, semester_id
           ) VALUES ($1, $2, $3, $3, $4, 'variant_reclassification', $5, $6,
                     (SELECT id FROM semesters WHERE is_active = TRUE LIMIT 1))`,
          [variantId, movementType, delta, dto.reason.trim(), reclassification.rows[0].id, user.id],
        );
      }
      await client.query(
        `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
         VALUES ($1, 'asset.variant.reclassify', 'asset_variant_reclassification', $2, $3::jsonb)`,
        [user.id, reclassification.rows[0].id,
          JSON.stringify({ sourceVariantId: id, targetVariantId: dto.targetVariantId,
            quantity: dto.quantity, reason: dto.reason.trim() })],
      );
      return reclassification.rows[0].id;
    });
    return { id: transferId, message: '已将核对后的可用库存转入目标版型，原借出与历史记录保持不变' };
  }

  @Get('borrower-options')
  async borrowerOptions(@CurrentUser() user: AuthUser) {
    if (!assetPermissions(user).canDirectIssue) {
      throw new ForbiddenException('当前账号无权登记个人借用');
    }
    const result = await this.db.query(
      `SELECT account.username, account.display_name AS "displayName",
              account.member_type AS "memberType", account.org_unit AS "orgUnit"
       FROM users account
       WHERE account.is_active = TRUE AND account.role <> 'observer'
         AND EXISTS (
           SELECT 1
           FROM semester_memberships membership
           JOIN semesters semester ON semester.id = membership.semester_id
           WHERE membership.user_id = account.id
             AND membership.is_active = TRUE AND membership.member_type <> 'retired'
             AND semester.is_active = TRUE
         )
       ORDER BY account.display_name, account.username
       LIMIT 500`,
    );
    return result.rows;
  }

  private async canManageBorrowerLoan(
    actor: AuthUser, loan: { borrower_id: string; issued_by: string; contains_uniform: boolean },
    runner: Pick<DatabaseService,'query'> = this.db,
  ) {
    if (actor.globalCapabilities === undefined) return canManageLoanRecord(actor,loan.issued_by===actor.id,loan.contains_uniform);
    if (!loan.contains_uniform && loan.issued_by===actor.id && isGlobalCapability(actor,'asset.non_uniform.return_issued')) return true;
    if (isGlobalCapability(actor,'asset.loan.return.manage')) return true;
    if (!actor.capabilities.includes('asset.loan.return.manage')) return false;
    const { rows: [row] } = await runner.query<{ allowed: boolean }>(
      "SELECT organization_position_allows($1,'asset.loan.return.manage',$2,semester.id) AS allowed FROM semesters semester WHERE semester.is_active",
      [actor.id,loan.borrower_id],
    );
    return row?.allowed === true;
  }

  @Get('loans')
  async loans(@CurrentUser() user: AuthUser) {
    const canViewAll = canReadTeam(user) || isGlobalCapability(user,'asset.uniform.review') || isGlobalCapability(user,'asset.loan.read.managed');
    const canViewIssued = isGlobalCapability(user,'asset.non_uniform.issue') || isGlobalCapability(user,'asset.non_uniform.return_issued');
    const result = await this.db.query<{
      issuedById: string;
      borrowerId: string;
      scopedReturn: boolean;
      containsUniform: boolean;
      [key: string]: unknown;
    }>(
      `SELECT l.id,l.borrower_id AS "borrowerId",
              EXISTS (SELECT 1 FROM semesters s WHERE s.is_active
                AND organization_position_allows($1,'asset.loan.return.manage',l.borrower_id,s.id)) AS "scopedReturn",
              borrower.username AS "borrowerUsername",
              borrower.display_name AS "borrowerName", issuer.display_name AS "issuedByName",
              l.issued_by AS "issuedById",
              l.borrowed_at AS "borrowedAt", l.due_at AS "dueAt",
              l.returned_at AS "returnedAt", l.purpose,
              CASE WHEN l.status <> 'RETURNED' AND l.due_at < NOW() THEN 'OVERDUE' ELSE l.status END AS status,
              EXISTS (
                SELECT 1 FROM asset_loan_items scope_item
                JOIN asset_variants scope_variant ON scope_variant.id = scope_item.variant_id
                JOIN asset_categories scope_category ON scope_category.id = scope_variant.category_id
                WHERE scope_item.loan_id = l.id AND scope_category.overview_group = '礼服'
              ) AS "containsUniform",
              COALESCE(json_agg(json_build_object(
                'variantId', v.id,
                'categoryId', c.id,
                'name', c.name,
                'label', ${variantDisplayLabelSql('v')},
                'allowPartialReturn', c.allow_partial_return,
                'quantity', li.quantity,
                'returnedQuantity', li.returned_quantity,
                'damageNote', li.damage_note
              ) ORDER BY c.name, v.label), '[]'::json) AS items,
              COALESCE((
                SELECT json_agg(json_build_object(
                  'id', re.id, 'variantId', re.variant_id, 'name', rc.name,
                  'label', ${variantDisplayLabelSql('rv')}, 'quantity', re.quantity, 'damageNote', re.damage_note,
                  'disposition', re.disposition,
                  'returnedByName', ru.display_name, 'returnedAt', re.returned_at
                ) ORDER BY re.returned_at DESC)
                FROM asset_return_events re
                JOIN asset_variants rv ON rv.id = re.variant_id
                JOIN asset_categories rc ON rc.id = rv.category_id
                JOIN users ru ON ru.id = re.returned_by
                WHERE re.loan_id = l.id
              ), '[]'::json) AS returns,
              COALESCE((
                SELECT json_agg(json_build_object(
                  'id', change.id, 'previousDueAt', change.previous_due_at,
                  'newDueAt', change.new_due_at, 'reason', change.reason,
                  'changedByName', changer.display_name, 'createdAt', change.created_at
                ) ORDER BY change.created_at DESC)
                FROM asset_loan_due_changes change
                JOIN users changer ON changer.id = change.changed_by
                WHERE change.loan_id = l.id
              ), '[]'::json) AS "dueDateChanges"
       FROM asset_loans l
       JOIN users borrower ON borrower.id = l.borrower_id
       JOIN users issuer ON issuer.id = l.issued_by
       JOIN asset_loan_items li ON li.loan_id = l.id
       JOIN asset_variants v ON v.id = li.variant_id
       JOIN asset_categories c ON c.id = v.category_id
       WHERE $2::boolean OR l.borrower_id=$1 OR ($3::boolean AND l.issued_by=$1)
         OR EXISTS (SELECT 1 FROM semesters s WHERE s.is_active AND (
           organization_position_allows($1,'asset.loan.read.managed',l.borrower_id,s.id)
           OR organization_position_allows($1,'asset.loan.return.manage',l.borrower_id,s.id)
           OR organization_position_allows($1,'asset.uniform.review',l.borrower_id,s.id)))
       GROUP BY l.id, borrower.username, borrower.display_name, issuer.display_name
       ORDER BY CASE
                  WHEN l.status <> 'RETURNED' AND l.due_at IS NOT NULL AND l.due_at < NOW() THEN 0
                  WHEN l.status IN ('BORROWED', 'PARTIAL', 'OVERDUE') THEN 1
                  ELSE 2
                END,
                l.borrowed_at DESC`,
      [user.id, canViewAll, canViewIssued],
    );
    return result.rows.map(({ scopedReturn, borrowerId: _borrowerId, ...loan }) => ({
      ...loan,
      canManage: scopedReturn || canManageLoanRecord(user,loan.issuedById===user.id,loan.containsUniform),
    }));
  }

  @Get('return-requests')
  async returnRequests(@CurrentUser() user: AuthUser) {
    const canReview = isGlobalCapability(user,'asset.uniform.review');
    const result = await this.db.query<{
      requesterId: string; status: string; canReviewTarget: boolean; canReceiveTarget: boolean; [key: string]: unknown;
    }>(
      `SELECT request.id, request.loan_id AS "loanId", request.requester_id AS "requesterId",
              borrower.display_name AS "requesterName", request.note, request.status,
              ($2::boolean OR EXISTS(SELECT 1 FROM semesters s WHERE s.is_active
                AND organization_position_allows($1,'asset.uniform.review',request.requester_id,s.id))) AS "canReviewTarget",
              EXISTS(SELECT 1 FROM semesters s WHERE s.is_active
                AND organization_position_allows($1,'asset.uniform.dispatch',request.requester_id,s.id)) AS "canReceiveTarget",
              request.review_note AS "reviewNote", reviewer.display_name AS "reviewedByName",
              receiver.display_name AS "completedByName", request.created_at AS "createdAt",
              request.reviewed_at AS "reviewedAt", request.completed_at AS "completedAt",
              COALESCE((SELECT json_agg(json_build_object(
                'variantId', item.variant_id, 'quantity', item.quantity,
                'name', category.name, 'label', ${variantDisplayLabelSql('variant')}
              ) ORDER BY category.name, variant.label)
              FROM asset_loan_return_request_items item
              JOIN asset_variants variant ON variant.id = item.variant_id
              JOIN asset_categories category ON category.id = variant.category_id
              WHERE item.request_id = request.id), '[]'::json) AS items
       FROM asset_loan_return_requests request
       JOIN users borrower ON borrower.id = request.requester_id
       LEFT JOIN users reviewer ON reviewer.id = request.reviewed_by
       LEFT JOIN users receiver ON receiver.id = request.completed_by
       WHERE $2::boolean OR request.requester_id = $1 OR EXISTS(SELECT 1 FROM semesters s WHERE s.is_active AND (
         organization_position_allows($1,'asset.uniform.review',request.requester_id,s.id)
         OR organization_position_allows($1,'asset.uniform.dispatch',request.requester_id,s.id)))
       ORDER BY request.created_at DESC LIMIT 500`,
      [user.id, canReview],
    );
    return result.rows.map(({ canReviewTarget, canReceiveTarget, ...request }) => ({
      ...request,
      canReview: request.status === 'PENDING' && canReviewTarget
        && (request.requesterId !== user.id || user.role === 'admin'),
      canReceive: request.status === 'APPROVED'
        && (canReceiveTarget || isGlobalCapability(user,'asset.uniform.dispatch')),
    }));
  }

  @Post('loans/:id/return-requests')
  async createReturnRequest(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: CreateReturnRequestDto,
  ) {
    this.validateItems(dto.items);
    const requestId = await this.db.transaction(async (client) => {
      const loan = await client.query<{ borrower_id: string; status: string }>(
        'SELECT borrower_id, status FROM asset_loans WHERE id = $1 FOR UPDATE', [id],
      );
      if (!loan.rows[0]) throw new NotFoundException('借用单不存在');
      if (loan.rows[0].borrower_id !== user.id) throw new ForbiddenException('只能申请归还本人借用的物资');
      if (loan.rows[0].status === 'RETURNED') throw new BadRequestException('该借用单已经全部归还');
      const active = await client.query(
        `SELECT 1 FROM asset_loan_return_requests
         WHERE loan_id = $1 AND status IN ('PENDING', 'APPROVED')`, [id],
      );
      if (active.rowCount) throw new ConflictException('已有待处理的归还申请，请等待处理');
      const outstanding = await client.query<{
        variant_id: string; category_id: string; category_name: string;
        allow_partial_return: boolean; remaining: number;
      }>(
        `SELECT item.variant_id, category.id AS category_id, category.name AS category_name,
                category.allow_partial_return,
                item.quantity - item.returned_quantity AS remaining
         FROM asset_loan_items item
         JOIN asset_variants variant ON variant.id = item.variant_id
         JOIN asset_categories category ON category.id = variant.category_id
         WHERE item.loan_id = $1 AND item.quantity > item.returned_quantity
         ORDER BY item.variant_id FOR UPDATE OF item`, [id],
      );
      const selected = new Map(dto.items.map((item) => [item.variantId, item.quantity]));
      for (const item of dto.items) {
        const current = outstanding.rows.find((row) => row.variant_id === item.variantId);
        if (!current) throw new BadRequestException('归还申请包含不属于该借用单的物资');
        if (item.quantity > current.remaining) throw new BadRequestException('申请归还数量超过未归还数量');
      }
      for (const item of outstanding.rows) {
        if (item.allow_partial_return) continue;
        const returningCategory = outstanding.rows.some((row) =>
          row.category_id === item.category_id && selected.has(row.variant_id));
        if (returningCategory && selected.get(item.variant_id) !== item.remaining) {
          throw new BadRequestException(`${item.category_name}不允许分批归还，请一次申请该类别全部未还物资`);
        }
      }
      const request = await client.query<{ id: string }>(
        `INSERT INTO asset_loan_return_requests(loan_id, requester_id, note)
         VALUES ($1, $2, $3) RETURNING id`, [id, user.id, dto.note?.trim() || null],
      );
      for (const item of dto.items) {
        await client.query(
          `INSERT INTO asset_loan_return_request_items(request_id, variant_id, quantity)
           VALUES ($1, $2, $3)`, [request.rows[0].id, item.variantId, item.quantity],
        );
      }
      await client.query(
        `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
         VALUES ($1, 'asset.loan.return_request.create', 'asset_loan_return_request', $2, $3::jsonb)`,
        [user.id, request.rows[0].id, JSON.stringify({ loanId: id, items: dto.items })],
      );
      return request.rows[0].id;
    });
    return { id: requestId, message: '归还申请已提交，等待后勤审批' };
  }

  @Patch('return-requests/:id/review')
  async reviewReturnRequest(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: ReviewReturnRequestDto,
  ) {
    if (!assetPermissions(user).canReviewUniform) {
      throw new ForbiddenException('只有后勤组可以审批归还申请');
    }
    if (dto.status === 'REJECTED' && !dto.reviewNote?.trim()) {
      throw new BadRequestException('驳回归还申请时必须填写原因');
    }
    await this.db.transaction(async (client) => {
      const request = await client.query<{ requester_id: string; status: string }>(
        'SELECT requester_id, status FROM asset_loan_return_requests WHERE id = $1 FOR UPDATE', [id],
      );
      if (!request.rows[0]) throw new NotFoundException('归还申请不存在');
      if (!isGlobalCapability(user,'asset.uniform.review')) {
        const term = (await client.query<{ id: string }>('SELECT id FROM semesters WHERE is_active')).rows[0];
        if (!term) throw new ForbiddenException('当前没有可审核归还申请的学期。');
        await new OrganizationAccessService(this.db).assertMemberScope(user,'asset.uniform.review',request.rows[0].requester_id,term.id,client);
      }
      if (request.rows[0].status !== 'PENDING') throw new BadRequestException('该归还申请已经处理');
      if (request.rows[0].requester_id === user.id && user.role !== 'admin') {
        throw new ForbiddenException('不能审批本人提交的归还申请');
      }
      await client.query(
        `UPDATE asset_loan_return_requests
         SET status = $1, review_note = $2, reviewed_by = $3, reviewed_at = NOW(), updated_at = NOW()
         WHERE id = $4`,
        [dto.status, dto.reviewNote?.trim() || null, user.id, id],
      );
      await client.query(
        `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
         VALUES ($1, 'asset.loan.return_request.review', 'asset_loan_return_request', $2, $3::jsonb)`,
        [user.id, id, JSON.stringify({ status: dto.status, reviewNote: dto.reviewNote?.trim() || null })],
      );
    });
    return { message: dto.status === 'APPROVED' ? '归还申请已批准，等待后勤组长核对入库' : '归还申请已驳回' };
  }

  @Get('loan-requests')
  async loanRequests(@CurrentUser() user: AuthUser) {
    const result = await this.db.query<{
      routingType: 'LOGISTICS_GROUP' | 'LEGACY_RELATION';
      requesterId: string;
      requesterUsername: string;
      canReviewTarget: boolean;
      canDispatchTarget: boolean;
      containsNonUniform: boolean;
      [key: string]: unknown;
    }>(
      `SELECT request.id, request.status, request.purpose,
              request.due_at AS "dueAt", request.review_note AS "reviewNote",
              request.routing_type AS "routingType",
              request.created_at AS "createdAt", request.reviewed_at AS "reviewedAt",
              request.dispatched_at AS "dispatchedAt",
              request.loan_id AS "loanId",
              requester.id AS "requesterId", requester.username AS "requesterUsername",
              requester.display_name AS "requesterName",
              approver.username AS "approverUsername",
              approver.display_name AS "approverName",
              reviewer.display_name AS "reviewedByName",
              dispatcher.display_name AS "dispatchedByName",
              EXISTS (
                SELECT 1 FROM asset_loan_request_items item
                JOIN asset_variants variant ON variant.id = item.variant_id
                JOIN asset_categories category ON category.id = variant.category_id
                WHERE item.request_id = request.id AND category.overview_group IS DISTINCT FROM '礼服'
              ) AS "containsNonUniform",
              organization_position_allows($1,'asset.uniform.review',request.requester_id,request.semester_id) AS "canReviewTarget",
              organization_position_allows($1,'asset.uniform.dispatch',request.requester_id,request.semester_id) AS "canDispatchTarget",
              COALESCE((
                SELECT json_agg(eligible.display_name ORDER BY eligible.display_name)
                FROM asset_loan_request_approvers assigned
                JOIN users eligible ON eligible.id = assigned.approver_id
                WHERE assigned.request_id = request.id
              ), '[]'::json) AS "eligibleApproverNames",
              COALESCE((
                SELECT json_agg(json_build_object(
                  'variantId', variant.id, 'categoryName', category.name,
                  'label', ${variantDisplayLabelSql('variant')}, 'quantity', item.quantity,
                  'availableQuantity', variant.available_quantity
                ) ORDER BY category.name, variant.label)
                FROM asset_loan_request_items item
                JOIN asset_variants variant ON variant.id = item.variant_id
                JOIN asset_categories category ON category.id = variant.category_id
                WHERE item.request_id = request.id
              ), '[]'::json) AS items
       FROM asset_loan_requests request
       JOIN users requester ON requester.id = request.requester_id
       LEFT JOIN users approver ON approver.id = request.approver_id
       LEFT JOIN users reviewer ON reviewer.id = request.reviewed_by
       LEFT JOIN users dispatcher ON dispatcher.id = request.dispatched_by
       WHERE request.requester_id=$1
         OR organization_position_allows($1,'asset.uniform.review',request.requester_id,request.semester_id)
         OR organization_position_allows($1,'asset.uniform.dispatch',request.requester_id,request.semester_id)
         OR organization_position_allows($1,'asset.loan.read.managed',request.requester_id,request.semester_id)
       ORDER BY CASE request.status WHEN 'PENDING' THEN 0 WHEN 'APPROVED' THEN 1 ELSE 2 END,
                request.created_at DESC, request.id DESC`,
      [user.id],
    );
    const eligibilityByRequester = new Map<string, Map<string, { allowed: boolean; canRequest: boolean }>>();
    await this.db.transaction(async (client) => {
      for (const request of result.rows) {
        if (!['PENDING', 'APPROVED'].includes(String(request.status))
          || eligibilityByRequester.has(request.requesterId)) continue;
        const variantIds = result.rows
          .filter((item) => item.requesterId === request.requesterId
            && ['PENDING', 'APPROVED'].includes(String(item.status)))
          .flatMap((item) => (item.items as Array<{ variantId: string }>).map((entry) => entry.variantId));
        eligibilityByRequester.set(request.requesterId,
          await this.borrowPolicy.eligibilityForUser(client, request.requesterId, variantIds));
      }
    });
    return result.rows.map(({ canReviewTarget, canDispatchTarget, ...request }) => ({
      ...request,
      eligibilityBlocked: ['PENDING', 'APPROVED'].includes(String(request.status))
        && (request.items as Array<{ variantId: string }>).some((item) =>
          !eligibilityByRequester.get(request.requesterId)?.get(item.variantId)?.canRequest),
      canReview: request.requesterUsername === user.username
        ? canSelfProcessUniformRequest(user, request.containsNonUniform)
        : canReviewTarget,
      canDispatch: request.requesterUsername === user.username
        ? canSelfProcessUniformRequest(user, request.containsNonUniform)
        : canDispatchTarget,
      routingLabel: request.routingType === 'LOGISTICS_GROUP'
        ? '按当前职务权限审批和出库'
        : '旧审批关系（兼容历史数据）',
      isLegacyRouting: request.routingType === 'LEGACY_RELATION',
    }));
  }

  @Post('loan-requests')
  async createLoanRequest(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateLoanRequestDto,
  ) {
    this.validateItems(dto.items);
    const purpose = dto.purpose.trim();
    if (purpose.length < 2) throw new BadRequestException('请填写至少 2 个字符的借用用途');
    if (dto.dueAt && dto.dueAt.slice(0, 10) < shanghaiToday()) {
      throw new BadRequestException('计划归还日期不能早于今天');
    }
    const dueAt = dto.dueAt ? new Date(dto.dueAt) : null;
    const requestInfo = await this.db.transaction(async (client) => {
      const semester = await client.query<{ id: string }>(
        `SELECT id FROM semesters
         WHERE is_active = TRUE AND status = 'ACTIVE' LIMIT 1 FOR SHARE`,
      );
      if (!semester.rows[0]) throw new BadRequestException('当前学期未开放新的物资借用申请');
      const variantIds = dto.items.map((item) => item.variantId);
      const validVariants = await client.query<{ id: string }>(
        `SELECT variant.id
         FROM asset_variants variant
         JOIN asset_categories category ON category.id = variant.category_id
         WHERE variant.id = ANY($1::uuid[]) AND variant.is_active = TRUE
           AND category.is_active = TRUE AND category.tracking_mode <> 'CONSUMABLE'
         FOR SHARE OF variant`,
        [variantIds],
      );
      if (validVariants.rows.length !== variantIds.length) {
        throw new BadRequestException('借用申请中包含已停用或不能借用的物资');
      }
      await this.borrowPolicy.assertEligible(client, user.id, variantIds, true);
      const logisticsApprovers = await client.query<{ approver_id: string }>(
        `SELECT approver.id AS approver_id FROM users approver
         WHERE approver.id<>$2 AND organization_position_allows(approver.id,'asset.uniform.review',$2,$1)
         ORDER BY approver.username`,
        [semester.rows[0].id, user.id],
      );
      const routingType = 'LOGISTICS_GROUP';
      const approverIds = logisticsApprovers.rows.map((row) => row.approver_id);
      const request = await client.query<{ id: string }>(
        `INSERT INTO asset_loan_requests(
           semester_id, requester_id, approver_id, purpose, due_at, routing_type
         ) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [
          semester.rows[0].id,
          user.id,
          approverIds[0] ?? null,
          purpose,
          dueAt,
          routingType,
        ],
      );
      for (const approverId of approverIds) {
        await client.query(
          `INSERT INTO asset_loan_request_approvers(request_id, approver_id)
           VALUES ($1, $2) ON CONFLICT DO NOTHING`,
          [request.rows[0].id, approverId],
        );
      }
      for (const item of dto.items) {
        await client.query(
          `INSERT INTO asset_loan_request_items(request_id, variant_id, quantity)
           VALUES ($1, $2, $3)`,
          [request.rows[0].id, item.variantId, item.quantity],
        );
      }
      await client.query(
        `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
         VALUES ($1, 'asset.loan_request.create', 'asset_loan_request', $2, $3::jsonb)`,
        [user.id, request.rows[0].id, JSON.stringify({
          itemCount: dto.items.length,
          approverIds,
          routingType,
        })],
      );
      return { id: request.rows[0].id, approverCount: approverIds.length };
    });
    return {
      id: requestInfo.id,
      message: `物资借用申请已提交${dueAt ? `；计划归还日期为 ${dueAt.toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' })}` : '；未设置归还日期'}${requestInfo.approverCount ? '' : '；当前学期尚未配置后勤组，暂由系统管理员处理'}`,
    };
  }

  @Patch('loan-requests/:id/review')
  async reviewLoanRequest(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: ReviewLoanRequestDto,
  ) {
    await this.db.transaction(async (client) => {
      const requestResult = await client.query<{
        requester_id: string;
        semester_id: string;
        routing_type: 'LOGISTICS_GROUP' | 'LEGACY_RELATION';
        is_assigned: boolean;
        contains_non_uniform: boolean;
        status: 'PENDING' | 'APPROVED' | 'DISPATCHED' | 'REJECTED' | 'CANCELLED';
      }>(
        `SELECT request.requester_id, request.semester_id, request.routing_type, request.status,
                EXISTS (
                  SELECT 1 FROM asset_loan_request_items item
                  JOIN asset_variants variant ON variant.id = item.variant_id
                  JOIN asset_categories category ON category.id = variant.category_id
                  WHERE item.request_id = request.id AND category.overview_group IS DISTINCT FROM '礼服'
                ) AS contains_non_uniform,
                EXISTS (
                  SELECT 1 FROM asset_loan_request_approvers assigned
                  WHERE assigned.request_id = request.id AND assigned.approver_id = $2
                ) AS is_assigned
         FROM asset_loan_requests request
         WHERE request.id = $1 FOR UPDATE OF request`,
        [id, user.id],
      );
      const request = requestResult.rows[0];
      if (!request) throw new NotFoundException('礼服借用申请不存在');
      if (request.status !== 'PENDING') throw new BadRequestException('该借用申请已经处理');
      const selfProcessing = request.requester_id === user.id;
      if (selfProcessing && !canSelfProcessUniformRequest(user, request.contains_non_uniform)) {
        if (request.contains_non_uniform) throw new ForbiddenException('本人的非礼服物资申请须由后勤组审批');
        throw new ForbiddenException('只有刀手、后勤组组长、大队长或教练员可以审批本人的礼服申请');
      }
      if (!selfProcessing) await new OrganizationAccessService(this.db)
        .assertMemberScope(user,'asset.uniform.review',request.requester_id,request.semester_id,client);
      const reviewNote = dto.reviewNote?.trim() || null;
      if (dto.status === 'REJECTED' && !reviewNote) {
        throw new BadRequestException('驳回借用申请时必须填写原因');
      }
      if (dto.status === 'APPROVED') {
        const items = await client.query<{ variant_id: string }>(
          'SELECT variant_id FROM asset_loan_request_items WHERE request_id = $1', [id],
        );
        await this.borrowPolicy.assertEligible(client, request.requester_id,
          items.rows.map((item) => item.variant_id), true);
      }

      await client.query(
        `UPDATE asset_loan_requests SET status = $1, review_note = $2,
                reviewed_by = $3, reviewed_at = NOW(), updated_at = NOW()
         WHERE id = $4`,
        [dto.status, reviewNote, user.id, id],
      );
      await client.query(
        `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
         VALUES ($1, 'asset.loan_request.review', 'asset_loan_request', $2, $3::jsonb)`,
        [user.id, id, JSON.stringify({ status: dto.status })],
      );
    });
    return {
      message: dto.status === 'APPROVED'
        ? '借用申请已批准，等待队员领取后出库'
        : '借用申请已驳回并保留审批记录',
    };
  }

  @Patch('loan-requests/:id/dispatch')
  async dispatchLoanRequest(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
  ) {
    const result = await this.db.transaction(async (client) => {
      const requestResult = await client.query<{
        requester_id: string;
        semester_id: string;
        requester_username: string;
        routing_type: 'LOGISTICS_GROUP' | 'LEGACY_RELATION';
        is_assigned: boolean;
        contains_non_uniform: boolean;
        purpose: string;
        due_at: Date | null;
        status: 'PENDING' | 'APPROVED' | 'DISPATCHED' | 'REJECTED' | 'CANCELLED';
      }>(
        `SELECT request.requester_id, request.semester_id, requester.username AS requester_username,
                request.routing_type, request.purpose, request.due_at, request.status,
                EXISTS (
                  SELECT 1 FROM asset_loan_request_items item
                  JOIN asset_variants variant ON variant.id = item.variant_id
                  JOIN asset_categories category ON category.id = variant.category_id
                  WHERE item.request_id = request.id AND category.overview_group IS DISTINCT FROM '礼服'
                ) AS contains_non_uniform,
                EXISTS (
                  SELECT 1 FROM asset_loan_request_approvers assigned
                  WHERE assigned.request_id = request.id AND assigned.approver_id = $2
                ) AS is_assigned
         FROM asset_loan_requests request
         JOIN users requester ON requester.id = request.requester_id
         WHERE request.id = $1 FOR UPDATE OF request`,
        [id, user.id],
      );
      const request = requestResult.rows[0];
      if (!request) throw new NotFoundException('礼服借用申请不存在');
      if (!['PENDING', 'APPROVED'].includes(request.status)) {
        throw new BadRequestException('该借用申请当前不能出库');
      }
      const selfProcessing = request.requester_id === user.id;
      if (selfProcessing && !canSelfProcessUniformRequest(user, request.contains_non_uniform)) {
        if (request.contains_non_uniform) throw new ForbiddenException('本人的非礼服物资申请须由后勤组长或系统管理员出库');
        throw new ForbiddenException('只有刀手、后勤组组长、大队长或教练员可以为本人办理礼服出库');
      }
      if (!selfProcessing) await new OrganizationAccessService(this.db)
        .assertMemberScope(user,'asset.uniform.dispatch',request.requester_id,request.semester_id,client);

      const items = await client.query<LoanItemInput>(
        `SELECT variant_id AS "variantId", quantity
         FROM asset_loan_request_items WHERE request_id = $1`,
        [id],
      );
      const automaticallyApproved = request.status === 'PENDING';
      const loanId = await this.createLoanInsideTransaction(
        client,
        request.requester_id,
        request.requester_username,
        user.id,
        request.purpose,
        request.due_at,
        items.rows,
        automaticallyApproved ? '物资申请直接批准并出库' : '已批准物资申请出库',
        true,
      );
      await client.query(
        `UPDATE asset_loan_requests
         SET status = 'DISPATCHED',
             reviewed_by = COALESCE(reviewed_by, $1),
             reviewed_at = COALESCE(reviewed_at, NOW()),
             dispatched_by = $1, dispatched_at = NOW(),
             loan_id = $2, updated_at = NOW()
         WHERE id = $3`,
        [user.id, loanId, id],
      );
      if (automaticallyApproved) {
        await client.query(
          `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
           VALUES ($1, 'asset.loan_request.review', 'asset_loan_request', $2, $3::jsonb)`,
          [user.id, id, JSON.stringify({ status: 'APPROVED', automatic: true, triggeredBy: 'dispatch' })],
        );
      }
      await client.query(
        `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
         VALUES ($1, 'asset.loan_request.dispatch', 'asset_loan_request', $2, $3::jsonb)`,
        [user.id, id, JSON.stringify({ loanId, automaticallyApproved })],
      );
      return { loanId, automaticallyApproved };
    });
    return {
      ...result,
      message: result.automaticallyApproved
        ? '申请已自动批准并完成出库，库存已扣减并生成借用单'
        : '礼服已出库，库存已扣减并生成借用单',
    };
  }

  @Patch('loan-requests/:id/cancel')
  async cancelLoanRequest(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
  ) {
    await this.db.transaction(async (client) => {
      const request = await client.query<{ requester_id: string; status: string }>(
        `SELECT requester_id, status FROM asset_loan_requests
         WHERE id = $1 FOR UPDATE`,
        [id],
      );
      if (!request.rows[0] || request.rows[0].requester_id !== user.id) {
        throw new NotFoundException('礼服借用申请不存在');
      }
      if (request.rows[0].status !== 'PENDING') {
        throw new BadRequestException('只有待审批的借用申请可以撤销');
      }
      await client.query(
        `UPDATE asset_loan_requests SET status = 'CANCELLED', updated_at = NOW()
         WHERE id = $1`,
        [id],
      );
      await client.query(
        `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id)
         VALUES ($1, 'asset.loan_request.cancel', 'asset_loan_request', $2)`,
        [user.id, id],
      );
    });
    return { message: '礼服借用申请已撤销，审批记录仍会保留' };
  }

  @Patch('loans/:id/due-date')
  async updateLoanDueDate(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: UpdateLoanDueDateDto,
  ) {
    const reason = dto.reason.trim();
    const dueDate = dto.dueDate.slice(0, 10);
    if (dueDate < shanghaiToday()) throw new BadRequestException('新的归还日期不能早于今天');
    const result = await this.db.transaction(async (client) => {
      const current = await client.query<{
        status: 'BORROWED' | 'PARTIAL' | 'RETURNED' | 'OVERDUE';
        borrowed_date: string;
        previous_due_date: string | null;
        previous_due_at: Date | null;
        issued_by: string;
        borrower_id: string;
        contains_uniform: boolean;
      }>(
        `SELECT status,
                TO_CHAR(borrowed_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD') AS borrowed_date,
                TO_CHAR(due_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD') AS previous_due_date,
                due_at AS previous_due_at, issued_by, borrower_id,
                EXISTS (
                  SELECT 1 FROM asset_loan_items item
                  JOIN asset_variants variant ON variant.id = item.variant_id
                  JOIN asset_categories category ON category.id = variant.category_id
                  WHERE item.loan_id = asset_loans.id AND category.overview_group = '礼服'
                ) AS contains_uniform
         FROM asset_loans WHERE id = $1 FOR UPDATE`,
        [id],
      );
      const loan = current.rows[0];
      if (!loan) throw new NotFoundException('借用单不存在');
      if (!await this.canManageBorrowerLoan(user,loan,client)) {
        throw new ForbiddenException('当前账号无权调整该借用单期限');
      }
      if (loan.status === 'RETURNED') throw new BadRequestException('已经全部归还的借用单不能调整期限');
      if (dueDate < loan.borrowed_date) throw new BadRequestException('归还日期不能早于借出日期');
      if (dueDate === loan.previous_due_date) throw new BadRequestException('新的归还日期与当前期限相同');

      const newDueAt = `${dueDate}T23:59:59+08:00`;
      await client.query(
        `UPDATE asset_loans SET due_at = $1, updated_at = NOW(),
                status = CASE
                  WHEN status = 'OVERDUE' AND EXISTS (
                    SELECT 1 FROM asset_loan_items item
                    WHERE item.loan_id = asset_loans.id AND item.returned_quantity > 0
                  ) THEN 'PARTIAL'
                  WHEN status = 'OVERDUE' THEN 'BORROWED'
                  ELSE status
                END
         WHERE id = $2`,
        [newDueAt, id],
      );
      const change = await client.query<{ id: string }>(
        `INSERT INTO asset_loan_due_changes(
           loan_id, previous_due_at, new_due_at, reason, changed_by
         ) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [id, loan.previous_due_at, newDueAt, reason, user.id],
      );
      await client.query(
        `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
         VALUES ($1, 'asset.loan.due_date_update', 'asset_loan', $2, $3::jsonb)`,
        [user.id, id, JSON.stringify({
          previousDueDate: loan.previous_due_date,
          newDueDate: dueDate,
          reason,
          changeId: change.rows[0].id,
        })],
      );
      return change.rows[0];
    });
    return { id: result.id, message: '归还期限已调整并写入跟进记录' };
  }

  @Post('loans')
  async createLoan(@CurrentUser() user: AuthUser, @Body() dto: CreateLoanDto) {
    const permissions = assetPermissions(user);
    if (!permissions.canDirectIssue) {
      throw new ForbiddenException('当前账号无权直接登记物资借出');
    }
    this.validateItems(dto.items);
    if (dto.dueAt && dto.dueAt.slice(0, 10) < shanghaiToday()) {
      throw new BadRequestException('计划归还日期不能早于今天');
    }
    const loanId = await this.db.transaction(async (client) => {
      const borrower = await client.query<{ id: string }>(
        'SELECT id FROM users WHERE username = $1 AND is_active = TRUE',
        [dto.borrowerUsername.trim()],
      );
      if (!borrower.rows[0]) throw new NotFoundException('未找到借用人账号');

      await this.assertItemScope(client, dto.items, {
        nonUniform: permissions.directIssueScope === 'NON_UNIFORM',
        consumableOnly: false,
        borrowableOnly: true,
      });

      const loanId = await this.createLoanInsideTransaction(
        client,
        borrower.rows[0].id,
        dto.borrowerUsername.trim(),
        user.id,
        dto.purpose.trim(),
        dto.dueAt ? new Date(dto.dueAt) : null,
        dto.items,
        '负责人直接登记',
      );
      await client.query(
        `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
         VALUES ($1, 'asset.loan.create', 'asset_loan', $2, $3::jsonb)`,
        [user.id, loanId, JSON.stringify({ borrowerUsername: dto.borrowerUsername })],
      );
      return loanId;
    });
    return { id: loanId, message: '借出登记成功' };
  }

  @Post('consume')
  async consumeAssets(@CurrentUser() user: AuthUser, @Body() dto: ConsumeAssetsDto) {
    if (!assetPermissions(user).canConsumeNonUniform) {
      throw new ForbiddenException('当前账号无权登记物资消耗');
    }
    this.validateItems(dto.items);
    const reason = dto.reason.trim();
    const consumptionId = await this.db.transaction(async (client) => {
      await this.assertItemScope(client, dto.items, {
        nonUniform: true,
        consumableOnly: true,
        borrowableOnly: false,
      });
      const semester = await client.query<{ id: string }>(
        `SELECT id FROM semesters WHERE is_active = TRUE AND status = 'ACTIVE' LIMIT 1`,
      );
      const consumption = await client.query<{ id: string }>(
        `INSERT INTO asset_consumptions(semester_id, reason, recorded_by)
         VALUES ($1, $2, $3) RETURNING id`,
        [semester.rows[0]?.id ?? null, reason, user.id],
      );
      for (const item of [...dto.items].sort((left, right) => left.variantId.localeCompare(right.variantId))) {
        const variant = await client.query<{ total_quantity: number; available_quantity: number }>(
          `SELECT total_quantity, available_quantity FROM asset_variants
           WHERE id = $1 AND is_active = TRUE FOR UPDATE`,
          [item.variantId],
        );
        if (!variant.rows[0]) throw new NotFoundException('消耗物资不存在');
        if (variant.rows[0].available_quantity < item.quantity) {
          throw new BadRequestException('消耗数量超过当前可用库存');
        }
        await client.query(
          `INSERT INTO asset_consumption_items(consumption_id, variant_id, quantity)
           VALUES ($1, $2, $3)`,
          [consumption.rows[0].id, item.variantId, item.quantity],
        );
        await client.query(
          `UPDATE asset_variants
           SET total_quantity = total_quantity - $1,
               available_quantity = available_quantity - $1, updated_at = NOW()
           WHERE id = $2`,
          [item.quantity, item.variantId],
        );
        await client.query(
          `INSERT INTO asset_stock_movements(
             variant_id, movement_type, total_delta, available_delta, reason,
             source_type, source_id, operator_id, semester_id
           ) VALUES ($1, 'CONSUME', -($2::integer), -($2::integer), $3,
                     'asset_consumption', $4, $5, $6)`,
          [item.variantId, item.quantity, reason, consumption.rows[0].id, user.id, semester.rows[0]?.id ?? null],
        );
      }
      await client.query(
        `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
         VALUES ($1, 'asset.consume', 'asset_consumption', $2, $3::jsonb)`,
        [user.id, consumption.rows[0].id, JSON.stringify({ reason, items: dto.items })],
      );
      return consumption.rows[0].id;
    });
    return { id: consumptionId, message: '物资消耗已登记，账面库存和可用库存已同步核减' };
  }

  @Post('loan-reminders')
  async sendLoanReminders(@CurrentUser() user: AuthUser, @Body() dto: SendLoanRemindersDto) {
    if (!isGlobalCapability(user,'asset.uniform.dispatch')) {
      throw new ForbiddenException('只有后勤组长或系统管理员可以催促归还');
    }
    const loanIds = [...new Set(dto.loanIds ?? [])];
    if (dto.mode === 'SELECTED' && !loanIds.length) {
      throw new BadRequestException('请选择需要催促的借用单');
    }
    const count = await this.db.transaction(async (client) => {
      const targets = await client.query<{ id: string; borrower_id: string }>(
        `SELECT id, borrower_id FROM asset_loans
         WHERE status <> 'RETURNED'
           AND ($1::text = 'ALL' OR $1::text = 'SELECTED'
                OR ($1::text = 'OVER_7' AND borrowed_at <= NOW() - INTERVAL '7 days')
                OR ($1::text = 'OVER_30' AND borrowed_at <= NOW() - INTERVAL '30 days'))
           AND ($1::text <> 'SELECTED' OR id = ANY($2::uuid[]))
         ORDER BY id FOR UPDATE`, [dto.mode, loanIds],
      );
      if (dto.mode === 'SELECTED' && targets.rows.length !== loanIds.length) {
        throw new BadRequestException('所选借用单中存在已归还或无效记录，请刷新后重试');
      }
      for (const target of targets.rows) {
        await client.query(
          `INSERT INTO asset_loan_reminders(loan_id, borrower_id, sent_by)
           VALUES ($1, $2, $3)`, [target.id, target.borrower_id, user.id],
        );
      }
      if (targets.rows.length) {
        await client.query(
          `INSERT INTO audit_logs(actor_id, action, entity_type, details)
           VALUES ($1, 'asset.loan.remind', 'asset_loan_reminder', $2::jsonb)`,
          [user.id, JSON.stringify({ mode: dto.mode, loanIds: targets.rows.map((row) => row.id) })],
        );
      }
      return targets.rows.length;
    });
    return { count, message: count ? `已向 ${count} 张借用单的借用人发送归还提醒` : '没有符合条件的未归还借用单' };
  }

  @Post('loans/:id/return')
  async returnLoan(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: ReturnLoanDto,
  ) {
    this.validateItems(dto.items);
    await this.db.transaction(async (client) => {
      const loan = await client.query<{
        status: string;
        issued_by: string;
        borrower_id: string;
        contains_uniform: boolean;
      }>(
        `SELECT status, issued_by, borrower_id,
                EXISTS (
                  SELECT 1 FROM asset_loan_items item
                  JOIN asset_variants variant ON variant.id = item.variant_id
                  JOIN asset_categories category ON category.id = variant.category_id
                  WHERE item.loan_id = asset_loans.id AND category.overview_group = '礼服'
                ) AS contains_uniform
         FROM asset_loans WHERE id = $1 FOR UPDATE`,
        [id],
      );
      if (!loan.rows[0]) throw new NotFoundException('借用单不存在');
      if (!await this.canManageBorrowerLoan(user,loan.rows[0],client)) {
        throw new ForbiddenException('当前账号无权登记该借用单归还');
      }
      if (loan.rows[0].status === 'RETURNED') throw new BadRequestException('该借用单已经全部归还');

      if (dto.requestId) {
        if (!isGlobalCapability(user,'asset.uniform.dispatch')) {
          const term = (await client.query<{ id:string }>('SELECT id FROM semesters WHERE is_active')).rows[0];
          if (!term) throw new ForbiddenException('当前没有可办理归还入库的学期。');
          await new OrganizationAccessService(this.db).assertMemberScope(user,'asset.uniform.dispatch',loan.rows[0].borrower_id,term.id,client);
        }
        const request = await client.query<{ status: string }>(
          `SELECT status FROM asset_loan_return_requests
           WHERE id = $1 AND loan_id = $2 FOR UPDATE`, [dto.requestId, id],
        );
        if (!request.rows[0]) throw new NotFoundException('归还申请不存在');
        if (request.rows[0].status !== 'APPROVED') {
          throw new BadRequestException('归还申请尚未获批或已经处理');
        }
        const requested = await client.query<{ variant_id: string; quantity: number }>(
          `SELECT variant_id, quantity FROM asset_loan_return_request_items WHERE request_id = $1`,
          [dto.requestId],
        );
        const actual = new Map(dto.items.map((item) => [item.variantId, item.quantity]));
        if (actual.size !== requested.rows.length || requested.rows.some((item) =>
          actual.get(item.variant_id) !== item.quantity)) {
          throw new BadRequestException('入库数量必须与已批准的归还申请一致');
        }
      }

      const outstandingItems = await client.query<{
        variant_id: string; category_id: string; category_name: string;
        allow_partial_return: boolean; remaining: number;
      }>(
        `SELECT item.variant_id, category.id AS category_id, category.name AS category_name,
                category.allow_partial_return,
                item.quantity - item.returned_quantity AS remaining
         FROM asset_loan_items item
         JOIN asset_variants variant ON variant.id = item.variant_id
         JOIN asset_categories category ON category.id = variant.category_id
         WHERE item.loan_id = $1 AND item.quantity > item.returned_quantity
         ORDER BY item.variant_id FOR UPDATE OF item`,
        [id],
      );
      const returningById = new Map(dto.items.map((item) => [item.variantId, item.quantity]));
      for (const item of outstandingItems.rows) {
        if (item.allow_partial_return) continue;
        const returningCategory = outstandingItems.rows.some((candidate) =>
          candidate.category_id === item.category_id && returningById.has(candidate.variant_id));
        if (returningCategory && returningById.get(item.variant_id) !== item.remaining) {
          throw new BadRequestException(`${item.category_name}不允许分批归还，请本次归还该类别全部未归还物资`);
        }
      }

      for (const returned of dto.items) {
        const item = await client.query<{ quantity: number; returned_quantity: number }>(
          `SELECT quantity, returned_quantity FROM asset_loan_items
           WHERE loan_id = $1 AND variant_id = $2 FOR UPDATE`,
          [id, returned.variantId],
        );
        if (!item.rows[0]) throw new NotFoundException('归还物资不属于该借用单');
        const remaining = item.rows[0].quantity - item.rows[0].returned_quantity;
        if (returned.quantity > remaining) throw new BadRequestException('归还数量超过未归还数量');
        const disposition = returned.disposition ?? 'AVAILABLE';
        if (!['AVAILABLE', 'DAMAGED', 'LOST'].includes(disposition)) {
          throw new BadRequestException('归还物资状态不正确');
        }
        if (disposition !== 'AVAILABLE' && !returned.damageNote?.trim()) {
          throw new BadRequestException('损坏或遗失物资必须填写情况说明');
        }

        await client.query(
          `UPDATE asset_loan_items
           SET returned_quantity = returned_quantity + $1,
               damage_note = COALESCE($2, damage_note)
           WHERE loan_id = $3 AND variant_id = $4`,
          [returned.quantity, returned.damageNote?.trim() || null, id, returned.variantId],
        );
        const totalDelta = disposition === 'LOST' ? -returned.quantity : 0;
        const availableDelta = disposition === 'AVAILABLE' ? returned.quantity : 0;
        const variant = await client.query<{ total_quantity: number; available_quantity: number }>(
          'SELECT total_quantity, available_quantity FROM asset_variants WHERE id = $1 FOR UPDATE',
          [returned.variantId],
        );
        if (!variant.rows[0]) throw new NotFoundException('归还物资规格不存在');
        const nextTotal = variant.rows[0].total_quantity + totalDelta;
        const nextAvailable = variant.rows[0].available_quantity + availableDelta;
        if (nextTotal < 0 || nextAvailable > nextTotal) {
          throw new BadRequestException('归还状态会导致库存数量不合理，请先核对台账');
        }
        await client.query(
          `UPDATE asset_variants SET total_quantity = $1, available_quantity = $2, updated_at = NOW()
           WHERE id = $3`,
          [nextTotal, nextAvailable, returned.variantId],
        );
        const returnEvent = await client.query<{ id: string }>(
          `INSERT INTO asset_return_events(
             loan_id, variant_id, quantity, damage_note, disposition, returned_by
           ) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
          [id, returned.variantId, returned.quantity, returned.damageNote?.trim() || null, disposition, user.id],
        );
        const dispositionLabel = { AVAILABLE: '正常归还', DAMAGED: '损坏待修', LOST: '遗失处理' }[disposition];
        await client.query(
          `INSERT INTO asset_stock_movements(
             variant_id, movement_type, total_delta, available_delta, reason,
             source_type, source_id, operator_id, semester_id
           ) VALUES ($1, $2, $3, $4, $5, 'asset_return', $6, $7,
                     (SELECT semester_id FROM asset_loans WHERE id = $8))`,
          [
            returned.variantId,
            `RETURN_${disposition}`,
            totalDelta,
            availableDelta,
            `${dispositionLabel}${returned.damageNote?.trim() ? `：${returned.damageNote.trim()}` : ''}`,
            returnEvent.rows[0].id,
            user.id,
            id,
          ],
        );
      }

      const remaining = await client.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM asset_loan_items
         WHERE loan_id = $1 AND returned_quantity < quantity`,
        [id],
      );
      const fullyReturned = Number(remaining.rows[0].count) === 0;
      await client.query(
        `UPDATE asset_loans SET status = $1, returned_at = CASE WHEN $2 THEN NOW() ELSE NULL END,
                updated_at = NOW()
         WHERE id = $3`,
        [fullyReturned ? 'RETURNED' : 'PARTIAL', fullyReturned, id],
      );
      if (dto.requestId) {
        await client.query(
          `UPDATE asset_loan_return_requests
           SET status = 'COMPLETED', completed_by = $1, completed_at = NOW(), updated_at = NOW()
           WHERE id = $2`, [user.id, dto.requestId],
        );
      } else {
        await client.query(
          `UPDATE asset_loan_return_requests
           SET status = 'SUPERSEDED', updated_at = NOW()
           WHERE loan_id = $1 AND status IN ('PENDING', 'APPROVED')`, [id],
        );
      }
      await client.query(
        `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
         VALUES ($1, 'asset.loan.return', 'asset_loan', $2, $3::jsonb)`,
        [user.id, id, JSON.stringify({ items: dto.items, requestId: dto.requestId ?? null })],
      );
    });
    return { message: '归还登记成功' };
  }

  private async ensureVariantsCanBeArchived(
    client: PoolClient,
    variants: Array<{ id: string; total_quantity: number; available_quantity: number }>,
  ) {
    if (variants.some((variant) => variant.total_quantity !== 0 || variant.available_quantity !== 0)) {
      throw new BadRequestException('只有账面总量和可用量都为 0 的物资才能删除；请先核对并更正库存');
    }
    if (!variants.length) return;
    const ids = variants.map((variant) => variant.id);
    const related = await client.query<{ has_active_loan: boolean; has_open_request: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM asset_loan_items item
         JOIN asset_loans loan ON loan.id = item.loan_id
         WHERE item.variant_id = ANY($1::uuid[]) AND item.quantity > item.returned_quantity
       ) AS has_active_loan,
       EXISTS (
         SELECT 1 FROM asset_loan_request_items item
         JOIN asset_loan_requests request ON request.id = item.request_id
         WHERE item.variant_id = ANY($1::uuid[]) AND request.status IN ('PENDING', 'APPROVED')
       ) AS has_open_request`, [ids],
    );
    if (related.rows[0].has_active_loan || related.rows[0].has_open_request) {
      throw new BadRequestException('该物资仍有关联的未归还借用或待处理申请，不能删除');
    }
  }

  private validateItems(items: LoanItemInput[]) {
    if (!Array.isArray(items) || items.length === 0) {
      throw new BadRequestException('请至少选择一项物资');
    }
    const variantIds = new Set<string>();
    for (const item of items) {
      if (!item || !isUUID(item.variantId) || !Number.isInteger(item.quantity)
        || item.quantity <= 0 || item.quantity > 2147483647) {
        throw new BadRequestException('物资明细格式不正确');
      }
      if (variantIds.has(item.variantId)) throw new BadRequestException('同一种物资不能在借用单中重复添加');
      variantIds.add(item.variantId);
    }
  }

  private async assertItemScope(
    client: PoolClient,
    items: LoanItemInput[],
    options: { nonUniform: boolean; consumableOnly: boolean; borrowableOnly: boolean },
  ) {
    const result = await client.query<{
      id: string;
      overview_group: string | null;
      tracking_mode: string;
    }>(
      `SELECT variant.id, category.overview_group, category.tracking_mode
       FROM asset_variants variant
       JOIN asset_categories category ON category.id = variant.category_id
       WHERE variant.id = ANY($1::uuid[]) AND variant.is_active = TRUE
         AND category.is_active = TRUE`,
      [items.map((item) => item.variantId)],
    );
    if (result.rows.length !== items.length) throw new NotFoundException('物资明细包含不存在或已停用的规格');
    if (options.nonUniform && result.rows.some((row) => row.overview_group === '礼服')) {
      throw new ForbiddenException('活动宣教组只能直接办理非礼服物资');
    }
    if (options.consumableOnly && result.rows.some((row) => row.tracking_mode !== 'CONSUMABLE')) {
      throw new BadRequestException('只有按消耗品管理的非礼服物资可以登记消耗');
    }
    if (options.borrowableOnly && result.rows.some((row) => row.tracking_mode === 'CONSUMABLE')) {
      throw new BadRequestException('消耗品不能登记为借用，请使用“登记物资消耗”');
    }
  }

  private async createLoanInsideTransaction(
    client: PoolClient,
    borrowerId: string,
    borrowerUsername: string,
    issuerId: string,
    purpose: string,
    dueAt: Date | null,
    items: LoanItemInput[],
    sourceLabel: string,
    forRequest = false,
  ) {
    await this.borrowPolicy.assertEligible(client, borrowerId, items.map((item) => item.variantId), forRequest);
    const loan = await client.query<{ id: string }>(
      `INSERT INTO asset_loans(semester_id, borrower_id, issued_by, due_at, purpose)
       VALUES ((SELECT id FROM semesters WHERE is_active = TRUE LIMIT 1), $1, $2, $3, $4)
       RETURNING id`,
      [borrowerId, issuerId, dueAt, purpose],
    );
    for (const item of [...items].sort((left, right) => left.variantId.localeCompare(right.variantId))) {
      const variant = await client.query<{ available_quantity: number }>(
        'SELECT available_quantity FROM asset_variants WHERE id = $1 AND is_active = TRUE FOR UPDATE',
        [item.variantId],
      );
      if (!variant.rows[0]) throw new NotFoundException('借用物资不存在');
      if (variant.rows[0].available_quantity < item.quantity) {
        throw new BadRequestException('申请物资的可用数量不足，请调整申请或补充库存后重试');
      }
      await client.query(
        `INSERT INTO asset_loan_items(loan_id, variant_id, quantity)
         VALUES ($1, $2, $3)`,
        [loan.rows[0].id, item.variantId, item.quantity],
      );
      await client.query(
        'UPDATE asset_variants SET available_quantity = available_quantity - $1 WHERE id = $2',
        [item.quantity, item.variantId],
      );
      await client.query(
        `INSERT INTO asset_stock_movements(
           variant_id, movement_type, total_delta, available_delta, reason,
           source_type, source_id, operator_id, semester_id
         ) VALUES ($1, 'LOAN', 0, -($2::integer), $3, 'asset_loan', $4, $5,
                   (SELECT semester_id FROM asset_loans WHERE id = $4))`,
        [
          item.variantId,
          item.quantity,
          `${sourceLabel}，借给 ${borrowerUsername}：${purpose}`,
          loan.rows[0].id,
          issuerId,
        ],
      );
    }
    return loan.rows[0].id;
  }
}
