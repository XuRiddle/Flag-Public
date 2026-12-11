import { Body, ConflictException, Controller, Get, Header, Patch, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import { IsInt, Max, Min } from 'class-validator';
import { AppAuthGuard, CurrentUser, Roles } from './auth';
import { DatabaseService } from './database.service';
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
  constructor(private readonly db: DatabaseService) {}

  private async read(runner: Pick<DatabaseService, 'query'>, lock = false) {
    const { rows: [settings] } = await runner.query<AttendanceAutomationSettings>(
      `SELECT ${fields} FROM attendance_automation_settings WHERE id = TRUE${lock ? ' FOR UPDATE' : ''}`,
    );
    if (!settings) throw new ServiceUnavailableException('考勤自动处理配置暂时不可用');
    return settings;
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  get() { return this.read(this.db); }

  @Patch()
  async save(@CurrentUser() actor: AuthUser, @Body() dto: SaveAttendanceAutomationDto) {
    return this.db.transaction(async (client) => {
      const before = await this.read(client, true);
      if (before.revision !== dto.expectedRevision) throw new ConflictException('考勤自动处理配置已更新，请重新读取后保存');
      if (before.closeAfterHours === dto.closeAfterHours && before.sealAfterHours === dto.sealAfterHours) {
        return { ...before, message: '已使用当前等待时间' };
      }
      const { rows: [after] } = await client.query<AttendanceAutomationSettings>(
        `UPDATE attendance_automation_settings SET close_after_hours=$1,seal_after_hours=$2,revision=revision+1
         WHERE id=TRUE RETURNING ${fields}`, [dto.closeAfterHours, dto.sealAfterHours],
      );
      await client.query(`INSERT INTO audit_logs(actor_id,action,entity_type,details)
        VALUES ($1,'attendance.automation.update','attendance_automation_settings',$2::jsonb)`,
      [actor.id, JSON.stringify({ before, after })]);
      return { ...after, message: '已保存，下一次定时检查将使用新的等待时间' };
    });
  }
}
