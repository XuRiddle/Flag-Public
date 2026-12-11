import { BadRequestException, Body, Controller, Get, Header, Post, Res, UseGuards } from '@nestjs/common';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsIn, IsUUID, ValidateIf } from 'class-validator';
import type { Response } from 'express';
import ExcelJS from 'exceljs';
import { AppAuthGuard, CurrentUser } from './auth';
import { assertGlobalCapability } from './organization-access';
import { RequireCapabilities } from './authorization';
import { DatabaseService } from './database.service';
import type { AuthUser } from './types';

const fields = [
  { key: 'displayName', label: '姓名', group: '基本信息', sql: 'u.display_name', width: 16 },
  { key: 'studentNo', label: '学号', group: '基本信息', sql: 'u.student_no', width: 24 },
  { key: 'gender', label: '性别', group: '基本信息', sql: "CASE u.gender WHEN 'MALE' THEN '男' WHEN 'FEMALE' THEN '女' WHEN 'OTHER' THEN '其他' END", width: 10 },
  { key: 'phone', label: '电话号码', group: '基本信息', sql: 'u.phone', width: 22 },
  { key: 'email', label: '邮箱', group: '基本信息', sql: 'u.email', width: 28 },
  { key: 'college', label: '书院', group: '基本信息', sql: 'u.college', width: 16 },
  { key: 'dormitory', label: '宿舍（门牌号）', group: '身份与住宿', sql: 'u.dormitory', width: 28 },
  { key: 'politicalStatus', label: '政治面貌', group: '身份与住宿', sql: 'u.political_status', width: 18 },
  { key: 'ethnicity', label: '民族', group: '身份与住宿', sql: 'u.ethnicity', width: 14 },
  { key: 'gradeLabel', label: '年级', group: '基本信息', sql: 'COALESCE(sm.grade_label,u.grade_label)', width: 12 },
  { key: 'heightCm', label: '身高（cm）', group: '尺码信息', sql: 'u.height_cm::double precision', width: 16 },
  { key: 'weightKg', label: '体重（kg）', group: '尺码信息', sql: 'u.weight_kg::double precision', width: 16 },
  { key: 'clothingSize', label: '衣服尺码', group: '尺码信息', sql: 'u.clothing_size', width: 18 },
  { key: 'trouserSize', label: '裤子尺码', group: '尺码信息', sql: 'u.trouser_size', width: 18 },
  { key: 'shoeSize', label: '鞋码', group: '尺码信息', sql: 'u.shoe_size', width: 14 },
  { key: 'headCircumferenceCm', label: '头围（cm）', group: '尺码信息', sql: 'u.head_circumference_cm::double precision', width: 16 },
  { key: 'shoulderWidthCm', label: '肩宽（cm）', group: '尺码信息', sql: 'u.shoulder_width_cm::double precision', width: 16 },
  { key: 'sleeveLengthCm', label: '袖长（cm，不分左右）', group: '尺码信息', sql: 'u.sleeve_length_cm::double precision', width: 24 },
  { key: 'chestCircumferenceCm', label: '胸围（cm）', group: '尺码信息', sql: 'u.chest_circumference_cm::double precision', width: 16 },
  { key: 'waistCircumferenceCm', label: '腰围（cm）', group: '尺码信息', sql: 'u.waist_circumference_cm::double precision', width: 16 },
  { key: 'hipCircumferenceCm', label: '臀围（cm）', group: '尺码信息', sql: 'u.hip_circumference_cm::double precision', width: 16 },
  { key: 'trouserLengthCm', label: '裤长（cm）', group: '尺码信息', sql: 'u.trouser_length_cm::double precision', width: 16 },
  { key: 'calfCircumferenceCm', label: '小腿围（cm）', group: '尺码信息', sql: 'u.calf_circumference_cm::double precision', width: 16 },
  { key: 'footLengthCm', label: '脚长（cm）', group: '尺码信息', sql: 'u.foot_length_cm::double precision', width: 16 },
  { key: 'memberType', label: '在队身份', group: '组织信息', sql: "CASE COALESCE(sm.member_type,u.member_type) WHEN 'formal' THEN '正式役' WHEN 'retained' THEN '留队' WHEN 'retired' THEN '已退队' ELSE '预备役' END", width: 14 },
  { key: 'squadronName', label: '所属中队', group: '组织信息', sql: "(SELECT sq.name FROM squadron_memberships sqm JOIN squadrons sq ON sq.id=sqm.squadron_id WHERE sqm.user_id=u.id AND sqm.ended_at IS NULL)", width: 20 },
  { key: 'squadNames', label: '所属分队（含分队长）', group: '组织信息', sql: `(SELECT STRING_AGG(ts.name,'、' ORDER BY ts.name) FROM training_squads ts WHERE ts.semester_id=s.id AND (
      EXISTS (SELECT 1 FROM training_squad_memberships m WHERE m.squad_id=ts.id AND m.user_id=u.id AND m.ended_at IS NULL)
      OR EXISTS (SELECT 1 FROM eligible_training_squad_captains c WHERE c.squad_id=ts.id AND c.user_id=u.id AND c.ended_at IS NULL)))`, width: 28 },
  { key: 'groupNames', label: '所属备赛小组', group: '组织信息', sql: `(SELECT STRING_AGG(g.name,'、' ORDER BY g.name) FROM competition_groups g JOIN competition_group_members m ON m.group_id=g.id WHERE g.semester_id=s.id AND g.status<>'DELETED' AND m.user_id=u.id)`, width: 28 },
  { key: 'orgUnit', label: '所属组别', group: '组织信息', sql: 'COALESCE(sm.org_unit,u.org_unit)', width: 18 },
  { key: 'positions', label: '职务', group: '组织信息', sql: `(SELECT STRING_AGG(p.name,'、' ORDER BY p.sort_order,p.code) FROM member_position_assignments m JOIN organization_positions p ON p.code=m.position_code WHERE m.user_id=u.id AND m.semester_id=s.id AND m.ended_at IS NULL)`, width: 26 },
  { key: 'accountStatus', label: '账号状态', group: '组织信息', sql: "CASE WHEN u.is_active THEN '启用' ELSE '停用' END", width: 12 },
] as const;
const fieldKeys = fields.map((field) => field.key);
type FieldKey = typeof fields[number]['key'];
const scopeTypes = ['ALL', 'SQUADRON', 'SQUAD', 'COMPETITION_GROUP'] as const;

class MemberExportDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(fields.length) @ArrayUnique() @IsIn(fieldKeys, { each: true }) fields!: FieldKey[];
  @IsIn(scopeTypes) scopeType: typeof scopeTypes[number] = 'ALL';
  @ValidateIf((dto: MemberExportDto) => dto.scopeType !== 'ALL' || dto.scopeId !== undefined)
  @IsUUID() scopeId?: string;
  @IsIn(['ACTIVE', 'INACTIVE', 'ALL']) accountStatus: 'ACTIVE' | 'INACTIVE' | 'ALL' = 'ACTIVE';
}

@Controller('reports/members')
@UseGuards(AppAuthGuard)
@RequireCapabilities('report.export')
export class MemberReportsController {
  constructor(private readonly db: DatabaseService) {}

  @Get('options')
  @Header('Cache-Control', 'no-store')
  async options(@CurrentUser() actor: AuthUser) {
    assertGlobalCapability(actor,'report.export');
    const [semester, squadrons, squads, groups] = await Promise.all([
      this.db.query('SELECT id,name FROM semesters WHERE is_active=TRUE'),
      this.db.query('SELECT id,name,status FROM squadrons ORDER BY entry_year DESC,name'),
      this.db.query(`SELECT ts.id,ts.name,ts.status FROM training_squads ts JOIN semesters s ON s.id=ts.semester_id WHERE s.is_active=TRUE ORDER BY ts.name`),
      this.db.query(`SELECT g.id,g.name,g.status FROM competition_groups g JOIN semesters s ON s.id=g.semester_id WHERE s.is_active=TRUE AND g.status<>'DELETED' ORDER BY g.name`),
    ]);
    return { fields: fields.map(({ key, label, group }) => ({ key, label, group })), semester: semester.rows[0] ?? null,
      squadrons: squadrons.rows, squads: squads.rows, groups: groups.rows };
  }

  private async readRows(dto: MemberExportDto) {
    if (dto.scopeType === 'ALL' && dto.scopeId !== undefined) throw new BadRequestException('全员导出不需要指定组织编号');
    const semester = (await this.db.query<{ id: string; name: string }>('SELECT id,name FROM semesters WHERE is_active=TRUE')).rows[0] ?? null;
    let scopeName = '所有人员';
    let filter = '$2::uuid IS NULL';
    if (dto.scopeType !== 'ALL') {
      const scopes = {
        SQUADRON: { query: 'SELECT name FROM squadrons WHERE id=$1', params: [dto.scopeId],
          filter: 'EXISTS (SELECT 1 FROM squadron_memberships m WHERE m.user_id=u.id AND m.squadron_id=$2::uuid AND m.ended_at IS NULL)' },
        SQUAD: { query: 'SELECT name FROM training_squads WHERE id=$1 AND semester_id=$2', params: [dto.scopeId, semester?.id ?? null],
          filter: `(EXISTS (SELECT 1 FROM training_squad_memberships m WHERE m.user_id=u.id AND m.squad_id=$2::uuid AND m.ended_at IS NULL)
            OR EXISTS (SELECT 1 FROM eligible_training_squad_captains c WHERE c.user_id=u.id AND c.squad_id=$2::uuid AND c.ended_at IS NULL))` },
        COMPETITION_GROUP: { query: "SELECT name FROM competition_groups WHERE id=$1 AND semester_id=$2 AND status<>'DELETED'", params: [dto.scopeId, semester?.id ?? null],
          filter: 'EXISTS (SELECT 1 FROM competition_group_members m WHERE m.user_id=u.id AND m.group_id=$2::uuid)' },
      };
      const scope = scopes[dto.scopeType];
      const found = (await this.db.query<{ name: string }>(scope.query, scope.params)).rows[0];
      if (!found) throw new BadRequestException('所选组织不存在或不属于当前学期，请重新选择');
      scopeName = found.name;
      filter = scope.filter;
    }
    const selectedFields = dto.fields.map((key) => fields.find((field) => field.key === key)!);
    const result = await this.db.query<Record<string, string | number | null>>(`SELECT ${selectedFields.map((field) => `${field.sql} AS "${field.key}"`).join(',')}
      FROM users u LEFT JOIN semesters s ON s.id=$1::uuid
      LEFT JOIN semester_memberships sm ON sm.user_id=u.id AND sm.semester_id=s.id
      WHERE ${filter} AND ($3::text='ALL' OR u.is_active=($3='ACTIVE')) ORDER BY u.display_name,u.username,u.id`,
    [semester?.id ?? null, dto.scopeId ?? null, dto.accountStatus]);
    return { rows: result.rows, selectedFields, scopeName, semester };
  }

  @Post('preview')
  @Header('Cache-Control', 'no-store')
  async preview(@CurrentUser() actor: AuthUser, @Body() dto: MemberExportDto) {
    assertGlobalCapability(actor,'report.export');
    const { rows, scopeName } = await this.readRows(dto);
    return { count: rows.length, scopeName,
      completeness: Object.fromEntries(dto.fields.map((key) => [key, rows.filter((row) => row[key] !== null && row[key] !== '').length])),
      sample: rows.slice(0, 5) };
  }

  @Post('export')
  @Header('Cache-Control', 'no-store')
  async export(@CurrentUser() actor: AuthUser, @Body() dto: MemberExportDto, @Res() response: Response) {
    assertGlobalCapability(actor,'report.export');
    const { rows, selectedFields, scopeName, semester } = await this.readRows(dto);
    const workbook = new ExcelJS.Workbook();
    workbook.creator = '国旗护卫队管理平台';
    workbook.created = new Date();
    const sheet = workbook.addWorksheet('人员信息');
    sheet.columns = selectedFields.map((field) => ({ header: field.label, key: field.key, width: field.width }));
    for (const row of rows) sheet.addRow(row);
    sheet.views = [{ state: 'frozen', ySplit: 1 }];
    sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: selectedFields.length } };
    sheet.getRow(1).height = 28;
    sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF163A63' } };
    sheet.eachRow((row, index) => {
      row.alignment = { vertical: 'middle', wrapText: true };
      if (index > 1) row.eachCell((cell) => { cell.numFmt = typeof cell.value === 'number' ? '0.#' : '@'; });
    });
    const bytes = await workbook.xlsx.writeBuffer();
    await this.db.query(`INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,details) VALUES ($1,'report.members.export','semester',$2,$3::jsonb)`,
      [actor.id, semester?.id ?? null, JSON.stringify({ ...dto, scopeName, recordCount: rows.length })]);
    const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    response.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    response.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(`人员信息-${scopeName}-${date}.xlsx`)}`);
    response.send(Buffer.from(bytes));
  }
}
