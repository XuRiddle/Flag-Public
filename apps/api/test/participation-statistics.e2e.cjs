// Uses an isolated PostgreSQL database and an API bound only to loopback.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { randomBytes, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { readFileSync } = require('node:fs');
const { createServer } = require('node:net');
const path = require('node:path');
const { before, after, test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { Pool } = require('pg');
const ExcelJS = require('exceljs');

const apiDirectory = path.resolve(__dirname, '..');
const settings = {};
try {
  for (const line of readFileSync(path.resolve(apiDirectory, '../../.env'), 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (match) settings[match[1]] = match[2].replace(/^(["'])(.*)\1$/, '$2');
  }
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

const databaseName = `flag_participation_test_${Date.now()}_${randomBytes(3).toString('hex')}`;
const connection = {
  host: '127.0.0.1',
  port: 5432,
  user: process.env.POSTGRES_USER ?? settings.POSTGRES_USER ?? 'flag_guard',
  password: process.env.POSTGRES_PASSWORD ?? settings.POSTGRES_PASSWORD ?? 'flag_guard_dev',
};
const owner = new Pool({ ...connection, database: 'postgres' });
const tokens = new Map();
const endpoint = '/participation-statistics';
const assignmentEndpoint = endpoint + '/task-assignment';
const day = (offset) => new Date(Date.now() + 8 * 3600000 + offset * 86400000).toISOString().slice(0, 10);
let db, server, base, activeId, historicalId, draftId, recordedId, zeroId, departedId, adminId;
let mixedSessionId, outsideSessionId;
let created = false;
let logs = '';

async function request(route, { actor, body, status = 200, method = body ? 'POST' : 'GET' } = {}) {
  const response = await fetch(base + route, {
    method,
    headers: {
      ...(actor && { Authorization: `Bearer ${tokens.get(actor)}` }),
      ...(body && { 'Content-Type': 'application/json' }),
    },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  assert.equal(response.status, status, route);
  return response.json();
}

async function addMember(username, name, active = true) {
  const { rows: [{ id }] } = await db.query(
    `INSERT INTO users (username, display_name, password_hash, role, member_type, org_unit, phone, email, is_active, left_on)
     VALUES ($1, $2, 'unused-fixture-hash', 'member', 'formal', '训练组', '01000000000', $3, $4,
       CASE WHEN $4::boolean THEN NULL ELSE $5::date END)
     RETURNING id`,
    [username, name, `${username}@example.test`, active, day(-2)],
  );
  return id;
}

async function addSession({
  name, semesterId = activeId, date = day(-5), kind = 'TRAINING', status = 'CLOSED',
  attendance, userId = recordedId, frozen = false, taskSize = null, withoutTime = false,
  trainingPeriod = 'SPECIAL', targetGroupName = null,
}) {
  const { rows: [{ id }] } = await db.query(
    `INSERT INTO training_sessions (semester_id, name, session_type, session_date, training_period, scheduled_at, status, roster_frozen, task_size, task_rule_snapshot, created_by, target_group_name)
     VALUES ($1, $2, $3::text, $4::date, CASE WHEN $3::text = 'TASK' THEN 'TASK' ELSE $10::text END,
       CASE WHEN $5::boolean THEN NULL ELSE ($4::date + TIME '10:00') AT TIME ZONE 'Asia/Shanghai' END,
       $6, $7, $8::text, CASE WHEN $8::text IS NULL THEN NULL ELSE '{"points":1,"version":"fixture"}'::jsonb END, $9, $11)
     RETURNING id`,
    [semesterId, name, kind, date, withoutTime, status, frozen, taskSize, adminId, trainingPeriod, targetGroupName],
  );
  if (frozen) await db.query('INSERT INTO training_session_participants (session_id, user_id) VALUES ($1, $2)', [id, userId]);
  if (attendance) {
    await db.query(
      "INSERT INTO attendance_records (session_id, user_id, status, notes, recorded_by) VALUES ($1, $2, $3, '隔离样例考勤备注', $4)",
      [id, userId, attendance, adminId],
    );
  }
  return id;
}

async function addLeaveRequest(sessionId, status) {
  await db.query(
    `INSERT INTO leave_requests (user_id, semester_id, training_session_id, leave_type, training_date, training_period, reason, status, approver_id)
     SELECT $1, semester_id, id, 'SICK', session_date, 'SPECIAL', '隔离样例请假原因', $2, $3
     FROM training_sessions WHERE id = $4`,
    [recordedId, status, adminId, sessionId],
  );
}

before(async () => {
  await owner.query(`CREATE DATABASE "${databaseName}"`);
  created = true;
  db = new Pool({ ...connection, database: databaseName });

  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  base = `http://127.0.0.1:${port}/api`;
  server = spawn(process.execPath, ['dist/main.js'], {
    cwd: apiDirectory,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      NODE_ENV: 'test',
      DATABASE_INIT_MODE: 'demo',
      DATABASE_URL: `postgresql://${encodeURIComponent(connection.user)}:${encodeURIComponent(connection.password)}@127.0.0.1:5432/${databaseName}`,
      JWT_SECRET: randomBytes(32).toString('hex'),
      API_HOST: '127.0.0.1',
      API_PORT: String(port),
      MAIL_ENABLED: 'false',
    },
  });
  for (const stream of [server.stdout, server.stderr]) {
    stream.on('data', (chunk) => { logs = (logs + chunk).slice(-12000); });
  }
  let ready = false;
  for (let attempt = 0; attempt < 150 && server.exitCode === null; attempt++) {
    try {
      ready = (await request('/health')).status === 'ok';
    } catch {
      ready = false;
    }
    if (ready) break;
    await delay(200);
  }
  assert.ok(ready, logs);

  const actors = ['command001', 'developer001', 'reserve001', 'captain001', 'saber001', 'logistics001', 'publicity001', 'visitor001'];
  for (const username of actors) {
    const login = await request('/auth/login', { status: 201, body: { username, password: 'DemoOnly-1234' } });
    tokens.set(username, login.accessToken);
    if (username === 'command001') adminId = login.user.id;
  }
  ({ rows: [{ id: activeId }] } = await db.query('SELECT id FROM semesters WHERE is_active = TRUE'));
  await db.query('UPDATE semesters SET starts_on = $1, ends_on = $2 WHERE id = $3', [day(-60), day(60), activeId]);
  ({ rows: [{ id: historicalId }] } = await db.query(
    "INSERT INTO semesters (name, starts_on, ends_on, status) VALUES ('统计历史学期', $1, $2, 'CLOSED') RETURNING id",
    [day(-160), day(-61)],
  ));
  ({ rows: [{ id: draftId }] } = await db.query(
    "INSERT INTO semesters (name, starts_on, ends_on, status) VALUES ('统计待启用学期', $1, $2, 'DRAFT') RETURNING id",
    [day(61), day(160)],
  ));

  recordedId = await addMember('stats_recorded', '统计测试成员');
  zeroId = await addMember('stats_zero', '统计零记录成员');
  departedId = await addMember('stats_departed', '统计离队历史成员', false);
  await db.query(
    `INSERT INTO semester_memberships (semester_id, user_id, member_type, account_role, org_unit, duty_group)
     SELECT $1, id, member_type, role, org_unit, 'TRAINING' FROM users WHERE id = ANY($2::uuid[])`,
    [activeId, [recordedId, zeroId]],
  );
  // These fixtures are created after the department backfill. A display label
  // alone does not place a member in the saber bearer's department scope.
  const memberships = await db.query(
    `INSERT INTO member_department_memberships (semester_id, user_id, department_id, is_primary)
     SELECT m.semester_id, m.user_id, d.id, TRUE
     FROM semester_memberships m JOIN organization_departments d ON d.code=m.duty_group AND d.is_active
     WHERE m.semester_id=$1 AND m.user_id=ANY($2::uuid[])`,
    [activeId, [recordedId, zeroId]],
  );
  assert.equal(memberships.rowCount, 2);

  for (const status of ['PRESENT', 'EXPLAINED_LATE', 'UNEXCUSED_LATE', 'EARLY_LEAVE', 'ABSENT', 'LEAVE_PERSONAL', 'LEAVE_SICK']) {
    const id = await addSession({ name: `训练 ${status}`, attendance: status, withoutTime: status === 'PRESENT' });
    if (status === 'PRESENT') mixedSessionId = id;
    if (status === 'ABSENT') outsideSessionId = id;
  }
  await db.query(
    "INSERT INTO attendance_records (session_id, user_id, status, recorded_by) SELECT $1, id, 'PRESENT', $2 FROM users WHERE username = 'reserve001'",
    [mixedSessionId, adminId],
  );
  const approved = await addSession({ name: '已批准且有考勤', attendance: 'LEAVE_APPROVED' });
  await addLeaveRequest(approved, 'APPROVED');
  const unrecorded = await addSession({ name: '只有待审批和冻结名单', frozen: true });
  await addLeaveRequest(unrecorded, 'PENDING');
  await addSession({ name: '冻结名单中零记录成员', userId: zeroId, frozen: true });
  await addSession({ name: '取消训练', attendance: 'PRESENT', status: 'CANCELLED' });
  await addSession({ name: '未来训练', attendance: 'LEAVE_APPROVED', date: day(5), status: 'PLANNED' });
  await addSession({ name: '今天无集合时间的旧训练', attendance: 'PRESENT', date: day(0), withoutTime: true });
  await addSession({ name: '已离队成员的保存考勤', attendance: 'PRESENT', userId: departedId, frozen: true });
  await db.query("UPDATE users SET role = 'observer' WHERE id = $1", [departedId]);
  await addSession({ name: '旧任务', kind: 'TASK', attendance: 'PRESENT', withoutTime: true });
  for (const status of ['TASK_LATE', 'EARLY_LEAVE', 'TASK_MISSED_DUE_TO_LATE', 'LEAVE_APPROVED']) {
    await addSession({ name: `小任务 ${status}`, kind: 'TASK', attendance: status, frozen: true, taskSize: 'SMALL' });
  }
  await addSession({ name: '过去学期的任务', semesterId: historicalId, date: day(-80), kind: 'TASK', attendance: 'PRESENT' });
});

after(async () => {
  try {
    if (server && server.exitCode === null && !server.signalCode) {
      const stopped = once(server, 'exit');
      server.kill();
      await stopped;
    }
    if (db) await db.end();
    if (created) {
      assert.match(databaseName, /^flag_participation_test_\d+_[a-f0-9]{6}$/);
      await owner.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
    }
  } finally {
    await owner.end();
  }
});

test('主席团、当前有效刀手及独立开发者可查看全队统计', async () => {
  for (const route of [endpoint, assignmentEndpoint]) {
    await request(route, { status: 401 });
    for (const actor of ['reserve001', 'logistics001', 'publicity001', 'visitor001']) {
      await request(route, { actor, status: 403 });
    }
    const admin = await request(route, { actor: 'command001' });
    assert.equal(admin.semesterId, activeId);
    assert.deepEqual(await request(route, { actor: 'developer001' }), admin);
    assert.deepEqual(await request(route, { actor: 'saber001' }), admin);
  }

  const { user } = await request('/auth/me', { actor: 'developer001' });
  assert.equal(user.role, 'member');
  await db.query("UPDATE users SET system_access_level = 'TEAM' WHERE id = $1", [user.id]);
  try {
    await request(endpoint, { actor: 'developer001', status: 403 });
    await request(assignmentEndpoint, { actor: 'developer001', status: 403 });
  } finally {
    await db.query("UPDATE users SET system_access_level = 'DEVELOPER' WHERE id = $1", [user.id]);
  }
});

test('开发者身份可访问开发者中心和操作日志，旧 audit.read 不能替代职务授权 audit.logs.read', async () => {
  const audit = '/admin/audit-logs';
  const overview = '/developer/overview';
  const { user: admin } = await request('/auth/me', { actor: 'command001' });
  assert.equal(admin.role, 'admin');
  assert.equal(admin.systemAccessLevel, 'TEAM');
  // Legacy role mappings remain on disk, but cannot confer either developer page.
  const legacy = await db.query("SELECT 1 FROM role_capabilities WHERE role='admin' AND capability_code='audit.read'");
  assert.equal(legacy.rowCount, 1);
  for (const capability of ['audit.read', 'audit.logs.read', 'developer.settings.manage']) {
    assert.ok(!admin.capabilities.includes(capability));
    assert.ok(!admin.globalCapabilities.includes(capability));
  }
  for (const route of [audit, overview]) {
    await request(route, { status: 401 });
    for (const actor of ['command001', 'reserve001', 'visitor001']) {
      await request(route, { actor, status: 403 });
    }
  }
  const { rows: [entry] } = await db.query(
    "INSERT INTO audit_logs(actor_id, action, entity_type) VALUES ($1, 'test.audit_scope', 'semester') RETURNING id",
    [adminId],
  );
  await db.query(`INSERT INTO organization_position_grants(position_code, capability_code, scope_type)
    VALUES ('TEAM_ADMIN', 'audit.logs.read', 'GLOBAL')`);
  try {
    const { user: delegated } = await request('/auth/me', { actor: 'command001' });
    assert.equal(delegated.systemAccessLevel, 'TEAM');
    assert.ok(delegated.globalCapabilities.includes('audit.logs.read'));
    assert.ok(!delegated.capabilities.includes('audit.read'));
    const logs = await request(audit + '?action=test.audit_scope', { actor: 'command001' });
    assert.deepEqual(logs.items.map(({ id }) => id), [entry.id]);
    await request(overview, { actor: 'command001', status: 403 });
  } finally {
    await db.query("DELETE FROM organization_position_grants WHERE position_code='TEAM_ADMIN' AND capability_code='audit.logs.read'");
  }
  await request(audit, { actor: 'command001', status: 403 });
  const actor = 'developer001';
  const { user } = await request('/auth/me', { actor });
  assert.equal(user.role, 'member');
  assert.equal((await request(overview, { actor })).systemAccessLevel, 'DEVELOPER');
  assert.deepEqual((await request(audit + '?action=test.audit_scope', { actor })).items.map(({ id }) => id), [entry.id]);
  await request('/reports/backup.json', { actor, status: 403 });
  await request('/reports/semester.xlsx', { actor, status: 403 });

  await db.query("UPDATE users SET system_access_level='TEAM' WHERE id=$1", [user.id]);
  try {
    await request(audit, { actor, status: 403 });
    await request(overview, { actor, status: 403 });
  } finally {
    await db.query("UPDATE users SET system_access_level='DEVELOPER' WHERE id=$1", [user.id]);
  }
});

test('综合 Excel 和业务快照只向兼具管理员和开发者身份的账号包含操作日志', async () => {
  const actor = 'command001';
  async function excel() {
    const response = await fetch(base + '/reports/semester.xlsx?semesterId=' + activeId, {
      headers: { Authorization: 'Bearer ' + tokens.get(actor) },
      signal: AbortSignal.timeout(15000),
    });
    assert.equal(response.status, 200);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.from(await response.arrayBuffer()));
    return workbook;
  }
  const usualSnapshot = await request('/reports/backup.json', { actor });
  assert.ok(usualSnapshot.excludes.includes('audit_logs'));
  assert.ok(!Object.hasOwn(usualSnapshot.data, 'audit_logs'));
  assert.ok(usualSnapshot.data.users.length > 0);
  assert.ok(!Object.hasOwn(usualSnapshot.data, 'developer_monitor_settings'));
  assert.ok(!JSON.stringify(usualSnapshot.data).includes('"password_hash"'));
  for (const name of ['member_department_memberships','member_departures','organization_position_grants',
    'training_session_participants','competition_group_members','leave_cancellation_requests','semester_result_versions',
    'asset_loan_return_requests','asset_variant_reclassifications']) {
    assert.ok(Array.isArray(usualSnapshot.data[name]), name);
  }
  assert.deepEqual(usualSnapshot.data.attendance_automation_rules.map(r=>r.session_type).sort(), ['TASK','TRAINING']);
  const usualExcel = await excel();
  assert.equal(usualExcel.getWorksheet('操作日志'), undefined);
  assert.ok(usualExcel.worksheets.length > 0);
  await db.query("UPDATE users SET system_access_level='DEVELOPER' WHERE id=$1", [adminId]);
  try {
    await request('/admin/audit-logs', { actor });
    const privilegedSnapshot = await request('/reports/backup.json', { actor });
    const tables = (await db.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")).rows;
    // Every new table must be consciously included, projected, or excluded.
    assert.deepEqual([...Object.keys(privilegedSnapshot.data),
      ...privilegedSnapshot.excludes.filter(key => key !== 'password_hash')].sort(), tables.map(row=>row.tablename).sort());
    for (const name of ['registration_rate_limits','notification_templates','asset_display_preferences','notification_reads']) {
      assert.ok(!Object.hasOwn(privilegedSnapshot.data, name));
    }
    assert.ok(privilegedSnapshot.data.audit_logs.length > 0);
    assert.ok(!privilegedSnapshot.excludes.includes('audit_logs'));
    const privilegedExcel = await excel();
    assert.equal(privilegedExcel.worksheets.length, usualExcel.worksheets.length + 1);
    assert.ok(privilegedExcel.getWorksheet('操作日志').rowCount > 1);
  } finally {
    await db.query("UPDATE users SET system_access_level='TEAM' WHERE id=$1", [adminId]);
  }
  await request('/admin/audit-logs', { actor, status: 403 });
});

test('分队长只读有效分队的当前名单，转队、兼带分队和撤任对旧会话立即生效', async () => {
  const actor = 'captain001';
  const { user: captain } = await request('/auth/me', { actor });
  const { user: reserve } = await request('/auth/me', { actor: 'reserve001' });
  assert.ok(captain.capabilities.includes('score.workspace.read.squad'));
  const context = await request('/squad-insights/context', { actor });
  const squads = context.squads.filter((squad) => squad.status === 'ACTIVE');
  const expectedIds = [...new Set(squads.flatMap((squad) => squad.members.map((member) => member.userId)))].sort();
  assert.ok(expectedIds.includes(reserve.id));
  assert.ok(!expectedIds.includes(recordedId));
  const scoreEndpoint = '/scoring/summary';
  const reports = [scoreEndpoint, endpoint, assignmentEndpoint];
  async function assertScope(expected) {
    for (const route of reports) {
      const result = await request(route, { actor });
      assert.deepEqual(result.members.map((member) => member.id).sort(), expected, route);
      if (route !== scoreEndpoint) {
        assert.equal(result.semesterId, activeId);
        assert.deepEqual(result.semesters.map((semester) => semester.id), [activeId]);
      }
      if (route === assignmentEndpoint) {
        assert.equal(result.sessions.some(session => session.id === outsideSessionId), false);
        for (const session of result.sessions) {
          assert.ok(Object.keys(session.attendance).every(id => expected.includes(id)));
        }
        const mixed = result.sessions.find(session => session.id === mixedSessionId);
        assert.deepEqual(mixed?.attendance, expected.includes(reserve.id) ? { [reserve.id]: 'PRESENT' } : undefined);
      }
    }
  }
  const ledger = (id) => '/scoring/members/' + id + '/events';
  await assertScope(expectedIds);
  await request(ledger(reserve.id), { actor });
  await request(ledger(recordedId), { actor, status: 403 });
  await request(ledger(captain.id), { actor, status: 403 });
  await request('/scoring/events', { actor, body: {}, status: 403 });
  for (const route of [endpoint, assignmentEndpoint]) {
    await request(route + '?semesterId=' + historicalId, { actor, status: 404 });
  }

  const origin = squads.find((squad) => squad.members.some((member) => member.userId === reserve.id));
  const originalMembership = origin.members.find((member) => member.userId === reserve.id);
  const { rows: [other] } = await db.query(
    `INSERT INTO training_squads(semester_id, trainee_squadron_id, name, status, created_by)
     SELECT semester_id, trainee_squadron_id, '隔离样例其他分队', 'ACTIVE', $2
       FROM training_squads WHERE id = $1 RETURNING id`, [origin.id, adminId],
  );
  const originalSquadIds = squads.map(({ id }) => id);
  try {
    await db.query('UPDATE training_squad_memberships SET ended_at = NOW() WHERE id = $1', [originalMembership.membershipId]);
    await db.query(
      "INSERT INTO training_squad_memberships (semester_id, squad_id, user_id, source) VALUES ($1,$2,$3,'ADMIN')",
      [activeId, other.id, reserve.id],
    );
    await assertScope(expectedIds.filter((id) => id !== reserve.id));
    await request(ledger(reserve.id), { actor, status: 403 });
    await db.query(
      'INSERT INTO training_squad_captains (squad_id, user_id, assigned_by) VALUES ($1,$2,$3)',
      [other.id, captain.id, adminId],
    );
    await assertScope(expectedIds);
    await request(ledger(reserve.id), { actor });
    await db.query('UPDATE training_squad_captains SET ended_at = NOW() WHERE user_id = $1 AND squad_id = ANY($2::uuid[]) AND ended_at IS NULL',
      [captain.id, [...originalSquadIds, other.id]]);
    for (const route of [...reports, ledger(reserve.id)]) await request(route, { actor, status: 403 });
  } finally {
    await db.query('DELETE FROM training_squad_captains WHERE squad_id = $1', [other.id]);
    await db.query('DELETE FROM training_squad_memberships WHERE squad_id = $1', [other.id]);
    await db.query('DELETE FROM training_squads WHERE id = $1', [other.id]);
    await db.query('UPDATE training_squad_memberships SET ended_at = NULL WHERE id = $1', [originalMembership.membershipId]);
    await db.query('UPDATE training_squad_captains SET ended_at = NULL WHERE user_id = $1 AND squad_id = ANY($2::uuid[])',
      [captain.id, originalSquadIds]);
  }
});

test('刀手读取本人及职责范围内的计分，其职务结束后用旧会话也无法继续查看', async () => {
  const actor = 'saber001';
  const { user } = await request('/auth/me', { actor });
  assert.ok(user.capabilities.includes('score.workspace.read'));
  const summary = await request('/scoring/summary', { actor });
  assert.ok(summary.members.some((member) => member.id === user.id));
  assert.ok(summary.members.some((member) => member.id === recordedId));
  assert.ok(!summary.members.some((member) => member.id === adminId));
  await request('/scoring/members/' + user.id + '/events', { actor });
  await request('/scoring/members/' + recordedId + '/events', { actor });
  await request('/scoring/members/' + adminId + '/events', { actor, status: 403 });
  await request('/scoring/summary', { actor: 'developer001', status: 403 });
  await request('/scoring/options', { actor, status: 403 });
  await request('/scoring/events', { actor, body: {}, status: 403 });
  await request('/scoring/events/' + randomUUID() + '/reverse', { actor, method: 'POST', status: 403 });

  await db.query("UPDATE member_position_assignments SET ended_at = NOW() WHERE user_id = $1 AND semester_id = $2 AND position_code = 'SABER_BEARER'", [user.id, activeId]);
  try {
    await request('/scoring/summary', { actor, status: 403 });
    await request(endpoint, { actor, status: 403 });
    await request(assignmentEndpoint, { actor, status: 403 });
  } finally {
    await db.query("UPDATE member_position_assignments SET ended_at = NULL WHERE user_id = $1 AND semester_id = $2 AND position_code = 'SABER_BEARER'", [user.id, activeId]);
  }
});

test('只汇总已开始的有效考勤，保留离队及零记录队员，任务计入旧场次', async () => {
  const result = await request(endpoint, { actor: 'command001' });
  assert.deepEqual(Object.keys(result).sort(), ['members', 'semesterId', 'semesters']);
  const row = result.members.find((item) => item.id === recordedId);
  assert.deepEqual(row, {
    id: recordedId, username: 'stats_recorded', displayName: '统计测试成员', orgUnit: '训练组', memberType: 'formal',
    trainingRecorded: 8, trainingAttended: 4, trainingAbsent: 1, leaveCount: 4, taskRecorded: 5, taskAttended: 3,
  });
  assert.deepEqual(result.members.find((item) => item.id === zeroId), {
    id: zeroId, username: 'stats_zero', displayName: '统计零记录成员', orgUnit: '训练组', memberType: 'formal',
    trainingRecorded: 0, trainingAttended: 0, trainingAbsent: 0, leaveCount: 0, taskRecorded: 0, taskAttended: 0,
  });
  assert.equal(result.members.find((item) => item.id === departedId)?.trainingAttended, 1);
  assert.equal(result.members.some((item) => item.username === 'visitor001'), false);
  const output = JSON.stringify(result);
  for (const sensitive of ['01000000000', '@example.test', '隔离样例考勤备注', '隔离样例请假原因', 'unused-fixture-hash']) {
    assert.equal(output.includes(sensitive), false);
  }
});

test('可明确选择历史学期，并拒绝草稿、无效和不存在的学期', async () => {
  const actor = 'command001';
  const result = await request(`${endpoint}?semesterId=${historicalId}`, { actor });
  assert.equal(result.semesterId, historicalId);
  assert.ok(result.semesters.some((item) => item.id === historicalId && item.isActive === false));
  assert.ok(result.semesters.some((item) => item.id === activeId && item.isActive === true));
  assert.equal(result.semesters.some((item) => item.id === draftId), false);
  assert.deepEqual(result.members.find((item) => item.id === recordedId), {
    id: recordedId, username: 'stats_recorded', displayName: '统计测试成员', orgUnit: '训练组', memberType: 'formal',
    trainingRecorded: 0, trainingAttended: 0, trainingAbsent: 0, leaveCount: 0, taskRecorded: 1, taskAttended: 1,
  });
  await request(`${endpoint}?semesterId=${draftId}`, { actor, status: 404 });
  await request(`${endpoint}?semesterId=${randomUUID()}`, { actor, status: 404 });
  await request(`${endpoint}?semesterId=not-a-uuid`, { actor, status: 400 });
});

test('任务参考按训练及任务类别区分实际、历史安排、待出和无名单的旧任务', async () => {
  const actor = 'command001';
  await addSession({ name: '分类小训练', trainingPeriod: 'WEEKDAY', attendance: 'PRESENT' });
  await addSession({ name: '分类大训练', trainingPeriod: 'WEEKEND', attendance: 'ABSENT' });
  await addSession({ name: '分类备赛训练', targetGroupName: '样例备赛小组', frozen: true, attendance: 'PRESENT' });
  await addSession({ name: '已安排且未开始的大任务', kind: 'TASK', taskSize: 'LARGE', frozen: true, date: day(3), status: 'PLANNED', attendance: 'PRESENT' });
  await addSession({ name: '仍开放的未来大任务', kind: 'TASK', taskSize: 'LARGE', frozen: true, date: day(4), status: 'OPEN' });
  await addSession({ name: '已取消的大任务', kind: 'TASK', taskSize: 'LARGE', frozen: true, date: day(5), status: 'CANCELLED' });
  await addSession({ name: '已关闭的未来大任务', kind: 'TASK', taskSize: 'LARGE', frozen: true, date: day(6), status: 'CLOSED' });
  await addSession({ name: '已开始但尚未登记的小任务', kind: 'TASK', taskSize: 'SMALL', frozen: true });

  const result = await request(assignmentEndpoint, { actor });
  const row = result.members.find((member) => member.id === recordedId);
  assert.equal(row.taskCandidate, true);
  assert.deepEqual(row.training, {
    WEEKDAY: { recorded: 1, attended: 1, leave: 0, absent: 0 },
    WEEKEND: { recorded: 1, attended: 0, leave: 0, absent: 1 },
    SPECIAL: { recorded: 8, attended: 4, leave: 3, absent: 1 },
    COMPETITION: { recorded: 1, attended: 1, leave: 0, absent: 0 },
  });
  assert.deepEqual(row.task, {
    SMALL: { assigned: 5, pending: 0, recorded: 4, attended: 2, lastAssignedOn: day(-5) },
    LARGE: { assigned: 3, pending: 2, recorded: 0, attended: 0, lastAssignedOn: null },
    UNSIZED: { assigned: 0, pending: 0, recorded: 1, attended: 1, lastAssignedOn: null },
  });
  const zero = result.members.find((member) => member.id === zeroId);
  assert.equal(zero.taskCandidate, true);
  assert.deepEqual(zero.task, {});
  assert.equal(result.members.find((member) => member.id === departedId)?.taskCandidate, false);
  assert.equal(result.members.some((member) => member.username === 'visitor001'), false);
  assert.deepEqual(Object.keys(row).sort(), ['displayName', 'id', 'memberType', 'orgUnit', 'task', 'taskCandidate', 'training', 'username']);

  const sessions = new Map(result.sessions.map(session => [session.name, session]));
  assert.deepEqual(result.sessions.map(session => session.date), result.sessions.map(session => session.date).sort().reverse());
  const expectCell = (name, kind, category, state, pending = false) => {
    const session = sessions.get(name);
    assert.ok(session, name);
    assert.equal(session.kind, kind, name);
    assert.equal(session.category, category, name);
    assert.equal(session.pending, pending, name);
    assert.equal(session.attendance[recordedId], state, name);
    assert.equal(Object.hasOwn(session.attendance, zeroId), false, name);
  };
  expectCell('分类小训练', 'TRAINING', 'WEEKDAY', 'PRESENT');
  expectCell('分类大训练', 'TRAINING', 'WEEKEND', 'ABSENT');
  expectCell('分类备赛训练', 'TRAINING', 'COMPETITION', 'PRESENT');
  expectCell('已批准且有考勤', 'TRAINING', 'SPECIAL', 'LEAVE_APPROVED');
  expectCell('小任务 TASK_LATE', 'TASK', 'SMALL', 'TASK_LATE');
  expectCell('小任务 TASK_MISSED_DUE_TO_LATE', 'TASK', 'SMALL', 'TASK_MISSED_DUE_TO_LATE');
  expectCell('已开始但尚未登记的小任务', 'TASK', 'SMALL', 'ASSIGNED');
  expectCell('旧任务', 'TASK', 'UNSIZED', 'PRESENT');
  expectCell('已安排且未开始的大任务', 'TASK', 'LARGE', 'PENDING', true);
  expectCell('仍开放的未来大任务', 'TASK', 'LARGE', 'PENDING', true);
  expectCell('已关闭的未来大任务', 'TASK', 'LARGE', 'ASSIGNED');
  assert.equal(sessions.get('分类小训练').time, '10:00');
  assert.equal(sessions.get('旧任务').time, null);
  for (const name of ['取消训练', '已取消的大任务', '未来训练', '只有待审批和冻结名单', '今天无集合时间的旧训练']) {
    assert.equal(sessions.has(name), false, name);
  }
  assert.doesNotMatch(JSON.stringify(result.sessions), /隔离样例考勤备注|隔离样例请假原因/);

  const historical = await request(assignmentEndpoint + '?semesterId=' + historicalId, { actor });
  const past = historical.members.find((member) => member.id === recordedId);
  assert.deepEqual(past.task, { UNSIZED: { assigned: 0, pending: 0, recorded: 1, attended: 1, lastAssignedOn: null } });
  assert.deepEqual(past.training, {});
  assert.equal(past.taskCandidate, false);
  assert.equal(historical.sessions.length, 1);
  assert.deepEqual(historical.sessions[0].attendance, { [recordedId]: 'PRESENT' });
  await request(assignmentEndpoint + '?semesterId=' + draftId, { actor, status: 404 });
});

test('退队撤销未办请假、封存账号并暂停冻结名单，启用后保留已存历史及离队时段', async () => {
  const actor = 'command001';
  const me = (await request('/auth/me', { actor: 'reserve001' })).user;
  const profile = (await request('/organization', { actor })).members.find(member => member.id === me.id);
  const department = `/members/${me.id}/depart`;
  const body = { confirmation: '确认离队', semesterId: activeId, expectedUpdatedAt: profile.updatedAt };
  await request(department, { actor: 'saber001', body, status: 403 });
  await request(department, { actor, body: { ...body, confirmation: '确认离队 ' }, status: 400 });
  await request(department, { actor, body: { ...body, expectedUpdatedAt: '2025-01-01T00:00:00Z' }, status: 409 });
  const past = await addSession({ name: '退队前已登记录', userId: me.id, date: day(-4), frozen: true, attendance: 'PRESENT' });
  await db.query('UPDATE training_sessions SET finalized_at=NOW() WHERE id=$1', [past]);
  const gap = await addSession({ name: '离队期间任务', userId: me.id, date: day(8), frozen: true, kind: 'TASK', taskSize: 'LARGE', status: 'OPEN' });
  const future = await addSession({ name: '启用后的任务', userId: me.id, date: day(9), frozen: true, kind: 'TASK', taskSize: 'SMALL', status: 'OPEN' });
  const leaveSession = await addSession({ name: '退队前待审请假', date: day(10), userId: me.id, frozen: true, status: 'OPEN' });
  await db.query(`INSERT INTO leave_requests (user_id,semester_id,training_session_id,leave_type,training_date,training_period,reason,status,approver_id)
    SELECT $1,semester_id,id,'SICK',session_date,training_period,'隔离待处理请假','PENDING',$3 FROM training_sessions WHERE id=$2`, [me.id, leaveSession, adminId]);
  await request(department, { actor, body, status: 201 });
  await request('/auth/me', { actor: 'reserve001', status: 401 });
  const archived = (await request('/members', { actor })).find(member => member.id === me.id);
  assert.equal(archived.isActive, false);
  assert.ok(archived.departedAt && archived.departureId);
  assert.equal((await db.query('SELECT status FROM leave_requests WHERE user_id=$1 AND training_session_id=$2', [me.id, leaveSession])).rows[0].status, 'CANCELLED');
  await request(`/members/${me.id}`, { actor, method: 'PATCH', body: { isActive: true }, status: 409 });
  assert.equal((await request(`/attendance/sessions/${past}`, { actor })).members.some(member => member.id === me.id), true);
  assert.equal((await request(`/attendance/sessions/${future}`, { actor })).members.some(member => member.id === me.id), false);
  await request(`/attendance/sessions/${future}/records`, { actor, method: 'PUT', body: {
    records: [{ userId: me.id, status: 'PRESENT' }],
  }, status: 400 });
  const stored = await db.query('SELECT COUNT(*)::int AS count FROM training_session_participants WHERE session_id=$1 AND user_id=$2', [future, me.id]);
  assert.equal(stored.rows[0].count, 1, '退队暂停既有名单，但保留发布快照');
  await db.query("UPDATE training_sessions SET scheduled_at=clock_timestamp(), session_date=(NOW() AT TIME ZONE 'Asia/Shanghai')::date WHERE id=$1", [gap]);
  await request(`/members/${me.id}/reactivate`, { actor, body: { departureId: archived.departureId }, status: 201 });
  await request('/auth/me', { actor: 'reserve001', status: 401 });
  const login = await request('/auth/login', { status: 201, body: { username: 'reserve001', password: 'DemoOnly-1234' } });
  tokens.set('reserve001', login.accessToken);
  assert.equal((await request('/auth/me', { actor: 'reserve001' })).user.id, me.id);
  assert.equal((await request(`/attendance/sessions/${gap}`, { actor })).members.some(member => member.id === me.id), false);
  assert.equal((await request(`/attendance/sessions/${future}`, { actor })).members.some(member => member.id === me.id), true);
  assert.equal((await request(`/attendance/sessions/${past}`, { actor })).members.some(member => member.id === me.id), true);
});
