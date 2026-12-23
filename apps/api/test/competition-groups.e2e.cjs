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
const databaseName = `flag_competition_test_${Date.now()}_${randomBytes(3).toString('hex')}`;
const connection = {
  host: '127.0.0.1', port: 5432,
  user: process.env.POSTGRES_USER ?? env.POSTGRES_USER ?? 'flag_guard',
  password: process.env.POSTGRES_PASSWORD ?? env.POSTGRES_PASSWORD ?? 'flag_guard_dev',
};
const owner = new Pool({ ...connection, database: 'postgres' });
const tokens = {};
let db, server, base, created = false, serverLogs = '';
let semesterId, originalLeaves;
const ids = {}, published = {};
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const day = (offset) => new Date(Date.parse(today + 'T00:00:00Z') + offset * 86400000).toISOString().slice(0, 10);
const weekStart = new Date(Date.parse(day(14) + 'T00:00:00Z') + ((8 - new Date(day(14) + 'T00:00:00Z').getUTCDay()) % 7) * 86400000).toISOString().slice(0, 10);
const weekDay = (offset) => new Date(Date.parse(weekStart + 'T00:00:00Z') + offset * 86400000).toISOString().slice(0, 10);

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
  semesterId = (await db.query('SELECT id FROM semesters WHERE is_active=TRUE')).rows[0].id;
  await db.query('UPDATE semesters SET starts_on=$1,ends_on=$2 WHERE id=$3', [day(-14), day(110), semesterId]);
  for (const username of ['command001','saber001','reserve001','captain001','visitor001','logistics001','publicity001']) {
    tokens[username] = (await request('/auth/login', '', 'POST', { username, password: 'DemoOnly-1234' })).accessToken;
    ids[username] = (await db.query('SELECT id FROM users WHERE username=$1',[username])).rows[0].id;
  }
  for (const [username, memberType] of [['retained001', 'retained'], ['retired001', 'retired']]) {
    ids[username] = (await db.query(
      `INSERT INTO users(username,password_hash,display_name,role,member_type,must_change_password)
       SELECT $1,password_hash,$1,'member',$2,FALSE FROM users WHERE username='publicity001' RETURNING id`,
      [username, memberType],
    )).rows[0].id;
    await db.query('INSERT INTO semester_memberships(semester_id,user_id,member_type) VALUES($1,$2,$3)',
      [semesterId, ids[username], memberType]);
    await db.query('INSERT INTO approval_relations(semester_id,member_id,approver_id) VALUES($1,$2,$3)',
      [semesterId, ids[username], ids.command001]);
    tokens[username] = (await request('/auth/login', '', 'POST', { username, password: 'DemoOnly-1234' })).accessToken;
  }
  originalLeaves = (await db.query('SELECT to_jsonb(lr) AS record FROM leave_requests lr ORDER BY id')).rows;
});

after(async () => {
  if (server && server.exitCode === null && !server.signalCode) { const exited = once(server, 'exit'); server.kill(); await exited; }
  if (db) await db.end();
  if (created) {
    assert.match(databaseName, /^flag_competition_test_[0-9]+_[a-f0-9]{6}$/);
    await owner.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
  }
  await owner.end();
});

async function config() { return request('/scoring/training-config'); }
async function saveConfig(value) {
  return request(`/scoring/training-config/${semesterId}`, 'command001', 'PATCH', { expectedVersion: value.version, defaults: value.defaults, penalties: value.penalties });
}
function single(date, period = 'WEEKDAY') {
  return { name: '训练发布隔离验收', sessionType: 'TRAINING', sessionDate: date, trainingPeriod: period, scheduledTime: period === 'WEEKDAY' ? '21:15' : '18:30', endTime: period === 'WEEKDAY' ? '22:15' : '19:30', location: '操场' };
}
function batch() {
  return { name: '逐星期训练安排', startDate: weekStart, endDate: weekDay(6), weekdays: [3,5,0], location: '测试操场', weekdayPlans: [
    { weekday: 3, trainingPeriod: 'WEEKEND', scheduledTime: '18:30', endTime: '19:30' },
    { weekday: 5, trainingPeriod: 'WEEKDAY', scheduledTime: '21:15', endTime: '22:15' },
    { weekday: 0, trainingPeriod: 'SPECIAL', scheduledTime: '16:45', endTime: '17:45' },
  ] };
}

const groupIds = {};
let firstSession;
async function group(id) { return (await request('/training-groups')).groups.find((item) => item.id === id); }
async function newGroup(name, members, actor = 'saber001') {
  return request('/training-groups', actor, 'POST', { name, description: '比赛备赛隔离测试', memberIds: members.map((name) => ids[name]) });
}
function groupSession(id, offset, time = '17:15') {
  return { name: '备赛训练隔离验收', sessionType: 'TRAINING', trainingPeriod: 'SPECIAL', sessionDate: day(offset), scheduledTime: time, endTime: '23:30', targetGroupId: id };
}
async function publishGroup(id, offset, time) {
  const body = groupSession(id, offset, time);
  const preview = await request('/attendance/sessions/preview', 'saber001', 'POST', body);
  return request('/attendance/sessions', 'saber001', 'POST', { ...body, expectedPolicyVersion: preview.policyVersion, expectedAudienceRevision: preview.audienceRevision });
}
async function editGroup(id, changes) {
  return request(`/training-groups/${id}`, 'saber001', 'PATCH', { expectedRevision: (await group(id)).revision, ...changes });
}
async function participants(id) { return (await request(`/attendance/sessions/${id}`)).members.map((item) => item.id).sort(); }
const sortedIds = (...members) => members.map((name) => ids[name]).sort();

test('创建管理权限沿用训练管理，成员候选支持跨组别并排除参观者及不适用身份', async () => {
  for (const actor of ['reserve001', 'logistics001', 'publicity001', 'visitor001']) {
    await request('/training-groups', actor, 'POST', { name: '越权创建小组', memberIds: [] }, 403);
    await request('/training-groups/candidates', actor, 'GET', undefined, 403);
  }
  const candidates = await request('/training-groups/candidates', 'saber001');
  assert.ok(candidates.some((item) => item.id === ids.reserve001));
  assert.ok(candidates.some((item) => item.id === ids.logistics001));
  assert.ok(candidates.some((item) => item.id === ids.retained001 && item.memberType === 'retained'));
  assert.ok(candidates.some((item) => item.id === ids.command001));
  assert.ok(!candidates.some((item) => item.id === ids.visitor001 || item.id === ids.retired001));
  await request('/training-groups', 'visitor001', 'GET', undefined, 403);
  assert.deepEqual(await request('/training-groups/mine', 'reserve001'), []);
  assert.ok((await db.query('SELECT COUNT(*)::int AS count FROM training_sessions WHERE target_group_id IS NOT NULL')).rows[0].count === 0);
});

test('创建跨组别小组、允许多重成员关系，验证重复名称、重复人员和无效账号', async () => {
  groupIds.a = (await newGroup('省赛备赛队', ['reserve001', 'logistics001'])).id;
  groupIds.b = (await newGroup('校赛备赛队', ['reserve001', 'publicity001'])).id;
  groupIds.c = (await newGroup('独立备赛队', ['logistics001'])).id;
  groupIds.empty = (await newGroup('暂未选人小组', [])).id;
  assert.equal((await group(groupIds.a)).memberCount, 2);
  assert.deepEqual((await request('/training-groups/mine', 'reserve001')).map((item) => item.id).sort(), [groupIds.a, groupIds.b].sort());
  await newGroup('省赛备赛队', ['reserve001'], 'saber001').then(() => assert.fail('duplicate name should fail'), (error) => assert.match(error.message, /409/));
  for (const memberIds of [[ids.reserve001, ids.reserve001], [randomUUID()], [ids.visitor001], [ids.retired001]]) {
    await request('/training-groups', 'saber001', 'POST', { name: '非法人员小组', memberIds }, 400);
  }
  await request(`/training-groups/${groupIds.a}`, 'saber001', 'PATCH', { expectedRevision: 99, name: '陈旧修改' }, 409);
});

test('小组仅用于特殊训练，并遵守启用开关、学期归属和非空名单约束', async () => {
  await request('/attendance/sessions/preview', 'saber001', 'POST', groupSession(groupIds.a, 5), 400);
  const value = await config(); value.defaults.enabledPeriods.push('SPECIAL'); value.defaults.specialLeavePenalty = { reserve: 7.5, other: 2.5 }; await saveConfig(value);
  for (const body of [
    { ...groupSession(groupIds.a, 5), trainingPeriod: 'WEEKDAY' },
    { ...groupSession(groupIds.a, 5), sessionType: 'TASK', trainingPeriod: undefined },
    { ...groupSession(groupIds.a, 5), targetSquadronId: randomUUID() },
    groupSession(groupIds.empty, 5), groupSession(randomUUID(), 5),
  ]) await request('/attendance/sessions', 'saber001', 'POST', body, 400);
  const otherSemester = (await db.query("INSERT INTO semesters(name,starts_on,ends_on,is_active,status) VALUES('另一学期备赛',$1,$2,FALSE,'DRAFT') RETURNING id", [day(1), day(99)])).rows[0].id;
  const otherGroup = (await db.query("INSERT INTO competition_groups(semester_id,name) VALUES($1,'跨学期小组') RETURNING id", [otherSemester])).rows[0].id;
  await request('/attendance/sessions/preview', 'saber001', 'POST', groupSession(otherGroup, 5), 400);
});

test('单场预览和发布保存参训名单，非参训人员无法申请请假或进入考勤', async () => {
  const preview = await request('/attendance/sessions/preview', 'saber001', 'POST', groupSession(groupIds.a, 5));
  assert.deepEqual(preview.members.map((item) => item.id).sort(), sortedIds('reserve001', 'logistics001'));
  assert.match(preview.audienceRevision, /^[a-f0-9]{64}$/);
  firstSession = await publishGroup(groupIds.a, 5);
  const detail = await request(`/attendance/sessions/${firstSession.id}`);
  assert.equal(detail.session.targetGroupName, '省赛备赛队');
  assert.deepEqual(detail.session.participantIds.sort(), sortedIds('reserve001', 'logistics001'));
  assert.deepEqual(await participants(firstSession.id), sortedIds('reserve001', 'logistics001'));
  assert.ok((await request('/leaves/training-options', 'reserve001')).some((item) => item.id === firstSession.id && item.targetGroupName === '省赛备赛队'));
  assert.ok(!(await request('/leaves/training-options', 'publicity001')).some((item) => item.id === firstSession.id));
  await request('/leaves', 'publicity001', 'POST', { trainingSessionId: firstSession.id, leaveType: 'PRIVATE', reason: '非参训人员伪造申请' }, 400);
  await request(`/attendance/sessions/${firstSession.id}/records`, 'saber001', 'PUT', { records: [{ userId: ids.publicity001, status: 'ABSENT' }] }, 400);
  assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM attendance_records WHERE session_id=$1', [firstSession.id])).rows[0].count, 0);
});

test('修改小组名称与人员不改写已发布名单，新场次使用更新后的名单', async () => {
  await editGroup(groupIds.a, { name: '省赛备赛队调整', memberIds: sortedIds('reserve001', 'publicity001') });
  assert.deepEqual(await participants(firstSession.id), sortedIds('reserve001', 'logistics001'));
  assert.equal((await request(`/attendance/sessions/${firstSession.id}`)).session.targetGroupName, '省赛备赛队');
  const next = await publishGroup(groupIds.a, 6);
  assert.deepEqual(await participants(next.id), sortedIds('reserve001', 'publicity001'));
  const preview = await request('/attendance/sessions/preview', 'saber001', 'POST', groupSession(groupIds.a, 7));
  await editGroup(groupIds.a, { description: '预览之后重新编辑说明' });
  await request('/attendance/sessions', 'saber001', 'POST', { ...groupSession(groupIds.a, 7), expectedAudienceRevision: preview.audienceRevision }, 409);
  assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM training_sessions WHERE target_group_id=$1 AND session_date=$2', [groupIds.a, day(7)])).rows[0].count, 0);
});

test('同时间同级冲突仍拒绝，跨优先级自动排除或转移成员，独立名单可并行', async () => {
  await publishGroup(groupIds.a, 12, '19:05');
  await request('/attendance/sessions', 'saber001', 'POST', groupSession(groupIds.b, 12, '19:05'), 409);
  const parallel = await publishGroup(groupIds.c, 12, '19:05');
  assert.deepEqual(await participants(parallel.id), sortedIds('logistics001'));
  const regular = await request('/attendance/sessions', 'saber001', 'POST', { ...single(day(12)), scheduledTime: '19:05', endTime: '20:05' });
  assert.deepEqual((await participants(regular.id)).filter(id=>sortedIds('reserve001','publicity001','logistics001').includes(id)),[]);
  await request('/attendance/sessions', 'saber001', 'POST', { ...single(day(12), 'SPECIAL'), scheduledTime: '19:05', endTime: '20:05' }, 409);
  const low = await request('/attendance/sessions', 'saber001', 'POST', { ...single(day(13)), scheduledTime: '19:05', endTime: '20:05' });
  const high = await request('/attendance/sessions', 'saber001', 'POST', groupSession(groupIds.a, 13, '19:05'));
  assert.ok((await participants(low.id)).every(id=>!sortedIds('reserve001','publicity001').includes(id)));
  assert.deepEqual(await participants(high.id),sortedIds('reserve001','publicity001'));
  await request('/attendance/sessions', 'saber001', 'POST', { name: '保障任务时间冲突', sessionType: 'TASK', taskSize: 'SMALL', participantIds: sortedIds('reserve001'), sessionDate: day(14), scheduledTime: '17:15', endTime: '18:15' });
  const belowTask = await request('/attendance/sessions', 'saber001', 'POST', groupSession(groupIds.a, 14));
  assert.deepEqual(await participants(belowTask.id),sortedIds('publicity001'));
  const editable = await publishGroup(groupIds.a, 12, '20:05');
  await request(`/attendance/sessions/${editable.id}`, 'saber001', 'PATCH', { scheduledTime: '19:05', endTime: '20:05' }, 409);
  await request(`/attendance/sessions/${editable.id}`, 'saber001', 'PATCH', { scheduledTime: '' }, 400);
});

test('批量预览和发布保存每场名单，重复发布跳过，混入日常训练及陈旧预览被拒绝', async () => {
  const body = { name: '一周比赛备赛', targetGroupId: groupIds.a, startDate: day(20), endDate: day(26), weekdays: [0,1,2,3,4,5,6],
    weekdayPlans: [0,1,2,3,4,5,6].map((weekday) => ({ weekday, trainingPeriod: 'SPECIAL', scheduledTime: '15:00', endTime: '16:00' })) };
  const preview = await request('/attendance/sessions/batch-preview', 'saber001', 'POST', body);
  assert.equal(preview.createCount, 7); assert.equal(preview.members.length, 2);
  const created = await request('/attendance/sessions/batch', 'saber001', 'POST', { ...body, expectedAudienceRevision: preview.audienceRevision, expectedPolicyVersion: preview.policyVersion });
  assert.equal(created.created, 7);
  assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM training_session_participants tp JOIN training_sessions ts ON ts.id=tp.session_id WHERE ts.name=$1', [body.name])).rows[0].count, 14);
  assert.equal((await request('/attendance/sessions/batch', 'saber001', 'POST', body)).created, 0);
  await request('/attendance/sessions/batch-preview', 'saber001', 'POST', { ...body, weekdayPlans: body.weekdayPlans.map((item) => ({ ...item, trainingPeriod: 'WEEKDAY' })) }, 400);
  await editGroup(groupIds.a, { description: '批量预览后变化' });
  await request('/attendance/sessions/batch', 'saber001', 'POST', { ...body, expectedAudienceRevision: preview.audienceRevision }, 409);
});

test('单场调整名单先预览请假影响，取消请假清除预扣分，并保护人工考勤', async () => {
  const session = await publishGroup(groupIds.a, 35);
  const leave = await request('/leaves', 'reserve001', 'POST', { trainingSessionId: session.id, leaveType: 'PRIVATE', reason: '本场有事无法参训' });
  await request(`/leaves/${leave.id}/review`, 'command001', 'PATCH', { status: 'APPROVED' });
  const input = { targetGroupId: groupIds.a, participantIds: sortedIds('publicity001', 'logistics001') };
  const preview = await request(`/attendance/sessions/${session.id}/audience-preview`, 'saber001', 'POST', input);
  assert.equal(preview.affectedLeaves.length, 1); assert.equal(preview.members.length, 2);
  await request(`/attendance/sessions/${session.id}/audience`, 'saber001', 'PATCH', { ...input, impactRevision: preview.impactRevision }, 400);
  await request(`/attendance/sessions/${session.id}/audience`, 'saber001', 'PATCH', { ...input, impactRevision: preview.impactRevision, resolution: 'CANCEL' });
  assert.equal((await db.query('SELECT status FROM leave_requests WHERE id=$1', [leave.id])).rows[0].status, 'CANCELLED');
  assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM attendance_records WHERE session_id=$1 AND user_id=$2', [session.id, ids.reserve001])).rows[0].count, 0);
  assert.deepEqual(await participants(session.id), sortedIds('publicity001', 'logistics001'));
  assert.deepEqual((await group(groupIds.a)).members.map((item) => item.id).sort(), sortedIds('reserve001', 'publicity001'));
  await request(`/attendance/sessions/${session.id}/records`, 'saber001', 'PUT', { records: [{ userId: ids.publicity001, status: 'PRESENT' }] });
  await request(`/attendance/sessions/${session.id}/audience-preview`, 'saber001', 'POST', { targetGroupId: groupIds.a, participantIds: sortedIds('logistics001') }, 400);
});

test('预览后请假状态变化使影响预览过期，支持转移到包含受影响人员的另一备赛场次', async () => {
  const source = await publishGroup(groupIds.a, 38), destination = await publishGroup(groupIds.b, 39);
  const leave = await request('/leaves', 'reserve001', 'POST', { trainingSessionId: source.id, leaveType: 'PRIVATE', reason: '调整场次核验' });
  const input = { targetGroupId: groupIds.a, participantIds: sortedIds('publicity001') };
  const preview = await request(`/attendance/sessions/${source.id}/audience-preview`, 'saber001', 'POST', input);
  await request(`/leaves/${leave.id}/review`, 'command001', 'PATCH', { status: 'APPROVED' });
  await request(`/attendance/sessions/${source.id}/audience`, 'saber001', 'PATCH', { ...input, impactRevision: preview.impactRevision, resolution: 'CANCEL' }, 409);
  const fresh = await request(`/attendance/sessions/${source.id}/audience-preview`, 'saber001', 'POST', input);
  assert.ok(fresh.transferOptions.some((item) => item.id === destination.id && item.targetGroupName === '校赛备赛队'));
  await request(`/attendance/sessions/${source.id}/audience`, 'saber001', 'PATCH', { ...input, impactRevision: fresh.impactRevision, resolution: 'TRANSFER', transferSessionId: destination.id });
  const row = (await db.query('SELECT training_session_id,status FROM leave_requests WHERE id=$1', [leave.id])).rows[0];
  assert.equal(row.training_session_id, destination.id); assert.equal(row.status, 'APPROVED');
  assert.equal(Number((await db.query('SELECT score_points FROM attendance_records WHERE session_id=$1 AND user_id=$2', [destination.id, ids.reserve001])).rows[0].score_points), -7.5);
});

test('封账仍按现行制度结算，正常出勤不增加分数，重复封账不重复记账，非成员无记录', async () => {
  const session = await publishGroup(groupIds.b, 45);
  const leave = await request('/leaves', 'reserve001', 'POST', { trainingSessionId: session.id, leaveType: 'PRIVATE', reason: '特殊训练制度核验' });
  await request(`/leaves/${leave.id}/review`, 'command001', 'PATCH', { status: 'APPROVED' });
  const records = [{ userId: ids.reserve001, status: 'LEAVE_APPROVED' }, { userId: ids.publicity001, status: 'PRESENT' }];
  await request(`/attendance/sessions/${session.id}/records`, 'saber001', 'PUT', { records, closeSession: true });
  const revision = (await request(`/attendance/sessions/${session.id}`)).session.revision;
  await request(`/attendance/sessions/${session.id}/records`, 'saber001', 'PUT', { records, finalizeSession: true, expectedRevision: revision });
  const row = (await db.query('SELECT score_points,id FROM attendance_records WHERE session_id=$1 AND user_id=$2', [session.id, ids.reserve001])).rows[0];
  assert.equal(Number(row.score_points), -7.5);
  assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM score_events WHERE source_id=$1', [row.id])).rows[0].count, 1);
  assert.equal(Number((await db.query('SELECT score_points FROM attendance_records WHERE session_id=$1 AND user_id=$2', [session.id, ids.publicity001])).rows[0].score_points), 0);
  await request(`/attendance/sessions/${session.id}/records`, 'saber001', 'PUT', { records, finalizeSession: true, expectedRevision: revision }, 400);
  await request(`/attendance/sessions/${session.id}/audience-preview`, 'saber001', 'POST', { targetGroupId: groupIds.b, participantIds: sortedIds('publicity001') }, 400);
  assert.ok((await request('/attendance/sessions/history')).some((item) => item.id === session.id && item.targetGroupName === '校赛备赛队'));
  assert.ok(!(await participants(session.id)).includes(ids.logistics001));
});

test('自动关闭与自动封账严格使用发布名单，小组后续改动和归档保留历史', async () => {
  const session = await publishGroup(groupIds.c, -11, '16:10');
  await editGroup(groupIds.c, { memberIds: sortedIds('publicity001') });
  const adapter = {
    query: (text, params) => db.query(text, params),
    transaction: async (handler) => { const client = await db.connect(); try { await client.query('BEGIN'); const result = await handler(client); await client.query('COMMIT'); return result; } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); } },
  };
  const { TrainingLifecycleService } = require('../dist/training-lifecycle.service');
  const { ScoringConfigService } = require('../dist/scoring-config.service');
  const lifecycle = new TrainingLifecycleService(adapter, new ScoringConfigService(adapter));
  await lifecycle.runDue();
  assert.deepEqual((await db.query('SELECT user_id FROM attendance_records WHERE session_id=$1', [session.id])).rows.map((item) => item.user_id), [ids.logistics001]);
  const sealed = (await request(`/attendance/sessions/${session.id}`)).session;
  assert.ok(sealed.finalizedAt);
  await lifecycle.runDue();
  assert.equal((await request(`/attendance/sessions/${session.id}`)).session.finalizedAt, sealed.finalizedAt);
  await editGroup(groupIds.c, { status: 'ARCHIVED' });
  assert.deepEqual(await participants(session.id), sortedIds('logistics001'));
  assert.ok(!(await request('/attendance/scheduling-context')).groups.some((item) => item.id === groupIds.c));
  await request('/attendance/sessions', 'saber001', 'POST', groupSession(groupIds.c, 55), 400);
  await editGroup(groupIds.c, { status: 'ACTIVE' });
  assert.ok((await request('/attendance/scheduling-context')).groups.some((item) => item.id === groupIds.c));
});

test('全队与备赛小组可通过预览切换，切回全队后保存全队实际名单快照', async () => {
  const session = await request('/attendance/sessions', 'saber001', 'POST', { ...single(day(48), 'SPECIAL'), name: '发布对象切换核验', scheduledTime: '17:15', endTime: '18:15' });
  const input = { targetGroupId: groupIds.b };
  const preview = await request(`/attendance/sessions/${session.id}/audience-preview`, 'saber001', 'POST', input);
  await request(`/attendance/sessions/${session.id}/audience`, 'saber001', 'PATCH', { ...input, impactRevision: preview.impactRevision });
  assert.deepEqual(await participants(session.id), sortedIds('reserve001', 'publicity001'));
  const back = await request(`/attendance/sessions/${session.id}/audience-preview`, 'saber001', 'POST', { targetSquadronId: null });
  await request(`/attendance/sessions/${session.id}/audience`, 'saber001', 'PATCH', { targetSquadronId: null, impactRevision: back.impactRevision });
  assert.equal((await request(`/attendance/sessions/${session.id}`)).session.targetGroupId, null);
  assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM training_session_participants WHERE session_id=$1', [session.id])).rows[0].count, (await participants(session.id)).length);
  assert.ok((await participants(session.id)).includes(ids.logistics001));
});

test('停用成员需要先调整小组，已经开始但仍开放的备赛训练可单独修改名单', async () => {
  await db.query('UPDATE users SET is_active=FALSE WHERE id=$1', [ids.publicity001]);
  await request('/attendance/sessions/preview', 'saber001', 'POST', groupSession(groupIds.a, 60), 400);
  const started = await publishGroup(groupIds.empty, -1).then(() => assert.fail('empty group cannot publish'), (error) => { assert.match(error.message, /400/); return null; });
  assert.equal(started, null);
  await editGroup(groupIds.empty, { memberIds: sortedIds('logistics001') });
  const past = await publishGroup(groupIds.empty, -1, '10:10');
  const input = { targetGroupId: groupIds.empty, participantIds: sortedIds('logistics001', 'reserve001') };
  const preview = await request(`/attendance/sessions/${past.id}/audience-preview`, 'saber001', 'POST', input);
  await request(`/attendance/sessions/${past.id}/audience`, 'saber001', 'PATCH', { ...input, impactRevision: preview.impactRevision });
  assert.deepEqual(await participants(past.id), input.participantIds);
});

test('历史开放备赛场次使用小组最新名单后新增人员可补交请假，并按原规则同步已保存考勤', async () => {
  const groupId = (await newGroup('历史训练名单与补交核验', ['logistics001'])).id;
  const historical = await publishGroup(groupId, -1, '09:25');
  const untouched = await publishGroup(groupId, -1, '09:35');
  const ruleBefore = (await db.query('SELECT leave_rule_snapshot FROM training_sessions WHERE id=$1', [historical.id])).rows[0].leave_rule_snapshot;
  await request(`/attendance/sessions/${historical.id}/records`, 'saber001', 'PUT', { records: [{ userId: ids.logistics001, status: 'PRESENT', notes: '已有考勤需保留' }] });
  await editGroup(groupId, { memberIds: sortedIds('logistics001', 'reserve001', 'captain001') });
  assert.deepEqual(await participants(historical.id), sortedIds('logistics001'));
  assert.ok(!(await request('/leaves/training-options', 'reserve001')).some((item) => item.id === historical.id));

  // Omitting participantIds applies the latest group roster to this existing session.
  const input = { targetGroupId: groupId };
  const preview = await request(`/attendance/sessions/${historical.id}/audience-preview`, 'saber001', 'POST', input);
  assert.equal(preview.affectedLeaves.length, 0);
  await request(`/attendance/sessions/${historical.id}/audience`, 'saber001', 'PATCH', { ...input, impactRevision: preview.impactRevision });
  assert.deepEqual(await participants(historical.id), sortedIds('logistics001', 'reserve001', 'captain001'));
  assert.deepEqual(await participants(untouched.id), sortedIds('logistics001'));
  assert.deepEqual((await db.query('SELECT leave_rule_snapshot FROM training_sessions WHERE id=$1', [historical.id])).rows[0].leave_rule_snapshot, ruleBefore);
  assert.equal((await db.query('SELECT notes FROM attendance_records WHERE session_id=$1 AND user_id=$2', [historical.id, ids.logistics001])).rows[0].notes, '已有考勤需保留');

  for (const actor of ['reserve001', 'captain001', 'logistics001']) {
    assert.ok((await request('/leaves/training-options', actor)).some((item) => item.id === historical.id));
    const context = await request(`/leaves/routing-context?trainingSessionId=${historical.id}`, actor);
    assert.equal(context.available, true); assert.equal(context.routingType, 'COMPETITION_PRESIDIUM');
    const leave = await request('/leaves', actor, 'POST', { trainingSessionId: historical.id, leaveType: 'PRIVATE', reason: '训练已开始后补交有效请假' });
    await request(`/leaves/${leave.id}/review`, 'saber001', 'PATCH', { status: 'APPROVED' }, 400);
    await request(`/leaves/${leave.id}/review`, 'command001', 'PATCH', { status: 'APPROVED' });
    await request('/leaves', actor, 'POST', { trainingSessionId: historical.id, leaveType: 'PRIVATE', reason: '重复补交仍需被拦截' }, 409);
    const record = (await db.query('SELECT status,score_event_id,score_points FROM attendance_records WHERE session_id=$1 AND user_id=$2', [historical.id, ids[actor]])).rows[0];
    assert.equal(record.status, 'LEAVE_APPROVED'); assert.equal(record.score_event_id, null);
    const expected = actor === 'reserve001' ? ruleBefore.penalty.reserve : ruleBefore.penalty.other;
    assert.equal(Number(record.score_points), -expected || 0);
  }
  const protectedInput = { targetGroupId: groupId, participantIds: sortedIds('reserve001', 'captain001') };
  const affected = await request(`/attendance/sessions/${historical.id}/audience-preview`, 'saber001', 'POST', protectedInput);
  assert.equal(affected.affectedLeaves.length, 1);
  assert.ok(affected.transferOptions.some((item) => item.id === untouched.id));
  await request(`/attendance/sessions/${historical.id}/audience`, 'saber001', 'PATCH', { ...protectedInput, impactRevision: affected.impactRevision }, 400);
  await request(`/attendance/sessions/${historical.id}/audience`, 'saber001', 'PATCH', { ...protectedInput, impactRevision: affected.impactRevision, resolution: 'TRANSFER', transferSessionId: untouched.id });
  assert.deepEqual(await participants(historical.id), protectedInput.participantIds);
  assert.equal((await db.query('SELECT status FROM attendance_records WHERE session_id=$1 AND user_id=$2', [untouched.id, ids.logistics001])).rows[0].status, 'LEAVE_APPROVED');

  for (const state of ['CLOSED', 'FINALIZED', 'CANCELLED']) {
    const locked = await publishGroup(groupId, -1, state === 'CLOSED' ? '10:25' : state === 'FINALIZED' ? '10:35' : '10:45');
    if (state === 'FINALIZED') await db.query("UPDATE training_sessions SET status='CLOSED',closed_at=NOW(),finalized_at=NOW() WHERE id=$1", [locked.id]);
    else await db.query('UPDATE training_sessions SET status=$2 WHERE id=$1', [locked.id, state]);
    assert.ok(!(await request('/leaves/training-options', 'reserve001')).some((item) => item.id === locked.id));
    await request('/leaves', 'reserve001', 'POST', { trainingSessionId: locked.id, leaveType: 'PRIVATE', reason: '锁定场次禁止补交请假' }, 400);
    await request(`/attendance/sessions/${locked.id}/audience-preview`, 'saber001', 'POST', { targetGroupId: groupId, participantIds: sortedIds('logistics001') }, 400);
  }
});

function taskBody(offset, extra = {}) {
  return { name: `任务隔离核验${offset}`, sessionType: 'TASK', taskSize: 'LARGE', sessionDate: day(offset), scheduledTime: '06:45', endTime: '07:45',
    participantIds: sortedIds('reserve001', 'logistics001'), taskNotes: '按时集合，携带任务物资', ...extra };
}
async function publishTask(offset, extra = {}) {
  const body = taskBody(offset, extra), preview = await request('/attendance/sessions/preview', 'saber001', 'POST', body);
  return request('/attendance/sessions', 'saber001', 'POST', { ...body, expectedPolicyVersion: preview.policyVersion, expectedAudienceRevision: preview.audienceRevision });
}
async function sealTask(id, records) {
  await request(`/attendance/sessions/${id}/records`, 'saber001', 'PUT', { records, closeSession: true });
  const detail = await request(`/attendance/sessions/${id}`);
  await request(`/attendance/sessions/${id}/records`, 'saber001', 'PUT', { records, finalizeSession: true, expectedRevision: detail.session.revision });
}
let scoringTask;

test('任务候选与发布权限正确，空名单、重复、参观者及混合训练范围均拒绝', async () => {
  await db.query('UPDATE users SET is_active=TRUE WHERE id=$1', [ids.publicity001]);
  for (const actor of ['reserve001','logistics001','publicity001','visitor001']) {
    await request('/attendance/task-candidates', actor, 'GET', undefined, 403);
    await request('/attendance/sessions', actor, 'POST', taskBody(65), 403);
  }
  const candidates = await request('/attendance/task-candidates', 'saber001');
  assert.equal(candidates.length, 6); assert.ok(!candidates.some((row) => row.id === ids.visitor001));
  for (const changes of [{ taskSize: undefined }, { participantIds: undefined }, { participantIds: [] },
    { participantIds: [ids.reserve001,ids.reserve001] }, { participantIds: [ids.visitor001] }, { participantIds: [ids.command001] },
    { participantIds: [randomUUID()] }, { scheduledTime: '' }, { trainingPeriod: 'SPECIAL' }, { targetGroupId: groupIds.a }]) {
    await request('/attendance/sessions', 'saber001', 'POST', taskBody(65, changes), 400);
  }
});

test('任务预览显示当前分值，发布锁定所选名单且不向未选人员暴露安排，周末可手动发布小任务', async () => {
  const body = taskBody(66), preview = await request('/attendance/sessions/preview', 'saber001', 'POST', body);
  assert.equal(preview.taskRule.points, 3); assert.equal(preview.members.length, 2); assert.equal(preview.createCount, 1);
  scoringTask = await publishTask(66);
  const detail = await request(`/attendance/sessions/${scoringTask.id}`);
  assert.deepEqual(await participants(scoringTask.id), sortedIds('reserve001','logistics001'));
  assert.equal(detail.session.taskSize, 'LARGE'); assert.equal(detail.session.taskRule.points, 3); assert.equal(detail.session.taskNotes, body.taskNotes);
  assert.ok(!(await request('/leaves/training-options', 'reserve001')).some((row) => row.id === scoringTask.id));
  assert.ok((await request('/attendance/mine', 'reserve001')).tasks.some((row) => row.id === scoringTask.id));
  assert.ok(!(await request('/attendance/mine', 'publicity001')).tasks.some((row) => row.id === scoringTask.id));
  await request(`/attendance/sessions/${scoringTask.id}/records`, 'saber001', 'PUT', { records: [{ userId: ids.publicity001, status: 'PRESENT' }] }, 400);
  assert.ok(!detail.options.some((option) => ['LEAVE_APPROVED','LEAVE_SICK','LEAVE_PERSONAL'].includes(option.value)));
  const small = await publishTask(68, { taskSize: 'SMALL', sessionDate: weekDay(6), name: '周末手动安排小任务' });
  assert.equal((await request(`/attendance/sessions/${small.id}`)).session.taskRule.points, 1);
});

test('任务与任务、全队训练、备赛训练检查人员交集，互不重叠的名单可并行', async () => {
  const first = await publishTask(69, { participantIds: sortedIds('reserve001') });
  const conflict = await request('/attendance/sessions/preview', 'saber001', 'POST', taskBody(69, { name: '同时间同人员任务' }));
  assert.equal(conflict.createCount, 0); assert.ok(conflict.items[0].conflict);
  await request('/attendance/sessions', 'saber001', 'POST', taskBody(69, { name: '冲突任务' }), 409);
  await publishTask(69, { name: '独立人员任务', participantIds: sortedIds('logistics001') });
  const g = await newGroup('任务与训练冲突核验', ['reserve001']);
  await request('/attendance/sessions', 'saber001', 'POST', groupSession(g.id, 69, '06:45'), 409);
  const low=await request('/attendance/sessions', 'saber001', 'POST', { ...single(day(69)), scheduledTime: '06:45', endTime: '07:45' });
  assert.ok((await participants(low.id)).every(id=>!sortedIds('reserve001','logistics001').includes(id)));
  const group=await publishGroup(g.id, 70, '06:45');
  const high=await request('/attendance/sessions', 'saber001', 'POST', taskBody(70));
  assert.ok(!(await participants(group.id)).includes(ids.reserve001));
  assert.deepEqual(await participants(high.id),sortedIds('reserve001','logistics001'));
  const later = await publishTask(69, { name: '稍晚任务', scheduledTime: '07:45', endTime: '08:45' });
  await request(`/attendance/sessions/${later.id}`, 'saber001', 'PATCH', { scheduledTime: '06:45', endTime: '07:45' }, 409);
  await request(`/attendance/sessions/${first.id}`, 'saber001', 'PATCH', { scheduledTime: '' }, 400);
});

test('任务保存预加预扣并分别汇总，异常不同时加分，重复保存不重复入账', async () => {
  const records = [{ userId: ids.reserve001, status: 'PRESENT' }, { userId: ids.logistics001, status: 'EARLY_LEAVE' }];
  await request(`/attendance/sessions/${scoringTask.id}/records`, 'saber001', 'PUT', { records });
  await request(`/attendance/sessions/${scoringTask.id}/records`, 'saber001', 'PUT', { records });
  const rows = (await db.query('SELECT user_id,status,score_points::float8 AS points FROM attendance_records WHERE session_id=$1 ORDER BY user_id', [scoringTask.id])).rows;
  assert.equal(rows.find((row) => row.user_id === ids.reserve001).points, 3);
  assert.equal(rows.find((row) => row.user_id === ids.logistics001).points, -3);
  assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM score_events WHERE source_id=ANY(SELECT id FROM attendance_records WHERE session_id=$1)', [scoringTask.id])).rows[0].count, 0);
  const summary = await request('/scoring/summary');
  assert.ok(summary.members.find((row) => row.id === ids.reserve001).pendingAddition >= 3);
  assert.ok(summary.members.find((row) => row.id === ids.logistics001).pendingDeduction >= 3);
  assert.ok((await request(`/scoring/members/${ids.reserve001}/events`)).some((row) => row.isPending && row.points === 3));
  for (const status of ['LEAVE_APPROVED','LEAVE_PERSONAL','LEAVE_SICK','UNEXCUSED_LATE']) {
    await request(`/attendance/sessions/${scoringTask.id}/records`, 'saber001', 'PUT', { records: [{ userId: ids.reserve001, status }] }, 400);
  }
  await sealTask(scoringTask.id, records);
  const events = (await db.query(`SELECT event_type,points::float8 AS points FROM score_events WHERE metadata->>'trainingSessionId'=$1`, [scoringTask.id])).rows;
  assert.deepEqual(events.map((row) => row.points).sort((a,b) => a-b), [-3,3]);
  assert.ok(events.some((row) => row.event_type === 'TASK_LARGE_PRESENT'));
  const final = await request(`/attendance/sessions/${scoringTask.id}`);
  await request(`/attendance/sessions/${scoringTask.id}/records`, 'saber001', 'PUT', { records, finalizeSession: true, expectedRevision: final.session.revision }, 400);
  assert.equal((await db.query(`SELECT COUNT(*)::int AS count FROM score_events WHERE metadata->>'trainingSessionId'=$1`, [scoringTask.id])).rows[0].count, 2);
});

test('任务设置仅管理员可改，已发任务重算预记分和已入账分值，名单不变且旧预览失效', async () => {
  const open = await publishTask(71);
  await request(`/attendance/sessions/${open.id}/records`, 'saber001', 'PUT', {
    records: [{ userId: ids.logistics001, status: 'TASK_LATE', notes: '人工登记的迟到' }],
  });
  const facts = async () => (await db.query(`SELECT t.id,t.status,t.closed_at,t.finalized_at,t.finalized_by,
    ARRAY(SELECT user_id FROM training_session_participants WHERE session_id=t.id ORDER BY user_id) AS roster,
    (SELECT jsonb_agg(jsonb_build_array(id,user_id,status,notes,recorded_by,recorded_at,score_event_id) ORDER BY user_id)
      FROM attendance_records WHERE session_id=t.id) AS attendance
    FROM training_sessions t WHERE t.id=ANY($1::uuid[]) ORDER BY t.id`,[[scoringTask.id,open.id]])).rows;
  const before = await facts();
  const scores = async id => (await db.query(`SELECT a.status, a.score_points::float8 AS points,e.points::float8 AS posted
    FROM attendance_records a LEFT JOIN score_events e ON e.id=a.score_event_id
    WHERE a.session_id=$1 ORDER BY a.status`,[id])).rows;
  assert.deepEqual(await scores(open.id), [{status:'TASK_LATE',points:-3,posted:null}]);
  const pendingBody = taskBody(72), oldPreview = await request('/attendance/sessions/preview','saber001','POST',pendingBody);
  const config = await request('/scoring/config');
  config.config.taskRewards = { LARGE: 5, SMALL: 2 };
  await request(`/scoring/config/${semesterId}`, 'saber001', 'PATCH', { config: config.config, expectedVersion: config.version }, 403);
  const saved = await request(`/scoring/config/${semesterId}`, 'command001', 'PATCH', { config: config.config, expectedVersion: config.version });
  assert.ok(saved.changedRecords >= 3);
  await request('/attendance/sessions','saber001','POST',{ ...pendingBody, expectedPolicyVersion: oldPreview.policyVersion, expectedAudienceRevision: oldPreview.audienceRevision },409);
  assert.equal((await request(`/attendance/sessions/${open.id}`)).session.taskRule.points,5);
  assert.deepEqual(await scores(open.id), [{status:'TASK_LATE',points:-5,posted:null}]);
  assert.deepEqual(await scores(scoringTask.id), [
    {status:'EARLY_LEAVE',points:-5,posted:-5}, {status:'PRESENT',points:5,posted:5},
  ]);
  assert.deepEqual(await facts(),before);
  const fresh = await publishTask(72);
  assert.equal((await request(`/attendance/sessions/${fresh.id}`)).session.taskRule.points,5);
  const body = taskBody(73), preview = await request('/attendance/sessions/preview','saber001','POST',body);
  await request('/attendance/sessions','saber001','POST',{ ...body, participantIds: sortedIds('logistics001'), expectedAudienceRevision: preview.audienceRevision },409);
  const value = await request('/scoring/config'); value.config.taskRewards={ LARGE:3, SMALL:1 };
  await request(`/scoring/config/${semesterId}`,'command001','PATCH',{config:value.config,expectedVersion:value.version});
  assert.deepEqual(await scores(scoringTask.id), [
    {status:'EARLY_LEAVE',points:-3,posted:-3}, {status:'PRESENT',points:3,posted:3},
  ]);
  assert.deepEqual(await facts(),before);
});

test('小任务按 +1/−1 入账，未登记完整名单不能封账，取消清除待加分', async () => {
  const small = await publishTask(74, { taskSize: 'SMALL' });
  const first = [{ userId: ids.reserve001,status:'PRESENT' }];
  await request(`/attendance/sessions/${small.id}/records`,'saber001','PUT',{records:first,closeSession:true});
  const detail = await request(`/attendance/sessions/${small.id}`);
  await request(`/attendance/sessions/${small.id}/records`,'saber001','PUT',{records:first,finalizeSession:true,expectedRevision:detail.session.revision},400);
  assert.equal((await db.query(`SELECT COUNT(*)::int AS count FROM score_events WHERE metadata->>'trainingSessionId'=$1`,[small.id])).rows[0].count,0);
  await sealTask(small.id,[...first,{userId:ids.logistics001,status:'TASK_LATE'}]);
  assert.deepEqual((await db.query(`SELECT points::float8 AS points FROM score_events WHERE metadata->>'trainingSessionId'=$1`,[small.id])).rows.map((row)=>row.points).sort((a,b)=>a-b),[-1,1]);
  const cancelled = await publishTask(75,{ participantIds:sortedIds('reserve001') });
  await request(`/attendance/sessions/${cancelled.id}/records`,'saber001','PUT',{records:first});
  await request(`/attendance/sessions/${cancelled.id}/cancel`,'saber001','POST',{reason:'任务取消核验'});
  assert.ok(!(await request('/attendance/mine','reserve001')).tasks.some((row)=>row.id===cancelled.id));
  const cancelledRecord = (await db.query('SELECT id,score_points::float8 AS points FROM attendance_records WHERE session_id=$1',[cancelled.id])).rows[0];
  assert.equal(cancelledRecord.points,0);
  assert.ok(!(await request(`/scoring/members/${ids.reserve001}/events`)).some((row)=>row.id===cancelledRecord.id));
});

test('老任务继续使用全队范围和旧扣分，新任务名单不因人员停用而消失', async () => {
  const legacy = (await db.query(`INSERT INTO training_sessions(semester_id,name,session_type,session_date,training_period,scheduled_at,created_by)
    VALUES($1,'旧任务兼容核验','TASK',$2,'TASK',$3,$4) RETURNING id`,[semesterId,day(76),day(76)+'T07:00:00+08:00',ids.command001])).rows[0];
  const old = await request(`/attendance/sessions/${legacy.id}`); assert.equal(old.session.taskSize,null); assert.equal(old.members.length,6);
  await request(`/attendance/sessions/${legacy.id}/task-roster`, 'saber001', 'GET', undefined, 400);
  await request(`/attendance/sessions/${legacy.id}/records`,'saber001','PUT',{records:[{userId:ids.reserve001,status:'TASK_LATE'}]});
  assert.equal((await db.query('SELECT score_points::float8 AS points FROM attendance_records WHERE session_id=$1',[legacy.id])).rows[0].points,-4);
  const frozen = await publishTask(77);
  await db.query('UPDATE users SET is_active=FALSE WHERE id=$1',[ids.logistics001]);
  assert.deepEqual(await participants(frozen.id),sortedIds('reserve001','logistics001'));
  await request('/attendance/sessions','saber001','POST',taskBody(78),400);
  await db.query('UPDATE users SET is_active=TRUE WHERE id=$1',[ids.logistics001]);
});

test('任务人员先预览再替换，更新个人安排并防止越权、重复保存和覆盖旧版本', async () => {
  const task = await publishTask(101);
  const path = `/attendance/sessions/${task.id}/task-roster`;
  const before = await request(path, 'saber001');
  assert.deepEqual(before.participantIds, sortedIds('reserve001','logistics001'));
  assert.ok(!before.members.some(member => member.id === ids.visitor001 || member.id === ids.retained001));
  const body = { expectedRevision: before.revision, participantIds: sortedIds('publicity001','logistics001') };
  for (const user of ['captain001', 'reserve001', 'visitor001']) {
    await request(path, user, 'GET', undefined, 403);
    await request(path+'-preview', user, 'POST', body, 403);
    await request(path, user, 'PATCH', { ...body, impactRevision: '0'.repeat(64) }, 403);
  }
  for (const participantIds of [[], before.participantIds, [ids.visitor001], [ids.retained001],
    [ids.reserve001,ids.reserve001.toUpperCase()], [randomUUID()]]) {
    await request(path+'-preview', 'saber001', 'POST', { ...body, participantIds }, 400);
  }
  const preview = await request(path+'-preview', 'saber001', 'POST', body);
  assert.deepEqual(preview.added.map(member=>member.id), [ids.publicity001]);
  assert.deepEqual(preview.removed.map(member=>member.id), [ids.reserve001]);
  await request(path, 'saber001', 'PATCH', body, 400);
  await request(path, 'saber001', 'PATCH', { ...body, impactRevision:'0'.repeat(64) }, 409);
  assert.deepEqual(await participants(task.id), before.participantIds);
  const save = { ...body, impactRevision: preview.impactRevision };
  await request(path, 'saber001', 'PATCH', save);
  await request(path, 'saber001', 'PATCH', save, 409);
  await request(path+'-preview', 'saber001', 'POST', body, 409);
  assert.deepEqual(await participants(task.id), body.participantIds);
  assert.ok((await request('/attendance/mine','publicity001')).tasks.some(item=>item.id===task.id));
  assert.ok(!(await request('/attendance/mine','reserve001')).tasks.some(item=>item.id===task.id));
  await request(`/attendance/sessions/${task.id}/records`,'saber001','PUT',{records:[{userId:ids.reserve001,status:'PRESENT'}]},400);
  const audit = (await db.query("SELECT details FROM audit_logs WHERE entity_id=$1 AND action='attendance.task.roster.update'", [task.id])).rows;
  assert.equal(audit.length,1);
  assert.deepEqual(audit[0].details.removedIds, [ids.reserve001]);
  assert.deepEqual(audit[0].details.addedIds, [ids.publicity001]);
});

test('编辑小任务仅锁定已有考勤的人员，允许增员与减员，关闭、封账和取消后禁止调整', async () => {
  const task = await publishTask(102, {taskSize:'SMALL'});
  const path = `/attendance/sessions/${task.id}/task-roster`;
  const original = await request(path);
  const change = {expectedRevision:original.revision, participantIds:sortedIds('logistics001')};
  const preview = await request(path+'-preview','saber001','POST',change);
  const records = [{userId:ids.reserve001,status:'TASK_LATE',notes:'保留原始记录'}];
  await request(`/attendance/sessions/${task.id}/records`,'saber001','PUT',{records});
  await request(path,'saber001','PATCH',{...change,impactRevision:preview.impactRevision},409);
  const current = await request(path);
  assert.equal(current.members.find(item=>item.id===ids.reserve001).selectionDisabled,true);
  await request(path+'-preview','saber001','POST',{...change,expectedRevision:current.revision},400);
  const facts = async () => (await db.query('SELECT * FROM attendance_records WHERE session_id=$1',[task.id])).rows;
  const before = await facts();
  for (const participantIds of [sortedIds('reserve001','logistics001','publicity001'),sortedIds('reserve001')]) {
    const body = {expectedRevision:(await request(path)).revision,participantIds};
    const impact = await request(path+'-preview','saber001','POST',body);
    await request(path,'saber001','PATCH',{...body,impactRevision:impact.impactRevision});
    assert.deepEqual(await participants(task.id),participantIds);
    assert.deepEqual(await facts(),before);
  }
  const closed = await publishTask(103);
  await request(`/attendance/sessions/${closed.id}/records`,'saber001','PUT',{records,closeSession:true});
  await request(`/attendance/sessions/${closed.id}/task-roster`,'saber001','GET',undefined,400);
  await sealTask(task.id,records);
  await request(path,'saber001','GET',undefined,400);
  const cancelled = await publishTask(104);
  await request(`/attendance/sessions/${cancelled.id}/cancel`, 'saber001','POST',{reason:'任务取消核验'});
  await request(`/attendance/sessions/${cancelled.id}/task-roster`,'saber001','GET',undefined,400);
});

test('任务调入按集合时间处理同级冲突与训练转入，预览不写入，关联请假随人保留', async () => {
  const group = await newGroup('任务调人核验', ['reserve001','publicity001']);
  const training = await publishGroup(group.id,105,'06:45');
  const task = await publishTask(105,{participantIds:[ids.logistics001]});
  await publishTask(105,{name:'同时间其他任务',participantIds:[ids.saber001]});
  const path = `/attendance/sessions/${task.id}/task-roster`;
  const original = await request(path);
  assert.equal(original.members.find(item=>item.id===ids.saber001).selectionDisabled,true);
  const body = {expectedRevision:original.revision,participantIds:sortedIds('reserve001','logistics001')};
  await request(path+'-preview','saber001','POST',{...body,participantIds:[ids.saber001]},409);
  const old = await request(path+'-preview','saber001','POST',body);
  const leave = await request('/leaves','reserve001','POST',{trainingSessionId:training.id,leaveType:'PRIVATE',reason:'调入任务前请假'});
  await request(path,'saber001','PATCH',{...body,impactRevision:old.impactRevision},409);
  const plan = await request(path+'-preview','saber001','POST',body);
  assert.equal(plan.transferLeaveCount,1);
  assert.match(plan.added[0].transfer,/转入/);
  assert.deepEqual(await participants(training.id),sortedIds('reserve001','publicity001'));
  await request(path,'saber001','PATCH',{...body,impactRevision:plan.impactRevision});
  assert.deepEqual(await participants(task.id),body.participantIds);
  assert.deepEqual(await participants(training.id),sortedIds('publicity001'));
  assert.equal((await db.query('SELECT training_session_id FROM leave_requests WHERE id=$1',[leave.id])).rows[0].training_session_id,task.id);
  await request(path+'-preview','saber001','POST',{expectedRevision:(await request(path)).revision,participantIds:[ids.logistics001]},400);
});

test('留队账号可加入备赛小组，停用、学期停用和已离队仍被排除，任务范围保持原样', async () => {
  const candidates = await request('/training-groups/candidates', 'saber001');
  assert.ok(candidates.some((item) => item.id === ids.retained001 && item.memberType === 'retained'));
  const taskCandidates = await request('/attendance/task-candidates', 'saber001');
  assert.ok(!taskCandidates.some((item) => item.id === ids.retained001 || item.id === ids.retired001));
  await request('/attendance/sessions/preview', 'saber001', 'POST', taskBody(85, { participantIds: sortedIds('retained001') }), 400);

  const exclusions = [
    () => db.query('UPDATE users SET is_active=FALSE WHERE id=$1', [ids.retained001]),
    () => db.query('UPDATE semester_memberships SET is_active=FALSE WHERE semester_id=$1 AND user_id=$2', [semesterId, ids.retained001]),
    () => db.query('UPDATE users SET left_on=$1 WHERE id=$2', [day(-1), ids.retained001]),
  ];
  for (const exclude of exclusions) {
    try {
      await exclude();
      assert.ok(!(await request('/training-groups/candidates', 'saber001')).some((item) => item.id === ids.retained001));
      await request('/training-groups', 'saber001', 'POST', { name: '不可选留队账号', memberIds: sortedIds('retained001') }, 400);
    } finally {
      await db.query('UPDATE users SET is_active=TRUE,left_on=NULL WHERE id=$1', [ids.retained001]);
      await db.query('UPDATE semester_memberships SET is_active=TRUE WHERE semester_id=$1 AND user_id=$2', [semesterId, ids.retained001]);
    }
  }
});

test('留队成员参与备赛训练和本场名单调整，请假、考勤及封账沿用现行规则', async () => {
  const groupId = (await newGroup('留队成员备赛队', ['retained001', 'reserve001'])).id;
  const session = await publishGroup(groupId, 86, '17:40');
  assert.deepEqual(await participants(session.id), sortedIds('retained001', 'reserve001'));
  assert.ok((await request('/training-groups/mine', 'retained001')).some((item) => item.id === groupId));
  assert.ok((await request('/leaves/training-options', 'retained001')).some((item) => item.id === session.id));
  const leave = await request('/leaves', 'retained001', 'POST', {
    trainingSessionId: session.id, leaveType: 'PRIVATE', reason: '留队备赛请假核验',
  });
  await request(`/leaves/${leave.id}/review`, 'command001', 'PATCH', { status: 'APPROVED' });
  const records = [{ userId: ids.retained001, status: 'LEAVE_APPROVED' }, { userId: ids.reserve001, status: 'PRESENT' }];
  await request(`/attendance/sessions/${session.id}/records`, 'saber001', 'PUT', { records, closeSession: true });
  const detail = await request(`/attendance/sessions/${session.id}`);
  await request(`/attendance/sessions/${session.id}/records`, 'saber001', 'PUT', {
    records, finalizeSession: true, expectedRevision: detail.session.revision,
  });
  const attendance = (await db.query('SELECT id,score_points::float8 AS points FROM attendance_records WHERE session_id=$1 AND user_id=$2',
    [session.id, ids.retained001])).rows[0];
  assert.equal(attendance.points, -2.5);
  assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM score_events WHERE source_id=$1', [attendance.id])).rows[0].count, 1);
  assert.equal((await db.query('SELECT member_type FROM users WHERE id=$1', [ids.retained001])).rows[0].member_type, 'retained');

  const editableGroup = (await newGroup('单场补充留队成员', ['reserve001'])).id;
  const editable = await publishGroup(editableGroup, 87, '17:40');
  const input = { targetGroupId: editableGroup, participantIds: sortedIds('reserve001', 'retained001') };
  const preview = await request(`/attendance/sessions/${editable.id}/audience-preview`, 'saber001', 'POST', input);
  assert.ok(preview.members.some((item) => item.id === ids.retained001));
  await request(`/attendance/sessions/${editable.id}/audience`, 'saber001', 'PATCH', { ...input, impactRevision: preview.impactRevision });
  assert.deepEqual(await participants(editable.id), sortedIds('reserve001', 'retained001'));
});

test('包含留队成员的备赛训练按发布名单自动关闭及封账，后续小组调整不改变历史', async () => {
  const groupId = (await newGroup('留队自动关闭备赛队', ['retained001'])).id;
  const session = await publishGroup(groupId, -12, '16:20');
  await editGroup(groupId, { memberIds: sortedIds('reserve001') });
  const adapter = {
    query: (text, params) => db.query(text, params),
    transaction: async (handler) => {
      const client = await db.connect();
      try { await client.query('BEGIN'); const result = await handler(client); await client.query('COMMIT'); return result; }
      catch (error) { await client.query('ROLLBACK'); throw error; }
      finally { client.release(); }
    },
  };
  const { TrainingLifecycleService } = require('../dist/training-lifecycle.service');
  const { ScoringConfigService } = require('../dist/scoring-config.service');
  const lifecycle = new TrainingLifecycleService(adapter, new ScoringConfigService(adapter));
  await lifecycle.runDue();
  const saved = (await db.query('SELECT user_id,status FROM attendance_records WHERE session_id=$1', [session.id])).rows;
  assert.deepEqual(saved, [{ user_id: ids.retained001, status: 'PRESENT' }]);
  assert.ok((await request(`/attendance/sessions/${session.id}`)).session.finalizedAt);
  await lifecycle.runDue();
  assert.deepEqual(await participants(session.id), sortedIds('retained001'));
});

test('封存和删除沿用训练管理权限，需明确版本且只能从归档状态执行', async () => {
  const id = (await newGroup('生命周期状态校验', ['reserve001'])).id;
  const before = await group(id);
  for (const actor of ['', 'reserve001', 'logistics001', 'publicity001', 'visitor001']) {
    for (const [endpoint, method] of [[`/training-groups/${id}/seal`, 'PATCH'], [`/training-groups/${id}`, 'DELETE']]) {
      await request(endpoint, actor, method, { expectedRevision: 0 }, actor ? 403 : 401);
    }
  }
  for (const [endpoint, method] of [[`/training-groups/${id}/seal`, 'PATCH'], [`/training-groups/${id}`, 'DELETE']]) {
    for (const body of [{}, { expectedRevision: -1 }, { expectedRevision: '0' }]) {
      await request(endpoint, 'saber001', method, body, 400);
    }
    await request(endpoint, 'saber001', method, { expectedRevision: 0 }, 400);
    await request(endpoint, 'saber001', method, { expectedRevision: 1 }, 409);
  }
  for (const status of ['SEALED', 'DELETED']) {
    await request(`/training-groups/${id}`, 'saber001', 'PATCH', { expectedRevision: 0, status }, 400);
  }
  assert.deepEqual(await group(id), before);
  await editGroup(id, { status: 'ARCHIVED' });
  for (const [endpoint, method] of [[`/training-groups/${id}/seal`, 'PATCH'], [`/training-groups/${id}`, 'DELETE']]) {
    await request(endpoint, 'saber001', method, { expectedRevision: 0 }, 409);
  }
  await editGroup(id, { status: 'ACTIVE' });
  await request(`/training-groups/${id}/seal`, 'saber001', 'PATCH', { expectedRevision: 1 }, 409);
  assert.equal((await group(id)).status, 'ACTIVE');
});

test('封存保留资料和成员供查询导出，禁止任何小组写入、恢复、删除及新训练发布', async () => {
  const id = (await newGroup('只读封存备赛队', ['reserve001', 'retained001'])).id;
  await editGroup(id, { status: 'ARCHIVED' });
  const before = await group(id);
  await request(`/training-groups/${id}/seal`, 'saber001', 'PATCH', { expectedRevision: before.revision });
  const sealed = await group(id);
  assert.equal(sealed.status, 'SEALED'); assert.equal(sealed.revision, before.revision + 1);
  assert.deepEqual(sealed.members, before.members);
  assert.equal(sealed.name, before.name); assert.equal(sealed.description, before.description);
  assert.ok((await request('/training-groups/mine', 'reserve001')).some((item) => item.id === id && item.status === 'SEALED'));
  assert.ok(!(await request('/attendance/scheduling-context')).groups.some((item) => item.id === id));
  assert.ok((await request('/reports/members/options')).groups.some((item) => item.id === id && item.status === 'SEALED'));
  const exported = await request('/reports/members/preview', 'command001', 'POST', { fields: ['displayName'], scopeType: 'COMPETITION_GROUP', scopeId: id });
  assert.equal(exported.count, 2);
  for (const changes of [{ name: '绕过封存改名' }, { description: '绕过封存改说明' }, { memberIds: [] }, { status: 'ACTIVE' }, { status: 'ARCHIVED' }, { status: 'ACTIVE', memberIds: [] }]) {
    await request(`/training-groups/${id}`, 'saber001', 'PATCH', { expectedRevision: sealed.revision, ...changes }, 400);
  }
  await request(`/training-groups/${id}/seal`, 'saber001', 'PATCH', { expectedRevision: sealed.revision }, 400);
  await request(`/training-groups/${id}`, 'saber001', 'DELETE', { expectedRevision: sealed.revision }, 400);
  await request('/training-groups', 'saber001', 'POST', { name: before.name, memberIds: [] }, 409);
  await request('/attendance/sessions/preview', 'saber001', 'POST', groupSession(id, 96), 400);
  await request('/attendance/sessions', 'saber001', 'POST', groupSession(id, 96), 400);
  assert.deepEqual(await group(id), sealed);
  const audit = (await db.query("SELECT action,details FROM audit_logs WHERE entity_id=$1 AND action='training.group.seal'", [id])).rows;
  assert.equal(audit.length, 1); assert.equal(audit[0].details.previous.status, 'ARCHIVED');
});

test('删除重复小组后退出目录、本人小组及人员导出，同名可重新创建且不能恢复已删小组', async () => {
  const name = '误创建重复备赛队';
  const id = (await newGroup(name, ['reserve001'])).id;
  await editGroup(id, { status: 'ARCHIVED' });
  const revision = (await group(id)).revision;
  await request(`/training-groups/${id}`, 'saber001', 'DELETE', { expectedRevision: revision });
  assert.equal(await group(id), undefined);
  assert.ok(!(await request('/training-groups/mine', 'reserve001')).some((item) => item.id === id));
  assert.ok(!(await request('/reports/members/options')).groups.some((item) => item.id === id));
  await request('/reports/members/preview', 'command001', 'POST', { fields: ['displayName'], scopeType: 'COMPETITION_GROUP', scopeId: id }, 400);
  const exported = await request('/reports/members/preview', 'command001', 'POST', { fields: ['groupNames'], scopeType: 'COMPETITION_GROUP', scopeId: groupIds.b });
  assert.ok(exported.sample.every((row) => !row.groupNames?.includes(name)));
  await request(`/training-groups/${id}`, 'saber001', 'PATCH', { expectedRevision: revision + 1, status: 'ACTIVE' }, 404);
  await request(`/training-groups/${id}`, 'saber001', 'DELETE', { expectedRevision: revision + 1 }, 404);
  await request(`/training-groups/${id}/seal`, 'saber001', 'PATCH', { expectedRevision: revision + 1 }, 404);
  await request('/attendance/sessions/preview', 'saber001', 'POST', groupSession(id, 97), 400);
  const newId = (await newGroup(name, ['retained001'])).id;
  assert.notEqual(newId, id); assert.equal((await group(newId)).status, 'ACTIVE');
  assert.equal((await db.query("SELECT COUNT(*)::int AS count FROM audit_logs WHERE entity_id=$1 AND action='training.group.delete'", [id])).rows[0].count, 1);
});

test('删除有训练引用的小组保留已发布名单、训练、请假、考勤和计分原始数据', async () => {
  async function snapshot() {
    const tables = ['users', 'training_sessions', 'leave_requests', 'attendance_records', 'score_events'];
    const result = {};
    for (const table of tables) result[table] = (await db.query(`SELECT to_jsonb(record) AS record FROM ${table} record ORDER BY id`)).rows;
    result.participants = (await db.query('SELECT * FROM training_session_participants ORDER BY session_id,user_id')).rows;
    return result;
  }
  const before = await snapshot();
  const sessions = before.training_sessions.filter((row) => row.record.target_group_id === groupIds.b);
  assert.ok(sessions.length > 0);
  const savedParticipants = await participants(sessions[0].record.id);
  await editGroup(groupIds.b, { status: 'ARCHIVED' });
  await request(`/training-groups/${groupIds.b}`, 'command001', 'DELETE', { expectedRevision: (await group(groupIds.b)).revision });
  assert.equal(await group(groupIds.b), undefined);
  assert.deepEqual(await snapshot(), before);
  assert.deepEqual(await participants(sessions[0].record.id), savedParticipants);
  const history = await request('/attendance/sessions/history');
  assert.ok(history.some((item) => item.targetGroupId === groupIds.b && item.targetGroupName === '校赛备赛队'));
});

test('封存和删除并发时仅一项生效，小组状态和审计不会重复写入', async () => {
  const id = (await newGroup('并发生命周期备赛队', [])).id;
  await editGroup(id, { status: 'ARCHIVED' });
  const expectedRevision = (await group(id)).revision;
  const responses = await Promise.all([['PATCH', `/training-groups/${id}/seal`], ['DELETE', `/training-groups/${id}`]].map(async ([method, endpoint]) => {
    const response = await fetch(base + endpoint, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokens.saber001}` }, body: JSON.stringify({ expectedRevision }), signal: AbortSignal.timeout(15000) });
    return { status: response.status, body: await response.json() };
  }));
  assert.equal(responses.filter((item) => item.status === 200).length, 1);
  assert.ok(responses.filter((item) => item.status !== 200).every((item) => [400,404,409].includes(item.status)));
  const row = (await db.query('SELECT status,revision FROM competition_groups WHERE id=$1', [id])).rows[0];
  assert.ok(['SEALED', 'DELETED'].includes(row.status)); assert.equal(row.revision, expectedRevision + 1);
  assert.equal((await db.query("SELECT COUNT(*)::int AS count FROM audit_logs WHERE entity_id=$1 AND action IN ('training.group.seal','training.group.delete')", [id])).rows[0].count, 1);
});

test('非当前学期和只读学期不能封存或删除，原有小组保持不变', async () => {
  const otherId = (await db.query("SELECT cg.id FROM competition_groups cg JOIN semesters s ON s.id=cg.semester_id WHERE s.is_active=FALSE LIMIT 1")).rows[0].id;
  for (const [endpoint, method] of [[`/training-groups/${otherId}/seal`, 'PATCH'], [`/training-groups/${otherId}`, 'DELETE']]) {
    await request(endpoint, 'saber001', method, { expectedRevision: 0 }, 404);
  }
  const id = (await newGroup('只读学期保留小组', [])).id;
  await editGroup(id, { status: 'ARCHIVED' });
  const before = await group(id);
  await db.query("UPDATE semesters SET status='REVIEW' WHERE id=$1", [semesterId]);
  try {
    await request(`/training-groups/${id}/seal`, 'command001', 'PATCH', { expectedRevision: before.revision }, 400);
    await request(`/training-groups/${id}`, 'command001', 'DELETE', { expectedRevision: before.revision }, 400);
    assert.deepEqual(await group(id), before);
  } finally { await db.query("UPDATE semesters SET status='ACTIVE' WHERE id=$1", [semesterId]); }
});
