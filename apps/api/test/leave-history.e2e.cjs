// This suite owns a disposable database. It never deletes records from the local business database.
const assert = require('node:assert/strict');
const { test, before, after } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createServer } = require('node:net');
const { randomBytes, randomUUID } = require('node:crypto');
const { Pool } = require('pg');

const apiDirectory = path.resolve(__dirname, '..');
const env = {};
try {
  for (const line of readFileSync(path.resolve(apiDirectory, '../../.env'), 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (match) env[match[1]] = match[2].replace(/^(["'])(.*)\1$/, '$2');
  }
} catch (error) { if (error.code !== 'ENOENT') throw error; }
const databaseName = `flag_leave_history_test_${Date.now()}_${randomBytes(3).toString('hex')}`;
const connection = {
  host: '127.0.0.1', port: 5432,
  user: process.env.POSTGRES_USER ?? env.POSTGRES_USER ?? 'flag_guard',
  password: process.env.POSTGRES_PASSWORD ?? env.POSTGRES_PASSWORD ?? 'flag_guard_dev',
};
const owner = new Pool({ ...connection, database: 'postgres' });
const tokens = {};
let db, server, base, created = false, serverLogs = '';
let semesterA, semesterB, activeSemester, memberId, adminId, pendingLeave, pendingCancellationLeave;
let approvedLeave, rejectedLeave, cancelledLeave, completedCancellation, activeCount, archivedResults;

async function request(endpoint, username = 'command001', method = 'GET', body, expected = method === 'POST' ? 201 : 200) {
  const response = await fetch(`${base}${endpoint}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(tokens[username] ? { Authorization: `Bearer ${tokens[username]}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(15000),
  });
  if (response.status >= 500) throw new Error(`HTTP ${response.status} at ${endpoint}: ${serverLogs.slice(-3500)}`);
  const result = await response.json();
  assert.equal(response.status, expected, `${endpoint}: ${JSON.stringify(result)}`);
  return result;
}
const selected = () => ({ scope: 'selected', semesterId: semesterA });
const previewFor = (scope = selected()) => request(`/reports/leave-history/preview?${new URLSearchParams(scope)}`);
const exportFor = (preview, scope = selected()) => request('/reports/leave-history/export', 'command001', 'POST', { ...scope, revision: preview.revision });
const purgeBody = (backup, scope = selected()) => ({ ...scope, revision: backup.preview.revision, exportId: backup.exportId, backupSaved: true, confirmation: '删除已封账请假历史' });

async function createSemester(name, month) {
  return (await db.query(`INSERT INTO semesters(name,starts_on,ends_on,status,is_active,closed_at)
    VALUES($1,$2,$3,'CLOSED',FALSE,NOW()) RETURNING id`, [name, `2022-${month}-01`, `2022-${month}-28`])).rows[0].id;
}
async function createLeave(semester, date, status) {
  const id = (await db.query(`INSERT INTO leave_requests(user_id,semester_id,approver_id,leave_type,training_date,training_period,reason,status)
    VALUES($1,$2,$3,'PERSONAL',$4,'WEEKDAY','隔离数据库清理验收',$5) RETURNING id`, [memberId, semester, adminId, date, status])).rows[0].id;
  await db.query(`INSERT INTO leave_request_approvers(leave_request_id,approver_id,approver_type) VALUES($1,$2,'LEGACY_RELATION')`, [id, adminId]);
  return id;
}
async function preservedRows() {
  return Promise.all(['score_events', 'attendance_records', 'semester_final_results'].map(async (table) =>
    (await db.query(`SELECT to_jsonb(t) AS row FROM ${table} t ORDER BY id`)).rows));
}

before(async () => {
  await owner.query(`CREATE DATABASE "${databaseName}"`); created = true;
  db = new Pool({ ...connection, database: databaseName });
  const probe = createServer(); probe.listen(0, '127.0.0.1'); await once(probe, 'listening');
  const port = probe.address().port; await new Promise((resolve) => probe.close(resolve));
  base = `http://127.0.0.1:${port}/api`;
  server = spawn(process.execPath, ['dist/main.js'], {
    cwd: apiDirectory, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, NODE_ENV: 'test', DATABASE_INIT_MODE: 'demo',
      DATABASE_URL: `postgresql://${encodeURIComponent(connection.user)}:${encodeURIComponent(connection.password)}@127.0.0.1:5432/${databaseName}`,
      JWT_SECRET: randomBytes(32).toString('hex'), API_HOST: '127.0.0.1', API_PORT: String(port) },
  });
  for (const stream of [server.stdout, server.stderr]) stream.on('data', (chunk) => { serverLogs = (serverLogs + chunk.toString()).slice(-12000); });
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (server.exitCode !== null) throw new Error(`API exited: ${serverLogs}`);
    try { ready = (await request('/health')).status === 'ok'; } catch {}
    if (ready) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert.ok(ready, 'Isolated cleanup API failed to start');
  const archiveAdmin = (await db.query(`INSERT INTO users(username,display_name,password_hash,role,member_type,org_unit,must_change_password)
    SELECT 'archiveadmin','备份校验管理员',password_hash,'admin','retained','主席团',FALSE FROM users WHERE username='command001' RETURNING id`)).rows[0].id;
  // Exercise the backup ownership check with a second authorized administrator (migration 075).
  await db.query("INSERT INTO member_position_assignments(user_id,position_code) VALUES($1,'TEAM_ADMIN')", [archiveAdmin]);
  for (const username of ['command001', 'archiveadmin', 'saber001', 'reserve001', 'visitor001']) {
    tokens[username] = (await request('/auth/login', '', 'POST', { username, password: 'DemoOnly-1234' })).accessToken;
  }
  adminId = (await db.query("SELECT id FROM users WHERE username='command001'")).rows[0].id;
  memberId = (await db.query("SELECT id FROM users WHERE username='reserve001'")).rows[0].id;
  activeSemester = (await db.query('SELECT id FROM semesters WHERE is_active=TRUE')).rows[0].id;
  activeCount = (await db.query('SELECT count(*) AS count FROM leave_requests WHERE semester_id=$1', [activeSemester])).rows[0].count;
  semesterA = await createSemester('隔离清理学期甲', '01');
  semesterB = await createSemester('隔离清理学期乙', '02');
  approvedLeave = await createLeave(semesterA, '2022-01-05', 'APPROVED');
  rejectedLeave = await createLeave(semesterA, '2022-01-06', 'REJECTED');
  cancelledLeave = await createLeave(semesterA, '2022-01-07', 'CANCELLED');
  pendingLeave = await createLeave(semesterA, '2022-01-08', 'PENDING');
  pendingCancellationLeave = await createLeave(semesterA, '2022-01-09', 'APPROVED');
  await createLeave(semesterB, '2022-02-05', 'APPROVED');
  completedCancellation = (await db.query(`INSERT INTO leave_cancellation_requests(leave_request_id,requester_id,status)
    VALUES($1,$2,'APPROVED') RETURNING id`, [cancelledLeave, memberId])).rows[0].id;
  await db.query(`INSERT INTO leave_cancellation_request_approvers(cancellation_request_id,approver_id,approver_type)
    VALUES($1,$2,'LEGACY_RELATION')`, [completedCancellation, adminId]);
  await db.query(`INSERT INTO leave_cancellation_requests(leave_request_id,requester_id,status) VALUES($1,$2,'PENDING')`, [pendingCancellationLeave, memberId]);
  await db.query(`INSERT INTO notification_reads(user_id,item_key) VALUES($1,$2),($1,$3),($1,$4)`,
    [memberId, `leave:${approvedLeave}:APPROVED:1`, `leave-cancellation:${completedCancellation}:APPROVED:1`, `leave:${pendingLeave}:PENDING:1`]);
  const scoreId = (await db.query(`INSERT INTO score_events(user_id,semester_id,source_type,source_id,event_type,points,description,policy_version,occurred_on)
    VALUES($1,$2,'leave',$3,'LEAVE',-3,'请假扣分保留校验','test-v1','2022-01-05') RETURNING id`, [memberId, semesterA, approvedLeave])).rows[0].id;
  const sessionId = (await db.query(`INSERT INTO training_sessions(semester_id,name,session_type,session_date,training_period,status,created_by)
    VALUES($1,'历史考勤保留校验','TRAINING','2022-01-05','WEEKDAY','CLOSED',$2) RETURNING id`, [semesterA, adminId])).rows[0].id;
  await db.query(`INSERT INTO attendance_records(session_id,user_id,status,score_event_id,recorded_by)
    VALUES($1,$2,'LEAVE_APPROVED',$3,$4)`, [sessionId, memberId, scoreId, adminId]);
  await db.query(`INSERT INTO semester_final_results(semester_id,user_id,username,display_name,role,member_type,is_active,
    base_score,addition,deduction,final_score,coefficient,base_hours,volunteer_hours,policy_version)
    VALUES($1,$2,'reserve001','历史姓名快照','member','reserve_first',TRUE,100,0,-3,97,1,20,19.4,'test-v1')`, [semesterA, memberId]);
  archivedResults = await preservedRows();
});

after(async () => {
  if (server && server.exitCode === null && !server.signalCode) { const exited = once(server, 'exit'); server.kill(); await exited; }
  if (db) await db.end();
  if (created) {
    assert.match(databaseName, /^flag_leave_history_test_[0-9]+_[a-f0-9]{6}$/);
    await owner.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
  }
  await owner.end();
});

test('只允许管理员清理已封账学期，拒绝参观者、队员、刀手及非法范围', async () => {
  const endpoint = `/reports/leave-history/preview?scope=selected&semesterId=${semesterA}`;
  for (const role of ['reserve001', 'saber001', 'visitor001']) {
    await request(endpoint, role, 'GET', undefined, 403);
    await request('/reports/leave-history/export', role, 'POST', { ...selected(), revision: '0'.repeat(64) }, 403);
    await request('/reports/leave-history/purge', role, 'POST', {}, 403);
  }
  await request(`/reports/leave-history/preview?scope=selected&semesterId=${activeSemester}`, 'command001', 'GET', undefined, 400);
  await request('/reports/leave-history/preview?scope=selected', 'command001', 'GET', undefined, 400);
  await request('/reports/leave-history/preview?scope=selected&semesterId=invalid', 'command001', 'GET', undefined, 400);
  await request(`/reports/leave-history/preview?scope=all_closed&semesterId=${semesterA}`, 'command001', 'GET', undefined, 400);
});

test('预览排除未办结记录，备份包含完整请假、销假及审批关系并使用历史姓名', async () => {
  const preview = await previewFor();
  assert.equal(preview.leaveCount, 3);
  assert.equal(preview.cancellationCount, 1);
  assert.equal(preview.retainedCount, 2);
  const backup = await exportFor(preview);
  assert.equal(backup.tables.leave_requests.length, 3);
  assert.equal(backup.tables.leave_request_approvers.length, 3);
  assert.equal(backup.tables.leave_cancellation_requests.length, 1);
  assert.equal(backup.tables.leave_cancellation_request_approvers.length, 1);
  assert.ok(backup.tables.leave_requests.every((row) => row.applicant_name === '历史姓名快照'));
  assert.ok(!/password_hash|accessToken/.test(JSON.stringify(backup)));
  assert.equal((await previewFor({ scope: 'all_closed' })).leaveCount, 4);
});

test('缺少备份、确认文字、保存确认或使用其他管理员备份时不执行删除', async () => {
  const backup = await exportFor(await previewFor());
  const body = purgeBody(backup);
  for (const invalid of [{ ...body, exportId: randomUUID() }, { ...body, confirmation: '删除' }, { ...body, backupSaved: false }, { ...body, scope: 'all_closed', semesterId: undefined }]) {
    await request('/reports/leave-history/purge', 'command001', 'POST', invalid, 400);
  }
  await request('/reports/leave-history/purge', 'archiveadmin', 'POST', body, 400);
  assert.equal((await previewFor()).leaveCount, 3);
});

test('备份后记录变化会阻止删除，并发清理只执行一次且保留计分、考勤和封账快照', async () => {
  const stale = await exportFor(await previewFor());
  await db.query("UPDATE leave_requests SET reason='备份后已修正',updated_at=NOW() WHERE id=$1", [rejectedLeave]);
  await request('/reports/leave-history/purge', 'command001', 'POST', purgeBody(stale), 409);
  const backup = await exportFor(await previewFor());
  const responses = await Promise.all([1, 2].map(() => fetch(`${base}/reports/leave-history/purge`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokens.command001}` }, body: JSON.stringify(purgeBody(backup)),
  })));
  assert.deepEqual(responses.map((response) => response.status).sort(), [201, 409]);
  const result = await responses.find((response) => response.status === 201).json();
  assert.equal(result.deletedLeaves, 3);
  assert.equal(result.deletedCancellations, 1);
  assert.equal((await db.query('SELECT id FROM leave_requests WHERE id=ANY($1::uuid[])', [[approvedLeave, rejectedLeave, cancelledLeave]])).rowCount, 0);
  assert.equal((await db.query('SELECT id FROM leave_requests WHERE id=ANY($1::uuid[])', [[pendingLeave, pendingCancellationLeave]])).rowCount, 2);
  assert.equal((await db.query('SELECT id FROM notification_reads WHERE item_key LIKE $1', [`leave:${approvedLeave}:%`])).rowCount, 0);
  assert.equal((await db.query('SELECT id FROM notification_reads WHERE item_key LIKE $1', [`leave:${pendingLeave}:%`])).rowCount, 1);
  assert.equal((await db.query('SELECT id FROM leave_cancellation_request_approvers WHERE cancellation_request_id=$1', [completedCancellation])).rowCount, 0);
  assert.deepEqual(await preservedRows(), archivedResults);
  const audit = await db.query("SELECT details FROM audit_logs WHERE action='leave.history.purge' AND details->>'exportId'=$1", [backup.exportId]);
  assert.equal(audit.rowCount, 1);
  assert.equal(audit.rows[0].details.leaveCount, 3);
  assert.equal((await previewFor()).leaveCount, 0);
});

test('全部已封账学期范围变化必须重做备份，清理不影响进行中学期', async () => {
  const scope = { scope: 'all_closed' };
  const oldBackup = await exportFor(await previewFor(scope), scope);
  const semesterC = await createSemester('隔离清理学期丙', '03');
  await createLeave(semesterC, '2022-03-05', 'REJECTED');
  await request('/reports/leave-history/purge', 'command001', 'POST', purgeBody(oldBackup, scope), 409);
  const backup = await exportFor(await previewFor(scope), scope);
  assert.equal(backup.preview.leaveCount, 2);
  const result = await request('/reports/leave-history/purge', 'command001', 'POST', purgeBody(backup, scope));
  assert.equal(result.deletedLeaves, 2);
  const empty = await previewFor(scope);
  assert.equal(empty.leaveCount, 0);
  assert.equal(empty.retainedCount, 2);
  await request('/reports/leave-history/export', 'command001', 'POST', { ...scope, revision: empty.revision }, 400);
  assert.equal((await db.query('SELECT count(*) AS count FROM leave_requests WHERE semester_id=$1', [activeSemester])).rows[0].count, activeCount);
  assert.deepEqual(await preservedRows(), archivedResults);
});
