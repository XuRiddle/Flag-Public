import { BadRequestException, Body, ConflictException, Controller, Get, Header, Patch, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import { IsInt, Max, Min } from 'class-validator';
import { AppAuthGuard, CurrentUser, Roles } from './auth';
import type { AutomatedSessionType } from './attendance-automation';
import { DatabaseService } from './database.service';
import { TrainingLifecycleService } from './training-lifecycle.service';
import type { AuthUser } from './types';

const maxInteger = 2_147_483_647;
const fields = 'close_after_hours AS "closeAfterHours", seal_after_hours AS "sealAfterHours", revision';
interface AttendanceAutomationSettings { closeAfterHours: number; sealAfterHours: number; revision: number }

class SaveAttendanceAutomationDto {
  @IsInt() @Min(0) @Max(maxInteger) closeAfterHours!: number;
  @IsInt() @Min(0) @Max(maxInteger) sealAfterHours!: number;
  @IsInt() @Min(1) @Max(maxInteger) expectedRevision!: number;
}

@Controller('attendance/automation-settings')
@UseGuards(AppAuthGuard)
@Roles('admin')
export class AttendanceAutomationController {
  constructor(private readonly db: DatabaseService, private readonly lifecycle: TrainingLifecycleService) {}

  private async read(runner: Pick<DatabaseService, 'query'>, type: AutomatedSessionType, lock = false) {
    const { rows: [settings] } = await runner.query<AttendanceAutomationSettings>(
      `SELECT ${fields} FROM attendance_automation_rules WHERE session_type=$1${lock ? ' FOR UPDATE' : ''}`, [type],
    );
    if (!settings) throw new ServiceUnavailableException('考勤自动处理配置暂时不可用');
    return settings;
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  get() { return this.read(this.db, 'TRAINING'); }

  @Get('tasks')
  @Header('Cache-Control', 'no-store')
  getTasks() { return this.read(this.db, 'TASK'); }

  @Patch()
  save(@CurrentUser() actor: AuthUser, @Body() dto: SaveAttendanceAutomationDto) {
    return this.update(actor, dto, 'TRAINING');
  }

  @Patch('tasks')
  saveTasks(@CurrentUser() actor: AuthUser, @Body() dto: SaveAttendanceAutomationDto) {
    return this.update(actor, dto, 'TASK');
  }

  private async update(actor: AuthUser, dto: SaveAttendanceAutomationDto, sessionType: AutomatedSessionType) {
    if (dto.closeAfterHours + dto.sealAfterHours > maxInteger) {
      throw new BadRequestException('两段等待时间合计过长，请缩短后保存');
    }
    const settings = await this.db.transaction(async (client) => {
      const before = await this.read(client, sessionType, true);
      if (before.revision !== dto.expectedRevision) throw new ConflictException('考勤自动处理配置已更新，请重新读取后保存');
      if (before.closeAfterHours === dto.closeAfterHours && before.sealAfterHours === dto.sealAfterHours) {
        return before;
      }
      const { rows: [after] } = await client.query<AttendanceAutomationSettings>(
        `UPDATE attendance_automation_rules SET close_after_hours=$1,seal_after_hours=$2,revision=revision+1
         WHERE session_type=$3 RETURNING ${fields}`, [dto.closeAfterHours, dto.sealAfterHours, sessionType],
      );
      await client.query(`INSERT INTO audit_logs(actor_id,action,entity_type,details)
        VALUES ($1,'attendance.automation.update','attendance_automation_settings',$2::jsonb)`,
      [actor.id, JSON.stringify({ sessionType, before, after })]);
      return after;
    });
    // Release the configuration row before processing sessions in their own transactions.
    const processing = await this.lifecycle.runDue({ sessionType });
    let message = `${sessionType === 'TASK' ? '任务' : '训练'}时限已保存。本次检查自动关闭 ${processing.closed} 场，封账 ${processing.finalized} 场。`;
    if (processing.pending) message += `${processing.pending} 场等待请假或销假审批，审批结束后会自动重试。`;
    if (processing.failed) message += `${processing.failed} 场处理失败，系统将在下一轮重试，请查看服务日志。`;
    if (processing.interrupted) message += '检查中断，系统将在下一轮继续处理。';
    return { ...settings, processing, message };
  }
}
