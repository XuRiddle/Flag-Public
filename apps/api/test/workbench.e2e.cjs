// Real HTTP regression tests. Only the generated disposable database is written.
const assert = require('node:assert/strict');
const { test, before, after } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createServer } = require('node:net');
const { randomBytes } = require('node:crypto');
const { Pool } = require('pg');
const apiDirectory = path.resolve(__dirname, '..');
const env = {};
try {
  for (const line of readFileSync(path.resolve(apiDirectory, '../../.env'), 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (match) env[match[1]] = match[2].replace(/^(["'])(.*)\1$/, '$2');
  }
} catch (error) { if (error.code !== 'ENOENT') throw error; }
const databaseName = `flag_workbench_test_${Date.now()}_${randomBytes(3).toString('hex')}`;
const connection = { host: '127.0.0.1', port: 5432, user: process.env.POSTGRES_USER ?? env.POSTGRES_USER ?? 'flag_guard', password: process.env.POSTGRES_PASSWORD ?? env.POSTGRES_PASSWORD ?? 'flag_guard_dev' };
const owner = new Pool({ ...connection, database: 'postgres' });
const tokens = {}, ids = {};
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const day = offset => new Date(Date.parse(`${today}T00:00:00Z`) + offset * 86400000).toISOString().slice(0, 10);
const startsOn = day(-10), endsOn = day(100);
let db, server, base, semesterId, created = false, logs = '';
async function call(endpoint, actor = 'command001', method = 'GET', body) {
  const response = await fetch(base + endpoint, {
    method, headers: { 'Content-Type': 'application/json', ...(tokens[actor] ? { Authorization: `Bearer ${tokens[actor]}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(15000),
  });
  const value = await response.json();
  assert.ok(response.status < 500, `${endpoint}: HTTP ${response.status}: ${logs.slice(-4000)}`);
  return { status: response.status, body: value };
}
async function request(endpoint, actor = 'command001', method = 'GET', body, expected = method === 'POST' ? 201 : 200) {
  const response = await call(endpoint, actor, method, body);
  assert.equal(response.status, expected, `${endpoint}: ${JSON.stringify(response.body)}`);
  return response.body;
}
before(async () => {
  await owner.query(`CREATE DATABASE "${databaseName}"`); created = true;
  db = new Pool({ ...connection, database: databaseName });
  const probe = createServer(); probe.listen(0, '127.0.0.1'); await once(probe, 'listening');
  const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  base = `http://127.0.0.1:${port}/api`;
  const databaseUrl = `postgresql://${encodeURIComponent(connection.user)}:${encodeURIComponent(connection.password)}@127.0.0.1:5432/${databaseName}`;
  server = spawn(process.execPath, ['dist/main.js'], {
    cwd: apiDirectory, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, NODE_ENV: 'test', DATABASE_INIT_MODE: 'demo', DATABASE_URL: databaseUrl, JWT_SECRET: randomBytes(32).toString('hex'), API_HOST: '127.0.0.1', API_PORT: String(port) },
  });
  for (const stream of [server.stdout, server.stderr]) stream.on('data', chunk => { logs = (logs + chunk.toString()).slice(-20000); });
  let ready = false;
  for (let i = 0; i < 120; i++) {
    if (server.exitCode !== null) throw new Error(logs);
    try { ready = (await request('/health', '')).status === 'ok'; } catch {}
    if (ready) break;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  assert.ok(ready, logs);
  semesterId = (await db.query('SELECT id FROM semesters WHERE is_active=TRUE')).rows[0].id;
  await db.query('UPDATE semesters SET starts_on=$1,ends_on=$2 WHERE id=$3', [startsOn, endsOn, semesterId]);
  for (const row of (await db.query('SELECT id,username FROM users')).rows) {
    ids[row.username] = row.id;
    tokens[row.username] = (await request('/auth/login', '', 'POST', { username: row.username, password: 'DemoOnly-1234' })).accessToken;
  }

});
after(async () => {
  if (server && server.exitCode === null && !server.signalCode) { const done = once(server, 'exit'); server.kill(); await done; }
  if (db) await db.end();
  if (created) {
    assert.match(databaseName, /^flag_workbench_test_[0-9]+_[a-f0-9]{6}$/);
    await owner.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
  }
  await owner.end();
});



let trainingId;
test('刀手从当前有效任命获得排期和考勤权限，工作台返回真实岗位', async () => {
  const user = (await request('/auth/me', 'saber001')).user;
  assert.ok(user.capabilities.includes('attendance.read.managed'));
  assert.ok(user.capabilities.includes('attendance.manage'));
  const dashboard = await request('/dashboard', 'saber001');
  assert.equal(dashboard.workbench.dutyGroup, 'TRAINING');
  assert.ok(dashboard.workbench.positionCodes.includes('SABER_BEARER'));
  await request('/dashboard', 'visitor001', 'GET', undefined, 403);
  const observer = await request('/visiting', 'visitor001');
  assert.ok(observer.members.length > 0);
  assert.equal(observer.workbench, undefined);
});

test('刀手可新建、编辑训练并保存考勤，保留操作者，封账后生成计分流水', async () => {
  const session = await request('/attendance/sessions', 'saber001', 'POST', {
    name: '刀手工作台回归训练', sessionType: 'TRAINING', sessionDate: day(2), scheduledTime: '06:30', endTime: '07:30', location: '测试操场',
  });
  trainingId = session.id;
  await request(`/attendance/sessions/${trainingId}`, 'saber001', 'PATCH', { location: '测试广场' });
  const detail = await request(`/attendance/sessions/${trainingId}`, 'saber001');
  assert.equal(detail.session.location, '测试广场');
  assert.ok(detail.members.some(member => member.id === ids.reserve001));
  await request(`/attendance/sessions/${trainingId}/records`, 'saber001', 'PUT', {
    records: [{ userId: ids.reserve001, status: 'UNEXCUSED_LATE', notes: '工作台权限回归验证' }], closeSession: true,
  });
  const row = (await db.query(`SELECT ar.status,ar.score_event_id,ar.score_points,ts.created_by FROM attendance_records ar
    JOIN training_sessions ts ON ts.id=ar.session_id WHERE ar.session_id=$1 AND ar.user_id=$2`, [trainingId,ids.reserve001])).rows[0];
  assert.equal(row.status, 'UNEXCUSED_LATE');
  assert.equal(row.created_by, ids.saber001);
  assert.equal(row.score_event_id, null);
  assert.ok(Number(row.score_points) < 0);
  const closed = await request(`/attendance/sessions/${trainingId}`, 'saber001');
  await request(`/attendance/sessions/${trainingId}/records`, 'saber001', 'PUT', {
    records: [{ userId: ids.reserve001, status: 'UNEXCUSED_LATE', notes: '工作台权限回归验证' }],
    finalizeSession: true, expectedRevision: closed.session.revision,
  });
  const finalized = (await db.query('SELECT ar.score_event_id, se.points FROM attendance_records ar JOIN score_events se ON se.id=ar.score_event_id WHERE ar.session_id=$1 AND ar.user_id=$2', [trainingId,ids.reserve001])).rows[0];
  assert.ok(finalized.score_event_id);
  assert.equal(Number(finalized.points), Number(row.score_points));
});

test('刀手可预览、批量发布训练计划并取消未登记场次', async () => {
  const plan = { name: '刀手批量排期', startDate: day(20), endDate: day(23), weekdays: [0,1,2,3,4,5,6], scheduledTime: '06:30', endTime: '07:30', location: '测试操场' };
  const preview = await request('/attendance/sessions/batch-preview', 'saber001', 'POST', plan);
  assert.equal(preview.createCount, 4);
  await request('/attendance/sessions/batch', 'saber001', 'POST', plan);
  const rows = (await db.query('SELECT id FROM training_sessions WHERE name=$1 AND created_by=$2', [plan.name, ids.saber001])).rows;
  assert.equal(rows.length, 4);
  await request(`/attendance/sessions/${rows[0].id}/cancel`, 'saber001', 'POST', { reason: '测试排期取消' });
  assert.equal((await request(`/attendance/sessions/${rows[0].id}`, 'saber001')).session.status, 'CANCELLED');
});

test('普通队员、分队长、后勤与活动组没有自动获得训练写权限，参观者只能读取公开安排', async () => {
  for (const actor of ['reserve001', 'captain001', 'logistics001', 'logisticslead001', 'publicity001']) {
    const capabilities = (await request('/auth/me', actor)).user.capabilities;
    assert.ok(!capabilities.includes('attendance.manage'), actor);
    await request('/attendance/sessions', actor, 'GET', undefined, 403);
    await request('/attendance/sessions', actor, 'POST', {}, 403);
    await request(`/attendance/sessions/${trainingId}/records`, actor, 'PUT', { records: [] }, 403);
  }
  await request('/attendance/sessions', 'visitor001', 'GET', undefined, 403);
  await request(`/attendance/sessions/${trainingId}`, 'visitor001', 'GET', undefined, 403);
  assert.ok((await request('/visiting', 'visitor001')).trainings.some(item => item.id === trainingId));
  const writes = [
    ['/attendance/sessions','POST'], ['/attendance/sessions/batch-preview','POST'], ['/attendance/sessions/batch','POST'],
    [`/attendance/sessions/${trainingId}`,'PATCH'], [`/attendance/sessions/${trainingId}/cancel`,'POST'], [`/attendance/sessions/${trainingId}/records`,'PUT'],
  ];
  for (const [endpoint,method] of writes) await request(endpoint, 'visitor001', method, {}, 403);
});

test('刀手任命结束或不再属于有效训练组时，现有登录立即失去考勤权限', async () => {
  await db.query("UPDATE member_position_assignments SET ended_at=NOW() WHERE user_id=$1 AND semester_id=$2 AND position_code='SABER_BEARER'", [ids.saber001,semesterId]);
  try { await request('/attendance/sessions', 'saber001', 'GET', undefined, 403); }
  finally { await db.query("UPDATE member_position_assignments SET ended_at=NULL WHERE user_id=$1 AND semester_id=$2 AND position_code='SABER_BEARER'", [ids.saber001,semesterId]); }
  await db.query("UPDATE semester_memberships SET duty_group='PUBLICITY' WHERE semester_id=$1 AND user_id=$2", [semesterId,ids.saber001]);
  try {
    await request('/attendance/sessions', 'saber001', 'GET', undefined, 403);
    assert.ok(!(await request('/auth/me','saber001')).user.capabilities.includes('attendance.manage'));
  } finally { await db.query("UPDATE semester_memberships SET duty_group='TRAINING' WHERE semester_id=$1 AND user_id=$2", [semesterId,ids.saber001]); }
});

test('明确拒绝考勤写权限优先于刀手任命，读取权限仍独立生效', async () => {
  const override = (await db.query(`INSERT INTO user_capability_overrides(user_id,capability_code,effect,scope_type)
    VALUES ($1,'attendance.manage','DENY','GLOBAL') RETURNING id`, [ids.saber001])).rows[0].id;
  try {
    await request('/attendance/sessions', 'saber001');
    await request('/attendance/sessions/batch-preview', 'saber001', 'POST', {}, 403);
    await request(`/attendance/sessions/${trainingId}/records`, 'saber001', 'PUT', { records: [] }, 403);
    assert.ok(!(await request('/auth/me','saber001')).user.capabilities.includes('attendance.manage'));
  } finally { await db.query('DELETE FROM user_capability_overrides WHERE id=$1', [override]); }
});
