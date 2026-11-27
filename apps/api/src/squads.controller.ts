import { canReadTeam } from './observer-policy';
import { canConfigureAllSquads } from './squad-policy';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  ValidateIf,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import type { DatabaseError, PoolClient } from 'pg';
import { AppAuthGuard, CurrentUser } from './auth';
import { RequireCapabilities } from './authorization';
import { DatabaseService } from './database.service';
import type { AuthUser } from './types';

const squadStatuses = ['ACTIVE', 'ARCHIVED'] as const;

class CreateSquadDto {
  @IsString() @MinLength(2) @MaxLength(100) name!: string;
  @IsUUID() traineeSquadronId!: string;
  @ValidateIf((_object,value)=>value!==undefined) @IsArray() @ArrayMaxSize(12) @ArrayUnique() @IsUUID('4', { each: true })
  captainIds: string[] = [];
}

class UpdateSquadDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(100) name?: string;
  @IsOptional() @IsIn(squadStatuses) status?: (typeof squadStatuses)[number];
  @ValidateIf((_object,value)=>value!==undefined) @IsArray() @ArrayMaxSize(12) @ArrayUnique() @IsUUID('4', { each: true })
  captainIds?: string[];
}

@Controller('squads')
@UseGuards(AppAuthGuard)
export class SquadsController {
  constructor(private readonly db: DatabaseService) {}

  @Get()
  @RequireCapabilities('organization.squad.read.managed')
  async overview(@CurrentUser() user: AuthUser) {
    const semesterResult = await this.db.query<{ id: string; name: string; status: string }>(
      'SELECT id, name, status FROM semesters WHERE is_active = TRUE LIMIT 1',
    );
    const semester = semesterResult.rows[0] ?? null;
    const canConfigure = canConfigureAllSquads(user);
    if (!semester) {
      return {
        semester: null,
        canConfigure,
        squads: [],
        squadronOptions: [],
        captainCandidates: [],
      };
    }

    const [squadResult, squadronResult, candidateResult] = await Promise.all([
      this.db.query(
        `SELECT ts.id, ts.name, ts.status, ts.created_at AS "createdAt",
                sq.id AS "traineeSquadronId", sq.code AS "traineeSquadronCode",
                sq.name AS "traineeSquadronName",
                COALESCE(
                  JSONB_AGG(DISTINCT JSONB_BUILD_OBJECT(
                    'id', captain.id,
                    'username', captain.username,
                    'displayName', captain.display_name,
                    'squadronName', captain_sq.name
                  )) FILTER (WHERE captain.id IS NOT NULL),
                  '[]'::jsonb
                ) AS captains,
                COUNT(DISTINCT tsm.user_id) FILTER (WHERE tsm.ended_at IS NULL)::int AS "memberCount"
         FROM training_squads ts
         JOIN squadrons sq ON sq.id = ts.trainee_squadron_id
         LEFT JOIN eligible_training_squad_captains tsc
           ON tsc.squad_id = ts.id AND tsc.ended_at IS NULL
         LEFT JOIN users captain ON captain.id = tsc.user_id
         LEFT JOIN squadron_memberships captain_sqm
           ON captain_sqm.user_id = captain.id AND captain_sqm.ended_at IS NULL
         LEFT JOIN squadrons captain_sq ON captain_sq.id = captain_sqm.squadron_id
         LEFT JOIN training_squad_memberships tsm ON tsm.squad_id = ts.id
         WHERE ts.semester_id = $1
           AND ($2::boolean OR EXISTS (
             SELECT 1 FROM eligible_training_squad_captains own
             WHERE own.squad_id = ts.id AND own.user_id = $3 AND own.ended_at IS NULL
           ))
         GROUP BY ts.id, sq.id
         ORDER BY CASE ts.status WHEN 'ACTIVE' THEN 0 ELSE 1 END, ts.created_at, ts.name`,
        [semester.id, canConfigure || canReadTeam(user), user.id],
      ),
      this.db.query(
        `SELECT id, code, name, entry_year AS "entryYear", status
         FROM squadrons
         WHERE status = 'ACTIVE'
         ORDER BY entry_year DESC, code`,
      ),
      canConfigure
        ? this.db.query(
            `SELECT u.id, u.username, u.display_name AS "displayName",
                    own_sq.name AS "squadronName"
             FROM semester_memberships sm
             JOIN users u ON u.id = sm.user_id AND u.is_active = TRUE
             LEFT JOIN squadron_memberships sqm
               ON sqm.user_id = u.id AND sqm.ended_at IS NULL
             LEFT JOIN squadrons own_sq ON own_sq.id = sqm.squadron_id
             WHERE sm.semester_id = $1 AND sm.is_active = TRUE
               AND sm.member_type = 'formal' AND sm.duty_group = 'TRAINING'
               AND EXISTS (SELECT 1 FROM member_position_assignments p
                 JOIN organization_positions op ON op.code=p.position_code AND op.is_active=TRUE
                 WHERE p.user_id=u.id AND p.semester_id=sm.semester_id AND p.ended_at IS NULL
                   AND p.position_code IN ('SQUAD_CAPTAIN','SABER_BEARER'))
               AND (u.account_permanent OR u.left_on IS NULL OR u.left_on >= (NOW() AT TIME ZONE 'Asia/Shanghai')::date)
             ORDER BY u.display_name, u.username`,
            [semester.id],
          )
        : Promise.resolve({ rows: [] }),
    ]);

    return {
      semester,
      canConfigure,
      squads: squadResult.rows,
      squadronOptions: squadronResult.rows,
      captainCandidates: candidateResult.rows,
    };
  }

  @Post()
  async create(@CurrentUser() actor: AuthUser, @Body() dto: CreateSquadDto) {
    if (!canConfigureAllSquads(actor)) throw new ForbiddenException('只有刀手、主席团或全队分队配置人员可以创建分队');
    try {
      const result = await this.db.transaction(async (client) => {
        const semesterId = await this.currentSemesterId(client);
        await this.requireActiveSquadron(client, dto.traineeSquadronId);
        await this.requireEligibleCaptains(client, semesterId, dto.captainIds);

        const created = await client.query<{ id: string }>(
          `INSERT INTO training_squads(
             semester_id, trainee_squadron_id, name, created_by
           ) VALUES ($1, $2, $3, $4) RETURNING id`,
          [semesterId, dto.traineeSquadronId, dto.name.trim(), actor.id],
        );
        for (const captainId of dto.captainIds) {
          await client.query(
            `INSERT INTO training_squad_captains(squad_id, user_id, assigned_by)
             VALUES ($1, $2, $3)`,
            [created.rows[0].id, captainId, actor.id],
          );
        }
        await client.query(
          `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
           VALUES ($1, 'organization.squad.create', 'training_squad', $2, $3::jsonb)`,
          [
            actor.id,
            created.rows[0].id,
            JSON.stringify({
              semesterId,
              name: dto.name.trim(),
              traineeSquadronId: dto.traineeSquadronId,
              captainIds: dto.captainIds,
            }),
          ],
        );
        return created.rows[0];
      });
      return { ...result, message: `${dto.name.trim()}已创建${dto.captainIds.length ? '，分队长任命已生效' : '，可稍后任命分队长'}` };
    } catch (error) {
      if ((error as DatabaseError).code === '23505') {
        throw new ConflictException('当前学期已经存在同名分队');
      }
      throw error;
    }
  }

  @Patch(':id')
  @RequireCapabilities('organization.squad.manage')
  async update(
    @CurrentUser() actor: AuthUser,
    @Param('id') id: string,
    @Body() dto: UpdateSquadDto,
  ) {
    if (dto.name === undefined && dto.status === undefined && dto.captainIds === undefined) {
      throw new BadRequestException('没有需要更新的分队信息');
    }
    const canConfigure = canConfigureAllSquads(actor);
    if (!canConfigure && (dto.status !== undefined || dto.captainIds !== undefined)) {
      throw new ForbiddenException('分队长只能修改自己分队的名称');
    }

    try {
      await this.db.transaction(async (client) => {
        const semesterId = await this.currentSemesterId(client);
        const squadResult = await client.query<{ id: string }>(
          `SELECT ts.id FROM training_squads ts
           WHERE ts.id = $1 AND ts.semester_id = $2
             AND ($3::boolean OR EXISTS (
               SELECT 1 FROM eligible_training_squad_captains own
               WHERE own.squad_id = ts.id AND own.user_id = $4 AND own.ended_at IS NULL
             ))
           FOR UPDATE`,
          [id, semesterId, canConfigure, actor.id],
        );
        if (!squadResult.rows[0]) throw new NotFoundException('分队不存在或不属于你的管理范围');

        if (dto.captainIds) {
          await this.requireEligibleCaptains(client, semesterId, dto.captainIds);
          const currentResult = await client.query<{ user_id: string }>(
            `SELECT user_id FROM training_squad_captains
             WHERE squad_id = $1 AND ended_at IS NULL FOR UPDATE`,
            [id],
          );
          const currentIds = currentResult.rows.map((row) => row.user_id);
          const removed = currentIds.filter((captainId) => !dto.captainIds!.includes(captainId));
          const added = dto.captainIds.filter((captainId) => !currentIds.includes(captainId));
          if (removed.length) {
            await client.query(
              `UPDATE training_squad_captains
               SET ended_at = NOW(), ended_by = $2
               WHERE squad_id = $1 AND ended_at IS NULL AND user_id = ANY($3::uuid[])`,
              [id, actor.id, removed],
            );
          }
          for (const captainId of added) {
            await client.query(
              `INSERT INTO training_squad_captains(squad_id, user_id, assigned_by)
               VALUES ($1, $2, $3)`,
              [id, captainId, actor.id],
            );
          }
        }

        await client.query(
          `UPDATE training_squads
           SET name = CASE WHEN $2 THEN $3 ELSE name END,
               status = COALESCE($4, status), updated_at = NOW()
           WHERE id = $1`,
          [id, dto.name !== undefined, dto.name?.trim() || null, dto.status ?? null],
        );
        await client.query(
          `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
           VALUES ($1, 'organization.squad.update', 'training_squad', $2, $3::jsonb)`,
          [actor.id, id, JSON.stringify(dto)],
        );
      });
      return { message: '分队信息已更新，原分队长任职记录保持可追溯' };
    } catch (error) {
      if ((error as DatabaseError).code === '23505') {
        throw new ConflictException('当前学期已经存在同名分队');
      }
      throw error;
    }
  }

  private async currentSemesterId(client: PoolClient) {
    const semester = await client.query<{ id: string }>(
      `SELECT id FROM semesters
       WHERE is_active = TRUE AND status IN ('ACTIVE', 'REVIEW')
       LIMIT 1`,
    );
    if (!semester.rows[0]) throw new BadRequestException('当前没有可维护分队的学期');
    return semester.rows[0].id;
  }

  private async requireActiveSquadron(client: PoolClient, squadronId: string) {
    const squadron = await client.query(
      `SELECT 1 FROM squadrons WHERE id = $1 AND status = 'ACTIVE'`,
      [squadronId],
    );
    if (!squadron.rows[0]) throw new BadRequestException('目标中队不存在或已经归档');
  }

  private async requireEligibleCaptains(
    client: PoolClient,
    semesterId: string,
    captainIds: string[],
  ) {
    if (!captainIds.length) return;
    const candidates = await client.query<{ id: string }>(
      `SELECT u.id
       FROM semester_memberships sm
       JOIN users u ON u.id = sm.user_id AND u.is_active = TRUE
       WHERE sm.semester_id = $1 AND sm.is_active = TRUE
         AND sm.member_type = 'formal' AND sm.duty_group = 'TRAINING'
               AND EXISTS (SELECT 1 FROM member_position_assignments p
                 JOIN organization_positions op ON op.code=p.position_code AND op.is_active=TRUE
                 WHERE p.user_id=u.id AND p.semester_id=sm.semester_id AND p.ended_at IS NULL
                   AND p.position_code IN ('SQUAD_CAPTAIN','SABER_BEARER'))
               AND (u.account_permanent OR u.left_on IS NULL OR u.left_on >= (NOW() AT TIME ZONE 'Asia/Shanghai')::date)
         AND u.id = ANY($2::uuid[])`,
      [semesterId, captainIds],
    );
    if (candidates.rows.length !== new Set(captainIds).size) {
      throw new BadRequestException('只能任命有效的训练组正式役分队长或刀手');
    }
  }
}
