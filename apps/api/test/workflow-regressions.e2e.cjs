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
const databaseName = `flag_workflow_test_${Date.now()}_${randomBytes(3).toString('hex')}`;
const connection = { host: '127.0.0.1', port: 5432, user: process.env.POSTGRES_USER ?? env.POSTGRES_USER ?? 'flag_guard', password: process.env.POSTGRES_PASSWORD ?? env.POSTGRES_PASSWORD ?? 'flag_guard_dev' };
const owner = new Pool({ ...connection, database: 'postgres' });
const tokens = {}, ids = {};
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const day = offset => new Date(Date.parse(`${today}T00:00:00Z`) + offset * 86400000).toISOString().slice(0, 10);
const startsOn = day(-10), endsOn = day(100);
let db, server, base, semesterId, nextId, closedSnapshot, created = false, logs = '';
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
async function session(date, type = 'TRAINING') {
  const body = { name: `隔离回归${type}${date}`, sessionType: type, sessionDate: date, endTime: '23:30' };
  if (type === 'TASK') Object.assign(body, { scheduledTime: '17:00', taskSize: 'SMALL', participantIds: [ids.reserve001] });
  return request('/attendance/sessions', 'command001', 'POST', body);
}
const save = (id, records, expected = 200) => request(`/attendance/sessions/${id}/records`, 'command001', 'PUT', { records, closeSession: true }, expected);
async function leave(date) {
  const existing = (await db.query("SELECT id FROM training_sessions WHERE semester_id=$1 AND session_date=$2 AND session_type='TRAINING' AND status<>'CANCELLED'", [semesterId, date])).rows[0];
  const training = existing ?? await session(date);
  return request('/leaves', 'reserve001', 'POST', { trainingSessionId: training.id, leaveType: 'PRIVATE', trainingDate: date, reason: '隔离回归测试请假' });
}
const approve = id => request(`/leaves/${id}/review`, 'command001', 'PATCH', { status: 'APPROVED' });
async function sum(date) {
  return Number((await db.query('SELECT COALESCE(SUM(points),0) points FROM score_events WHERE user_id=$1 AND occurred_on=$2', [ids.reserve001, date])).rows[0].points);
}
async function adminFixture(username) {
  ids[username] = (await db.query(`INSERT INTO users(username,display_name,password_hash,role,member_type,org_unit,must_change_password)
    SELECT $1,$1,password_hash,'admin','retained','主席团',FALSE FROM users WHERE username='command001' RETURNING id`, [username])).rows[0].id;
  await db.query(`INSERT INTO semester_memberships(semester_id,user_id,member_type,org_unit,duty_group,account_role)
    VALUES($1,$2,'retained','主席团','PRESIDIUM','admin')`, [semesterId, ids[username]]);
  // This admin is created after the organization migration backfills existing administrators.
  await db.query("INSERT INTO member_position_assignments(user_id,position_code) VALUES($1,'TEAM_ADMIN')", [ids[username]]);
  tokens[username] = (await request('/auth/login', '', 'POST', { username, password: 'DemoOnly-1234' })).accessToken;
}
async function resetAdministrators() {
  // Restore only fixtures inside this disposable database between admin tests.
  await db.query("UPDATE users SET role='admin',org_unit='主席团',is_active=TRUE,joined_on=NULL,left_on=NULL,account_permanent=FALSE WHERE id=$1", [ids.command001]);
  await db.query("UPDATE semester_memberships SET account_role='admin',duty_group='PRESIDIUM',org_unit='主席团',is_active=TRUE WHERE user_id=$1", [ids.command001]);
  await db.query("UPDATE users SET role='member',is_active=FALSE WHERE username LIKE 'workflow_admin_%'");
  await db.query("UPDATE semester_memberships SET account_role='member',is_active=FALSE WHERE user_id IN (SELECT id FROM users WHERE username LIKE 'workflow_admin_%')");
}
async function usableAdministrators() {
  return (await db.query(`SELECT COUNT(*)::int count FROM users WHERE role='admin' AND is_active
    AND (account_permanent OR left_on IS NULL OR left_on >= (NOW() AT TIME ZONE 'Asia/Shanghai')::date)`)).rows[0].count;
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
  // Resolve the seeded pending leave, so tests use distinct future fixture dates.
  for (const row of (await db.query("SELECT id FROM leave_requests WHERE status='PENDING'")).rows) {
    await request(`/leaves/${row.id}/review`, 'command001', 'PATCH', { status: 'REJECTED', reviewNote: '清理隔离库演示待办' });
  }
  await db.query('UPDATE users SET joined_on=$1,left_on=NULL WHERE id=$2', [startsOn, ids.reserve001]);
});
after(async () => {
  if (server && server.exitCode === null && !server.signalCode) { const done = once(server, 'exit'); server.kill(); await done; }
  if (db) await db.end();
  if (created) {
    assert.match(databaseName, /^flag_workflow_test_[0-9]+_[a-f0-9]{6}$/);
    await owner.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
  }
  await owner.end();
});

test('调整制度先重算待入账分数，补充或清空备注沿用重算结果，改变状态仍可更正', async () => {
  const date = day(20), training = await session(date);
  const record = { userId: ids.reserve001, status: 'UNEXCUSED_LATE', notes: '原备注' };
  await save(training.id, [record]);
  const original = (await db.query('SELECT score_points,policy_version FROM attendance_records WHERE session_id=$1', [training.id])).rows[0];
  const events = (await db.query('SELECT * FROM score_events WHERE user_id=$1 AND occurred_on=$2 ORDER BY created_at,id', [ids.reserve001, date])).rows;
  assert.equal(await sum(date), 0);
  assert.equal(Number(original.score_points), -6);
  const policy = await request('/scoring/config'); policy.config.penalties.UNEXCUSED_LATE.reserve = 9;
  const saved = await request(`/scoring/config/${semesterId}`, 'command001', 'PATCH', { expectedVersion: policy.version, config: policy.config });
  const recalculated = (await db.query('SELECT score_points,policy_version FROM attendance_records WHERE session_id=$1', [training.id])).rows[0];
  assert.equal(Number(recalculated.score_points), -9);
  assert.equal(recalculated.policy_version, saved.version);
  assert.notEqual(recalculated.policy_version, original.policy_version);
  for (const notes of ['补充备注', '', '   ']) {
    await save(training.id, [{ ...record, notes }]);
    assert.deepEqual((await db.query('SELECT score_points,policy_version FROM attendance_records WHERE session_id=$1', [training.id])).rows[0], recalculated);
    assert.deepEqual((await db.query('SELECT * FROM score_events WHERE user_id=$1 AND occurred_on=$2 ORDER BY created_at,id', [ids.reserve001, date])).rows, events);
    assert.equal(await sum(date), 0);
    assert.equal(Number((await db.query('SELECT score_points FROM attendance_records WHERE session_id=$1 AND user_id=$2',[training.id,ids.reserve001])).rows[0].score_points),-9);
  }
  await save(training.id, [{ ...record, status: 'ABSENT' }]);
  assert.equal(await sum(date), 0);
  assert.equal(Number((await db.query('SELECT score_points FROM attendance_records WHERE session_id=$1 AND user_id=$2',[training.id,ids.reserve001])).rows[0].score_points),-10);
});

test('负责人可核对已批准请假的实际考勤，保存只更新预扣，销假后可继续登记', async () => {
  const date = day(21), training = await session(date), applied = await leave(date);
  await approve(applied.id); const points = await sum(date);
  for (const status of ['PRESENT', 'UNEXCUSED_LATE', 'ABSENT']) {
    await save(training.id, [{ userId: ids.captain001, status: 'UNEXCUSED_LATE' }, { userId: ids.reserve001, status }]);
    assert.equal(await sum(date), points);
    assert.equal((await db.query('SELECT status FROM attendance_records WHERE session_id=$1 AND user_id=$2', [training.id, ids.reserve001])).rows[0].status,status);
    assert.equal((await db.query('SELECT status FROM leave_requests WHERE id=$1',[applied.id])).rows[0].status,'APPROVED');
  }
  const detail = await request(`/attendance/sessions/${training.id}`);
  const member = detail.members.find(row => row.id === ids.reserve001);
  assert.equal(member.hasApprovedLeave, true); assert.equal(member.attendanceStatus, 'ABSENT');
  await save(training.id, [{ userId: ids.reserve001, status: 'LEAVE_APPROVED', notes: '保留请假，仅补充情况' }]);
  assert.equal(await sum(date), points);
  await request(`/leaves/${applied.id}/cancellation-request`, 'reserve001', 'POST');
  const cancellation = (await db.query('SELECT id FROM leave_cancellation_requests WHERE leave_request_id=$1', [applied.id])).rows[0].id;
  await request(`/leaves/cancellation-requests/${cancellation}/review`, 'command001', 'PATCH', { status: 'APPROVED' });
  await save(training.id, [{ userId: ids.reserve001, status: 'ABSENT' }]);
  assert.equal(await sum(date), 0);
  assert.equal(Number((await db.query('SELECT score_points FROM attendance_records WHERE session_id=$1 AND user_id=$2',[training.id,ids.reserve001])).rows[0].score_points),-10);
});

test('训练请假不锁定同日任务，也不会匹配其他学期的请假', async () => {
  const date = day(22), task = await session(date, 'TASK'), applied = await leave(date);
  await approve(applied.id);
  assert.equal((await request(`/attendance/sessions/${task.id}`)).members.find(row => row.id === ids.reserve001).hasApprovedLeave, false);
  await save(task.id, [{ userId: ids.reserve001, status: 'ABSENT' }]);
  const other = (await db.query("INSERT INTO semesters(name,starts_on,ends_on,is_active,status) VALUES('隔离历史范围',$1,$2,FALSE,'DRAFT') RETURNING id", [startsOn, endsOn])).rows[0].id;
  await db.query(`INSERT INTO leave_requests(user_id,semester_id,approver_id,leave_type,training_date,training_period,reason,status)
    VALUES($1,$2,$3,'PRIVATE',$4,'WEEKDAY','隔离其他学期记录','APPROVED')`, [ids.reserve001, other, ids.command001, day(23)]);
  const training = await session(day(23));
  assert.equal((await request(`/attendance/sessions/${training.id}`)).members.find(row => row.id === ids.reserve001).hasApprovedLeave, false);
  await save(training.id, [{ userId: ids.reserve001, status: 'ABSENT' }]);
});

test('并发批准请假与登记旷训使用版本保护，最终仅保留请假预扣分', async () => {
  for (let i = 0; i < 5; i++) {
    const date = day(30 + i), training = await session(date), applied = await leave(date);
    const revision=(await request(`/attendance/sessions/${training.id}`)).session.revision;
    const responses = await Promise.all([
      call(`/leaves/${applied.id}/review`, 'command001', 'PATCH', { status: 'APPROVED' }),
      call(`/attendance/sessions/${training.id}/records`, 'command001', 'PUT', { records: [{ userId: ids.reserve001, status: 'ABSENT' }], closeSession: true, expectedRevision: revision }),
    ]);
    assert.equal(responses[0].status, 200); assert.ok([200, 409].includes(responses[1].status));
    assert.equal((await db.query('SELECT status FROM attendance_records WHERE session_id=$1 AND user_id=$2', [training.id, ids.reserve001])).rows[0].status, 'LEAVE_APPROVED');
    const pending = (await db.query('SELECT ar.score_points,ts.training_period FROM attendance_records ar JOIN training_sessions ts ON ts.id=ar.session_id WHERE ar.session_id=$1 AND ar.user_id=$2',[training.id,ids.reserve001])).rows[0];
    assert.equal(Number(pending.score_points),pending.training_period==='WEEKEND'?-6:-4);
    assert.equal(await sum(date),0);
  }
});

test('请假创建限制所属学期和真实日期，起止日允许提交，路由返回相同日期范围', async () => {
  // 使用独立日期，避开演示初始化中已有请假记录的近期训练日。
  const boundaryStart = day(70);
  await db.query('UPDATE semesters SET starts_on=$1 WHERE id=$2', [boundaryStart, semesterId]);
  try {
    const route = await request('/leaves/routing-context', 'reserve001');
    assert.equal(route.startsOn, boundaryStart); assert.equal(route.endsOn, endsOn);
    const validTraining = await session(day(80));
    for (const date of [day(69), day(101), '2027-02-30', `${day(80)}T00:00:00Z`]) {
      await request('/leaves', 'reserve001', 'POST', { trainingSessionId: validTraining.id, leaveType: 'PRIVATE', trainingDate: date, reason: '隔离日期越界校验' }, 400);
    }
    for (const date of [boundaryStart, endsOn]) { const applied = await leave(date); await approve(applied.id); }
  } finally { await db.query('UPDATE semesters SET starts_on=$1 WHERE id=$2', [startsOn, semesterId]); }
});

test('旧的跨学期申请不能批准或扣分，但允许驳回清理待办', async () => {
  const id = (await db.query(`INSERT INTO leave_requests(user_id,semester_id,approver_id,leave_type,training_date,training_period,reason)
    VALUES($1,$2,$3,'PRIVATE',$4,'WEEKDAY','隔离旧版跨学期申请') RETURNING id`, [ids.reserve001, semesterId, ids.command001, day(102)])).rows[0].id;
  await request(`/leaves/${id}/review`, 'command001', 'PATCH', { status: 'APPROVED' }, 400);
  assert.equal((await db.query('SELECT status FROM leave_requests WHERE id=$1', [id])).rows[0].status, 'PENDING');
  assert.equal(await sum(day(102)), 0);
  await request(`/leaves/${id}/review`, 'command001', 'PATCH', { status: 'REJECTED', reviewNote: '请在正确学期申请' });
});

test('最后一个管理员不能自降级或设置为过期，失败不会更改资料和任命', async () => {
  await resetAdministrators();
  const before = (await db.query('SELECT * FROM users WHERE id=$1', [ids.command001])).rows[0];
  const positions = (await db.query('SELECT * FROM member_position_assignments WHERE user_id=$1 ORDER BY id', [ids.command001])).rows;
  await request(`/members/${ids.command001}`, 'command001', 'PATCH', { role: 'member', dutyGroup: 'PUBLICITY', positionCodes: [] }, 400);
  await request(`/members/${ids.command001}`, 'command001', 'PATCH', { leftOn: day(-1) }, 400);
  // Entry date also changes the default departure date (+2 years).
  await request(`/members/${ids.command001}`, 'command001', 'PATCH', { joinedOn: '2000-09-01' }, 400);
  await request(`/members/${ids.command001}`, 'command001', 'PATCH', { isActive: false }, 400);
  assert.deepEqual((await db.query('SELECT * FROM users WHERE id=$1', [ids.command001])).rows[0], before);
  assert.deepEqual((await db.query('SELECT * FROM member_position_assignments WHERE user_id=$1 ORDER BY id', [ids.command001])).rows, positions);
  assert.equal(await usableAdministrators(), 1);
  await request('/members');
});

test('已到期管理员不能作为替补；永久账号可用且允许正常移交', async () => {
  await adminFixture('workflow_admin_expired');
  try {
    await db.query('UPDATE users SET left_on=$1,account_permanent=FALSE WHERE id=$2', [day(-1), ids.workflow_admin_expired]);
    const demote = { role: 'member', dutyGroup: 'PUBLICITY', positionCodes: [] };
    await request(`/members/${ids.command001}`, 'command001', 'PATCH', demote, 400);
    await request(`/members/${ids.workflow_admin_expired}`, 'command001', 'PATCH', { accountPermanent: true });
    await request(`/members/${ids.command001}`, 'command001', 'PATCH', demote);
    assert.equal(await usableAdministrators(), 1);
    await request('/members', 'workflow_admin_expired');
  } finally { await resetAdministrators(); }
});

test('两个管理员同时降级自己的并发请求最多成功一个', async () => {
  await adminFixture('workflow_admin_parallel');
  const gate = await db.connect(); let pending;
  try {
    await gate.query('SELECT pg_advisory_lock(1179402567,1)');
    pending = Promise.all(['command001', 'workflow_admin_parallel'].map(actor => call(`/members/${ids[actor]}`, actor, 'PATCH', { role: 'member', dutyGroup: 'PUBLICITY', positionCodes: [] })));
    let waiting = 0;
    for (let i = 0; i < 100; i++) {
      waiting = (await db.query("SELECT COUNT(*)::int count FROM pg_stat_activity WHERE datname=$1 AND wait_event='advisory'", [databaseName])).rows[0].count;
      if (waiting === 2) break;
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    assert.equal(waiting, 2, 'Both requests must pass authentication and reach the transaction guard');
    await gate.query('SELECT pg_advisory_unlock(1179402567,1)');
    assert.deepEqual((await pending).map(result => result.status).sort(), [200, 400]);
    assert.equal(await usableAdministrators(), 1);
  } finally {
    await gate.query('SELECT pg_advisory_unlock_all()'); gate.release();
    if (pending) await pending;
    await resetAdministrators();
  }
});

test('结算复核阻止新请假，待审销假计入封账阻断，处理后才锁定最终结果', async () => {
  const applied = await leave(day(75)); await approve(applied.id);
  await request(`/leaves/${applied.id}/cancellation-request`, 'reserve001', 'POST');
  const cancellation = (await db.query('SELECT id FROM leave_cancellation_requests WHERE leave_request_id=$1', [applied.id])).rows[0].id;
  await db.query("UPDATE training_sessions SET status='CLOSED' WHERE semester_id=$1 AND status NOT IN ('CLOSED','CANCELLED')", [semesterId]);
  await request(`/semesters/${semesterId}/start-review`, 'command001', 'PATCH');
  const route = await request('/leaves/routing-context', 'reserve001'); assert.equal(route.available, false);
  const training = (await db.query('SELECT training_session_id FROM leave_requests WHERE id=$1', [applied.id])).rows[0];
  const refused = await request('/leaves', 'reserve001', 'POST', { trainingSessionId: training.training_session_id, leaveType: 'PRIVATE', reason: '隔离复核新增请假' }, 400);
  assert.match(refused.message, /当前学期未开放/);
  const overview = (await request('/semesters')).find(row => row.id === semesterId);
  assert.equal(overview.pendingLeaveCount, 0); assert.equal(overview.pendingCancellationCount, 1); assert.ok(overview.openSessionCount > 0);
  const blocked = await request(`/semesters/${semesterId}/close`, 'command001', 'PATCH', undefined, 400);
  assert.match(blocked.message, /1 条待审批销假/);
  assert.equal((await db.query('SELECT COUNT(*)::int count FROM semester_final_results WHERE semester_id=$1', [semesterId])).rows[0].count, 0);
  await request(`/leaves/cancellation-requests/${cancellation}/review`, 'command001', 'PATCH', { status: 'APPROVED' });
  const unsealed = await request(`/semesters/${semesterId}/close`, 'command001', 'PATCH', undefined, 400);
  assert.match(unsealed.message,/未封账场次/);
  for(const row of (await db.query("SELECT id FROM training_sessions WHERE semester_id=$1 AND status <> 'CANCELLED' AND finalized_at IS NULL",[semesterId])).rows){
    const detail=await request(`/attendance/sessions/${row.id}`);
    const records=detail.members.map((member)=>({userId:member.id,status:member.attendanceStatus}));
    await request(`/attendance/sessions/${row.id}/records`,'command001','PUT',{records:records.length?records:[{userId:ids.reserve001,status:'PRESENT'}],finalizeSession:true,expectedRevision:detail.session.revision});
  }
  await request(`/semesters/${semesterId}/close`, 'command001', 'PATCH');
  closedSnapshot = (await db.query('SELECT * FROM semester_final_results WHERE semester_id=$1 ORDER BY user_id', [semesterId])).rows;
  assert.ok(closedSnapshot.length > 0);
});

test('启用草稿学期不能移除最后的管理员，失败后当前学期和账号都保持原状', async () => {
  const year = Number(today.slice(0, 4)) + 1;
  nextId = (await request('/semesters', 'command001', 'POST', { name: '隔离跨学期草稿', startsOn: `${year}-08-01`, endsOn: `${year + 1}-01-31`, baseHours: 20, copyCurrentMembers: true })).id;
  await db.query("UPDATE semester_memberships SET account_role='member' WHERE semester_id=$1", [nextId]);
  await request(`/semesters/${nextId}/activate`, 'command001', 'PATCH', undefined, 400);
  assert.equal((await request('/semesters/current')).id, semesterId);
  assert.equal((await db.query('SELECT status FROM semesters WHERE id=$1', [nextId])).rows[0].status, 'DRAFT');
  assert.equal(await usableAdministrators(), 1);
  await db.query("UPDATE semester_memberships SET account_role='admin' WHERE semester_id=$1 AND user_id=$2", [nextId, ids.command001]);
});

test('启用草稿立即按入队日期使用第二学期系数，缺失入队日期保留旧类型，封账结果不变', async () => {
  await db.query("UPDATE semester_memberships SET member_type='reserve_second' WHERE semester_id=$1 AND user_id=$2", [nextId, ids.publicity001]);
  await db.query('UPDATE users SET joined_on=NULL WHERE id=$1', [ids.publicity001]);
  await request(`/semesters/${nextId}/activate`, 'command001', 'PATCH');
  const summary = await request('/scoring/summary');
  const reserve = summary.members.find(row => row.id === ids.reserve001);
  assert.equal(reserve.memberType, 'reserve_second'); assert.equal(reserve.identityCoefficient, 1.1);
  assert.equal((await db.query('SELECT member_type FROM users WHERE id=$1', [ids.reserve001])).rows[0].member_type, 'reserve_second');
  assert.equal(summary.members.find(row => row.id === ids.publicity001).memberType, 'reserve_second');
  assert.equal(summary.members.find(row => row.id === ids.captain001).memberType, 'formal');
  assert.equal(summary.members.find(row => row.id === ids.command001).memberType, 'retained');
  assert.deepEqual((await db.query('SELECT * FROM semester_final_results WHERE semester_id=$1 ORDER BY user_id', [semesterId])).rows, closedSnapshot);
});

test('普通创建并立即启用同样重新计算预备役系数，无需重启 API', async () => {
  await request(`/semesters/${nextId}/start-review`, 'command001', 'PATCH');
  await request(`/semesters/${nextId}/close`, 'command001', 'PATCH');
  // Emulate legacy copied first-term data; normal activation must correct it too.
  await db.query("UPDATE semester_memberships SET member_type='reserve_first' WHERE semester_id=$1 AND user_id=$2", [nextId, ids.reserve001]);
  const year = Number(today.slice(0, 4)) + 2;
  await request('/semesters', 'command001', 'POST', { name: '隔离普通创建启用', startsOn: `${year}-08-01`, endsOn: `${year + 1}-01-31`, baseHours: 20, copyCurrentMembers: true, activate: true });
  const reserve = (await request('/scoring/summary')).members.find(row => row.id === ids.reserve001);
  assert.equal(reserve.memberType, 'reserve_second'); assert.equal(reserve.identityCoefficient, 1.1);
  assert.deepEqual((await db.query('SELECT * FROM semester_final_results WHERE semester_id=$1 ORDER BY user_id', [semesterId])).rows, closedSnapshot);
});

test('换届保留目录和长期授权，过期预览失效，启用不恢复停用账号且退队可追溯', async () => {
  const context = await request('/semester-transitions/context');
  const current = context.source.id;
  const captain = context.members.find(row => row.id === ids.captain001);
  const admin = context.members.find(row => row.id === ids.command001);
  assert.ok(captain.primaryDepartmentId);
  assert.ok(captain.positionCodes.includes('SQUAD_CAPTAIN'));
  assert.ok(admin.permanentPositions.includes('TEAM_ADMIN'));
  assert.ok(!admin.positionCodes.includes('TEAM_ADMIN'));
  assert.ok(!context.members.some(row => row.username.startsWith('workflow_admin_')));
  assert.equal(context.source.memberCount, context.members.length);
  const data = {
    sourceSemesterId: current, targetName: '隔离换届向导验证', targetStartsOn: context.suggestion.startsOn,
    targetEndsOn: context.suggestion.endsOn, targetBaseHours: context.source.baseHours,
    items: context.members.map(m => ({
      userId: m.id, targetMemberType: m.memberType, targetRole: m.sourceRole,
      targetDepartmentId: m.primaryDepartmentId, targetGradeLabel: m.gradeLabel, positionCodes: m.positionCodes, isActive: true,
    })),
  };
  const next = data.items.find(row => row.userId === ids.logistics001);
  Object.assign(next, { isActive: false, targetMemberType: 'retired', targetDepartmentId: null, positionCodes: [] });
  const preview = () => request('/semester-transitions/preview', 'command001', 'POST', data);
  const apply = (previewToken, status) => request('/semester-transitions/apply', 'command001', 'POST',
    { ...data, previewToken, confirmation: '确认创建新学期' }, status);
  const initial = await preview();
  assert.ok(initial.valid, initial.errors.join(' '));
  await db.query("UPDATE users SET joined_on=joined_on - 1 WHERE id=$1", [ids.reserve001]);
  await apply(initial.previewToken, 400);
  const draft = await apply((await preview()).previewToken, 201);
  assert.equal((await request('/semesters/current')).id, current);
  assert.equal((await db.query('SELECT COUNT(*)::int n FROM member_departures WHERE semester_id=$1',[draft.id])).rows[0].n, 0);
  await db.query('UPDATE users SET is_active=FALSE WHERE id=$1',[ids.publicity001]);
  await request(`/semesters/${current}/start-review`, 'command001', 'PATCH');
  await request(`/semesters/${current}/close`, 'command001', 'PATCH');
  await request(`/semesters/${draft.id}/activate`, 'command001', 'PATCH');
  assert.equal((await db.query('SELECT is_active FROM users WHERE id=$1',[ids.publicity001])).rows[0].is_active, false);
  assert.equal((await db.query('SELECT COUNT(*)::int n FROM member_departures WHERE semester_id=$1 AND user_id=$2',[draft.id,ids.logistics001])).rows[0].n, 1);
  assert.equal((await db.query("SELECT COUNT(*)::int n FROM member_position_assignments WHERE semester_id=$1 AND position_code='TEAM_ADMIN'",[draft.id])).rows[0].n, 0);
  assert.equal((await request('/auth/me')).user.role, 'admin');
});
