import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { ForbiddenException } from '@nestjs/common';
import ExcelJS from 'exceljs';
import type { Response } from 'express';
import type { DatabaseService } from './database.service';
import { ReportsController } from './reports.controller';
import type { ScoringSummaryService } from './scoring-summary.service';
import type { AuthUser } from './types';

const actor: AuthUser = {
  id: 'exporter', username: 'exporter', displayName: '报表管理员', role: 'member',
  memberType: 'formal', orgUnit: null, capabilities: ['report.export'],
};

function fixture(status: 'ACTIVE' | 'REVIEW' | 'CLOSED' | 'DRAFT') {
  const semester = { id: 'term', name: '测试学期', status };
  const historical = status === 'CLOSED';
  const number = '00012345678901234567';
  const roster = [
    { id:'u1', student_no:number, username:'account1', display_name:'甲', is_active:false },
    { id:'u2', student_no:null, username:'account2', display_name:'乙', is_active:true },
    { id:'u3', student_no:'003', username:'account3', display_name:'丙', is_active:false },
  ];
  const audits: unknown[][] = [];
  const queries: string[] = [];
  const client = {
    async query(sql: string, args?: unknown[]) {
      queries.push(sql);
      if (sql.includes('FROM semesters WHERE id')) return { rows: [semester] };
      if (sql.includes('FROM attendance_records ar')) return { rows: [{
        session_date:new Date(2026, 11, 14), updated_at:new Date('2026-12-13T16:35:00Z'),
      }] };
      if (sql.includes('FROM leave_requests lr')) return { rows: [{ training_date:'2026-12-14' }] };
      if (sql.includes('student_no')) {
        assert.equal(sql.includes('FROM semester_final_results'), historical);
        const ids = sql.includes('ANY(') ? args?.at(-1) as string[] : null;
        return { rows: roster.filter(m => !ids || ids.includes(m.id)) };
      }
      return { rows: [] };
    },
  };
  const db = {
    transaction: (handler: (c: typeof client) => unknown) => handler(client),
    async query(sql: string, args: unknown[]) {
      assert.match(sql, /INSERT INTO audit_logs/);
      audits.push(args);
    },
  } as unknown as DatabaseService;
  const summaries = {
    async get(id: string, runner: unknown, _members: unknown, revisionId = 'rev2') {
      assert.equal(id, semester.id);
      assert.equal(runner, client);
      const edition = historical ? { revisionId, revisions:[{id:'rev2',number:2}], adjustments:[] } : undefined;
      return {
        semester, edition,
        members: roster.map(row => ({
          id:row.id, username:row.username, displayName:row.display_name, memberType:'formal',
          college:row.id === 'u2' ? null : '甲书院', semesterActive:row.id !== 'u3', isActive:row.is_active,
          score:93, volunteerHours: edition?.revisionId === 'rev2' ? 18.75 : 16.5,
          addition:3, deduction:-10, pendingAddition:historical ? 0 : 1, pendingDeduction:historical ? 0 : 2.5,
        })),
      };
    },
  } as unknown as ScoringSummaryService;
  const stream = new PassThrough();
  const chunks: Buffer[] = [];
  stream.on('data', chunk => chunks.push(chunk));
  const response = Object.assign(stream, { setHeader() {} }) as unknown as Response;
  const controller = new ReportsController(db, summaries);
  async function read() {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Uint8Array.from(Buffer.concat(chunks)).buffer);
    assert.match(queries[0], /^SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY/);
    return workbook;
  }
  return { response, controller, read, queries, audits, number };
}

test('独立时长表使用所选结算版和原学号，仅含指定书院的报送字段', async () => {
  for (const revision of ['original', 'rev2']) {
    const {controller, response, read, audits, number} = fixture('CLOSED');
    await controller.exportVolunteerHours(actor, 'term', response, revision, '甲书院');
    const workbook = await read();
    assert.equal(workbook.worksheets.length, 1);
    const sheet = workbook.worksheets[0];
    assert.equal(sheet.rowCount, 2);
    assert.deepEqual(sheet.getRow(1).values, [, '学号', '姓名', '书院', '志愿时长（小时）', '学期', '结算版本']);
    assert.deepEqual(sheet.getRow(2).values, [, number, '甲', '甲书院', revision === 'original' ? 16.5 : 18.75,
      '测试学期', revision === 'original' ? '原始结算' : '重算第 2 版']);
    assert.equal(sheet.getCell('A2').numFmt, '@');
    assert.equal(audits[0][1], 'report.volunteer_hours.export');
    assert.equal(JSON.parse(String(audits[0][3])).revisionId, revision);
  }
});

test('书院与学号未填写的队员保留空学号，未结算时导出估算值', async () => {
  const {controller, response, read} = fixture('REVIEW');
  await controller.exportVolunteerHours(actor, 'term', response, undefined, '未填写');
  const sheet = (await read()).worksheets[0];
  assert.equal(sheet.getCell('A2').text, '');
  assert.equal(sheet.getCell('B2').text, '乙');
  assert.equal(sheet.getCell('D1').text, '预计时长（小时）');
  assert.equal(sheet.getCell('F2').text, '未结算估算');
  assert.equal(sheet.rowCount, 2);
});

test('综合工作簿按学期成员状态汇总，列序兼容、分开显示待入账加分和扣分', async () => {
  const {controller, response, read, number} = fixture('ACTIVE');
  await controller.exportSemester(actor, 'term', response);
  const workbook = await read();
  const sheet = workbook.getWorksheet('志愿时长汇总')!;
  assert.equal(sheet.rowCount, 3);
  assert.equal(sheet.getCell('A2').text, 'account1');
  assert.equal(sheet.getCell('H1').text, '已入账得分');
  assert.equal(sheet.getCell('H2').value, 93);
  assert.equal(sheet.getCell('K2').value, 16.5);
  assert.equal(sheet.getCell('M2').text, '甲书院');
  assert.equal(sheet.getCell('N2').text, number);
  assert.equal(sheet.getCell('Q2').value, 1);
  assert.equal(sheet.getCell('R2').value, -2.5);
  assert.equal(workbook.getWorksheet('操作日志'), undefined);
  const attendance = workbook.getWorksheet('考勤记录')!;
  assert.equal((attendance.getCell('A2').value as Date).toISOString(), '2026-12-14T00:00:00.000Z');
  assert.equal((attendance.getCell('J2').value as Date).toISOString(), '2026-12-14T00:35:00.000Z');
  assert.equal((workbook.getWorksheet('请假记录')!.getCell('A2').value as Date).toISOString(), '2026-12-14T00:00:00.000Z');
});

test('无全队权限、待启用学期、非法版本或空书院条件均不生成导出', async () => {
  const {controller, response, audits, queries} = fixture('ACTIVE');
  await assert.rejects(controller.exportVolunteerHours({...actor,globalCapabilities:[]}, 'term', response), ForbiddenException);
  await assert.rejects(controller.exportVolunteerHours({...actor,role:'observer'}, 'term', response), ForbiddenException);
  assert.equal(queries.length, 0);
  await assert.rejects(controller.exportVolunteerHours(actor, 'term', response, 'original'), /已结算学期/);
  await assert.rejects(controller.exportVolunteerHours(actor, 'term', response, undefined, ''), /请选择/);
  await assert.rejects(controller.exportVolunteerHours(actor, 'term', response, undefined, '未匹配'), /暂无/);
  const draft = fixture('DRAFT');
  await assert.rejects(draft.controller.exportVolunteerHours(actor, 'term', draft.response), /待启用/);
  assert.equal(audits.length, 0);
});
