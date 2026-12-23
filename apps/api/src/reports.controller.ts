import { trainingPeriodLabels, type TrainingPeriod } from './training-policy';
import { reportStudentNumbers, ScoringSummaryService } from './scoring-summary.service';
import { BadRequestException, Controller, Get, Header, ParseUUIDPipe, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import type { PoolClient } from 'pg';
import ExcelJS from 'exceljs';
import { AppAuthGuard, CurrentUser } from './auth';
import { RequireCapabilities } from './authorization';
import { assertGlobalCapability } from './organization-access';
import { auditActionLabel, auditDetailsSummary, auditEntityLabel } from './audit-labels';
import { DatabaseService } from './database.service';
import { isSystemDeveloper } from './system-access';
import type { AuthUser } from './types';
import { readBusinessSnapshot, snapshotExclusions } from './business-snapshot';
import type { Edition } from './result-versions';

function settlementLabel(edition?: Edition) {
  if (!edition) return '未结算估算';
  const revision = edition.revisions.find(item => item.id === edition.revisionId);
  return revision ? `重算第 ${revision.number} 版` : '原始结算';
}

// Excel stores timezone-free serials. pg returns DATE at local midnight,
// while TIMESTAMPTZ is an instant. ExcelJS writes UTC fields for both.
function excelDay(value: Date | string | null) {
  if (!value) return null;
  return typeof value === 'string' ? new Date(value + 'T00:00:00Z')
    : new Date(Date.UTC(value.getFullYear(), value.getMonth(), value.getDate()));
}
function excelBeijingTime(value: Date | null) {
  return value ? new Date(value.getTime() + 8 * 60 * 60 * 1000) : null;
}

@Controller('reports')
@UseGuards(AppAuthGuard)
@RequireCapabilities('report.export')
export class ReportsController {
  constructor(private readonly db: DatabaseService, private readonly summaries: ScoringSummaryService) {}

  @Get('leaves.xlsx')
  @Header('Cache-Control', 'no-store')
  async exportLeaves(
    @CurrentUser() actor: AuthUser,
    @Query('semesterId') semesterId: string | undefined,
    @Res() response: Response,
  ) {
    assertGlobalCapability(actor,'report.export');
    const semesterResult = await this.db.query<{ id: string; name: string }>(
      semesterId
        ? 'SELECT id, name FROM semesters WHERE id = $1'
        : 'SELECT id, name FROM semesters WHERE is_active = TRUE LIMIT 1',
      semesterId ? [semesterId] : [],
    );
    const semester = semesterResult.rows[0];
    if (!semester) {
      response.status(400).json({ message: '未找到要导出的学期' });
      return;
    }
    const result = await this.db.query<{
      username: string;
      display_name: string;
      member_type: string;
      org_unit: string | null;
      leave_type: string;
      training_date: string | Date;
      training_period: string;
      reason: string;
      status: string;
      approver_name: string | null;
      review_note: string | null;
      created_at: Date;
      reviewed_at: Date | null;
    }>(
      `SELECT COALESCE(sfr.username, u.username) AS username,
              COALESCE(sfr.display_name, u.display_name) AS display_name,
              COALESCE(sfr.member_type, sm.member_type, u.member_type) AS member_type,
              COALESCE(sfr.org_unit, sm.org_unit, u.org_unit) AS org_unit,
              lr.leave_type, lr.training_date, lr.training_period, lr.reason,
              lr.status, COALESCE(reviewer.display_name, approver.display_name) AS approver_name,
              lr.review_note, lr.created_at, lr.reviewed_at
       FROM leave_requests lr
       JOIN users u ON u.id = lr.user_id
       LEFT JOIN semester_memberships sm ON sm.user_id = lr.user_id AND sm.semester_id = lr.semester_id
       LEFT JOIN semester_final_results sfr ON sfr.user_id = lr.user_id AND sfr.semester_id = lr.semester_id
       LEFT JOIN users approver ON approver.id = lr.approver_id
       LEFT JOIN users reviewer ON reviewer.id = lr.reviewed_by
       WHERE lr.semester_id = $1
       ORDER BY lr.training_date, u.username`,
      [semester.id],
    );

    const workbook = new ExcelJS.Workbook();
    workbook.creator = '国旗护卫队管理平台';
    const sheet = workbook.addWorksheet('请假记录', {
      views: [{ state: 'frozen', ySplit: 1 }],
    });
    sheet.columns = [
      { header: '账号', key: 'username', width: 16 },
      { header: '姓名', key: 'displayName', width: 16 },
      { header: '队员类型', key: 'memberType', width: 18 },
      { header: '所属组织', key: 'orgUnit', width: 16 },
      { header: '请假类型', key: 'leaveType', width: 14 },
      { header: '训练日期', key: 'trainingDate', width: 14 },
      { header: '训练类别', key: 'trainingPeriod', width: 14 },
      { header: '请假原因', key: 'reason', width: 38 },
      { header: '状态', key: 'status', width: 14 },
      { header: '审批人', key: 'approverName', width: 16 },
      { header: '审批意见', key: 'reviewNote', width: 28 },
      { header: '提交时间', key: 'createdAt', width: 22 },
      { header: '审批时间', key: 'reviewedAt', width: 22 },
    ];

    const memberLabels: Record<string, string> = {
      reserve_first: '预备役',
      reserve_second: '预备役',
      formal: '正式役',
      retained: '留队',
      retired: '退役',
    };
    const leaveLabels: Record<string, string> = {
      PUBLIC: '公假',
      PRIVATE: '私假',
      SICK: '病假',
      PERSONAL: '事假',
    };
    const statusLabels: Record<string, string> = {
      PENDING: '待审批',
      APPROVED: '已批准',
      REJECTED: '已驳回',
      CANCELLED: '已撤销',
    };

    for (const row of result.rows) {
      sheet.addRow({
        username: row.username,
        displayName: row.display_name,
        memberType: memberLabels[row.member_type] ?? row.member_type,
        orgUnit: row.org_unit,
        leaveType: leaveLabels[row.leave_type] ?? row.leave_type,
        trainingDate: excelDay(row.training_date),
        trainingPeriod: trainingPeriodLabels[row.training_period as TrainingPeriod],
        reason: row.reason,
        status: statusLabels[row.status] ?? row.status,
        approverName: row.approver_name,
        reviewNote: row.review_note,
        createdAt: excelBeijingTime(row.created_at),
        reviewedAt: excelBeijingTime(row.reviewed_at),
      });
    }

    sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF163A63' } };
    sheet.getRow(1).alignment = { vertical: 'middle', horizontal: 'center' };
    sheet.getRow(1).height = 26;
    sheet.autoFilter = { from: 'A1', to: 'M1' };
    sheet.getColumn(6).numFmt = 'yyyy-mm-dd';
    sheet.getColumn(12).numFmt = 'yyyy-mm-dd hh:mm';
    sheet.getColumn(13).numFmt = 'yyyy-mm-dd hh:mm';
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber > 1) row.alignment = { vertical: 'middle', wrapText: true };
    });

    await this.recordExport(actor.id, 'report.leaves.export', semester.id, {
      semesterName: semester.name,
      rowCount: result.rowCount ?? 0,
      format: 'xlsx',
    });

    response.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    response.setHeader(
      'Content-Disposition',
      `attachment; filename*=UTF-8''${encodeURIComponent(`${semester.name}国旗队请假记录.xlsx`)}`,
    );
    await workbook.xlsx.write(response);
    response.end();
  }

  @Get('volunteer-hours.xlsx')
  @Header('Cache-Control', 'no-store')
  async exportVolunteerHours(
    @CurrentUser() actor: AuthUser,
    @Query('semesterId', ParseUUIDPipe) semesterId: string,
    @Res() response: Response,
    @Query('revisionId') revisionId?: string,
    @Query('college') college?: string,
  ) {
    assertGlobalCapability(actor, 'report.export');
    if (college !== undefined && (typeof college !== 'string' || !college.trim())) {
      throw new BadRequestException('请选择一个书院或全部书院');
    }
    const { semester, edition, rows } = await this.db.transaction(async client => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const { semester, edition, members } = await this.summaries.get(semesterId, client, null, revisionId);
      if (revisionId !== undefined && !edition) throw new BadRequestException('仅已结算学期可选择结算版本');
      if (semester.status === 'DRAFT') throw new BadRequestException('待启用学期尚无志愿时长');
      const selected = members.filter(m => m.semesterActive && (college === undefined || (m.college || '未填写') === college));
      if (!selected.length) throw new BadRequestException('该学期与书院下暂无志愿时长记录');
      const studentNos = await reportStudentNumbers(client, semesterId, !!edition, selected.map(m => m.id));
      const rows = selected.map(m => ({
        studentNo: studentNos.get(m.id) ?? '', displayName: m.displayName, college: m.college || '未填写',
        hours: m.volunteerHours, semester: semester.name, version: settlementLabel(edition),
      }));
      return { semester, edition, rows };
    });

    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('志愿时长');
    sheet.columns = [
      { header: '学号', key: 'studentNo', width: 22 }, { header: '姓名', key: 'displayName', width: 18 },
      { header: '书院', key: 'college', width: 20 },
      { header: edition ? '志愿时长（小时）' : '预计时长（小时）', key: 'hours', width: 22 },
      { header: '学期', key: 'semester', width: 34 }, { header: '结算版本', key: 'version', width: 20 },
    ];
    sheet.addRows(rows);
    sheet.getColumn('studentNo').numFmt = '@';
    sheet.getColumn('hours').numFmt = '0.00';
    this.styleSheet(sheet, 'F');
    await this.recordExport(actor.id, 'report.volunteer_hours.export', semester.id, {
      semesterName: semester.name, revisionId: edition?.revisionId, college, format: 'xlsx', rows: rows.length,
    });
    const filename = [semester.name, college, '志愿时长', settlementLabel(edition)].filter(Boolean).join('-');
    response.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    response.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}.xlsx`);
    await workbook.xlsx.write(response);
    response.end();
  }

  private async readSemester(client: PoolClient, semesterId: string | undefined, includeAuditLogs: boolean, revisionId?: string) {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const semesterResult = await client.query<{ id: string; name: string; status: string }>(
      semesterId
        ? 'SELECT id, name, status FROM semesters WHERE id = $1'
        : 'SELECT id, name, status FROM semesters WHERE is_active = TRUE LIMIT 1',
      semesterId ? [semesterId] : [],
    );
    const semester = semesterResult.rows[0];
    if (!semester) throw new BadRequestException('未找到要导出的学期');
    if (revisionId !== undefined && semester.status !== 'CLOSED') throw new BadRequestException('仅已结算学期可选择结算版本');
    const scoreSummary = await this.summaries.get(semester.id, client, null, revisionId);

    type MemberExportRow = {
      id: string; username: string; display_name: string; student_no: string | null; role: string;
      member_type: string; grade_label: string | null; org_unit: string | null;
      phone: string | null; email: string | null; joined_on: Date | string | null;
      left_on: Date | string | null; is_active: boolean; approver_name: string | null;
    };
    const members = semester.status === 'CLOSED'
      ? await client.query<MemberExportRow>(
        `SELECT user_id AS id, username, display_name, student_no, role, member_type, grade_label,
                org_unit, phone, email, joined_on, left_on, is_active, approver_name
         FROM semester_final_results
         WHERE semester_id = $1
         ORDER BY is_active DESC, grade_label DESC NULLS LAST, username`,
        [semester.id],
      )
      : await client.query<MemberExportRow>(
        `SELECT u.id, u.username, u.display_name, u.student_no, u.role, sm.member_type,
                sm.grade_label, sm.org_unit, u.phone, u.email, u.joined_on, u.left_on,
                (u.is_active AND sm.is_active) AS is_active, approver.display_name AS approver_name
         FROM semester_memberships sm
         JOIN users u ON u.id = sm.user_id
         LEFT JOIN approval_relations ar
           ON ar.member_id = u.id AND ar.semester_id = sm.semester_id
         LEFT JOIN users approver ON approver.id = ar.approver_id
         WHERE sm.semester_id = $1
         ORDER BY (u.is_active AND sm.is_active) DESC, sm.grade_label DESC NULLS LAST, u.username`,
        [semester.id],
      );

    return {
      semester, scoreSummary, members,
      attendance: await client.query<{
        session_date: Date | string; session_name: string; session_type: string;
        display_name: string; username: string; org_unit: string | null;
        attendance_status: string; notes: string | null; recorder_name: string;
        updated_at: Date;
      }>(
        `SELECT ts.session_date, ts.name AS session_name, ts.session_type,
                COALESCE(sfr.display_name, u.display_name) AS display_name,
                COALESCE(sfr.username, u.username) AS username,
                COALESCE(sfr.org_unit, u.org_unit) AS org_unit, ar.status AS attendance_status,
                ar.notes, recorder.display_name AS recorder_name, ar.updated_at
         FROM attendance_records ar
         JOIN training_sessions ts ON ts.id = ar.session_id
         JOIN users u ON u.id = ar.user_id
         JOIN users recorder ON recorder.id = ar.recorded_by
         LEFT JOIN semester_final_results sfr ON sfr.semester_id = ts.semester_id AND sfr.user_id = ar.user_id
         WHERE ts.semester_id = $1 AND ts.status <> 'CANCELLED'
         ORDER BY ts.session_date, u.username`,
        [semester.id],
      ),
      scoreDetails: await client.query<{
        id: string; username: string; display_name: string; event_type: string; points: string;
        description: string; occurred_on: Date | string; policy_version: string;
        creator_name: string | null;
      }>(
        `SELECT COALESCE(sfr.username, u.username) AS username,
                COALESCE(sfr.display_name, u.display_name) AS display_name,
                se.id, se.event_type, se.points::text,
                se.description, se.occurred_on, se.policy_version,
                creator.display_name AS creator_name
         FROM score_events se
         JOIN users u ON u.id = se.user_id
         LEFT JOIN users creator ON creator.id = se.created_by
         LEFT JOIN semester_final_results sfr ON sfr.semester_id = se.semester_id AND sfr.user_id = se.user_id
         WHERE se.semester_id = $1
         ORDER BY se.occurred_on, u.username, se.created_at`,
        [semester.id],
      ),
      leaves: await client.query<{
        username: string; display_name: string; leave_type: string; training_date: Date | string;
        training_period: string; reason: string; status: string;
        approver_name: string | null; review_note: string | null;
      }>(
        `SELECT COALESCE(sfr.username, u.username) AS username,
                COALESCE(sfr.display_name, u.display_name) AS display_name,
                lr.leave_type, lr.training_date,
                lr.training_period, lr.reason, lr.status,
                COALESCE(reviewer.display_name, approver.display_name) AS approver_name,
                lr.review_note
         FROM leave_requests lr
         JOIN users u ON u.id = lr.user_id
         LEFT JOIN users approver ON approver.id = lr.approver_id
         LEFT JOIN users reviewer ON reviewer.id = lr.reviewed_by
         LEFT JOIN semester_final_results sfr ON sfr.semester_id = lr.semester_id AND sfr.user_id = lr.user_id
         WHERE lr.semester_id = $1
         ORDER BY lr.training_date, u.username`,
        [semester.id],
      ),
      assetLoans: await client.query<{
        loan_id: string; request_id: string | null; borrower_username: string; borrower_name: string;
        issuer_username: string; issuer_name: string; category_name: string; variant_label: string;
        quantity: number; returned_quantity: number; loan_status: string; purpose: string;
        borrowed_at: Date; due_at: Date | null; returned_at: Date | null; damage_note: string | null;
      }>(
        `SELECT loan.id AS loan_id, request.id AS request_id,
                borrower.username AS borrower_username, borrower.display_name AS borrower_name,
                issuer.username AS issuer_username, issuer.display_name AS issuer_name,
                category.name AS category_name,
                CONCAT_WS(' · ', CASE variant.fit WHEN 'MEN' THEN '男款' WHEN 'WOMEN' THEN '女款' WHEN 'UNISEX' THEN '通用' ELSE NULL END, variant.label) AS variant_label,
                item.quantity, item.returned_quantity, loan.status AS loan_status, loan.purpose,
                loan.borrowed_at, loan.due_at, loan.returned_at, item.damage_note
         FROM asset_loans loan
         JOIN asset_loan_items item ON item.loan_id = loan.id
         JOIN asset_variants variant ON variant.id = item.variant_id
         JOIN asset_categories category ON category.id = variant.category_id
         JOIN users borrower ON borrower.id = loan.borrower_id
         JOIN users issuer ON issuer.id = loan.issued_by
         LEFT JOIN asset_loan_requests request ON request.loan_id = loan.id
         JOIN semesters export_semester ON export_semester.id = $1
         WHERE loan.semester_id = $1
            OR request.semester_id = $1
            OR (loan.semester_id IS NULL AND request.id IS NULL
                AND loan.borrowed_at >= export_semester.starts_on::timestamp AT TIME ZONE 'Asia/Shanghai'
                AND loan.borrowed_at < (export_semester.ends_on + 1)::timestamp AT TIME ZONE 'Asia/Shanghai')
         ORDER BY loan.borrowed_at, loan.id, category.name, variant.label`,
        [semester.id],
      ),
      assetConsumptions: await client.query<{
        consumption_id: string; recorder_username: string; recorder_name: string;
        category_name: string; variant_label: string; quantity: number;
        reason: string; created_at: Date;
      }>(
        `SELECT consumption.id AS consumption_id, recorder.username AS recorder_username,
                recorder.display_name AS recorder_name, category.name AS category_name,
                CONCAT_WS(' · ', CASE variant.fit WHEN 'MEN' THEN '男款' WHEN 'WOMEN' THEN '女款' WHEN 'UNISEX' THEN '通用' ELSE NULL END, variant.label) AS variant_label,
                item.quantity, consumption.reason,
                consumption.created_at
         FROM asset_consumptions consumption
         JOIN asset_consumption_items item ON item.consumption_id = consumption.id
         JOIN asset_variants variant ON variant.id = item.variant_id
         JOIN asset_categories category ON category.id = variant.category_id
         JOIN users recorder ON recorder.id = consumption.recorded_by
         WHERE consumption.semester_id = $1
         ORDER BY consumption.created_at, consumption.id, category.name, variant.label`,
        [semester.id],
      ),
      stockMovements: await client.query<{
        movement_id: string; category_name: string; variant_label: string; movement_type: string;
        total_delta: number; available_delta: number; reason: string;
        source_type: string | null; source_id: string | null;
        operator_username: string | null; operator_name: string | null; created_at: Date;
      }>(
        `SELECT movement.id AS movement_id, category.name AS category_name,
                CONCAT_WS(' · ', CASE variant.fit WHEN 'MEN' THEN '男款' WHEN 'WOMEN' THEN '女款' WHEN 'UNISEX' THEN '通用' ELSE NULL END, variant.label) AS variant_label,
                movement.movement_type,
                movement.total_delta, movement.available_delta, movement.reason,
                movement.source_type, movement.source_id,
                operator.username AS operator_username, operator.display_name AS operator_name,
                movement.created_at
         FROM asset_stock_movements movement
         JOIN asset_variants variant ON variant.id = movement.variant_id
         JOIN asset_categories category ON category.id = variant.category_id
         LEFT JOIN users operator ON operator.id = movement.operator_id
         JOIN semesters export_semester ON export_semester.id = $1
         WHERE movement.semester_id = $1
            OR (movement.semester_id IS NULL
                AND movement.created_at >= export_semester.starts_on::timestamp AT TIME ZONE 'Asia/Shanghai'
                AND movement.created_at < (export_semester.ends_on + 1)::timestamp AT TIME ZONE 'Asia/Shanghai')
         ORDER BY movement.created_at, movement.id`,
        [semester.id],
      ),
      categoryProposals: await client.query<{
        proposal_id: string; proposer_username: string; proposer_name: string;
        name: string; tracking_mode: string; allow_partial_return: boolean;
        reason: string; status: string; reviewer_username: string | null;
        reviewer_name: string | null; review_note: string | null;
        created_at: Date; reviewed_at: Date | null;
      }>(
        `SELECT proposal.id AS proposal_id, proposer.username AS proposer_username,
                proposer.display_name AS proposer_name, proposal.name, proposal.tracking_mode,
                proposal.allow_partial_return, proposal.reason, proposal.status,
                reviewer.username AS reviewer_username, reviewer.display_name AS reviewer_name,
                proposal.review_note, proposal.created_at, proposal.reviewed_at
         FROM asset_category_proposals proposal
         JOIN users proposer ON proposer.id = proposal.proposed_by
         LEFT JOIN users reviewer ON reviewer.id = proposal.reviewed_by
         WHERE proposal.semester_id = $1
         ORDER BY proposal.created_at, proposal.id`,
        [semester.id],
      ),
      auditLogs: await client.query<{
        audit_id: string; actor_username: string | null; actor_name: string | null;
        action: string; entity_type: string; entity_id: string | null;
        details: Record<string, unknown>; created_at: Date;
      }>(
        `SELECT log.id AS audit_id, actor.username AS actor_username,
                actor.display_name AS actor_name, log.action, log.entity_type,
                log.entity_id, log.details, log.created_at
         FROM audit_logs log
         LEFT JOIN users actor ON actor.id = log.actor_id
         JOIN semesters export_semester ON export_semester.id = $1
         WHERE $2::boolean = TRUE
           AND (
             (log.created_at >= export_semester.starts_on::timestamp AT TIME ZONE 'Asia/Shanghai'
              AND log.created_at < (export_semester.ends_on + 1)::timestamp AT TIME ZONE 'Asia/Shanghai')
             OR (export_semester.is_active = TRUE AND log.created_at >= export_semester.created_at)
           )
         ORDER BY log.created_at, log.id`,
        [semester.id, includeAuditLogs],
      ),
    };
  }

  @Get('semester.xlsx')
  @Header('Cache-Control', 'no-store')
  async exportSemester(
    @CurrentUser() actor: AuthUser,
    @Query('semesterId') semesterId: string | undefined,
    @Res() response: Response,
    @Query('revisionId') revisionId?: string,
  ) {
    assertGlobalCapability(actor, 'report.export');
    const includeAuditLogs = isSystemDeveloper(actor);
    const { semester, scoreSummary, members, attendance, scoreDetails, leaves, assetLoans, assetConsumptions,
      stockMovements, categoryProposals, auditLogs } = await this.db.transaction(client =>
        this.readSemester(client, semesterId, includeAuditLogs, revisionId));

    const memberTypeLabels: Record<string, string> = {
      reserve_first: '预备役', reserve_second: '预备役',
      formal: '正式役', retained: '留队', retired: '退役',
    };
    const roleLabels: Record<string, string> = { member: '队员', leader: '历史角色（已停用）', admin: '系统管理员' };
    const attendanceLabels: Record<string, string> = {
      PRESENT: '正常出勤', LEAVE_APPROVED: '已批准请假', LEAVE_PERSONAL: '事假（人工登记）', LEAVE_SICK: '病假（人工登记）', EXPLAINED_LATE: '说明情况后迟到',
      UNEXCUSED_LATE: '无故迟到', ABSENT: '旷训', EARLY_LEAVE: '早退',
      TASK_LATE: '任务迟到', TASK_MISSED_DUE_TO_LATE: '因迟到缺席任务',
    };
    const leaveTypeLabels: Record<string, string> = {
      PUBLIC: '公假', PRIVATE: '私假', SICK: '病假', PERSONAL: '事假',
    };
    const statusLabels: Record<string, string> = {
      PENDING: '待审批', APPROVED: '已批准', REJECTED: '已驳回', CANCELLED: '已撤销',
    };
    const loanStatusLabels: Record<string, string> = {
      BORROWED: '借用中', PARTIAL: '部分归还', RETURNED: '已归还', OVERDUE: '已逾期',
    };
    const proposalStatusLabels: Record<string, string> = {
      PENDING: '待审批', APPROVED: '已批准', REJECTED: '已驳回',
    };
    const trackingModeLabels: Record<string, string> = {
      SIZE_QUANTITY: '按尺码计数', INDIVIDUAL: '逐件编号', CONSUMABLE: '消耗品',
    };
    const stockMovementLabels: Record<string, string> = {
      INITIAL: '库存基线', LOAN: '借出', RETURN_AVAILABLE: '正常归还',
      RETURN_DAMAGED: '损坏归还', RETURN_LOST: '遗失登记', RESTOCK: '采购入库',
      MAINTENANCE_OUT: '送修', MAINTENANCE_IN: '修复入库',
      WRITE_OFF_AVAILABLE: '报废可用库存', WRITE_OFF_UNAVAILABLE: '报废不可用库存',
      OTHER_IN: '其他增加', OTHER_OUT: '其他减少', CONSUME: '物资消耗',
      RECLASSIFY_OUT: '版型转出', RECLASSIFY_IN: '版型转入',
    };
    const edition = scoreSummary.edition;
    const revision = edition?.revisions.find(v => v.id === edition.revisionId);
    const versionLabel = settlementLabel(edition);
    const memberById = new Map(scoreSummary.members.map(m => [m.id, m]));
    const studentNos = new Map(members.rows.map(row => [row.id, row.student_no]));

    const workbook = new ExcelJS.Workbook();
    workbook.creator = '国旗护卫队管理平台';
    workbook.created = new Date();

    const rosterSheet = workbook.addWorksheet('队员名单', { views: [{ state: 'frozen', ySplit: 1 }] });
    rosterSheet.columns = [
      { header: '账号', key: 'username', width: 16 }, { header: '姓名', key: 'displayName', width: 16 },
      { header: '学号', key: 'studentNo', width: 18 }, { header: '系统角色', key: 'role', width: 16 },
      { header: '队员类型', key: 'memberType', width: 20 }, { header: '年级', key: 'gradeLabel', width: 12 },
      { header: '所属组织', key: 'orgUnit', width: 18 }, { header: '审批关系', key: 'approverName', width: 18 },
      { header: '联系电话', key: 'phone', width: 18 }, { header: '邮箱', key: 'email', width: 28 },
      { header: '入队日期', key: 'joinedOn', width: 14 }, { header: '离队日期', key: 'leftOn', width: 14 },
      { header: '状态', key: 'status', width: 12 }, { header: '书院', key: 'college', width: 16 },
    ];
    for (const row of members.rows) {
      rosterSheet.addRow({
        username: row.username, displayName: row.display_name, studentNo: row.student_no,
        role: roleLabels[row.role] ?? row.role, memberType: memberTypeLabels[row.member_type] ?? row.member_type,
        gradeLabel: row.grade_label, orgUnit: row.org_unit, approverName: row.approver_name,
        phone: row.phone, email: row.email, joinedOn: excelDay(row.joined_on), leftOn: excelDay(row.left_on),
        status: row.is_active ? '现役' : '已停用', college: memberById.get(row.id)?.college || '未填写',
      });
    }
    rosterSheet.getColumn(3).numFmt = '@';
    rosterSheet.getColumn(11).numFmt = 'yyyy-mm-dd';
    rosterSheet.getColumn(12).numFmt = 'yyyy-mm-dd';
    this.styleSheet(rosterSheet, 'N');

    const summarySheet = workbook.addWorksheet('志愿时长汇总', { views: [{ state: 'frozen', ySplit: 1 }] });
    summarySheet.columns = [
      { header: '账号', key: 'username', width: 16 }, { header: '姓名', key: 'displayName', width: 16 },
      { header: '队员类型', key: 'memberType', width: 20 }, { header: '所属组织', key: 'orgUnit', width: 18 },
      { header: '基础分', key: 'baseScore', width: 12 }, { header: '加分', key: 'addition', width: 12 },
      { header: '扣分', key: 'deduction', width: 12 }, { header: edition ? '最终得分' : '已入账得分', key: 'score', width: 16 },
      { header: '综合系数', key: 'coefficient', width: 14 }, { header: '书院满时长', key: 'baseHours', width: 16 },
      { header: edition ? '志愿时长' : '预计志愿时长', key: 'hours', width: 18 }, { header: '规则版本', key: 'policyVersion', width: 42 },
      { header: '书院', key: 'college', width: 16 }, { header: '学号', key: 'studentNo', width: 22 },
      { header: '学期', key: 'semester', width: 34 }, { header: '结算版本', key: 'version', width: 20 },
      { header: '待入账加分', key: 'pendingAddition', width: 16 }, { header: '待入账扣分', key: 'pendingDeduction', width: 16 },
    ];
    for (const value of scoreSummary.members) {
      if (!value.semesterActive) continue;
      summarySheet.addRow({
        username: value.username, displayName: value.displayName, memberType: memberTypeLabels[value.memberType] ?? value.memberType,
        orgUnit: value.orgUnit, baseScore: value.baseScore, addition: value.addition, deduction: value.deduction,
        score: value.score, coefficient: value.coefficient, baseHours: value.baseHours, hours: value.volunteerHours,
        policyVersion: value.policyVersion, college: value.college || '未填写',
        studentNo: studentNos.get(value.id) ?? '', semester: semester.name, version: versionLabel,
        pendingAddition: value.pendingAddition, pendingDeduction: -value.pendingDeduction,
      });
    }
    const signedPointsFormat = '"+"0.00;-0.00;0.00';
    summarySheet.getColumn(6).numFmt = signedPointsFormat;
    summarySheet.getColumn(7).numFmt = signedPointsFormat;
    summarySheet.getColumn(9).numFmt = '0.0000';
    summarySheet.getColumn(10).numFmt = '0.0';
    summarySheet.getColumn(11).numFmt = '0.00';
    summarySheet.getColumn(14).numFmt = '@';
    summarySheet.getColumn(17).numFmt = signedPointsFormat;
    summarySheet.getColumn(18).numFmt = signedPointsFormat;
    this.styleSheet(summarySheet, 'R');

    const attendanceSheet = workbook.addWorksheet('考勤记录', { views: [{ state: 'frozen', ySplit: 1 }] });
    attendanceSheet.columns = [
      { header: '日期', key: 'date', width: 14 }, { header: '场次', key: 'session', width: 24 },
      { header: '类型', key: 'sessionType', width: 12 }, { header: '姓名', key: 'displayName', width: 16 },
      { header: '账号', key: 'username', width: 16 }, { header: '所属组织', key: 'orgUnit', width: 18 },
      { header: '考勤结果', key: 'status', width: 22 }, { header: '备注', key: 'notes', width: 30 },
      { header: '登记人', key: 'recorder', width: 16 }, { header: '更新时间', key: 'updatedAt', width: 22 },
    ];
    attendance.rows.forEach((row) => attendanceSheet.addRow({
      date: excelDay(row.session_date), session: row.session_name,
      sessionType: row.session_type === 'TASK' ? '任务' : '训练', displayName: row.display_name,
      username: row.username, orgUnit: row.org_unit,
      status: attendanceLabels[row.attendance_status] ?? row.attendance_status,
      notes: row.notes, recorder: row.recorder_name, updatedAt: excelBeijingTime(row.updated_at),
    }));
    attendanceSheet.getColumn(1).numFmt = 'yyyy-mm-dd';
    attendanceSheet.getColumn(10).numFmt = 'yyyy-mm-dd hh:mm';
    this.styleSheet(attendanceSheet, 'J');

    const detailSheet = workbook.addWorksheet('计分流水', { views: [{ state: 'frozen', ySplit: 1 }] });
    detailSheet.columns = [
      { header: '日期', key: 'date', width: 14 }, { header: '账号', key: 'username', width: 16 },
      { header: '姓名', key: 'displayName', width: 16 }, { header: '事件类型', key: 'eventType', width: 26 },
      { header: '分值', key: 'points', width: 12 }, { header: '说明', key: 'description', width: 42 },
      { header: '规则版本', key: 'policyVersion', width: 16 }, { header: '登记人', key: 'creator', width: 16 },
    ];
    const overrides = new Map(edition?.adjustments.filter(a => a.eventId).map(a => [a.eventId,a]));
    scoreDetails.rows.forEach((row) => detailSheet.addRow({
      date: excelDay(row.occurred_on), username: row.username, displayName: row.display_name,
      eventType: row.event_type, points: overrides.get(row.id)?.points ?? Number(row.points), description: row.description,
      policyVersion: overrides.has(row.id) ? revision?.policyVersion : row.policy_version, creator: row.creator_name,
    }));
    if (revision && edition) {
      const changesSheet = workbook.addWorksheet('重算对照');
      changesSheet.addRow(['结算版本', '日期', '账号', '姓名', '事项', '原始分值', '本版分值', '规则版本']);
      for (const change of edition.adjustments) {
        const member = memberById.get(change.userId);
        if (!member) continue;
        if (!change.eventId) detailSheet.addRow({date:excelDay(change.date),username:member.username,displayName:member.displayName,
          eventType:change.eventType,points:change.points,description:change.description,policyVersion:revision.policyVersion,creator:'结算重算'});
        changesSheet.addRow([revision.number,excelDay(change.date),member.username,member.displayName,change.description,
          change.original,change.points,revision.policyVersion]);
      }
      [12,16,20,16,36,14,14,44].forEach((width,i)=>{changesSheet.getColumn(i+1).width=width;});
      changesSheet.getColumn(2).numFmt = 'yyyy-mm-dd';
      this.styleSheet(changesSheet,'H');
    }
    detailSheet.getColumn(1).numFmt = 'yyyy-mm-dd';
    detailSheet.getColumn(5).numFmt = signedPointsFormat;
    this.styleSheet(detailSheet, 'H');

    const leaveSheet = workbook.addWorksheet('请假记录', { views: [{ state: 'frozen', ySplit: 1 }] });
    leaveSheet.columns = [
      { header: '训练日期', key: 'date', width: 14 }, { header: '账号', key: 'username', width: 16 },
      { header: '姓名', key: 'displayName', width: 16 }, { header: '类型', key: 'leaveType', width: 12 },
      { header: '训练类别', key: 'period', width: 14 }, { header: '原因', key: 'reason', width: 42 },
      { header: '状态', key: 'status', width: 12 }, { header: '审批人', key: 'approver', width: 16 },
      { header: '审批意见', key: 'note', width: 28 },
    ];
    leaves.rows.forEach((row) => leaveSheet.addRow({
      date: excelDay(row.training_date), username: row.username, displayName: row.display_name,
      leaveType: leaveTypeLabels[row.leave_type] ?? row.leave_type,
      period: trainingPeriodLabels[row.training_period as TrainingPeriod], reason: row.reason,
      status: statusLabels[row.status] ?? row.status, approver: row.approver_name, note: row.review_note,
    }));
    leaveSheet.getColumn(1).numFmt = 'yyyy-mm-dd';
    this.styleSheet(leaveSheet, 'I');

    const loanSheet = workbook.addWorksheet('物资借还', { views: [{ state: 'frozen', ySplit: 1 }] });
    loanSheet.columns = [
      { header: '借还单编号', key: 'loanId', width: 38 }, { header: '来源申请编号', key: 'requestId', width: 38 },
      { header: '借用人账号', key: 'borrowerUsername', width: 16 }, { header: '借用人', key: 'borrowerName', width: 16 },
      { header: '经办人账号', key: 'issuerUsername', width: 16 }, { header: '经办人', key: 'issuerName', width: 16 },
      { header: '物资类别', key: 'categoryName', width: 16 }, { header: '规格', key: 'variantLabel', width: 16 },
      { header: '借出数量', key: 'quantity', width: 12 }, { header: '已归还数量', key: 'returnedQuantity', width: 14 },
      { header: '状态', key: 'status', width: 14 }, { header: '用途', key: 'purpose', width: 34 },
      { header: '借出时间', key: 'borrowedAt', width: 22 }, { header: '应还时间', key: 'dueAt', width: 22 },
      { header: '完成归还时间', key: 'returnedAt', width: 22 }, { header: '损坏/遗失备注', key: 'damageNote', width: 30 },
    ];
    assetLoans.rows.forEach((row) => loanSheet.addRow({
      loanId: row.loan_id, requestId: row.request_id, borrowerUsername: row.borrower_username,
      borrowerName: row.borrower_name, issuerUsername: row.issuer_username, issuerName: row.issuer_name,
      categoryName: row.category_name, variantLabel: row.variant_label, quantity: row.quantity,
      returnedQuantity: row.returned_quantity, status: loanStatusLabels[row.loan_status] ?? row.loan_status,
      purpose: row.purpose, borrowedAt: excelBeijingTime(row.borrowed_at), dueAt: excelBeijingTime(row.due_at),
      returnedAt: excelBeijingTime(row.returned_at), damageNote: row.damage_note,
    }));
    loanSheet.getColumn(13).numFmt = 'yyyy-mm-dd hh:mm';
    loanSheet.getColumn(14).numFmt = 'yyyy-mm-dd hh:mm';
    loanSheet.getColumn(15).numFmt = 'yyyy-mm-dd hh:mm';
    this.styleSheet(loanSheet, 'P');

    const consumptionSheet = workbook.addWorksheet('物资消耗', { views: [{ state: 'frozen', ySplit: 1 }] });
    consumptionSheet.columns = [
      { header: '消耗单编号', key: 'consumptionId', width: 38 },
      { header: '登记人账号', key: 'recorderUsername', width: 16 }, { header: '登记人', key: 'recorderName', width: 16 },
      { header: '物资类别', key: 'categoryName', width: 16 }, { header: '规格', key: 'variantLabel', width: 16 },
      { header: '消耗数量', key: 'quantity', width: 12 }, { header: '消耗原因', key: 'reason', width: 40 },
      { header: '登记时间', key: 'createdAt', width: 22 },
    ];
    assetConsumptions.rows.forEach((row) => consumptionSheet.addRow({
      consumptionId: row.consumption_id, recorderUsername: row.recorder_username,
      recorderName: row.recorder_name, categoryName: row.category_name,
      variantLabel: row.variant_label, quantity: row.quantity, reason: row.reason, createdAt: excelBeijingTime(row.created_at),
    }));
    consumptionSheet.getColumn(8).numFmt = 'yyyy-mm-dd hh:mm';
    this.styleSheet(consumptionSheet, 'H');

    const movementSheet = workbook.addWorksheet('库存流水', { views: [{ state: 'frozen', ySplit: 1 }] });
    movementSheet.columns = [
      { header: '流水编号', key: 'movementId', width: 38 }, { header: '物资类别', key: 'categoryName', width: 16 },
      { header: '规格', key: 'variantLabel', width: 16 }, { header: '动作', key: 'movementType', width: 18 },
      { header: '总库存变化', key: 'totalDelta', width: 14 }, { header: '可用库存变化', key: 'availableDelta', width: 16 },
      { header: '原因', key: 'reason', width: 40 }, { header: '来源类型', key: 'sourceType', width: 18 },
      { header: '来源编号', key: 'sourceId', width: 38 }, { header: '操作人账号', key: 'operatorUsername', width: 16 },
      { header: '操作人', key: 'operatorName', width: 16 }, { header: '操作时间', key: 'createdAt', width: 22 },
    ];
    stockMovements.rows.forEach((row) => movementSheet.addRow({
      movementId: row.movement_id, categoryName: row.category_name, variantLabel: row.variant_label,
      movementType: stockMovementLabels[row.movement_type] ?? row.movement_type,
      totalDelta: row.total_delta, availableDelta: row.available_delta, reason: row.reason,
      sourceType: row.source_type, sourceId: row.source_id, operatorUsername: row.operator_username,
      operatorName: row.operator_name, createdAt: excelBeijingTime(row.created_at),
    }));
    movementSheet.getColumn(12).numFmt = 'yyyy-mm-dd hh:mm';
    this.styleSheet(movementSheet, 'L');

    const proposalSheet = workbook.addWorksheet('物资类别申请', { views: [{ state: 'frozen', ySplit: 1 }] });
    proposalSheet.columns = [
      { header: '申请编号', key: 'proposalId', width: 38 }, { header: '申请人账号', key: 'proposerUsername', width: 16 },
      { header: '申请人', key: 'proposerName', width: 16 }, { header: '类别名称', key: 'name', width: 20 },
      { header: '统计方式', key: 'trackingMode', width: 18 }, { header: '允许分批归还', key: 'allowPartialReturn', width: 16 },
      { header: '申请原因', key: 'reason', width: 40 }, { header: '状态', key: 'status', width: 14 },
      { header: '审批人账号', key: 'reviewerUsername', width: 16 }, { header: '审批人', key: 'reviewerName', width: 16 },
      { header: '审批意见', key: 'reviewNote', width: 30 }, { header: '提交时间', key: 'createdAt', width: 22 },
      { header: '审批时间', key: 'reviewedAt', width: 22 },
    ];
    categoryProposals.rows.forEach((row) => proposalSheet.addRow({
      proposalId: row.proposal_id, proposerUsername: row.proposer_username,
      proposerName: row.proposer_name, name: row.name,
      trackingMode: trackingModeLabels[row.tracking_mode] ?? row.tracking_mode,
      allowPartialReturn: row.allow_partial_return ? '是' : '否', reason: row.reason,
      status: proposalStatusLabels[row.status] ?? row.status, reviewerUsername: row.reviewer_username,
      reviewerName: row.reviewer_name, reviewNote: row.review_note,
      createdAt: excelBeijingTime(row.created_at), reviewedAt: excelBeijingTime(row.reviewed_at),
    }));
    proposalSheet.getColumn(12).numFmt = 'yyyy-mm-dd hh:mm';
    proposalSheet.getColumn(13).numFmt = 'yyyy-mm-dd hh:mm';
    this.styleSheet(proposalSheet, 'M');

    if (includeAuditLogs) {
      const auditSheet = workbook.addWorksheet('操作日志', { views: [{ state: 'frozen', ySplit: 1 }] });
      auditSheet.columns = [
        { header: '日志编号', key: 'auditId', width: 38 }, { header: '操作时间', key: 'createdAt', width: 22 },
        { header: '操作人账号', key: 'actorUsername', width: 16 }, { header: '操作人', key: 'actorName', width: 16 },
        { header: '操作', key: 'action', width: 28 }, { header: '对象类型', key: 'entityType', width: 22 },
        { header: '对象编号', key: 'entityId', width: 38 }, { header: '操作摘要', key: 'details', width: 60 },
      ];
      auditLogs.rows.forEach((row) => auditSheet.addRow({
        auditId: row.audit_id, createdAt: excelBeijingTime(row.created_at), actorUsername: row.actor_username,
        actorName: row.actor_name, action: auditActionLabel(row.action),
        entityType: auditEntityLabel(row.entity_type), entityId: row.entity_id,
        details: auditDetailsSummary(row.details),
      }));
      auditSheet.getColumn(2).numFmt = 'yyyy-mm-dd hh:mm';
      this.styleSheet(auditSheet, 'H');
    }

    await this.recordExport(actor.id, 'report.semester.export', semester.id, {
      semesterName: semester.name,
      revisionId: edition?.revisionId,
      format: 'xlsx',
      sheets: workbook.worksheets.length,
      rows: {
        members: members.rowCount ?? 0,
        attendance: attendance.rowCount ?? 0,
        scores: detailSheet.rowCount - 1,
        leaves: leaves.rowCount ?? 0,
        assetLoans: assetLoans.rowCount ?? 0,
        assetConsumptions: assetConsumptions.rowCount ?? 0,
        stockMovements: stockMovements.rowCount ?? 0,
        categoryProposals: categoryProposals.rowCount ?? 0,
        auditLogs: auditLogs.rowCount ?? 0,
      },
    });

    response.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    response.setHeader(
      'Content-Disposition',
      `attachment; filename*=UTF-8''${encodeURIComponent(`${semester.name}国旗队综合统计-${versionLabel}.xlsx`)}`,
    );
    await workbook.xlsx.write(response);
    response.end();
  }

  @Get('backup.json')
  @Header('Cache-Control', 'no-store')
  async exportBusinessSnapshot(@CurrentUser() actor: AuthUser, @Res() response: Response) {
    assertGlobalCapability(actor,'business.snapshot.export');
    const excludes = snapshotExclusions(isSystemDeveloper(actor));
    await this.db.query(
      `INSERT INTO audit_logs(actor_id, action, entity_type, details)
       VALUES ($1, 'business.snapshot.export', 'business_snapshot', $2::jsonb)`,
      [actor.id, JSON.stringify({ format: 'json', excludes })],
    );
    const snapshot = await this.db.transaction(client => readBusinessSnapshot(client, excludes));
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    response.setHeader(
      'Content-Disposition',
      `attachment; filename*=UTF-8''${encodeURIComponent('国旗队业务数据快照.json')}`,
    );
    response.json(snapshot);
  }

  private async recordExport(
    actorId: string,
    action: 'report.leaves.export' | 'report.semester.export' | 'report.volunteer_hours.export',
    semesterId: string,
    details: Record<string, unknown>,
  ) {
    await this.db.query(
      `INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
       VALUES ($1, $2, 'semester', $3, $4::jsonb)`,
      [actorId, action, semesterId, JSON.stringify(details)],
    );
  }

  private styleSheet(sheet: ExcelJS.Worksheet, lastColumn: string) {
    sheet.views = [{ state: 'frozen', ySplit: 1, showGridLines: false }];
    sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF163A63' } };
    sheet.getRow(1).alignment = { vertical: 'middle', horizontal: 'center' };
    sheet.getRow(1).height = 27;
    sheet.autoFilter = { from: 'A1', to: `${lastColumn}1` };
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber > 1) {
        row.alignment = { vertical: 'middle', wrapText: true };
        row.height = 22;
        if (rowNumber % 2 === 0) {
          row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF5F8FA' } };
        }
      }
    });
  }
}
