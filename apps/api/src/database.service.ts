import { reserveTypeForSemester } from './member-profile-policy';
import { eligibleAccountSql } from './semester-transition-roster';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { hash } from 'bcryptjs';
import { existsSync, promises as fs } from 'node:fs';
import path from 'node:path';
import { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';
import { bootstrapAdminConfig, databaseInitMode, DEMO_USERNAMES } from './deployment-config';

@Injectable()
export class DatabaseService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DatabaseService.name);
  readonly pool = new Pool({
    connectionString:
      process.env.DATABASE_URL ??
      'postgresql://flag_guard:flag_guard_dev@localhost:5432/flag_guard',
  });

  async onModuleInit() {
    await this.pool.query('SELECT 1');
    await this.migrate();
    if (databaseInitMode() === 'demo') {
      await this.seed();
      await this.ensureObserverDemoAccount();
    } else {
      await this.initializeProduction();
    }
    await this.initializeDeveloperAccess();
    await this.reconcileDerivedData();
    this.logger.log('Database ready');
  }

  async onModuleDestroy() {
    await this.pool.end();
  }

  query<T extends QueryResultRow = QueryResultRow>(text: string, params?: unknown[]): Promise<QueryResult<T>> {
    return this.pool.query<T>(text, params);
  }

  async transaction<T>(handler: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await handler(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  private async migrate() {
    const candidates = [
      path.resolve(process.cwd(), 'db', 'migrations'),
      path.resolve(__dirname, '..', 'db', 'migrations'),
    ];
    const migrationsDir = candidates.find((candidate) => existsSync(candidate));
    if (!migrationsDir) {
      throw new Error('Migration directory not found');
    }

    const files = (await fs.readdir(migrationsDir))
      .filter((file) => file.endsWith('.sql'))
      .sort();

    if (files.includes('074_configurable_organization_catalog.sql')
      && !files.includes('075_organization_position_authorization.sql')) {
      throw new Error('Organization authorization migration 075 is pending review. Startup stopped before applying migrations.');
    }
    // Concurrent API starts must recheck pending files under the same database lock.
    const lock = "SELECT pg_advisory_xact_lock(hashtext('flag.schema_migrations'))";
    const applied = await this.transaction(async client => {
      await client.query(lock);
      await client.query(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version VARCHAR(120) PRIMARY KEY,
          applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      const { rows } = await client.query<{ version: string }>('SELECT version FROM schema_migrations');
      return new Set(rows.map(row => row.version));
    });

    for (const file of files) {
      if (applied.has(file)) continue;
      const sql = await fs.readFile(path.join(migrationsDir, file), 'utf8');
      const migrated = await this.transaction(async (client) => {
        await client.query(lock);
        if ((await client.query('SELECT 1 FROM schema_migrations WHERE version = $1', [file])).rowCount) return false;
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations(version) VALUES ($1)', [file]);
        return true;
      });
      if (migrated) this.logger.log(`Applied migration ${file}`);
    }
  }

  private async initializeProduction() {
    // Preserve imported data, but never publish the known development identities.
    const demo = await this.pool.query(
      'SELECT 1 FROM users WHERE lower(username) = ANY($1::text[]) AND is_active = TRUE LIMIT 1',
      [DEMO_USERNAMES],
    );
    if (demo.rowCount) {
      throw new Error('Production startup blocked: active demo accounts exist. Review and disable them before deployment.');
    }
    const existing = await this.pool.query('SELECT 1 FROM users LIMIT 1');
    if (existing.rowCount) return;
    const config = bootstrapAdminConfig();
    const passwordHash = await hash(config.password, 12);
    await this.transaction(async (client) => {
      // Serialize first initialization and recheck after acquiring the lock.
      await client.query('LOCK TABLE users IN EXCLUSIVE MODE');
      if ((await client.query('SELECT 1 FROM users LIMIT 1')).rowCount) return;
      const administrator = await client.query<{ id: string }>(
        `INSERT INTO users(username, password_hash, display_name, role, member_type, org_unit, must_change_password)
         VALUES ($1, $2, $3, 'admin', 'retained', '主席团', TRUE) RETURNING id`,
        [config.username, passwordHash, config.displayName],
      );
      await client.query("INSERT INTO member_position_assignments(user_id,position_code) VALUES($1,'TEAM_ADMIN')",[administrator.rows[0].id]);
      await client.query(
        `INSERT INTO semesters(name, starts_on, ends_on, base_volunteer_hours, is_active, status)
         SELECT $1, $2::date, $3::date, 20, TRUE, 'ACTIVE'
         WHERE NOT EXISTS (SELECT 1 FROM semesters WHERE is_active = TRUE)`,
        [config.semesterName, config.startsOn, config.endsOn],
      );
      await client.query(
        `INSERT INTO policy_versions(code, name, version, effective_from, rules)
         VALUES ('volunteer-hours', '国旗护卫队志愿时长发放办法', '2025-10-30', '2025-10-30', $1::jsonb)
         ON CONFLICT (code, version) DO NOTHING`,
        [JSON.stringify({
          baseScore: 100,
          reserve_first: { weekdayLeave: -4, weekendLeave: -6, coefficient: 1 },
          reserve_second: { weekdayLeave: -4, weekendLeave: -6, coefficient: 1.1 },
          formal: { weekdayLeave: -3, weekendLeave: -3, coefficient: 1.5 },
          retained: { fixedCoefficient: 1 }, retired: { fixedCoefficient: 0.5 },
          capAtSemesterHours: true, rounding: 'nearest_integer',
        })],
      );
      await client.query(
        `INSERT INTO asset_categories(name, tracking_mode, allow_partial_return, overview_group, overview_order, fit_enabled)
         VALUES ('礼服衬衫', 'SIZE_QUANTITY', TRUE, '礼服', 20, FALSE),
           ('礼服外套', 'SIZE_QUANTITY', TRUE, '礼服', 20, TRUE),
           ('礼服长裤', 'SIZE_QUANTITY', TRUE, '礼服', 20, FALSE),
           ('腰带', 'SIZE_QUANTITY', TRUE, '礼服', 20, FALSE),
           ('帽子', 'SIZE_QUANTITY', TRUE, '礼服', 20, FALSE),
           ('马靴', 'SIZE_QUANTITY', TRUE, '礼服', 20, FALSE),
           ('作战靴', 'SIZE_QUANTITY', TRUE, NULL, 10, FALSE),
           ('指挥刀', 'INDIVIDUAL', FALSE, NULL, 30, FALSE)
         ON CONFLICT DO NOTHING`,
      );
      await client.query('UPDATE registration_settings SET is_open = FALSE');
    });
    this.logger.log('Initialized production administrator; first login requires a password change');
  }

  private async ensureObserverDemoAccount() {
    const existing = await this.pool.query("SELECT 1 FROM users WHERE username = 'visitor001'");
    if (existing.rowCount) return;
    const passwordHash = await hash('DemoOnly-1234', 12);
    await this.pool.query(`INSERT INTO users(username,password_hash,display_name,role,member_type,
      org_unit,account_permanent,must_change_password)
      VALUES ('visitor001',$1,'参观者001','observer','retired','参观者',TRUE,FALSE)
      ON CONFLICT (username) DO NOTHING`, [passwordHash]);
  }

  private async initializeDeveloperAccess() {
    if (databaseInitMode() === 'demo') {
      const existing = await this.pool.query("SELECT 1 FROM users WHERE username='developer001'");
      if (!existing.rowCount) {
        const passwordHash = await hash('DemoOnly-1234', 12);
        await this.pool.query(`INSERT INTO users(username,password_hash,display_name,role,member_type,org_unit,
          account_permanent,must_change_password,system_access_level)
          VALUES ('developer001',$1,'平台开发者001','member','retired','平台开发',TRUE,FALSE,'DEVELOPER')
          ON CONFLICT (username) DO NOTHING`, [passwordHash]);
      }
      return;
    }
    // Existing production data is preserved. Only an explicitly configured system account is eligible.
    const username = (process.env.DEVELOPER_ACCOUNT_USERNAME || process.env.BOOTSTRAP_ADMIN_USERNAME)?.trim();
    if (!username) return;
    await this.transaction(async (client) => {
      await client.query('LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE');
      if ((await client.query("SELECT 1 FROM users WHERE system_access_level='DEVELOPER' LIMIT 1")).rowCount) return;
      const result = await client.query<{ id: string }>(`UPDATE users SET system_access_level='DEVELOPER',updated_at=NOW()
        WHERE username=$1 AND role='admin' AND is_active=TRUE RETURNING id`, [username]);
      if (result.rows[0]) await client.query(`INSERT INTO audit_logs(actor_id,action,entity_type,entity_id)
        VALUES($1,'system.developer_initialize','user',$1)`, [result.rows[0].id]);
    });
  }

  private async seed() {
    const existing = await this.pool.query('SELECT 1 FROM users LIMIT 1');
    if (existing.rowCount) return;

    const passwordHash = await hash('DemoOnly-1234', 12);
    await this.transaction(async (client) => {
      const semester = await client.query<{ id: string }>(
        `INSERT INTO semesters(name, starts_on, ends_on, base_volunteer_hours, is_active, status)
         VALUES ('2026-2027学年秋季学期', '2026-08-24', '2027-01-17', 20, TRUE, 'ACTIVE')
         RETURNING id`,
      );
      const semesterId = semester.rows[0].id;

      const userRows = await client.query<{ id: string; username: string }>(
        `INSERT INTO users(
           username, password_hash, display_name, role, member_type, grade_label,
           org_unit, student_no, joined_on, must_change_password
         )
         VALUES
           ('reserve001', $1, '预备役队员001', 'member', 'reserve_first', '大一', '预备役', 'reserve001', '2026-09-01', FALSE),
           ('captain001', $1, '分队长001', 'member', 'formal', '大二', '训练组', 'captain001', '2025-09-01', FALSE),
           ('saber001', $1, '刀手001', 'member', 'formal', '大二', '训练组', 'saber001', '2025-09-01', FALSE),
           ('logistics001', $1, '后勤组队员001', 'member', 'formal', '大二', '后勤组', 'logistics001', '2025-09-01', FALSE),
           ('logisticslead001', $1, '后勤组组长001', 'member', 'formal', '大二', '后勤组', 'logisticslead001', '2025-09-01', FALSE),
           ('publicity001', $1, '活动宣教组队员001', 'member', 'formal', '大二', '活动宣教组', 'publicity001', '2025-09-01', FALSE),
           ('command001', $1, '主席团001', 'admin', 'retained', '大三', '主席团', 'command001', '2024-09-01', FALSE)
         RETURNING id, username`,
        [passwordHash],
      );
      const users = Object.fromEntries(userRows.rows.map((row) => [row.username, row.id]));
      await client.query("INSERT INTO member_position_assignments(user_id,position_code) VALUES($1,'TEAM_ADMIN')",[users.command001]);
      await client.query(`INSERT INTO member_position_assignments(semester_id,user_id,position_code,assigned_by)
        VALUES($1,$2,'SQUAD_CAPTAIN',$5),($1,$3,'LOGISTICS_MEMBER',$5),($1,$4,'PUBLICITY_MEMBER',$5)`,
      [semesterId,users.captain001,users.logistics001,users.publicity001,users.command001]);

      await client.query(
        `INSERT INTO approval_relations(semester_id, member_id, approver_id)
         VALUES
           ($1, $2, $3), ($1, $3, $4), ($1, $5, $4),
           ($1, $6, $4), ($1, $7, $4), ($1, $4, $8)`,
        [
          semesterId,
          users.reserve001,
          users.captain001,
          users.saber001,
          users.logistics001,
          users.logisticslead001,
          users.publicity001,
          users.command001,
        ],
      );

      const squadron = await client.query<{ id: string }>(
        `INSERT INTO squadrons(code, name, entry_year, status, created_by)
         VALUES ('26', '26中队', 2026, 'ACTIVE', $1)
         RETURNING id`,
        [users.command001],
      );
      await client.query(
        `INSERT INTO squadron_memberships(squadron_id, user_id, assigned_by)
         VALUES ($1, $2, $3)`,
        [squadron.rows[0].id, users.reserve001, users.command001],
      );
      const trainingSquad = await client.query<{ id: string }>(
        `INSERT INTO training_squads(
           semester_id, trainee_squadron_id, name, status, created_by
         ) VALUES ($1, $2, '26中队测试分队', 'ACTIVE', $3)
         RETURNING id`,
        [semesterId, squadron.rows[0].id, users.command001],
      );
      await client.query(
        `INSERT INTO training_squad_captains(squad_id, user_id, assigned_by)
         VALUES ($1, $2, $4), ($1, $3, $4)`,
        [trainingSquad.rows[0].id, users.captain001, users.saber001, users.command001],
      );
      await client.query(
        `INSERT INTO training_squad_memberships(semester_id, squad_id, user_id, source)
         VALUES ($1, $2, $3, 'ADMIN')`,
        [semesterId, trainingSquad.rows[0].id, users.reserve001],
      );
      await client.query(
        `INSERT INTO member_position_assignments(
           semester_id, user_id, position_code, assigned_by
         ) VALUES
           ($1, $2, 'SABER_BEARER', $5),
           ($1, $3, 'LOGISTICS_LEAD', $5),
           ($1, $4, 'CAPTAIN', $5)`,
        [semesterId, users.saber001, users.logisticslead001, users.command001, users.command001],
      );

      await client.query(
        `INSERT INTO policy_versions(code, name, version, effective_from, rules)
         VALUES ('volunteer-hours', '国旗护卫队志愿时长发放办法', '2025-10-30', '2025-10-30', $1::jsonb)`,
        [
          JSON.stringify({
            baseScore: 100,
            reserve_first: { weekdayLeave: -4, weekendLeave: -6, coefficient: 1 },
            reserve_second: { weekdayLeave: -4, weekendLeave: -6, coefficient: 1.1 },
            formal: { weekdayLeave: -3, weekendLeave: -3, coefficient: 1.5 },
            retained: { fixedCoefficient: 1 },
            retired: { fixedCoefficient: 0.5 },
            capAtSemesterHours: true,
            rounding: 'nearest_integer',
          }),
        ],
      );

      const categories = await client.query<{ id: string; name: string }>(
        `INSERT INTO asset_categories(name, tracking_mode, allow_partial_return, overview_group, overview_order, fit_enabled)
         VALUES
           ('礼服衬衫', 'SIZE_QUANTITY', TRUE, '礼服', 20, FALSE),
           ('礼服外套', 'SIZE_QUANTITY', TRUE, '礼服', 20, TRUE),
           ('礼服长裤', 'SIZE_QUANTITY', TRUE, '礼服', 20, FALSE),
           ('腰带', 'SIZE_QUANTITY', TRUE, '礼服', 20, FALSE),
           ('帽子', 'SIZE_QUANTITY', TRUE, '礼服', 20, FALSE),
           ('马靴', 'SIZE_QUANTITY', TRUE, '礼服', 20, FALSE),
           ('作战靴', 'SIZE_QUANTITY', TRUE, NULL, 10, FALSE),
           ('指挥刀', 'INDIVIDUAL', FALSE, NULL, 30, FALSE)
         RETURNING id, name`,
      );
      const categoryIds = Object.fromEntries(categories.rows.map((row) => [row.name, row.id]));

      await client.query(
        `INSERT INTO asset_variants(category_id, label, item_code, total_quantity, available_quantity)
         VALUES
           ($1, '170/88', NULL, 18, 15),
           ($1, '175/92', NULL, 20, 18),
           ($2, '175/92', NULL, 15, 12),
           ($3, '175/78', NULL, 18, 16),
           ($4, '均码', NULL, 45, 41),
           ($5, '58cm', NULL, 24, 22),
           ($6, '42码', NULL, 12, 9),
           ($7, '42码', NULL, 16, 14),
           ($8, '指挥刀01', 'SABER-001', 1, 1),
           ($8, '指挥刀02', 'SABER-002', 1, 1)`,
        [
          categoryIds['礼服衬衫'],
          categoryIds['礼服外套'],
          categoryIds['礼服长裤'],
          categoryIds['腰带'],
          categoryIds['帽子'],
          categoryIds['马靴'],
          categoryIds['作战靴'],
          categoryIds['指挥刀'],
        ],
      );

      const approvedLeave = await client.query<{ id: string }>(
        `INSERT INTO leave_requests(
           user_id, semester_id, approver_id, leave_type, training_date,
           training_period, reason, status, review_note, reviewed_at
         ) VALUES ($1, $2, $3, 'PRIVATE', '2026-09-09', 'WEEKDAY', '课程实验冲突（测试数据）', 'APPROVED', '情况属实', NOW())
         RETURNING id`,
        [users.captain001, semesterId, users.saber001],
      );

      await client.query(
        `INSERT INTO score_events(
           user_id, semester_id, source_type, source_id, event_type, points,
           description, policy_version, occurred_on, created_by
         ) VALUES ($1, $2, 'leave_request', $3, 'TRAINING_LEAVE', -3,
           '周中训练请假', '2025-10-30', '2026-09-09', $4)`,
        [users.captain001, semesterId, approvedLeave.rows[0].id, users.saber001],
      );

      const pendingLeave = await client.query<{ id: string }>(
        `INSERT INTO leave_requests(
           user_id, semester_id, approver_id, leave_type, training_date,
           training_period, reason, status, routing_type
         ) VALUES ($1, $2, $3, 'PUBLIC', '2026-09-13', 'WEEKEND',
                   '参加学院统一活动（测试数据）', 'PENDING', 'SQUAD_CAPTAINS')
         RETURNING id`,
        [users.reserve001, semesterId, users.captain001],
      );
      await client.query(
        `INSERT INTO leave_request_approvers(leave_request_id, approver_id, approver_type)
         VALUES ($1, $2, 'SQUAD_CAPTAIN'), ($1, $3, 'SQUAD_CAPTAIN')`,
        [pendingLeave.rows[0].id, users.captain001, users.saber001],
      );
    });
    this.logger.log('Inserted virtual development data');
  }

  private async reconcileDerivedData() {
    await this.transaction(async (client) => {
      const createdMemberships = await client.query<{ semester_id: string; user_id: string; duty_group: string | null; member_type: string }>(
        `INSERT INTO semester_memberships(
           semester_id, user_id, member_type, grade_label, org_unit, is_active, duty_group, account_role
         )
         SELECT s.id, u.id, u.member_type, u.grade_label, u.org_unit, u.is_active,
                CASE
                  WHEN u.org_unit = '训练组' THEN 'TRAINING'
                  WHEN u.org_unit = '后勤组' THEN 'LOGISTICS'
                  WHEN u.org_unit = '主席团' THEN 'PRESIDIUM'
                  WHEN u.org_unit IN ('活动宣教组', '活动组', '宣教组') THEN 'PUBLICITY'
                  ELSE NULL
                END,
                u.role
         FROM semesters s CROSS JOIN users u
         WHERE s.is_active = TRUE AND s.status IN ('ACTIVE','REVIEW') AND ${eligibleAccountSql}
         ON CONFLICT (semester_id, user_id) DO NOTHING
         RETURNING semester_id,user_id,duty_group,member_type`,
      );
      for (const membership of createdMemberships.rows) {
        const code = membership.duty_group ?? 'TEAM';
        await client.query(`INSERT INTO member_department_memberships(semester_id,user_id,department_id,is_primary)
          SELECT $1,$2,id,TRUE FROM organization_departments WHERE code=$3 AND is_active
          ON CONFLICT DO NOTHING`, [membership.semester_id,membership.user_id,code]);
        if (code==='TEAM' && membership.member_type.startsWith('reserve_')) {
          await client.query(`INSERT INTO member_department_memberships(semester_id,user_id,department_id,is_primary)
            SELECT $1,$2,id,FALSE FROM organization_departments WHERE code='TRAINING' AND is_active
            ON CONFLICT DO NOTHING`, [membership.semester_id,membership.user_id]);
        }
      }
      const reserves = await client.query<{user_id:string;semester_id:string;member_type:'reserve_first'|'reserve_second';joined_on:string|null;starts_on:string}>(
        `SELECT sm.user_id,sm.semester_id,sm.member_type,TO_CHAR(u.joined_on,'YYYY-MM-DD') AS joined_on,TO_CHAR(s.starts_on,'YYYY-MM-DD') AS starts_on
         FROM semester_memberships sm JOIN semesters s ON s.id=sm.semester_id AND s.is_active=TRUE AND s.status IN ('ACTIVE','REVIEW')
         JOIN users u ON u.id=sm.user_id WHERE sm.is_active AND sm.member_type IN ('reserve_first','reserve_second')
           AND ${eligibleAccountSql}`);
      for (const row of reserves.rows) {
        const type=reserveTypeForSemester(row.member_type,row.joined_on,row.starts_on);
        if (type!==row.member_type) {
          await client.query('UPDATE semester_memberships SET member_type=$3 WHERE semester_id=$1 AND user_id=$2',[row.semester_id,row.user_id,type]);
          await client.query('UPDATE users SET member_type=$2 WHERE id=$1',[row.user_id,type]);
        }
      }
      await client.query(
        `INSERT INTO asset_stock_movements(
           variant_id, movement_type, total_delta, available_delta, reason, source_type, semester_id
         )
         SELECT v.id, 'INITIAL', v.total_quantity, v.available_quantity,
                '系统初始化库存基线', 'system_reconcile',
                (SELECT id FROM semesters WHERE is_active = TRUE LIMIT 1)
         FROM asset_variants v
         WHERE NOT EXISTS (
           SELECT 1 FROM asset_stock_movements m WHERE m.variant_id = v.id
         )`,
      );
      if (databaseInitMode() === 'demo') await client.query(
        `UPDATE users SET must_change_password = FALSE
         WHERE username IN (
           'reserve001', 'captain001', 'saber001', 'logistics001',
           'logisticslead001', 'publicity001', 'command001'
         )
           AND student_no = username`,
      );
    });
  }
}
