import { addLegacyTrainingReadPosition } from './member-organization';
import { BadRequestException, ConflictException, ForbiddenException, HttpException, HttpStatus, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { compare, hash } from 'bcryptjs';
import { createHash, randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import { AuthorizationService } from './authorization';
import { DUMMY_PASSWORD_HASH, newPasswordPolicyError, nextFailedLoginState } from './auth-security';
import { DatabaseService } from './database.service';
import { organizationUnitLabel } from './organization-policy';
import { assertDepartmentOperation, assertOrganizationSelectionDelegable, ensureTeamAdminAppointment, loadOrganizationDepartments, resolveOrganizationSelection, syncMemberDepartmentSelection, type DirectoryDepartment } from './organization-directory';
import { OrganizationAccessService, assertGlobalCapability, isGlobalCapability } from './organization-access';
import { isSystemDeveloper } from './system-access';
import { REGISTRATION_CATEGORIES, registrationCategory, registrationCategoryLabels, registrationProfileError, registrationRevisionError, type RegistrationCategory } from './registration-policy';
import type { ApprovedRegistrationProfileDto, RegistrationCredentialsDto, RegistrationListDto, RegistrationProfileDto, RegistrationSettingsDto, ReviewRegistrationDto, ReviseRegistrationDto, SubmitRegistrationDto } from './registration.dto';
import type { AuthUser } from './types';
import { assertMeasurementFormats, PersonalInfoDto, personalInfoValues, savePersonalInfo } from './personal-info.dto';

interface SettingsRow {
  is_open: boolean;
  allowed_categories: RegistrationCategory[];
}

interface ApplicationRow {
  id: string;
  student_no: string;
  password_hash: string | null;
  display_name: string;
  semester_id: string;
  member_type: RegistrationProfileDto['memberType'];
  duty_group: RegistrationProfileDto['dutyGroup'];
  department_id?: string | null;
  grade_label: string | null;
  college: string | null;
  position_codes: RegistrationProfileDto['positionCodes'];
  organization_note: string | null;
  notes: string | null;
  personal_info: PersonalInfoDto;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  revision: number;
  review_note: string | null;
  reviewed_at: Date | null;
  approved_user_id: string | null;
  approved_profile: Record<string, unknown> | null;
  must_change_password: boolean;
  failed_login_attempts: number;
  last_failed_login_at: Date | null;
  locked_until: Date | null;
  created_at: Date;
  updated_at: Date;
  authentication_hash?: string | null;
  account_active?: boolean;
  account_locked_until?: Date | null;
  account_must_change_password?: boolean;
}

const publicProfile = (row: ApplicationRow) => ({
  ...personalInfoValues(row.personal_info),
  displayName: row.display_name, memberType: row.member_type, dutyGroup: row.duty_group, primaryDepartmentId: row.department_id ?? null,
  college: row.college, gradeLabel: row.grade_label, positionCodes: row.position_codes,
  organizationNote: row.organization_note, notes: row.notes,
});

// 始终显式选择输出字段，申请密码摘要不得进入列表、查询或审计响应。
const applicationView = (row: ApplicationRow) => ({
  id: row.id, studentNo: row.student_no, semesterId: row.semester_id,
  ...publicProfile(row), status: row.status, revision: row.revision,
  reviewNote: row.review_note, reviewedAt: row.reviewed_at,
  approvedUserId: row.approved_user_id, approvedProfile: row.approved_profile,
  mustChangePassword: row.status === 'APPROVED' ? (row.account_must_change_password ?? row.must_change_password) : row.must_change_password,
  createdAt: row.created_at, updatedAt: row.updated_at,
});

@Injectable()
export class RegistrationService {
  constructor(private readonly db: DatabaseService, private readonly authorization: AuthorizationService) {}

  async options() {
    const [settings, semester] = await Promise.all([
      this.db.query<SettingsRow>('SELECT is_open, allowed_categories FROM registration_settings WHERE id = TRUE'),
      this.db.query<{ id: string; name: string }>("SELECT id, name FROM semesters WHERE is_active = TRUE AND status = 'ACTIVE'"),
    ]);
    const isOpen = settings.rows[0]?.is_open ?? false;
    const allowedCategories = settings.rows[0]?.allowed_categories ?? [];
    return {
      isOpen, allowedCategories, accepting: isOpen && allowedCategories.length > 0 && Boolean(semester.rows[0]), semester: semester.rows[0] ?? null,
      message: !isOpen ? '注册暂未开放，请联系管理员；已提交的申请仍可查询。'
        : !semester.rows[0] ? '当前没有开放注册的进行中学期，请联系管理员。'
        : !allowedCategories.length ? '当前未开放任何账号类别，请联系管理员；已提交的申请仍可查询。'
        : '提交后由管理员核验身份与职务，通过后使用学号登录。',
    };
  }

  async adminContext(_actor?: AuthUser) {
    const options = await this.options();
    const [squadrons, squads] = await Promise.all([
      this.db.query<{ id: string; name: string }>("SELECT id, name FROM squadrons WHERE status = 'ACTIVE' ORDER BY entry_year DESC, name"),
      this.db.query<{ id: string; name: string; squadronId: string }>(
        `SELECT id, name, trainee_squadron_id AS "squadronId" FROM training_squads
         WHERE semester_id = $1 AND status = 'ACTIVE' ORDER BY name`, [options.semester?.id ?? null],
      ),
    ]);
    return { ...options, squadrons: squadrons.rows, squads: squads.rows };
  }

  async setSettings(actor: AuthUser, dto: RegistrationSettingsDto) {
    assertGlobalCapability(actor,'member.manage');
    if (dto.isOpen === undefined && dto.allowedCategories === undefined) throw new BadRequestException('请提供注册开关或允许注册的账号类别');
    const allowedCategories = dto.allowedCategories === undefined ? null : REGISTRATION_CATEGORIES.filter((category) => dto.allowedCategories!.includes(category));
    const setting = await this.db.transaction(async (client) => {
      const result = await client.query<SettingsRow>(
        `UPDATE registration_settings SET is_open = COALESCE($1, is_open), allowed_categories = COALESCE($2, allowed_categories),
           updated_by = $3, updated_at = NOW() WHERE id = TRUE RETURNING is_open, allowed_categories`,
        [dto.isOpen ?? null, allowedCategories, actor.id],
      );
      const row = result.rows[0];
      await this.audit(client, actor.id, 'registration.settings', null, { isOpen: row.is_open, allowedCategories: row.allowed_categories });
      return row;
    });
    return {
      isOpen: setting.is_open, allowedCategories: setting.allowed_categories,
      message: !setting.is_open ? '已暂停新申请与修改申请，仍可查询和审核已提交申请'
        : !setting.allowed_categories.length ? '已保存，当前未开放任何账号类别，仍可查询和审核已提交申请' : '注册设置已保存，所选账号类别已开放申请',
    };
  }

  private async consumeLimit(address: string, kind: 'write' | 'lookup') {
    const key = createHash('sha256').update(`registration:${kind}:${address}`).digest('hex');
    await this.db.query("DELETE FROM registration_rate_limits WHERE window_started_at < NOW() - INTERVAL '1 day'");
    const result = await this.db.query<{ attempts: number }>(
      `INSERT INTO registration_rate_limits(key_hash) VALUES ($1)
       ON CONFLICT (key_hash) DO UPDATE SET
         attempts = CASE WHEN registration_rate_limits.window_started_at < NOW() - INTERVAL '15 minutes'
           THEN 1 ELSE registration_rate_limits.attempts + 1 END,
         window_started_at = CASE WHEN registration_rate_limits.window_started_at < NOW() - INTERVAL '15 minutes'
           THEN NOW() ELSE registration_rate_limits.window_started_at END
       RETURNING attempts`, [key],
    );
    if (result.rows[0].attempts > (kind === 'write' ? 12 : 60)) {
      throw new HttpException('操作过于频繁，请在 15 分钟后重试', HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  private validateProfile(profile: RegistrationProfileDto, role?: 'member' | 'admin') {
    const error = registrationProfileError(profile, role);
    if (error) throw new BadRequestException(error);
  }

  private validatePassword(password: string, studentNo: string) {
    const error = newPasswordPolicyError(password, studentNo);
    if (error) throw new BadRequestException(error);
  }

  private async acceptingSemester(client: PoolClient, profile: RegistrationProfileDto) {
    const setting = await client.query<SettingsRow>('SELECT is_open, allowed_categories FROM registration_settings WHERE id = TRUE FOR SHARE');
    if (!setting.rows[0]?.is_open) throw new ForbiddenException('注册暂未开放，请联系管理员');
    const semester = await client.query<{ id: string }>("SELECT id FROM semesters WHERE is_active = TRUE AND status = 'ACTIVE' FOR SHARE");
    if (!semester.rows[0]) throw new BadRequestException('当前没有开放注册的进行中学期');
    const selection=await resolveOrganizationSelection(client,profile,{semesterId:semester.rows[0].id,preserveExisting:false});
    profile.primaryDepartmentId=selection.primaryDepartmentId;profile.dutyGroup=selection.dutyGroup;profile.positionCodes=selection.positionCodes;
    this.validateProfile(profile);
    const category = registrationCategory(profile);
    if (!setting.rows[0].allowed_categories.includes(category)) throw new ForbiddenException(`${registrationCategoryLabels[category]}账号注册暂未开放，请调整申报身份或联系管理员`);
    return semester.rows[0].id;
  }

  private async assertNoAccount(client: PoolClient, studentNo: string) {
    const existing = await client.query('SELECT 1 FROM users WHERE username = $1 OR student_no = $1 LIMIT 1', [studentNo]);
    if (existing.rowCount) throw new ConflictException('该学号已有账号，请直接登录或联系管理员重置密码；注册不会覆盖已有资料');
  }

  async submit(dto: SubmitRegistrationDto, address: string) {
    await this.consumeLimit(address, 'write');
    this.validateProfile(dto);
    assertMeasurementFormats(dto);
    this.validatePassword(dto.password, dto.studentNo);
    const passwordHash = await hash(dto.password, 12);
    try {
      return await this.db.transaction(async (client) => {
        const semesterId = await this.acceptingSemester(client, dto);
        await this.assertNoAccount(client, dto.studentNo);
        const result = await client.query<ApplicationRow>(
          `INSERT INTO registration_applications(student_no, password_hash, display_name, semester_id,
             member_type, duty_group, grade_label, position_codes, organization_note, notes, college, personal_info, department_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13) RETURNING *`,
          [dto.studentNo, passwordHash, dto.displayName, semesterId, dto.memberType, dto.dutyGroup ?? null,
            dto.gradeLabel || null, dto.positionCodes, dto.organizationNote || null, dto.notes || null, dto.college, JSON.stringify(personalInfoValues(dto)),dto.primaryDepartmentId??null],
        );
        const row = result.rows[0];
        await this.audit(client, null, 'registration.submit', row.id, { studentNo: row.student_no, ...publicProfile(row) });
        return { application: applicationView(row), message: '申请已提交，审核通过后即可使用学号和本次设置的密码登录' };
      });
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw new ConflictException('该学号已有注册申请，请通过“查询／修改申请”继续办理');
      throw error;
    }
  }

  private async authenticate(dto: RegistrationCredentialsDto, address: string) {
    await this.consumeLimit(address, 'lookup');
    const row = await this.db.transaction(async (client) => {
      const result = await client.query<ApplicationRow>(
        `SELECT r.*, CASE WHEN r.status = 'APPROVED' THEN u.password_hash ELSE r.password_hash END AS authentication_hash,
                u.is_active AS account_active, u.locked_until AS account_locked_until,
                u.must_change_password AS account_must_change_password
         FROM registration_applications r LEFT JOIN users u ON u.id = r.approved_user_id
         WHERE r.student_no = $1 FOR UPDATE OF r`, [dto.studentNo],
      );
      const request = result.rows[0];
      const matches = await compare(dto.password, request?.authentication_hash ?? DUMMY_PASSWORD_HASH);
      const now = new Date();
      if (!request || (request.locked_until && request.locked_until > now)) return null;
      if (request.status === 'APPROVED' && (!request.account_active || (request.account_locked_until && request.account_locked_until > now))) return null;
      if (!matches) {
        const next = nextFailedLoginState(request.failed_login_attempts, request.last_failed_login_at, now);
        await client.query('UPDATE registration_applications SET failed_login_attempts = $2, last_failed_login_at = $3, locked_until = $4 WHERE id = $1',
          [request.id, next.attempts, now, next.lockedUntil]);
        return null;
      }
      await client.query('UPDATE registration_applications SET failed_login_attempts = 0, last_failed_login_at = NULL, locked_until = NULL WHERE id = $1', [request.id]);
      return request;
    });
    if (!row) throw new UnauthorizedException('学号或申请密码不正确，或查询暂时受限；忘记密码请联系管理员核验后重置');
    return row;
  }

  async status(dto: RegistrationCredentialsDto, address: string) {
    return { application: applicationView(await this.authenticate(dto, address)) };
  }

  async revise(dto: ReviseRegistrationDto, address: string) {
    await this.consumeLimit(address, 'write');
    const authenticated = await this.authenticate(dto, address);
    this.validateProfile(dto.profile);
    if (dto.newPassword) this.validatePassword(dto.newPassword, dto.studentNo);
    const passwordHash = dto.newPassword ? await hash(dto.newPassword, 12) : authenticated.password_hash;
    return this.db.transaction(async (client) => {
      const semesterId = await this.acceptingSemester(client, dto.profile);
      const row = await this.lockApplication(client, authenticated.id, dto.expectedRevision);
      assertMeasurementFormats(dto.profile, row.personal_info);
      // 重置申请密码同样递增 revision，旧密码通过的并发请求无法覆盖新凭据。
      if (row.revision !== authenticated.revision) throw new ConflictException('申请凭据或资料已更新，请重新查询');
      await this.assertNoAccount(client, dto.studentNo);
      const profile = dto.profile;
      const result = await client.query<ApplicationRow>(
        `UPDATE registration_applications SET display_name=$2, member_type=$3, duty_group=$4, grade_label=$5,
           position_codes=$6, organization_note=$7, notes=$8, semester_id=$9, password_hash=$10,
           must_change_password=$11, college=$12, personal_info=personal_info || $13::jsonb, status='PENDING', revision=revision+1,
           review_note=NULL, reviewed_by=NULL, reviewed_at=NULL, department_id=$14, updated_at=NOW()
         WHERE id=$1 RETURNING *`,
        [row.id, profile.displayName, profile.memberType, profile.dutyGroup ?? null, profile.gradeLabel || null,
          profile.positionCodes, profile.organizationNote || null, profile.notes || null, semesterId, passwordHash,
          dto.newPassword ? false : row.must_change_password, profile.college, JSON.stringify(personalInfoValues(profile)),profile.primaryDepartmentId??null],
      );
      await this.audit(client, null, 'registration.resubmit', row.id,
        { studentNo: row.student_no, previousStatus: row.status, before: publicProfile(row), after: publicProfile(result.rows[0]) });
      return { application: applicationView(result.rows[0]), message: '申请已更新，等待管理员重新核验' };
    });
  }

  async list(dto: RegistrationListDto, actor: AuthUser) {
    if(!actor)throw new ForbiddenException('请先核对管理权限');
    const departmentScope=await this.readDepartmentScope(actor);
    const status = dto.status ?? 'PENDING';
    const search = dto.search || null;
    const [result, counts] = await Promise.all([
      this.db.query<ApplicationRow & { total_count: string }>(
        `SELECT r.*, COUNT(*) OVER() AS total_count FROM registration_applications r
         WHERE ($1 = 'ALL' OR status = $1)
           AND ($2::text IS NULL OR student_no ILIKE '%' || $2 || '%' OR display_name ILIKE '%' || $2 || '%')
           AND ($4::uuid[] IS NULL OR r.department_id=ANY($4::uuid[]))
         ORDER BY updated_at DESC, id LIMIT 30 OFFSET $3`, [status, search, (dto.page - 1) * 30,departmentScope],
      ),
      this.db.query<{ status: string; count: string }>('SELECT status, COUNT(*) AS count FROM registration_applications WHERE ($1::uuid[] IS NULL OR department_id=ANY($1::uuid[])) GROUP BY status',[departmentScope]),
    ]);
    return { items: result.rows.map(applicationView), total: Number(result.rows[0]?.total_count ?? 0),
      counts: Object.fromEntries(counts.rows.map((row) => [row.status, Number(row.count)])) };
  }

  private async readDepartmentScope(actor:AuthUser):Promise<string[]|null>{
    if(isGlobalCapability(actor,'member.read.managed')||isGlobalCapability(actor,'member.manage'))return null;
    const departments=await loadOrganizationDepartments(this.db);
    return departments.filter(department=>{
      if(!department.isActive)return false;
      for(const capability of ['member.read.managed','member.manage'] as const){
        try{assertDepartmentOperation(actor,capability,department.id,departments);return true;}catch(error){if(!(error instanceof ForbiddenException))throw error;}
      }
      return false;
    }).map(department=>department.id);
  }

  private async lockApplication(client: PoolClient, id: string, expectedRevision: number) {
    const result = await client.query<ApplicationRow>('SELECT * FROM registration_applications WHERE id = $1 FOR UPDATE', [id]);
    const row = result.rows[0];
    if (!row) throw new NotFoundException('注册申请不存在');
    const error = registrationRevisionError(row.status, row.revision, expectedRevision);
    if (error) throw new ConflictException(error);
    return row;
  }

  async review(actor: AuthUser, id: string, dto: ReviewRegistrationDto) {
    if (dto.decision === 'REJECTED' && !dto.note.trim()) throw new BadRequestException('请填写退回原因，便于申请人修改');
    if (dto.decision === 'APPROVED') this.validateProfile(dto.profile, dto.profile.role);
    // 被收回部分能力的管理员不能通过此入口创建新的全权管理员。
    if (dto.decision === 'APPROVED' && dto.profile.role === 'admin'
      && !isSystemDeveloper(actor) && !(await this.authorization.hasFullAdministratorPermissions(actor))) {
      throw new ForbiddenException('只有拥有完整管理权限的管理员可以批准管理员级账号');
    }
    try {
      return await this.db.transaction(async (client) => {
        const semester = dto.decision === 'APPROVED'
          ? (await client.query<{ id: string }>("SELECT id FROM semesters WHERE is_active = TRUE AND status = 'ACTIVE' FOR UPDATE")).rows[0]
          : null;
        const row = await this.lockApplication(client, id, dto.expectedRevision);
        if (row.status !== 'PENDING') throw new ConflictException('申请不在待审核状态，请等待申请人重新提交');
        const departments=await loadOrganizationDepartments(client);
        assertDepartmentOperation(actor,'member.manage',row.department_id??departments.find(d=>d.legacyDutyGroup===row.duty_group)?.id??null,departments);
        let userId: string | null = null;
        let approvedProfile: Record<string, unknown> | null = null;
        if (dto.decision === 'APPROVED') {
          if (!semester || semester.id !== row.semester_id) throw new ConflictException('申请所属学期已结束或切换，请让申请人重新提交到当前学期');
          await this.assertNoAccount(client, row.student_no);
          // DTO instances contain undefined optional properties; only explicit values override the application.
          const profile = { ...dto.profile, ...personalInfoValues(row.personal_info), ...personalInfoValues(dto.profile) };
          assertMeasurementFormats(profile, row.personal_info);
          const selection=await resolveOrganizationSelection(client,profile,{semesterId:semester.id,preserveExisting:false});
          profile.primaryDepartmentId=selection.primaryDepartmentId;profile.dutyGroup=selection.dutyGroup;profile.positionCodes=selection.positionCodes;
          this.validateProfile(profile,profile.role);
          await assertOrganizationSelectionDelegable(client,actor,semester.id,selection,undefined,'member.manage');
          if(selection.positionCodes.length)await assertOrganizationSelectionDelegable(client,actor,semester.id,selection,undefined,'organization.structure.manage');
          approvedProfile = await this.validateAssignments(client, semester.id, profile,actor);
          const orgUnit = selection.orgUnit;
          const inserted = await client.query<{ id: string }>(
            `INSERT INTO users(username, student_no, password_hash, display_name, role, member_type, grade_label,
               org_unit, notes, must_change_password, college)
             VALUES ($1,$1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
            [row.student_no, row.password_hash, profile.displayName, profile.role, profile.memberType,
              profile.gradeLabel || null, orgUnit, profile.notes || null, row.must_change_password, profile.college],
          );
          userId = inserted.rows[0].id;
          await savePersonalInfo(client, userId, profile, row.personal_info);
          await client.query(
            `INSERT INTO semester_memberships(semester_id,user_id,member_type,grade_label,org_unit,duty_group,account_role)
             VALUES ($1,$2,$3,$4,$5,$6,$7)`,
            [semester.id, userId, profile.memberType, profile.gradeLabel || null, orgUnit, profile.dutyGroup ?? null, profile.role],
          );
          await syncMemberDepartmentSelection(client,semester.id,userId,actor.id,selection);
          await assertOrganizationSelectionDelegable(client,actor,semester.id,selection,userId,'member.manage');
          if(profile.role==='admin')await ensureTeamAdminAppointment(client,userId,actor);
          if (profile.squadronId) await client.query('INSERT INTO squadron_memberships(squadron_id,user_id,assigned_by) VALUES ($1,$2,$3)', [profile.squadronId, userId, actor.id]);
          for (const position of profile.positionCodes) {
            await client.query('INSERT INTO member_position_assignments(semester_id,user_id,position_code,assigned_by) VALUES ($1,$2,$3,$4)', [semester.id, userId, position, actor.id]);
          }
          if (dto.profile.primaryDepartmentId===undefined && !profile.positionCodes.length && profile.memberType==='formal' && profile.dutyGroup==='TRAINING') {
            await addLegacyTrainingReadPosition(client,semester.id,userId,actor.id);
          }
          if (profile.squadId) await client.query("INSERT INTO training_squad_memberships(semester_id,squad_id,user_id,source) VALUES ($1,$2,$3,'ADMIN')", [semester.id, profile.squadId, userId]);
          for (const squadId of profile.captainSquadIds) await client.query('INSERT INTO training_squad_captains(squad_id,user_id,assigned_by) VALUES ($1,$2,$3)', [squadId, userId, actor.id]);
          for(const squadId of profile.captainSquadIds){
            const allowed=(await client.query<{allowed:boolean}>("SELECT organization_squad_allows($1,'organization.squad.manage',$2,$3) AS allowed",[userId,squadId,semester.id])).rows[0];
            if(!allowed?.allowed)throw new BadRequestException('所选职务权限不足以管理该分队，请调整职务或管理范围');
          }
        }
        const result = await client.query<ApplicationRow>(
          `UPDATE registration_applications SET status=$2::varchar, review_note=$3, reviewed_by=$4, reviewed_at=NOW(),
             approved_user_id=$5, approved_profile=$6::jsonb, revision=revision+1, updated_at=NOW(),
             password_hash=CASE WHEN $2::varchar='APPROVED' THEN NULL ELSE password_hash END
           WHERE id=$1 RETURNING *`,
          [id, dto.decision, dto.note.trim() || null, actor.id, userId, approvedProfile ? JSON.stringify(approvedProfile) : null],
        );
        await this.audit(client, actor.id, dto.decision === 'APPROVED' ? 'registration.approve' : 'registration.reject', id,
          { studentNo: row.student_no, requested: publicProfile(row), approved: approvedProfile, reviewNote: dto.note, userId });
        return { application: applicationView(result.rows[0]), message: userId ? '审核通过，账号及确认后的职务权限已生效' : '申请已退回，申请人可查询原因并修改后重新提交' };
      });
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw new ConflictException('该学号已被其他操作建号，请刷新并核对；本次审核未写入任何账号或职务');
      throw error;
    }
  }

  private async validateAssignments(client: PoolClient, semesterId: string, profile: ApprovedRegistrationProfileDto, actor: AuthUser) {
    const managerGrants=profile.positionCodes.length?(await client.query(`SELECT 1 FROM organization_position_grants WHERE position_code=ANY($1::varchar[]) AND capability_code='organization.squad.manage'`,[profile.positionCodes])).rows:[];
    const captain=profile.role==='admin'||managerGrants.length>0;
    if(profile.captainSquadIds.length&&profile.memberType!=='formal')throw new BadRequestException('管理训练分队的任命需要正式役身份');
    if(profile.captainSquadIds.length&&!isGlobalCapability(actor,'organization.squad.manage')){
      const managed=await new OrganizationAccessService(this.db).managedSquadIds(actor,'organization.squad.manage',semesterId,client);
      if(managed!==null&&profile.captainSquadIds.some(id=>!managed.includes(id)))throw new ForbiddenException('所选分队超出本人的管理范围');
    }
    if (!captain && profile.captainSquadIds.length) throw new BadRequestException('所选职务未配置管理分队权限，不能任命分队管理关系');
    if (profile.squadId && !profile.memberType.startsWith('reserve')) throw new BadRequestException('只有预备役队员可以作为成员加入训练分队');
    let squadronName: string | null = null;
    if (profile.squadronId) {
      const squadron = await client.query<{ name: string }>("SELECT name FROM squadrons WHERE id=$1 AND status='ACTIVE' FOR SHARE", [profile.squadronId]);
      if (!squadron.rows[0]) throw new BadRequestException('所选中队已归档或不存在，请刷新后核对');
      squadronName = squadron.rows[0].name;
    }
    const squadIds = [...new Set([...(profile.squadId ? [profile.squadId] : []), ...profile.captainSquadIds])];
    const squads = await client.query<{ id: string; name: string; trainee_squadron_id: string }>(
      "SELECT id,name,trainee_squadron_id FROM training_squads WHERE id=ANY($1::uuid[]) AND semester_id=$2 AND status='ACTIVE' FOR SHARE", [squadIds, semesterId],
    );
    if (squads.rows.length !== squadIds.length) throw new BadRequestException('所选分队不属于当前学期、已归档或不存在');
    if (profile.squadId && squads.rows.find((squad) => squad.id === profile.squadId)?.trainee_squadron_id !== profile.squadronId) {
      throw new BadRequestException('预备役的中队归属必须与训练分队对应的中队一致');
    }
    const positions = profile.positionCodes;
    const active = await client.query('SELECT code FROM organization_positions WHERE code=ANY($1::varchar[]) AND is_active=TRUE FOR SHARE', [positions]);
    if (active.rows.length !== positions.length) throw new BadRequestException('部分职务已停用，请刷新后核对');
    return { ...profile, squadronName, squadName: squads.rows.find((squad) => squad.id === profile.squadId)?.name ?? null,
      captainSquadNames: squads.rows.filter((squad) => profile.captainSquadIds.includes(squad.id)).map((squad) => squad.name) };
  }

  async resetPassword(actor: AuthUser, id: string, expectedRevision: number) {
    assertGlobalCapability(actor,'member.manage');
    const temporaryPassword = `Fg8@${randomBytes(9).toString('base64url')}`;
    const passwordHash = await hash(temporaryPassword, 12);
    await this.db.transaction(async (client) => {
      const row = await this.lockApplication(client, id, expectedRevision);
      await client.query(`UPDATE registration_applications SET password_hash=$2, must_change_password=TRUE,
        failed_login_attempts=0,last_failed_login_at=NULL,locked_until=NULL,revision=revision+1,updated_at=NOW() WHERE id=$1`, [id, passwordHash]);
      await this.audit(client, actor.id, 'registration.reset', id, { studentNo: row.student_no });
    });
    return { temporaryPassword, message: '请核验本人身份后私下交付临时密码；旧申请密码已失效，正式登录前须改密' };
  }

  private async audit(client: PoolClient, actorId: string | null, action: string, id: string | null, details: Record<string, unknown>) {
    await client.query("INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,details) VALUES ($1,$2,'registration_application',$3,$4::jsonb)",
      [actorId, action, id, JSON.stringify(details)]);
  }
}
