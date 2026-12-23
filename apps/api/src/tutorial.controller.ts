import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsIn,
} from 'class-validator';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Post,
  UseGuards,
} from '@nestjs/common';
import { AllowObserverRead, AllowObserverSelfService, AppAuthGuard, CurrentUser } from './auth';
import { DatabaseService } from './database.service';
import {
  eligibleTutorialModules,
  pendingTutorialModules,
  type TutorialModuleCode,
} from './tutorial-policy';
import type { AuthUser } from './types';

class FinishTutorialModulesDto {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(30)
  @IsIn([
    'BASICS', 'SELF_SERVICE', 'SQUAD_MEMBER', 'SQUAD_CAPTAIN',
    'LEAVE_APPROVAL', 'TRAINING_MANAGEMENT', 'UNIFORM_REVIEW',
    'UNIFORM_DISPATCH', 'INVENTORY_MANAGEMENT', 'PUBLICITY_ASSETS',
    'MEMBER_MANAGEMENT', 'ORGANIZATION_MANAGEMENT', 'REPORT_EXPORT',
    'SEMESTER_MANAGEMENT', 'AUDIT_REVIEW',
  ], { each: true })
  moduleCodes!: TutorialModuleCode[];
}

interface TutorialProgressRow {
  moduleCode: string;
  moduleVersion: number;
  status: 'COMPLETED' | 'SKIPPED';
  finishedAt: Date;
}

@Controller('tutorial')
@UseGuards(AppAuthGuard)
export class TutorialController {
  constructor(private readonly db: DatabaseService) {}

  @Get('context')
  @AllowObserverRead()
  async context(@CurrentUser() user: AuthUser) {
    const eligible = eligibleTutorialModules(user);
    const progress = await this.db.query<TutorialProgressRow>(
      `SELECT module_code AS "moduleCode", module_version AS "moduleVersion",
              status, finished_at AS "finishedAt"
       FROM user_tutorial_progress
       WHERE user_id = $1
       ORDER BY updated_at`,
      [user.id],
    );
    const pending = pendingTutorialModules(eligible, progress.rows);
    const progressByKey = new Map(
      progress.rows.map((item) => [`${item.moduleCode}@${item.moduleVersion}`, item]),
    );
    return {
      modules: eligible.map((module) => ({
        ...module,
        status: progressByKey.get(`${module.code}@${module.version}`)?.status ?? null,
      })),
      pendingModules: pending,
      shouldAutoStart: false,
    };
  }

  @Post('complete')
  @AllowObserverSelfService()
  complete(@CurrentUser() user: AuthUser, @Body() dto: FinishTutorialModulesDto) {
    return this.finish(user, dto.moduleCodes, 'COMPLETED');
  }

  @Post('skip')
  @AllowObserverSelfService()
  skip(@CurrentUser() user: AuthUser, @Body() dto: FinishTutorialModulesDto) {
    return this.finish(user, dto.moduleCodes, 'SKIPPED');
  }

  private async finish(
    user: AuthUser,
    moduleCodes: TutorialModuleCode[],
    status: 'COMPLETED' | 'SKIPPED',
  ) {
    const eligible = eligibleTutorialModules(user);
    const eligibleByCode = new Map(eligible.map((module) => [module.code, module]));
    const uniqueCodes = [...new Set(moduleCodes)];
    const invalid = uniqueCodes.filter((code) => !eligibleByCode.has(code));
    if (invalid.length) throw new BadRequestException('教程模块不属于当前账号的有效权限范围');

    await this.db.transaction(async (client) => {
      for (const code of uniqueCodes) {
        const module = eligibleByCode.get(code)!;
        await client.query(
          `INSERT INTO user_tutorial_progress(
             user_id, module_code, module_version, status
           ) VALUES ($1, $2, $3, $4)
           ON CONFLICT (user_id, module_code, module_version)
           DO UPDATE SET status = EXCLUDED.status, finished_at = NOW(), updated_at = NOW()`,
          [user.id, module.code, module.version, status],
        );
      }
    });
    return {
      finished: uniqueCodes.length,
      message: status === 'COMPLETED' ? '新手教程进度已保存' : '本次教程已跳过，可随时在“系统 → 用户手册”中重新打开',
    };
  }
}
