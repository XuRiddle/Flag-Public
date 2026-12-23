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
const databaseName = `flag_training_test_${Date.now()}_${randomBytes(3).toString('hex')}`;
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
  originalLeaves = (await db.query('SELECT to_jsonb(lr) AS record FROM leave_requests lr ORDER BY id')).rows;
});

after(async () => {
  if (server && server.exitCode === null && !server.signalCode) { const exited = once(server, 'exit'); server.kill(); await exited; }
  if (db) await db.end();
  if (created) {
    assert.match(databaseName, /^flag_training_test_[0-9]+_[a-f0-9]{6}$/);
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
test('默认小训21:15、大训18:30和三五日；特殊训练0分且禁用，发布与设置权限独立', async () => {
  const value = await config();
  assert.equal(value.defaults.smallTime, '21:15'); assert.equal(value.defaults.largeTime, '18:30');
  assert.deepEqual(value.defaults.weekdays, [3,5,0]);
  assert.deepEqual(value.defaults.specialLeavePenalty, { reserve: 0, other: 0 });
  assert.deepEqual(value.defaults.enabledPeriods, ['WEEKDAY','WEEKEND']);
  await request('/scoring/training-config','visitor001','GET',undefined,403);
  for (const actor of ['visitor001','saber001','reserve001']) await request(`/scoring/training-config/${semesterId}`,actor,'PATCH',{ expectedVersion:value.version,defaults:value.defaults,penalties:value.penalties },403);
  for (const actor of ['command001','saber001']) await request('/attendance/sessions',actor,'POST',single(day(5),'SPECIAL'),400);
  for (const actor of ['visitor001','reserve001']) await request('/attendance/sessions',actor,'POST',single(day(5)),403);
});
test('训练设置分别保存两类身份扣分，拒绝非数字、陈旧版本及非法开关', async () => {
  const value = await config();
  for (const invalid of ['2',null,-1,0.001]) {
    const copy = structuredClone(value); copy.defaults.specialLeavePenalty.reserve = invalid;
    await request(`/scoring/training-config/${semesterId}`,'command001','PATCH',{ expectedVersion:copy.version,defaults:copy.defaults,penalties:copy.penalties },400);
  }
  value.defaults.enabledPeriods.push('SPECIAL'); value.defaults.specialLeavePenalty = { reserve: 7.5, other: 2.5 };
  value.penalties.WEEKDAY_LEAVE = { reserve:4.5,other:1.5 }; value.penalties.WEEKEND_LEAVE = { reserve:6.5,other:3.5 };
  await saveConfig(value);
  await request(`/scoring/training-config/${semesterId}`,'command001','PATCH',{ expectedVersion:value.version,defaults:value.defaults,penalties:value.penalties },409);
  const saved = await config(); assert.deepEqual(saved.defaults.specialLeavePenalty, { reserve:7.5,other:2.5 });
});
test('每个星期的类型和时间独立落库，周三可发大训、周日可发特殊训练，重复发布跳过', async () => {
  const plan = batch();
  const preview = await request('/attendance/sessions/batch-preview','saber001','POST',plan);
  assert.equal(preview.createCount, 3);
  assert.deepEqual(preview.items.map((item) => [item.trainingPeriod,item.scheduledTime]), [['WEEKEND','18:30'],['WEEKDAY','21:15'],['SPECIAL','16:45']]);
  const result = await request('/attendance/sessions/batch','saber001','POST',{ ...plan,expectedPolicyVersion:preview.policyVersion });
  assert.equal(result.created, 3);
  const rows = (await db.query(`SELECT id,training_period,TO_CHAR(session_date,'YYYY-MM-DD') AS date,TO_CHAR(scheduled_at AT TIME ZONE 'Asia/Shanghai','HH24:MI') AS time,leave_rule_snapshot FROM training_sessions WHERE name=$1 ORDER BY session_date`, [plan.name])).rows;
  assert.deepEqual(rows.map((row) => [row.training_period,row.time]), [['WEEKEND','18:30'],['WEEKDAY','21:15'],['SPECIAL','16:45']]);
  for (const row of rows) published[row.training_period] = row;
  assert.equal((await request('/attendance/sessions/batch','saber001','POST',plan)).created, 0);
  await request('/attendance/sessions','command001','POST',single(rows[0].date),409);
  for (const bad of [{ ...plan,weekdayPlans:[plan.weekdayPlans[0]] }, { ...plan,weekdayPlans:[plan.weekdayPlans[0],plan.weekdayPlans[0],plan.weekdayPlans[2]] }, { ...plan,weekdayPlans:[{ ...plan.weekdayPlans[0],scheduledTime:'25:00' },...plan.weekdayPlans.slice(1)] }]) await request('/attendance/sessions/batch-preview','saber001','POST',bad,400);
});
test('预览之后配置变化必须重新预览；禁用开关也阻止管理员与旧版批量请求', async () => {
  const plan = { ...batch(),startDate:day(40),endDate:day(46) };
  const preview = await request('/attendance/sessions/batch-preview','saber001','POST',plan);
  const value = await config(); value.defaults.enabledPeriods = ['WEEKEND']; await saveConfig(value);
  await request('/attendance/sessions/batch','saber001','POST',{ ...plan,expectedPolicyVersion:preview.policyVersion },409);
  await request('/attendance/sessions','command001','POST',single(day(8)),400);
  await request('/attendance/sessions/batch','command001','POST',plan,400);
  await request('/attendance/sessions/batch','saber001','POST',{ name:'旧版禁用检查',startDate:weekStart,endDate:weekDay(6),weekdays:[3],scheduledTime:'21:15', endTime: '22:15' },400);
  assert.equal((await db.query('SELECT count(*)::int count FROM training_sessions WHERE session_date BETWEEN $1 AND $2',[day(40),day(46)])).rows[0].count,0);
});
test('停用类型不影响既有场次请假，发布后修改分值按当前制度及队员身份计分', async () => {
  const value = await config(); value.defaults.specialLeavePenalty = { reserve:90,other:80 }; value.penalties.WEEKEND_LEAVE.reserve = 99; await saveConfig(value);
  const options = await request('/leaves/training-options','reserve001');
  assert.ok(options.some((item) => item.id === published.SPECIAL.id));
  for (const [actor,expected] of [['reserve001',-90],['captain001',-80]]) {
    const leave = await request('/leaves',actor,'POST',{ trainingSessionId:published.SPECIAL.id,leaveType:'PRIVATE',reason:'核验已发布场次按新制度计分' });
    await request(`/leaves/${leave.id}/review`,'command001','PATCH',{ status:'APPROVED' });
    const row = (await db.query('SELECT training_period,training_session_id FROM leave_requests WHERE id=$1',[leave.id])).rows[0];
    assert.equal(row.training_period,'SPECIAL'); assert.equal(row.training_session_id,published.SPECIAL.id);
    assert.equal(Number((await db.query('SELECT score_points FROM attendance_records WHERE session_id=$1 AND user_id=$2',[published.SPECIAL.id,ids[actor]])).rows[0].score_points),expected);
    assert.equal((await db.query("SELECT 1 FROM score_events WHERE source_type='leave_request' AND source_id=$1",[leave.id])).rowCount,0);
  }
  const large = await request('/leaves','reserve001','POST',{ trainingSessionId:published.WEEKEND.id,leaveType:'PRIVATE',reason:'周三大训练按大训扣分' });
  await request(`/leaves/${large.id}/review`,'command001','PATCH',{ status:'APPROVED' });
  assert.equal(Number((await db.query('SELECT score_points FROM attendance_records WHERE session_id=$1 AND user_id=$2',[published.WEEKEND.id,ids.reserve001])).rows[0].score_points),-99);
  assert.ok(!(await request('/leaves/training-options','reserve001')).some((item) => item.id === published.SPECIAL.id));
});
test('新请假必须关联真实有效场次，允许补交并拒绝日期伪造、关闭、封账、取消、任务及跨学期场次', async () => {
  const body = { leaveType:'PRIVATE',reason:'非法场次请假检查' };
  await request('/leaves','reserve001','POST',{ ...body,trainingDate:day(9) },400);
  await request('/leaves','reserve001','POST',{ ...body,trainingSessionId:randomUUID() },400);
  await request('/leaves','reserve001','POST',{ ...body,trainingSessionId:published.WEEKDAY.id,trainingDate:day(9) },400);
  const task = await request('/attendance/sessions','command001','POST',{ name:'任务不可作训练请假',sessionType:'TASK',taskSize:'SMALL',participantIds:[ids.reserve001],sessionDate:day(9),scheduledTime:'18:30', endTime: '19:30' });
  const past = await request('/attendance/sessions','command001','POST',single(day(-2),'WEEKEND'));
  const cancelled = await request('/attendance/sessions','command001','POST',single(day(10),'WEEKEND'));
  await request(`/attendance/sessions/${cancelled.id}/cancel`,'command001','POST',{ reason:'取消测试场次' });
  assert.ok((await request('/leaves/training-options','reserve001')).some((item) => item.id === past.id));
  const late = await request('/leaves','reserve001','POST',{ ...body,trainingSessionId:past.id });
  await request(`/leaves/${late.id}/review`,'command001','PATCH',{ status:'APPROVED' });
  assert.equal((await db.query('SELECT status FROM attendance_records WHERE session_id=$1 AND user_id=$2',[past.id,ids.reserve001])).rows[0].status,'LEAVE_APPROVED');
  const closed = await request('/attendance/sessions','command001','POST',single(day(11),'WEEKEND'));
  const finalized = await request('/attendance/sessions','command001','POST',single(day(12),'WEEKEND'));
  await db.query("UPDATE training_sessions SET status='CLOSED',closed_at=NOW() WHERE id=$1",[closed.id]);
  await db.query("UPDATE training_sessions SET status='CLOSED',closed_at=NOW(),finalized_at=NOW() WHERE id=$1",[finalized.id]);
  const options = await request('/leaves/training-options','reserve001');
  for (const id of [task.id,closed.id,finalized.id,cancelled.id]) {
    assert.ok(!options.some((item) => item.id === id));
    await request('/leaves','reserve001','POST',{ ...body,trainingSessionId:id },400);
  }
  const otherSemester = (await db.query("INSERT INTO semesters(name,starts_on,ends_on,is_active,status) VALUES('其他学期',$1,$2,FALSE,'DRAFT') RETURNING id",[day(1),day(99)])).rows[0].id;
  const outside = (await db.query("INSERT INTO training_sessions(semester_id,name,session_type,session_date,training_period) VALUES($1,'其他学期训练','TRAINING',$2,'WEEKDAY') RETURNING id",[otherSemester,day(11)])).rows[0].id;
  await request('/leaves','reserve001','POST',{ ...body,trainingSessionId:outside },400);
  assert.deepEqual((await db.query('SELECT to_jsonb(lr) AS record FROM leave_requests lr WHERE id=ANY($1::uuid[]) ORDER BY id',[originalLeaves.map((row) => row.record.id)])).rows, originalLeaves);
});

const deletionBody = (preview) => ({ revision: preview.revision, confirmation: preview.sessionType === 'TASK' ? '删除任务' : '删除训练' });
const deletionPreview = (id, actor = 'command001') => request(`/attendance/sessions/${id}/deletion-preview`, actor);
const removeTraining = (id, preview, actor = 'command001', expected = 200) => request(`/attendance/sessions/${id}`, actor, 'DELETE', deletionBody(preview), expected);
async function createTraining(offset) {
  return request('/attendance/sessions', 'saber001', 'POST', single(day(offset), 'WEEKEND'));
}
async function createLeave(sessionId, actor = 'reserve001', status = 'PENDING', leaveType = 'PRIVATE') {
  const leave = await request('/leaves', actor, 'POST', { trainingSessionId: sessionId, leaveType, reason: '删除训练隔离测试' });
  if (status !== 'PENDING') await request(`/leaves/${leave.id}/review`, 'command001', 'PATCH', { status, reviewNote: '隔离测试审批' });
  return leave.id;
}
async function sourceNet(sourceIds) {
  return Number((await db.query('SELECT COALESCE(SUM(points),0)::text AS net FROM score_events WHERE source_id=ANY($1::uuid[])', [sourceIds])).rows[0].net);
}
async function rawDelete(id, preview) {
  const response = await fetch(`${base}/attendance/sessions/${id}`, { method: 'DELETE',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokens.command001}` },
    body: JSON.stringify(deletionBody(preview)), signal: AbortSignal.timeout(15000) });
  return { status: response.status, body: await response.json() };
}

test('删除训练沿用实时训练管理权限，拒绝未确认、错误场次类型和非法编号', async () => {
  const value = await config(); value.penalties.WEEKEND_LEAVE = { reserve: 6.5, other: 3.5 }; await saveConfig(value);
  const training = await createTraining(50), preview = await deletionPreview(training.id, 'saber001');
  for (const actor of ['reserve001', 'captain001', 'logistics001', 'visitor001']) {
    await request(`/attendance/sessions/${training.id}/deletion-preview`, actor, 'GET', undefined, 403);
    await removeTraining(training.id, preview, actor, 403);
  }
  for (const body of [{}, { revision: preview.revision }, { ...deletionBody(preview), confirmation: '删除' },
    { ...deletionBody(preview), confirmation: '删除任务' }, { ...deletionBody(preview), revision: 'invalid' }]) {
    await request(`/attendance/sessions/${training.id}`, 'command001', 'DELETE', body, 400);
  }
  await request('/attendance/sessions/not-a-uuid/deletion-preview', 'command001', 'GET', undefined, 400);
  await request('/attendance/sessions/not-a-uuid', 'command001', 'DELETE', deletionBody(preview), 400);
  await db.query("UPDATE member_position_assignments SET ended_at=NOW() WHERE user_id=$1 AND semester_id=$2 AND position_code='SABER_BEARER' AND ended_at IS NULL", [ids.saber001, semesterId]);
  try { await removeTraining(training.id, preview, 'saber001', 403); }
  finally { await db.query("UPDATE member_position_assignments SET ended_at=NULL WHERE user_id=$1 AND semester_id=$2 AND position_code='SABER_BEARER'", [ids.saber001, semesterId]); }
  const result = await removeTraining(training.id, preview, 'saber001');
  assert.equal(result.deletedLeaves, 0); assert.equal(result.leaveRefundPoints, undefined);
  await removeTraining(training.id, preview, 'saber001', 404);
});

test('彻底抹除未封账任务清理发布名单、考勤和已读标记，保留同日旧版训练请假', async () => {
  const training = await createTraining(13);
  const leaveId = await createLeave(training.id);
  await db.query('UPDATE leave_requests SET training_session_id=NULL WHERE id=$1', [leaveId]);
  const task = await request('/attendance/sessions', 'command001', 'POST', {
    name: '任务抹除隔离验收', sessionType: 'TASK', taskSize: 'SMALL', sessionDate: day(13),
    participantIds: [ids.reserve001, ids.logistics001], scheduledTime: '07:00', endTime: '08:00',
  });
  const endpoint = `/attendance/sessions/${task.id}`;
  const records = [{ userId: ids.reserve001, status: 'PRESENT' }, { userId: ids.logistics001, status: 'ABSENT' }];
  await saveRecords(task.id, records, { closeSession: true });
  const attendance = (await db.query('SELECT id FROM attendance_records WHERE session_id=$1', [task.id])).rows;
  const marker = `attendance:${attendance[0].id}:recorded-PRESENT:test`;
  await db.query('INSERT INTO notification_reads(user_id,item_key) VALUES($1,$2)', [ids.reserve001, marker]);
  const preview = await deletionPreview(task.id);
  assert.equal(preview.sessionType, 'TASK'); assert.equal(preview.taskSize, 'SMALL');
  assert.equal(preview.participantCount, 2); assert.equal(preview.attendanceCount, 2); assert.equal(preview.leaveCount, 0);
  assert.equal(preview.pendingReward, 1); assert.equal(preview.pendingDeduction, 1);
  const limited = await deletionPreview(task.id, 'saber001');
  assert.equal(limited.participantCount, 2);
  assert.equal(limited.pendingReward, undefined); assert.equal(limited.pendingDeduction, undefined);
  await request(`${endpoint}/deletion-preview`, 'reserve001', 'GET', undefined, 403);
  await request(endpoint, 'reserve001', 'DELETE', deletionBody(preview), 403);
  await request(endpoint, 'command001', 'DELETE', { ...deletionBody(preview), confirmation: '删除训练' }, 400);

  await saveRecords(task.id, [{ ...records[0], notes: '已更新考勤备注' }]);
  await request(endpoint, 'command001', 'DELETE', deletionBody(preview), 409);
  const result = await request(endpoint, 'command001', 'DELETE', deletionBody(await deletionPreview(task.id)));
  assert.equal(result.deletedParticipants, 2); assert.equal(result.deletedAttendance, 2);
  await request(endpoint, 'command001', 'GET', undefined, 404);
  await request(`${endpoint}/deletion-preview`, 'command001', 'GET', undefined, 404);
  for (const table of ['training_session_participants', 'attendance_records']) {
    assert.equal((await db.query(`SELECT 1 FROM ${table} WHERE session_id=$1`, [task.id])).rowCount, 0);
  }
  assert.equal((await db.query('SELECT 1 FROM notification_reads WHERE item_key=$1', [marker])).rowCount, 0);
  assert.equal((await db.query('SELECT 1 FROM score_events WHERE source_id=ANY($1::uuid[])', [attendance.map((row) => row.id)])).rowCount, 0);
  assert.equal((await db.query('SELECT 1 FROM leave_requests WHERE id=$1', [leaveId])).rowCount, 1);
  const audit = (await db.query("SELECT details FROM audit_logs WHERE action='attendance.session.delete' AND entity_id=$1", [task.id])).rows;
  assert.equal(audit.length, 1); assert.equal(audit[0].details.sessionType, 'TASK');
});

test('删除全部状态请假、销假及考勤，按原流水返分并保留其他训练和手工计分', async () => {
  const training = await createTraining(51), other = await createTraining(52);
  const before = (await request('/scoring/summary')).members.find((row) => row.id === ids.reserve001);
  const approved = await createLeave(training.id, 'reserve001', 'APPROVED');
  const zero = await createLeave(training.id, 'captain001', 'APPROVED', 'PUBLIC');
  const pending = await createLeave(training.id, 'saber001');
  const rejected = await createLeave(training.id, 'logistics001', 'REJECTED');
  const cancelled = await createLeave(training.id, 'publicity001');
  await request(`/leaves/${cancelled}/cancel`, 'publicity001', 'PATCH');
  await request(`/leaves/${approved}/cancellation-request`, 'reserve001', 'POST');
  const cancellation = (await db.query('SELECT id FROM leave_cancellation_requests WHERE leave_request_id=$1', [approved])).rows[0].id;
  const otherLeave = await createLeave(other.id, 'reserve001', 'APPROVED');
  const otherNet = await sourceNet([otherLeave]);
  for (const status of ['UNEXCUSED_LATE', 'ABSENT']) await request(`/attendance/sessions/${training.id}/records`, 'saber001', 'PUT', { records: [{ userId: ids.logistics001, status }] });
  const attendanceIds = (await db.query('SELECT id FROM attendance_records WHERE session_id=$1', [training.id])).rows.map((row) => row.id);
  const manual = (await db.query(`INSERT INTO score_events(user_id,semester_id,source_type,event_type,points,description,policy_version,occurred_on)
    VALUES($1,$2,'manual_event','BONUS',3,'保留手工计分','test-policy',$3) RETURNING id`, [ids.reserve001,semesterId,day(51)])).rows[0].id;
  await db.query(`INSERT INTO notification_reads(user_id,item_key) VALUES($1,$2),($1,$3)`, [ids.command001, `leave:${approved}:APPROVED:test`, `leave-cancellation:${cancellation}:PENDING:test`]);
  // Exercise compatibility with original immediate-posting records as well as new pending records.
  await db.query(`INSERT INTO score_events(user_id,semester_id,source_type,source_id,event_type,points,description,policy_version,occurred_on)
    VALUES($1,$2,'leave_request',$3,'TRAINING_LEAVE',-6.5,'旧版扣分','legacy-rule',$4),
          ($5,$2,'attendance_record',$6,'ABSENT',-6,'旧版考勤扣分','legacy-rule',$4)`,
  [ids.reserve001,semesterId,approved,day(51),ids.logistics001,(await db.query('SELECT id FROM attendance_records WHERE session_id=$1 AND user_id=$2',[training.id,ids.logistics001])).rows[0].id]);
  const preview = await deletionPreview(training.id);
  assert.equal(preview.pendingDeduction,16);
  assert.equal(preview.leaveCount, 5); assert.equal(preview.cancellationCount, 1); assert.equal(preview.attendanceCount, 3);
  const sourceIds = [approved,zero,pending,rejected,cancelled,...attendanceIds];
  assert.equal(preview.leaveRefundPoints + preview.attendanceRefundPoints, -(await sourceNet(sourceIds)));
  assert.ok(preview.leaveRefundPoints > 0); assert.ok(preview.attendanceRefundPoints > 0);
  const result = await removeTraining(training.id, preview);
  assert.equal(result.deletedLeaves, 5); assert.equal(result.deletedCancellations, 1); assert.equal(result.deletedAttendance, 3);
  assert.equal(await sourceNet(sourceIds), 0); assert.equal(await sourceNet([otherLeave]), otherNet);
  for (const [table, column, value] of [
    ['training_sessions','id',training.id], ['attendance_records','session_id',training.id],
    ['leave_requests','training_session_id',training.id], ['leave_request_approvers','leave_request_id',approved],
    ['leave_cancellation_requests','leave_request_id',approved], ['leave_cancellation_request_approvers','cancellation_request_id',cancellation],
  ]) assert.equal((await db.query(`SELECT count(*)::int AS count FROM ${table} WHERE ${column}=$1`, [value])).rows[0].count, 0);
  assert.equal((await db.query('SELECT points::int AS points FROM score_events WHERE id=$1', [manual])).rows[0].points, 3);
  assert.equal((await db.query("SELECT count(*)::int AS count FROM notification_reads WHERE split_part(item_key, ':', 2)=ANY($1::text[])", [[approved,cancellation]])).rows[0].count, 0);
  const after = (await request('/scoring/summary')).members.find((row) => row.id === ids.reserve001);
  assert.equal(after.score, before.score + otherNet + 3);
  assert.ok(!(await request('/attendance/sessions')).some((row) => row.id === training.id));
  assert.ok(!(await request('/leaves/training-options','reserve001')).some((row) => row.id === training.id));
  assert.ok(!(await request('/leaves','reserve001')).some((row) => row.id === approved));
  const inbox = await request('/inbox','command001');
  assert.ok(!inbox.items.some((row) => row.key.includes(approved) || row.key.includes(cancellation)));
  const audit = (await db.query("SELECT details FROM audit_logs WHERE action='attendance.session.delete' AND entity_id=$1", [training.id])).rows;
  assert.equal(audit.length, 1); assert.equal(audit[0].details.leaveRefundPoints, preview.leaveRefundPoints);
  const reversals = (await db.query(`SELECT e.points,original.points AS original_points,e.policy_version,original.policy_version AS original_version
    FROM score_events e JOIN score_events original ON original.id=e.reversed_event_id
    WHERE e.source_type='session_deletion' AND e.source_id=ANY($1::uuid[])`, [sourceIds])).rows;
  for (const row of reversals) { assert.equal(Number(row.points), -Number(row.original_points)); assert.equal(row.policy_version, row.original_version); }
});

test('已批准销假和已取消训练删除时不重复返分', async () => {
  for (const [offset, mode] of [[53, 'leave'], [54, 'session']]) {
    const training = await createTraining(offset), leave = await createLeave(training.id, 'reserve001', 'APPROVED');
    await request(`/leaves/${leave}/cancellation-request`, 'reserve001', 'POST');
    if (mode === 'leave') {
      const cancellation = (await db.query('SELECT id FROM leave_cancellation_requests WHERE leave_request_id=$1', [leave])).rows[0].id;
      await request(`/leaves/cancellation-requests/${cancellation}/review`, 'command001', 'PATCH', { status: 'APPROVED' });
    } else await request(`/attendance/sessions/${training.id}/cancel`, 'saber001', 'POST', { reason: '隔离测试取消' });
    assert.equal(await sourceNet([leave]), 0);
    const preview = await deletionPreview(training.id);
    assert.equal(preview.leaveCount, 1); assert.equal(preview.cancellationCount, 1); assert.equal(preview.leaveRefundPoints, 0);
    await removeTraining(training.id, preview);
    assert.equal(await sourceNet([leave]), 0);
    assert.equal((await db.query("SELECT count(*)::int AS count FROM score_events WHERE source_type='session_deletion' AND source_id=$1", [leave])).rows[0].count, 0);
  }
});

test('旧版请假按唯一训练日期匹配，兼容历史类型错误，保留其他学期及明确关联其他场次的记录', async () => {
  const training = await createTraining(55), linked = await createLeave(training.id, 'reserve001', 'APPROVED');
  await db.query("UPDATE leave_requests SET training_session_id=NULL,leave_rule_snapshot=NULL,training_period='WEEKDAY' WHERE id=$1", [linked]);
  const otherSemester = (await db.query("SELECT id FROM semesters WHERE name='其他学期'")).rows[0].id;
  const differentType = (await db.query(`INSERT INTO leave_requests(user_id,semester_id,leave_type,training_date,training_period,reason)
    VALUES($1,$2,'PRIVATE',$3,'WEEKDAY','其他学期请假保留') RETURNING id`, [ids.captain001,otherSemester,day(55)])).rows[0].id;
  const otherSession = (await db.query(`INSERT INTO training_sessions(semester_id,name,session_type,session_date,training_period,status)
    VALUES($1,'旧版其他场次','TRAINING',$2,'WEEKEND','CANCELLED') RETURNING id`, [semesterId,day(55)])).rows[0].id;
  const otherLinked = (await db.query(`INSERT INTO leave_requests(user_id,semester_id,leave_type,training_date,training_period,reason,training_session_id)
    VALUES($1,$2,'PRIVATE',$3,'WEEKEND','明确关联其他场次', $4) RETURNING id`, [ids.saber001,semesterId,day(55),otherSession])).rows[0].id;
  const preview = await deletionPreview(training.id);
  assert.equal(preview.leaveCount, 1); assert.equal(preview.leaveRefundPoints, 0); assert.equal(preview.pendingDeduction, 6.5);
  await removeTraining(training.id, preview);
  assert.equal(await sourceNet([linked]), 0);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM leave_requests WHERE id=ANY($1::uuid[])', [[differentType,otherLinked]])).rows[0].count, 2);
});

test('同日有多场有效训练时不误删归属不明确的旧请假，明确关联的请假仍按编号删除', async () => {
  const training = await createTraining(63), legacy = await createLeave(training.id, 'reserve001', 'APPROVED');
  const linked = await createLeave(training.id, 'captain001', 'APPROVED');
  await db.query('UPDATE leave_requests SET training_session_id=NULL WHERE id=$1', [legacy]);
  const other = (await db.query(`INSERT INTO training_sessions(semester_id,name,session_type,session_date,training_period)
    VALUES($1,'旧版同日另一次训练','TRAINING',$2,'WEEKDAY') RETURNING id`, [semesterId,day(63)])).rows[0].id;
  const net = await sourceNet([legacy]), preview = await deletionPreview(training.id);
  assert.equal(preview.leaveCount, 1);
  await removeTraining(training.id, preview);
  assert.equal(await sourceNet([linked]), 0); assert.equal(await sourceNet([legacy]), net);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM leave_requests WHERE id=$1', [legacy])).rows[0].count, 1);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM training_sessions WHERE id=$1', [other])).rows[0].count, 1);
});

test('取消后同日重建的训练保留其请假及分数，旧版归属不明确的请假不误删', async () => {
  const cancelled = await createTraining(56);
  await request(`/attendance/sessions/${cancelled.id}/cancel`, 'saber001', 'POST', { reason: '隔离测试重建' });
  const replacement = await createTraining(56), linked = await createLeave(replacement.id, 'reserve001', 'APPROVED');
  await db.query('UPDATE leave_requests SET training_session_id=NULL WHERE id=$1', [linked]);
  const net = await sourceNet([linked]), preview = await deletionPreview(cancelled.id);
  assert.equal(preview.leaveCount, 0); assert.equal(preview.leaveRefundPoints, 0);
  await removeTraining(cancelled.id, preview);
  assert.equal(await sourceNet([linked]), net);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM leave_requests WHERE id=$1', [linked])).rows[0].count, 1);
});

test('删除前记录变化须重新预览，任一步失败会回滚请假、考勤、返分和训练', async () => {
  const training = await createTraining(57), oldPreview = await deletionPreview(training.id);
  const leave = await createLeave(training.id, 'reserve001', 'APPROVED');
  await removeTraining(training.id, oldPreview, 'command001', 409);
  const preview = await deletionPreview(training.id), net = await sourceNet([leave]);
  await db.query(`CREATE FUNCTION fail_training_delete_audit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.action='attendance.session.delete' THEN RAISE EXCEPTION 'Injected deletion audit failure'; END IF; RETURN NEW; END $$`);
  await db.query('CREATE TRIGGER fail_training_delete_audit BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION fail_training_delete_audit()');
  try {
    assert.equal((await rawDelete(training.id, preview)).status, 500);
    assert.equal((await deletionPreview(training.id)).revision, preview.revision);
    assert.equal(await sourceNet([leave]), net);
  } finally {
    await db.query('DROP TRIGGER fail_training_delete_audit ON audit_logs');
    await db.query('DROP FUNCTION fail_training_delete_audit()');
  }
  await removeTraining(training.id, preview); assert.equal(await sourceNet([leave]), 0);
});

async function concurrentWithSemesterLock(actions) {
  const gate = await db.connect();
  let pending;
  try {
    await gate.query('BEGIN'); await gate.query('SELECT id FROM semesters WHERE id=$1 FOR UPDATE', [semesterId]);
    pending = actions.map((action) => action());
    let waiting = 0;
    for (let attempt = 0; attempt < 100; attempt++) {
      waiting = (await db.query("SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname=$1 AND wait_event_type='Lock'", [databaseName])).rows[0].count;
      if (waiting >= actions.length) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(waiting >= actions.length, 'Concurrent writes must wait for the semester before locking dependent rows');
  } finally { await gate.query('ROLLBACK'); gate.release(); }
  return Promise.all(pending);
}

test('并发重复删除仅成功一次，审批与删除并发不会死锁或多返分', async () => {
  const training = await createTraining(58), leave = await createLeave(training.id, 'reserve001', 'APPROVED');
  const preview = await deletionPreview(training.id);
  const results = await concurrentWithSemesterLock([() => rawDelete(training.id, preview), () => rawDelete(training.id, preview)]);
  assert.deepEqual(results.map((row) => row.status).sort(), [200,404]);
  assert.equal(await sourceNet([leave]), 0);
  for (const [offset, mode] of [[59,'approval'],[60,'cancellation'],[61,'attendance'],[62,'creation']]) {
    const item = await createTraining(offset);
    const leaveId = mode === 'creation' ? null : await createLeave(item.id, 'reserve001', mode === 'cancellation' ? 'APPROVED' : 'PENDING');
    let route, method, body;
    if (mode === 'cancellation') {
      await request(`/leaves/${leaveId}/cancellation-request`, 'reserve001', 'POST');
      const cancellation = (await db.query('SELECT id FROM leave_cancellation_requests WHERE leave_request_id=$1', [leaveId])).rows[0].id;
      route = `/leaves/cancellation-requests/${cancellation}/review`; method = 'PATCH'; body = { status: 'APPROVED' };
    } else if (mode === 'attendance') {
      route = `/attendance/sessions/${item.id}/records`; method = 'PUT'; body = { records: [{ userId: ids.logistics001, status: 'ABSENT' }] };
    } else if (mode === 'creation') {
      route = '/leaves'; method = 'POST'; body = { trainingSessionId: item.id, leaveType: 'PRIVATE', reason: '并发新请假' };
    } else { route = `/leaves/${leaveId}/review`; method = 'PATCH'; body = { status: 'APPROVED' }; }
    const current = await deletionPreview(item.id);
    const result = await concurrentWithSemesterLock([
      () => rawDelete(item.id, current),
      async () => {
        const response = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokens[mode === 'creation' ? 'reserve001' : 'command001']}` }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
        return { status: response.status, body: await response.json() };
      },
    ]);
    assert.ok([200,409].includes(result[0].status), JSON.stringify(result));
    assert.ok([200,201,400,404].includes(result[1].status), JSON.stringify(result));
    if (result[0].status === 409) await removeTraining(item.id, await deletionPreview(item.id));
    if (leaveId) assert.equal(await sourceNet([leaveId]), 0);
    assert.equal((await db.query('SELECT count(*)::int AS count FROM leave_requests WHERE training_session_id=$1', [item.id])).rows[0].count, 0);
    assert.equal((await db.query('SELECT count(*)::int AS count FROM attendance_records WHERE session_id=$1', [item.id])).rows[0].count, 0);
  }
});

test('已过日期及已关闭训练可删除，封账和草稿学期不能删除，复核学期允许纠错', async () => {
  const training = await createTraining(-4);
  await request(`/attendance/sessions/${training.id}/records`, 'command001', 'PUT', { records: [{ userId: ids.reserve001, status: 'ABSENT' }], closeSession: true });
  const preview = await deletionPreview(training.id);
  try {
    for (const status of ['CLOSED','DRAFT']) {
      await db.query('UPDATE semesters SET status=$1 WHERE id=$2', [status,semesterId]);
      await request(`/attendance/sessions/${training.id}/deletion-preview`, 'command001', 'GET', undefined, 400);
      await removeTraining(training.id, preview, 'command001', 400);
    }
    await db.query("UPDATE semesters SET status='REVIEW' WHERE id=$1", [semesterId]);
    const current = await deletionPreview(training.id);
    assert.equal(current.attendanceRefundPoints, 0); assert.equal(current.pendingDeduction, 10);
    await removeTraining(training.id, current);
  } finally { await db.query("UPDATE semesters SET status='ACTIVE' WHERE id=$1", [semesterId]); }
  assert.deepEqual((await db.query('SELECT to_jsonb(lr) AS record FROM leave_requests lr WHERE id=ANY($1::uuid[]) ORDER BY id', [originalLeaves.map((row) => row.record.id)])).rows, originalLeaves);
});

const scoreOf = async (username) => (await request('/scoring/summary')).members.find((row)=>row.id===ids[username]);
const attendanceRow = async (sessionId, username) => (await db.query('SELECT * FROM attendance_records WHERE session_id=$1 AND user_id=$2',[sessionId,ids[username]])).rows[0];
async function saveRecords(sessionId, records, extra = {}, actor = 'command001', expected = 200) {
  const detail = await request(`/attendance/sessions/${sessionId}`);
  return request(`/attendance/sessions/${sessionId}/records`,actor,'PUT',{
    records,expectedRevision:detail.session.revision,...extra,
  },expected);
}

test('人工事假与病假保存为预扣分，重复保存和备注修改不重复扣分；通知只发给本人', async () => {
  const training = await createTraining(70), before = await scoreOf('reserve001');
  const records = [{userId:ids.reserve001,status:'LEAVE_PERSONAL'},{userId:ids.captain001,status:'LEAVE_SICK'}];
  await saveRecords(training.id,records);
  assert.equal(Number((await attendanceRow(training.id,'reserve001')).score_points),6.5 * -1);
  assert.equal(Number((await attendanceRow(training.id,'captain001')).score_points),0);
  const after = await scoreOf('reserve001');
  assert.equal(after.score,before.score); assert.equal(after.pendingDeduction,before.pendingDeduction + 6.5);
  const record = await attendanceRow(training.id,'reserve001');
  const notice = (await request('/inbox','reserve001')).items.find((item)=>item.entityId===record.id);
  assert.equal(notice.type,'ATTENDANCE'); assert.match(notice.description,/事假/); assert.doesNotMatch(notice.description,/预扣分|6\.5/); assert.equal(notice.isRead,false);
  assert.ok(!(await request('/inbox','logistics001')).items.some((item)=>item.entityId===record.id));
  await request('/inbox/read','reserve001','POST',{itemKeys:[notice.key]});
  await saveRecords(training.id,[{...records[0],notes:'补充说明，不改变分值'}]);
  await saveRecords(training.id,records);
  assert.equal((await scoreOf('reserve001')).pendingDeduction,after.pendingDeduction);
  assert.equal((await request('/inbox','reserve001')).items.find((item)=>item.entityId===record.id).isRead,true);
  assert.equal(await sourceNet([record.id]),0);
  await request(`/scoring/members/${ids.reserve001}/events`,'reserve001','GET',undefined,403);
  const events = await request(`/scoring/members/${ids.reserve001}/events`);
  assert.ok(events.some((event)=>event.id===record.id && event.isPending && event.points===-6.5));
  await saveRecords(training.id,[{userId:ids.reserve001,status:'LEAVE_SICK'}]);
  assert.equal((await scoreOf('reserve001')).pendingDeduction,before.pendingDeduction);
  assert.equal((await request('/inbox','reserve001')).items.find((item)=>item.entityId===record.id).isRead,false);
  await saveRecords(training.id,[{userId:ids.reserve001,status:'LEAVE_APPROVED'}],{},'command001',400);
  await saveRecords(training.id,records,{},'reserve001',403);
});

test('关闭后停止新请假但允许核对；封账才正式入账，关联记录及重复封账均被锁定', async () => {
  const training = await createTraining(71), before = await scoreOf('reserve001');
  const records = [{userId:ids.reserve001,status:'LEAVE_PERSONAL'}];
  await saveRecords(training.id,records,{finalizeSession:true},'command001',400);
  await saveRecords(training.id,records,{closeSession:true});
  await request('/leaves','captain001','POST',{trainingSessionId:training.id,leaveType:'SICK',reason:'关闭场次拒绝新申请'},400);
  await saveRecords(training.id,[{userId:ids.reserve001,status:'ABSENT'}]);
  assert.equal((await scoreOf('reserve001')).score,before.score);
  assert.equal((await scoreOf('reserve001')).pendingDeduction,before.pendingDeduction+10);
  const detail = await request(`/attendance/sessions/${training.id}`);
  const stale = detail.session.revision;
  await saveRecords(training.id,records);
  await saveRecords(training.id,records,{finalizeSession:true,expectedRevision:stale},'command001',409);
  await saveRecords(training.id,records,{finalizeSession:true});
  assert.ok(!(await request('/attendance/sessions')).some((item)=>item.id===training.id));
  const history = await request('/attendance/sessions/history');
  assert.ok(history.some((item)=>item.id===training.id && item.recordedCount>0 && item.semesterName));
  const after = await scoreOf('reserve001');
  assert.equal(after.score,before.score-6.5); assert.equal(after.pendingDeduction,before.pendingDeduction);
  const row = await attendanceRow(training.id,'reserve001');
  await db.query('UPDATE users SET is_active=FALSE WHERE id=$1',[ids.reserve001]);
  await db.query('UPDATE semester_memberships SET is_active=FALSE WHERE semester_id=$1 AND user_id=$2',[semesterId,ids.reserve001]);
  try {
    const archivedDetail = await request(`/attendance/sessions/${training.id}`);
    assert.equal(archivedDetail.members.find((item)=>item.id===ids.reserve001).attendanceStatus,'LEAVE_PERSONAL');
  } finally {
    await db.query('UPDATE users SET is_active=TRUE WHERE id=$1',[ids.reserve001]);
    await db.query('UPDATE semester_memberships SET is_active=TRUE WHERE semester_id=$1 AND user_id=$2',[semesterId,ids.reserve001]);
  }
  assert.equal(await sourceNet([row.id]),-6.5);
  const notice=(await request('/inbox','reserve001')).items.find((item)=>item.entityId===row.id);
  assert.match(notice.title,/封账/); assert.match(notice.description,/考勤已确认/); assert.doesNotMatch(notice.description,/扣分|6\.5/);
  for (const extra of [{},{finalizeSession:true}]) await saveRecords(training.id,records,extra,'command001',400);
  await request(`/attendance/sessions/${training.id}/cancel`,'command001','POST',{reason:'封账不能取消'},400);
  await request(`/attendance/sessions/${training.id}`,'command001','PATCH',{name:'封账不能编辑'},400);
  await request(`/attendance/sessions/${training.id}/deletion-preview`,'command001','GET',undefined,400);
  assert.equal((await db.query("SELECT COUNT(*)::int count FROM score_events WHERE source_type='attendance_record' AND source_id=$1",[row.id])).rows[0].count,1);
});

test('请假获批只预扣，人工核对可更正；待审请假或销假阻止封账，封账后不能销假', async () => {
  const training = await createTraining(72), before=await scoreOf('reserve001');
  const leave = await createLeave(training.id,'reserve001','APPROVED');
  assert.equal((await scoreOf('reserve001')).score,before.score);
  assert.equal((await scoreOf('reserve001')).pendingDeduction,before.pendingDeduction+6.5);
  const pending = await createLeave(training.id,'captain001');
  await request(`/attendance/sessions/${training.id}`,'command001','PATCH',{name:'已有请假禁止修改'},400);
  await saveRecords(training.id,[{userId:ids.reserve001,status:'PRESENT'}],{closeSession:true});
  assert.equal((await scoreOf('reserve001')).pendingDeduction,before.pendingDeduction);
  await saveRecords(training.id,[{userId:ids.reserve001,status:'LEAVE_APPROVED'}],{finalizeSession:true},'command001',400);
  assert.equal((await attendanceRow(training.id,'reserve001')).status,'PRESENT','failed seal must roll back edits');
  await request(`/leaves/${pending}/review`,'command001','PATCH',{status:'REJECTED',reviewNote:'测试驳回'});
  const cancellation=await request(`/leaves/${leave}/cancellation-request`,'reserve001','POST');
  const cr=(await db.query('SELECT id FROM leave_cancellation_requests WHERE leave_request_id=$1',[leave])).rows[0].id;
  await saveRecords(training.id,[{userId:ids.reserve001,status:'LEAVE_APPROVED'}],{finalizeSession:true},'command001',400);
  await request(`/leaves/cancellation-requests/${cr}/review`,'command001','PATCH',{status:'REJECTED',reviewNote:'训练仍需请假'});
  await saveRecords(training.id,[{userId:ids.reserve001,status:'LEAVE_APPROVED'}],{finalizeSession:true});
  assert.equal((await scoreOf('reserve001')).score,before.score-6.5);
  await request(`/leaves/${leave}/cancellation-request`,'reserve001','POST',undefined,400);
  await request(`/leaves/${leave}/review`,'command001','PATCH',{status:'REJECTED'},400);
  assert.equal((await request('/leaves','reserve001')).find((r)=>r.id===leave).canRequestCancellation,false);
});

test('普通取消允许已关闭、已有考勤和请假的场次，清除预扣并终止销假；之后可彻底抹除', async () => {
  const training=await createTraining(73), before=await scoreOf('reserve001');
  const leave=await createLeave(training.id,'reserve001','APPROVED');
  await request(`/leaves/${leave}/cancellation-request`,'reserve001','POST');
  await saveRecords(training.id,[{userId:ids.captain001,status:'ABSENT'}],{closeSession:true});
  const record=await attendanceRow(training.id,'reserve001');
  await request(`/attendance/sessions/${training.id}/cancel`,'command001','POST',{reason:'极端天气，取消训练'});
  const detail=await request(`/attendance/sessions/${training.id}`);
  assert.equal(detail.session.status,'CANCELLED');
  assert.equal(detail.session.cancellationReason,'极端天气，取消训练');
  assert.deepEqual(detail.members,[]);
  assert.ok(!(await request('/attendance/sessions')).some((row)=>row.id===training.id));
  assert.ok(!(await request('/attendance/sessions/history')).some((row)=>row.id===training.id));
  const archived=(await request('/attendance/sessions/cancelled','saber001')).find((row)=>row.id===training.id);
  assert.equal(archived.status,'CANCELLED');
  assert.equal(archived.cancellationReason,detail.session.cancellationReason);
  assert.equal(archived.cancelledByName,detail.session.cancelledByName);
  assert.equal(archived.cancelledAt,detail.session.cancelledAt);
  assert.equal(archived.finalizedAt,null);
  assert.equal((await scoreOf('reserve001')).score,before.score);
  assert.equal((await scoreOf('reserve001')).pendingDeduction,before.pendingDeduction);
  assert.equal((await db.query('SELECT status FROM leave_cancellation_requests WHERE leave_request_id=$1',[leave])).rows[0].status,'CANCELLED');
  const cancelledNotice=(await request('/inbox','reserve001')).items.find((r)=>r.entityId===record.id);
  assert.match(cancelledNotice.description,/已取消/); assert.doesNotMatch(cancelledNotice.description,/扣分|6\.5/);
  await removeTraining(training.id,await deletionPreview(training.id));
  assert.ok(!(await request('/inbox','reserve001')).items.some((r)=>r.entityId===record.id));
  assert.equal((await scoreOf('reserve001')).score,before.score);
});

test('取消存档跨学期包含训练和任务，沿用考勤读取权限且只返回取消记录', async () => {
  const oldSemester=(await db.query(`INSERT INTO semesters(name,starts_on,ends_on,status,is_active)
    VALUES('取消存档隔离学期',$1,$2,'CLOSED',FALSE) RETURNING id`,[day(-300),day(-100)])).rows[0].id;
  const old=(await db.query(`INSERT INTO training_sessions
    (semester_id,name,session_type,session_date,training_period,status,created_by,cancellation_reason,cancelled_by,cancelled_at)
    VALUES($1,'旧学期取消训练','TRAINING',$2,'WEEKEND','CANCELLED',$3,'旧取消记录仍可追溯',$3,NOW()) RETURNING id`,
  [oldSemester,day(-200),ids.command001])).rows[0].id;
  const task=(await db.query(`INSERT INTO training_sessions
    (semester_id,name,session_type,session_date,training_period,status,created_by)
    VALUES($1,'取消任务存档核验','TASK',$2,'TASK','OPEN',$3) RETURNING id`,
  [semesterId,day(106),ids.command001])).rows[0].id;
  await request(`/attendance/sessions/${task}/cancel`,'command001','POST',{reason:'任务调整，取消本场'});
  const active=await createTraining(107);
  for (const actor of ['reserve001','visitor001']) await request('/attendance/sessions/cancelled',actor,'GET',undefined,403);
  await request('/attendance/sessions/cancelled','','GET',undefined,401);
  const archive=await request('/attendance/sessions/cancelled');
  assert.ok(archive.every((row)=>row.status==='CANCELLED'));
  assert.ok(!archive.some((row)=>row.id===active.id));
  const previous=archive.find((row)=>row.id===old), cancelledTask=archive.find((row)=>row.id===task);
  assert.equal(previous.semesterStatus,'CLOSED');
  assert.equal(previous.semesterName,'取消存档隔离学期');
  assert.equal(cancelledTask.sessionType,'TASK');
  assert.equal(cancelledTask.cancellationReason,'任务调整，取消本场');
  assert.ok(archive.findIndex((row)=>row.id===old)<archive.findIndex((row)=>row.id===task));
  assert.ok(archive.every((row,index)=>!index||row.sessionDate>=archive[index-1].sessionDate));
  for (const id of [old,task]) {
    const detail=await request(`/attendance/sessions/${id}`);
    assert.equal(detail.session.status,'CANCELLED'); assert.deepEqual(detail.members,[]);
    await saveRecords(id,[{userId:ids.reserve001,status:'PRESENT'}],{finalizeSession:true},'command001',400);
  }
  assert.ok(!(await request('/attendance/sessions')).some((row)=>[old,task].includes(row.id)));
  assert.ok(!(await request('/attendance/sessions/history')).some((row)=>[old,task].includes(row.id)));
  await request(`/attendance/sessions/${old}/deletion-preview`,'command001','GET',undefined,400);
  const taskPreview = await deletionPreview(task);
  assert.equal(taskPreview.taskSize, null); assert.equal(taskPreview.participantCount, 0);
  await request(`/attendance/sessions/${task}`, 'command001', 'DELETE', deletionBody(taskPreview));
  assert.ok(!(await request('/attendance/sessions/cancelled')).some((row) => row.id === task));
});

test('同日多场特殊训练与日常训练并存，独立请假、扣分、取消且不影响其他场次', async () => {
  const value=await config();value.defaults.enabledPeriods=['WEEKDAY','WEEKEND','SPECIAL'];value.defaults.specialLeavePenalty={reserve:7.5,other:2.5};await saveConfig(value);
  const regular=await createTraining(74);
  const one=await request('/attendance/sessions','command001','POST',{...single(day(74),'SPECIAL'),scheduledTime:'12:00', endTime: '13:00'});
  const two=await request('/attendance/sessions','command001','POST',{...single(day(74),'SPECIAL'),scheduledTime:'15:00', endTime: '16:00'});
  await request('/attendance/sessions','command001','POST',{...single(day(74),'WEEKDAY'),name:'重复日常训练'},409);
  const before=await scoreOf('reserve001');
  const regularLeave=await createLeave(regular.id,'reserve001','APPROVED');
  const oneLeave=await createLeave(one.id,'reserve001','APPROVED');
  assert.ok((await request('/leaves/training-options','reserve001')).some((r)=>r.id===two.id));
  const twoLeave=await createLeave(two.id,'reserve001','APPROVED');
  assert.equal((await scoreOf('reserve001')).pendingDeduction,before.pendingDeduction+6.5+7.5+7.5);
  assert.equal((await request(`/attendance/sessions/${regular.id}`)).members.find((r)=>r.id===ids.reserve001).scorePoints,-6.5);
  await request(`/attendance/sessions/${one.id}/cancel`,'command001','POST',{reason:'取消中午特别训练'});
  assert.equal((await scoreOf('reserve001')).pendingDeduction,before.pendingDeduction+6.5+7.5);
  assert.equal((await db.query('SELECT status FROM leave_requests WHERE id=$1',[regularLeave])).rows[0].status,'APPROVED');
  assert.equal((await db.query('SELECT status FROM leave_requests WHERE id=$1',[twoLeave])).rows[0].status,'APPROVED');
  assert.equal((await db.query('SELECT status FROM leave_requests WHERE id=$1',[oneLeave])).rows[0].status,'CANCELLED');
  await removeTraining(one.id,await deletionPreview(one.id));
  assert.ok((await db.query('SELECT 1 FROM attendance_records WHERE session_id=$1',[two.id])).rowCount);
});

test('批量同日支持日常加多场特殊，重复发布独立跳过，拒绝大小训练并选及重复特殊时间', async () => {
  const date=day(75),weekday=new Date(date+'T00:00:00Z').getUTCDay();
  await createTraining(75);
  const plans=[{weekday,trainingPeriod:'WEEKDAY',scheduledTime:'21:15', endTime: '22:15'},
    {weekday,trainingPeriod:'SPECIAL',scheduledTime:'10:00', endTime: '11:00'},{weekday,trainingPeriod:'SPECIAL',scheduledTime:'15:00', endTime: '16:00'}];
  const body={name:'混合批量发布',startDate:date,endDate:date,weekdays:[weekday],weekdayPlans:plans};
  const preview=await request('/attendance/sessions/batch-preview','command001','POST',body);
  assert.equal(preview.createCount,2);assert.equal(preview.skippedCount,1);assert.equal(preview.items.length,3);
  const created=await request('/attendance/sessions/batch','command001','POST',{...body,expectedPolicyVersion:preview.policyVersion});
  assert.equal(created.created,2);assert.equal(created.skipped,1);
  const retry=await request('/attendance/sessions/batch','command001','POST',{...body,expectedPolicyVersion:preview.policyVersion});
  assert.equal(retry.created,0);assert.equal(retry.skipped,3);
  const more={...body,weekdayPlans:[...plans,{weekday,trainingPeriod:'SPECIAL',scheduledTime:'17:00', endTime: '18:00'}]};
  assert.equal((await request('/attendance/sessions/batch-preview','command001','POST',more)).createCount,1);
  for(const weekdayPlans of [[...plans,{weekday,trainingPeriod:'WEEKEND',scheduledTime:'18:30', endTime: '19:30'}],[...plans,plans[1]]]) {
    for(const endpoint of ['batch-preview','batch']) await request(`/attendance/sessions/${endpoint}`,'command001','POST',{...body,weekdayPlans},400);
  }
  const onlySpecial={...body,startDate:day(82),endDate:day(82),weekdayPlans:plans.slice(1)};
  assert.equal((await request('/attendance/sessions/batch','command001','POST',onlySpecial)).created,2);
  await request('/attendance/sessions','command001','POST',single(day(82),'WEEKDAY'));
});

test('并发封账只入账一次；最终审计失败时考勤、分数和封账状态一并回滚', async () => {
  const training=await createTraining(76), records=[{userId:ids.logistics001,status:'ABSENT'}];
  await saveRecords(training.id,records,{closeSession:true});
  let revision=(await request(`/attendance/sessions/${training.id}`)).session.revision;
  const call=()=>fetch(`${base}/attendance/sessions/${training.id}/records`,{method:'PUT',headers:{'Content-Type':'application/json',Authorization:`Bearer ${tokens.command001}`},body:JSON.stringify({records,finalizeSession:true,expectedRevision:revision})});
  await db.query(`CREATE FUNCTION fail_settlement_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='attendance.session.finalize' THEN RAISE EXCEPTION 'Injected settlement failure'; END IF; RETURN NEW; END $$`);
  await db.query('CREATE TRIGGER fail_settlement_audit BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION fail_settlement_audit()');
  try {
    assert.equal((await call()).status,500);
    assert.equal((await request(`/attendance/sessions/${training.id}`)).session.finalizedAt,null);
    assert.equal(await sourceNet([(await attendanceRow(training.id,'logistics001')).id]),0);
  } finally {
    await db.query('DROP TRIGGER fail_settlement_audit ON audit_logs');await db.query('DROP FUNCTION fail_settlement_audit()');
  }
  const responses=await Promise.all([call(),call()]);
  assert.deepEqual(responses.map((r)=>r.status).sort(),[200,400]);
  assert.equal(await sourceNet([(await attendanceRow(training.id,'logistics001')).id]),-6);
});

test('按中队发布后，同日场次互不串名单、请假和考勤，旧场次仍属全队', async () => {
  const reserveSquadron=(await db.query("SELECT id FROM squadrons WHERE code='26'")).rows[0].id;
  const formalSquadron=(await db.query(`INSERT INTO squadrons(code,name,entry_year,created_by)
    VALUES('25','25中队',2025,$1) RETURNING id`,[ids.command001])).rows[0].id;
  await db.query('INSERT INTO squadron_memberships(squadron_id,user_id,assigned_by) VALUES($1,$2,$3)',
    [formalSquadron,ids.captain001,ids.command001]);
  const context=await request('/attendance/scheduling-context');
  assert.ok(context.squadrons.some((item)=>item.id===formalSquadron));
  assert.ok(context.squadrons.some((item)=>item.id===reserveSquadron));

  const date=day(90), base=single(date,'WEEKDAY');
  const reserve=await request('/attendance/sessions','command001','POST',{...base,targetSquadronId:reserveSquadron});
  const formal=await request('/attendance/sessions','command001','POST',{...base,targetSquadronId:formalSquadron});
  const reserveDetail=await request(`/attendance/sessions/${reserve.id}`);
  const formalDetail=await request(`/attendance/sessions/${formal.id}`);
  assert.equal(reserveDetail.session.targetSquadronName,'26中队');
  assert.deepEqual(reserveDetail.members.map((member)=>member.id),[ids.reserve001]);
  assert.deepEqual(formalDetail.members.map((member)=>member.id),[ids.captain001]);
  assert.ok((await request('/attendance/sessions')).some((item)=>item.id===formal.id && item.targetSquadronName==='25中队'));
  assert.ok((await request('/leaves/training-options','reserve001')).some((item)=>item.id===reserve.id));
  assert.ok(!(await request('/leaves/training-options','reserve001')).some((item)=>item.id===formal.id));
  assert.ok((await request('/leaves/training-options','captain001')).some((item)=>item.id===formal.id));
  await request('/leaves','reserve001','POST',{trainingSessionId:formal.id,leaveType:'PRIVATE',reason:'范围校验'},400);
  await request(`/attendance/sessions/${formal.id}/records`,'command001','PUT',
    {records:[{userId:ids.reserve001,status:'ABSENT'}],expectedRevision:formalDetail.session.revision},400);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM attendance_records WHERE session_id=$1',[formal.id])).rows[0].count,0);
  const leave=await request('/leaves','reserve001','POST',
    {trainingSessionId:reserve.id,leaveType:'PRIVATE',reason:'中队专项训练请假'});
  await request(`/leaves/${leave.id}/review`,'command001','PATCH',{status:'APPROVED'});
  assert.equal((await db.query('SELECT count(*)::int AS count FROM attendance_records WHERE session_id=$1',[reserve.id])).rows[0].count,1);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM attendance_records WHERE session_id=$1',[formal.id])).rows[0].count,0);
  await request('/attendance/sessions','command001','POST',base,409);
  await request('/attendance/sessions','command001','POST',{...single(day(92),'WEEKDAY'),targetSquadronId:randomUUID()},400);
  await request('/attendance/sessions','command001','POST',
    {name:'目标中队不可用于任务',sessionType:'TASK',sessionDate:day(92),targetSquadronId:formalSquadron},400);

  const batchDate=day(91),weekday=new Date(batchDate+'T00:00:00Z').getUTCDay();
  await request('/attendance/sessions','command001','POST',{...single(batchDate,'WEEKDAY'),targetSquadronId:formalSquadron});
  const plan={name:'逐中队排期验证',startDate:batchDate,endDate:batchDate,weekdays:[weekday],
    targetSquadronId:reserveSquadron,weekdayPlans:[{weekday,trainingPeriod:'WEEKDAY',scheduledTime:'21:15', endTime: '22:15'}]};
  const preview=await request('/attendance/sessions/batch-preview','command001','POST',plan);
  assert.equal(preview.createCount,1);
  const published=await request('/attendance/sessions/batch','command001','POST',
    {...plan,expectedPolicyVersion:preview.policyVersion});
  assert.equal(published.created,1);
  assert.equal((await request('/attendance/sessions/batch-preview','command001','POST',plan)).skippedCount,1);
  assert.equal((await request('/attendance/sessions/batch-preview','command001','POST',
    {...plan,targetSquadronId:null})).skippedCount,1);

  const allTeam=await request('/attendance/sessions','command001','POST',single(day(93),'WEEKDAY'));
  const allDetail=await request(`/attendance/sessions/${allTeam.id}`);
  assert.equal(allDetail.session.targetSquadronId,null);
  assert.ok(allDetail.members.some((member)=>member.id===ids.reserve001));
  assert.ok(allDetail.members.some((member)=>member.id===ids.captain001));

  await db.query('UPDATE squadron_memberships SET ended_at=NOW() WHERE user_id=$1 AND squadron_id=$2 AND ended_at IS NULL',
    [ids.reserve001,reserveSquadron]);
  await db.query('INSERT INTO squadron_memberships(squadron_id,user_id,assigned_by) VALUES($1,$2,$3)',
    [formalSquadron,ids.reserve001,ids.command001]);
  const afterTransfer=await request(`/attendance/sessions/${reserve.id}`);
  assert.ok(afterTransfer.members.some((member)=>member.id===ids.reserve001 && member.hasApprovedLeave));
  await request(`/attendance/sessions/${reserve.id}/records`,'command001','PUT',
    {records:[{userId:ids.reserve001,status:'LEAVE_APPROVED'}],expectedRevision:afterTransfer.session.revision});
});

let editSquadronId;
const audiencePreview = (id, targetSquadronId, actor = 'command001', expected = 201) =>
  request(`/attendance/sessions/${id}/audience-preview`, actor, 'POST', { targetSquadronId }, expected);
const changeAudience = (id, targetSquadronId, preview, extra = {}, actor = 'command001', expected = 200) =>
  request(`/attendance/sessions/${id}/audience`, actor, 'PATCH',
    { targetSquadronId, impactRevision: preview.impactRevision, ...extra }, expected);

test('编辑发布对象：无请假时直接缩小、扩大，保留权限和重复排期校验', async () => {
  editSquadronId = (await db.query(`INSERT INTO squadrons(code,name,entry_year,created_by)
    VALUES('27','27中队',2027,$1) RETURNING id`, [ids.command001])).rows[0].id;
  await db.query('INSERT INTO squadron_memberships(squadron_id,user_id,assigned_by) VALUES($1,$2,$3)',
    [editSquadronId, ids.saber001, ids.command001]);
  const training = await createTraining(94);
  await audiencePreview(training.id, editSquadronId, 'reserve001', 403);
  const narrow = await audiencePreview(training.id, editSquadronId);
  assert.equal(narrow.affectedLeaves.length, 0);
  await changeAudience(training.id, editSquadronId, narrow);
  assert.equal((await request(`/attendance/sessions/${training.id}`)).session.targetSquadronId, editSquadronId);
  const expand = await audiencePreview(training.id, null);
  await changeAudience(training.id, null, expand);
  assert.equal((await request(`/attendance/sessions/${training.id}`)).session.targetSquadronId, null);
  await changeAudience(training.id, editSquadronId, narrow, {}, 'command001', 409);
  const conflicting = await request('/attendance/sessions', 'command001', 'POST',
    { ...single(day(95), 'WEEKEND'), targetSquadronId: editSquadronId });
  const another = await request('/attendance/sessions', 'command001', 'POST',
    { ...single(day(95), 'WEEKEND'), targetSquadronId: (await db.query("SELECT id FROM squadrons WHERE code='25'")).rows[0].id });
  await audiencePreview(another.id, editSquadronId, 'command001', 409);
  await audiencePreview(conflicting.id, null, 'command001', 409);
});

test('缩小范围时显式取消受影响的已批和待批请假，并清除预扣考勤', async () => {
  const training = await createTraining(96);
  const approved = await createLeave(training.id, 'reserve001', 'APPROVED');
  const pending = await createLeave(training.id, 'captain001');
  const original = await db.query('SELECT score_points FROM attendance_records WHERE session_id=$1 AND user_id=$2',
    [training.id, ids.reserve001]);
  assert.ok(Number(original.rows[0].score_points) < 0);
  await db.query(`INSERT INTO score_events(user_id,semester_id,source_type,source_id,event_type,points,description,policy_version,occurred_on)
    VALUES($1,$2,'leave_request',$3,'TRAINING_LEAVE',-6.5,'旧版请假正式扣分','legacy-rule',$4)`,
  [ids.reserve001, semesterId, approved, day(96)]);
  await request(`/leaves/${approved}/cancellation-request`, 'reserve001', 'POST');
  const cancellation = (await db.query('SELECT id FROM leave_cancellation_requests WHERE leave_request_id=$1', [approved])).rows[0];
  const preview = await audiencePreview(training.id, editSquadronId);
  assert.deepEqual(preview.affectedLeaves.map((row) => row.id).sort(), [approved, pending].sort());
  await changeAudience(training.id, editSquadronId, preview, {}, 'command001', 400);
  await changeAudience(training.id, editSquadronId, preview, { resolution: 'CANCEL' });
  const rows = (await db.query('SELECT id,status FROM leave_requests WHERE id=ANY($1::uuid[])', [[approved,pending]])).rows;
  assert.ok(rows.every((row) => row.status === 'CANCELLED'));
  assert.equal((await db.query('SELECT count(*)::int AS count FROM attendance_records WHERE session_id=$1', [training.id])).rows[0].count, 0);
  assert.equal((await db.query('SELECT status FROM leave_cancellation_requests WHERE id=$1', [cancellation.id])).rows[0].status, 'CANCELLED');
  assert.equal(await sourceNet([approved]), 0);
  assert.equal((await request(`/attendance/sessions/${training.id}`)).session.targetSquadronId, editSquadronId);
});

test('转移请假到已有场次时同步日期、训练类型和预扣分，保留审批状态', async () => {
  const formalSquadron = (await db.query("SELECT id FROM squadrons WHERE code='25'")).rows[0].id;
  const source = await createTraining(97);
  const destination = await request('/attendance/sessions', 'command001', 'POST',
    { ...single(day(98), 'SPECIAL'), name: '分类后的特殊训练', targetSquadronId: formalSquadron });
  const approved = await createLeave(source.id, 'reserve001', 'APPROVED');
  const pending = await createLeave(source.id, 'captain001');
  await request(`/leaves/${approved}/cancellation-request`, 'reserve001', 'POST');
  const before = Number((await db.query('SELECT score_points FROM attendance_records WHERE session_id=$1 AND user_id=$2',
    [source.id, ids.reserve001])).rows[0].score_points);
  const preview = await audiencePreview(source.id, editSquadronId);
  assert.ok(preview.transferOptions.some((row) => row.id === destination.id));
  await changeAudience(source.id, editSquadronId, preview, { resolution: 'TRANSFER', transferSessionId: destination.id });
  const leaves = (await db.query(`SELECT id,status,training_session_id,TO_CHAR(training_date,'YYYY-MM-DD') AS training_date,
    training_period FROM leave_requests WHERE id=ANY($1::uuid[])`, [[approved,pending]])).rows;
  assert.ok(leaves.every((row) => row.training_session_id === destination.id && row.training_date === day(98)
    && row.training_period === 'SPECIAL'));
  assert.equal(leaves.find((row) => row.id === approved).status, 'APPROVED');
  assert.equal(leaves.find((row) => row.id === pending).status, 'PENDING');
  assert.equal((await db.query('SELECT status FROM leave_cancellation_requests WHERE leave_request_id=$1', [approved])).rows[0].status, 'PENDING');
  assert.equal((await db.query('SELECT count(*)::int AS count FROM attendance_records WHERE session_id=$1', [source.id])).rows[0].count, 0);
  const after = Number((await db.query('SELECT score_points FROM attendance_records WHERE session_id=$1 AND user_id=$2',
    [destination.id, ids.reserve001])).rows[0].score_points);
  assert.equal(before, -6.5);
  assert.equal(after, -7.5);
  assert.ok((await request(`/attendance/sessions/${destination.id}`)).members.some((row) => row.id === ids.reserve001 && row.hasApprovedLeave));
});

test('有人工考勤或目标场次请假冲突时拒绝缩小及转移', async () => {
  const formalSquadron = (await db.query("SELECT id FROM squadrons WHERE code='25'")).rows[0].id;
  const manual = await createTraining(99);
  await saveRecords(manual.id, [{ userId: ids.reserve001, status: 'ABSENT' }]);
  await audiencePreview(manual.id, editSquadronId, 'command001', 400);
  const source = await createTraining(100);
  const destination = await request('/attendance/sessions', 'command001', 'POST',
    { ...single(day(101), 'WEEKEND'), targetSquadronId: formalSquadron });
  const approved = await createLeave(source.id, 'reserve001', 'APPROVED');
  const preview = await audiencePreview(source.id, editSquadronId);
  assert.ok(preview.transferOptions.some((row) => row.id === destination.id));
  await createLeave(destination.id, 'reserve001');
  await changeAudience(source.id, editSquadronId, preview,
    { resolution: 'TRANSFER', transferSessionId: destination.id }, 'command001', 409);
  assert.equal((await db.query('SELECT training_session_id,status FROM leave_requests WHERE id=$1', [approved])).rows[0].training_session_id, source.id);
  const refreshed = await audiencePreview(source.id, editSquadronId);
  assert.ok(!refreshed.transferOptions.some((row) => row.id === destination.id));
});

test('旧版未绑定请假仅在归属明确时转移，扩大范围不会错误接管别场请假', async () => {
  const formalSquadron = (await db.query("SELECT id FROM squadrons WHERE code='25'")).rows[0].id;
  const source = await createTraining(102);
  const destination = await request('/attendance/sessions', 'command001', 'POST',
    { ...single(day(103), 'WEEKEND'), targetSquadronId: formalSquadron });
  const leave = await createLeave(source.id, 'reserve001', 'APPROVED');
  await db.query('UPDATE leave_requests SET training_session_id=NULL WHERE id=$1', [leave]);
  const preview = await audiencePreview(source.id, editSquadronId);
  assert.equal(preview.affectedLeaves.length, 1);
  await changeAudience(source.id, editSquadronId, preview, { resolution: 'TRANSFER', transferSessionId: destination.id });
  assert.equal((await db.query('SELECT training_session_id FROM leave_requests WHERE id=$1', [leave])).rows[0].training_session_id, destination.id);

  const scoped = await request('/attendance/sessions', 'command001', 'POST',
    { ...single(day(104), 'SPECIAL'), name: '27中队专项', targetSquadronId: editSquadronId });
  const other = await request('/attendance/sessions', 'command001', 'POST',
    { ...single(day(104), 'SPECIAL'), name: '25中队专项', targetSquadronId: formalSquadron });
  const oldLeave = await createLeave(other.id, 'reserve001', 'APPROVED');
  await db.query('UPDATE leave_requests SET training_session_id=NULL WHERE id=$1', [oldLeave]);
  await audiencePreview(scoped.id, null, 'command001', 409);
  assert.equal((await request(`/attendance/sessions/${scoped.id}`)).session.targetSquadronId, editSquadronId);
});

test('训练日结束满三天自动补存并关闭，满十天封账，待审批请假暂缓封账', async () => {
  const { TrainingLifecycleService } = require('../dist/training-lifecycle.service.js');
  const { ScoringConfigService } = require('../dist/scoring-config.service.js');
  const runner = {
    query: (...args) => db.query(...args),
    transaction: async (handler) => {
      const client = await db.connect();
      try { await client.query('BEGIN'); const value = await handler(client); await client.query('COMMIT'); return value; }
      catch (error) { await client.query('ROLLBACK'); throw error; }
      finally { client.release(); }
    },
  };
  const lifecycle = new TrainingLifecycleService(runner, new ScoringConfigService(runner));
  const makePast = async (date, name) => (await db.query(`INSERT INTO training_sessions
    (semester_id,name,session_type,session_date,training_period,status,created_by)
    VALUES($1,$2,'TRAINING',$3::date,'WEEKEND','OPEN',$4) RETURNING id`,
  [semesterId, name, date, ids.command001])).rows[0].id;
  const source = await makePast(day(-11), '自动关闭并封账核验');
  const waiting = await makePast(day(-12), '等待请假审批自动封账核验');
  const review = await makePast(day(-4), '满三天自动关闭');
  const notYetDue = await makePast(day(-3), '未满三天不自动关闭');
  const cancelled = await makePast(day(-13), '已取消训练不自动处理');
  await request(`/attendance/sessions/${cancelled}/cancel`,'command001','POST',{reason:'取消后不得自动恢复考勤或计分'});
  await db.query("UPDATE training_sessions SET closed_at=NOW()-INTERVAL '8 days' WHERE id=$1",[cancelled]);
  const cancelledBefore=(await db.query('SELECT to_jsonb(ts) AS row FROM training_sessions ts WHERE id=$1',[cancelled])).rows[0].row;
  const task = (await db.query(`INSERT INTO training_sessions
    (semester_id,name,session_type,session_date,training_period,status,created_by)
    VALUES($1,'任务不自动关闭','TASK',$2::date,'TASK','OPEN',$3) RETURNING id`,
  [semesterId, day(-11), ids.command001])).rows[0].id;
  await db.query(`INSERT INTO leave_requests(user_id,semester_id,approver_id,leave_type,training_date,
    training_period,reason,status,reviewed_by,reviewed_at,training_session_id)
    VALUES($1,$2,$3,'PRIVATE',$4::date,'WEEKEND','自动关闭核验','APPROVED',$3,NOW(),$5)`,
  [ids.reserve001, semesterId, ids.command001, day(-11), source]);
  const pending = (await db.query(`INSERT INTO leave_requests(user_id,semester_id,approver_id,leave_type,
    training_date,training_period,reason,status,training_session_id)
    VALUES($1,$2,$3,'PRIVATE',$4::date,'WEEKEND','等待审批核验','PENDING',$5) RETURNING id`,
  [ids.captain001, semesterId, ids.command001, day(-12), waiting])).rows[0].id;
  await lifecycle.runDue();
  for (const id of [notYetDue, task]) {
    assert.equal((await db.query('SELECT status FROM training_sessions WHERE id=$1', [id])).rows[0].status, 'OPEN');
  }
  for (const id of [source, waiting, review]) {
    const row = (await db.query('SELECT status,closed_at,finalized_at FROM training_sessions WHERE id=$1', [id])).rows[0];
    assert.equal(row.status, 'CLOSED');
    assert.ok(row.closed_at);
    assert.equal(Boolean(row.finalized_at), id === source);
  }
  const approvedRecord = await attendanceRow(source, 'reserve001');
  assert.equal(approvedRecord.status, 'LEAVE_APPROVED');
  assert.equal(Number(approvedRecord.score_points), -6.5);
  assert.equal((await attendanceRow(source, 'logistics001')).status, 'PRESENT');
  assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM attendance_records WHERE session_id=$1', [source])).rows[0].count > 1, true);
  assert.equal(await sourceNet([approvedRecord.id]), -6.5);
  await lifecycle.runDue();
  assert.equal((await db.query("SELECT COUNT(*)::int AS count FROM score_events WHERE source_type='attendance_record' AND source_id=$1", [approvedRecord.id])).rows[0].count, 1);
  await db.query("UPDATE leave_requests SET status='REJECTED',updated_at=NOW() WHERE id=$1", [pending]);
  await lifecycle.runDue();
  assert.ok((await db.query('SELECT finalized_at FROM training_sessions WHERE id=$1', [waiting])).rows[0].finalized_at);
  const audits = (await db.query("SELECT action,actor_id FROM audit_logs WHERE entity_id=ANY($1::uuid[]) AND action LIKE 'attendance.session.auto_%'", [[source,waiting]])).rows;
  assert.equal(audits.filter((row) => row.action === 'attendance.session.auto_close').length, 2);
  assert.equal(audits.filter((row) => row.action === 'attendance.session.auto_finalize').length, 2);
  assert.ok(audits.every((row) => row.actor_id === null));

  const early = await createTraining(105);
  await saveRecords(early.id, [{ userId: ids.logistics001, status: 'PRESENT' }], { closeSession: true });
  const closedAt = (await db.query('SELECT closed_at FROM training_sessions WHERE id=$1', [early.id])).rows[0].closed_at;
  assert.ok(closedAt);
  await saveRecords(early.id, [{ userId: ids.logistics001, status: 'PRESENT' }], { closeSession: true });
  assert.equal((await db.query('SELECT closed_at FROM training_sessions WHERE id=$1', [early.id])).rows[0].closed_at.getTime(), closedAt.getTime());
  await db.query("UPDATE training_sessions SET closed_at=NOW()-INTERVAL '8 days' WHERE id=$1", [early.id]);
  await lifecycle.runDue();
  assert.equal((await db.query('SELECT finalized_at FROM training_sessions WHERE id=$1', [early.id])).rows[0].finalized_at, null);
  assert.deepEqual((await db.query('SELECT to_jsonb(ts) AS row FROM training_sessions ts WHERE id=$1',[cancelled])).rows[0].row,cancelledBefore);
  assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM attendance_records WHERE session_id=$1',[cancelled])).rows[0].count,0);
  assert.equal((await db.query("SELECT COUNT(*)::int AS count FROM audit_logs WHERE entity_id=$1 AND action LIKE 'attendance.session.auto_%'",[cancelled])).rows[0].count,0);
  assert.ok((await request('/attendance/sessions/cancelled')).some((row)=>row.id===cancelled));
  assert.ok(!(await request('/attendance/sessions')).some((row)=>row.id===cancelled));
  const current = await request('/attendance/sessions');
  const history = await request('/attendance/sessions/history');
  for (const id of [source, waiting]) {
    assert.ok(!current.some((row) => row.id === id));
    assert.ok(history.some((row) => row.id === id && row.sessionType === 'TRAINING' && row.finalizedAt));
  }
});

test('任务关闭后仍可复核，封账后移入跨类型历史且查询不改变原始考勤与计分', async () => {
  const task = await request('/attendance/sessions', 'command001', 'POST', {
    name: '封账任务历史核验', sessionType: 'TASK', taskSize: 'SMALL',
    participantIds: [ids.reserve001, ids.logistics001], sessionDate: day(107), scheduledTime: '08:10', endTime: '09:10', location: '任务集合点',
  });
  const records = [{ userId: ids.reserve001, status: 'PRESENT' }, { userId: ids.logistics001, status: 'PRESENT' }];
  await saveRecords(task.id, records, { closeSession: true });
  assert.ok((await request('/attendance/sessions')).some((row) => row.id === task.id));
  assert.ok(!(await request('/attendance/sessions/history')).some((row) => row.id === task.id));
  await saveRecords(task.id, records, { finalizeSession: true });
  const snapshot = async () => (await db.query(`SELECT to_jsonb(ts) AS session,
    (SELECT jsonb_agg(to_jsonb(ar) ORDER BY ar.id) FROM attendance_records ar WHERE ar.session_id=ts.id) AS records,
    (SELECT jsonb_agg(to_jsonb(se) ORDER BY se.id) FROM score_events se JOIN attendance_records ar ON se.source_id=ar.id WHERE ar.session_id=ts.id) AS scores
    FROM training_sessions ts WHERE ts.id=$1`, [task.id])).rows[0];
  const beforeRead = await snapshot();
  assert.ok(!(await request('/attendance/sessions')).some((row) => row.id === task.id));
  const archived = (await request('/attendance/sessions/history')).find((row) => row.id === task.id);
  assert.equal(archived.sessionType, 'TASK'); assert.equal(archived.taskSize, 'SMALL'); assert.equal(archived.recordedCount, 2);
  assert.ok(archived.finalizedAt); assert.ok(archived.semesterName);
  const detail = await request(`/attendance/sessions/${task.id}`);
  assert.equal(detail.session.sessionType, 'TASK'); assert.equal(detail.members.length, 2);
  await request(`/attendance/sessions/${task.id}/deletion-preview`, 'command001', 'GET', undefined, 400);
  await request(`/attendance/sessions/${task.id}`, 'command001', 'DELETE', { revision: 'a'.repeat(64), confirmation: '删除任务' }, 400);
  assert.deepEqual(await snapshot(), beforeRead);
});

const rangeDraft = (offset, extra = {}) => ({ name:'训练时段验收'+offset, sessionType:'TRAINING', trainingPeriod:'WEEKDAY',
  sessionDate:day(offset), scheduledTime:'06:45', endTime:'08:20', location:'时段验收操场', ...extra });
let rangedSession;
test('训练发布和预览均强制有效结束时间，非法请求不写入任何场次', async () => {
  await db.query('UPDATE semesters SET ends_on=$1 WHERE id=$2',[day(180),semesterId]);
  const value=await config();if(!value.defaults.enabledPeriods.includes('WEEKDAY')) {value.defaults.enabledPeriods.push('WEEKDAY');await saveConfig(value);}
  const before=(await db.query('SELECT count(*)::int n FROM training_sessions')).rows[0].n;
  for(const endTime of [undefined,null,'','06:45','06:44','00:30','24:00','08:60','8:20']) {
    for(const endpoint of ['/attendance/sessions/preview','/attendance/sessions'])
      await request(endpoint,'command001','POST',rangeDraft(120,{endTime}),400);
  }
  assert.equal((await db.query('SELECT count(*)::int n FROM training_sessions')).rows[0].n,before);
});
test('非整点训练时段准确保存，日历、考勤、排期和请假选项返回相同时间段', async () => {
  const body=rangeDraft(120);const preview=await request('/attendance/sessions/preview','command001','POST',body);
  assert.equal(preview.items[0].scheduledTime,'06:45');assert.equal(preview.items[0].endTime,'08:20');
  rangedSession=await request('/attendance/sessions','command001','POST',{...body,expectedPriorityRevision:preview.priorityRevision});
  const expected=[Date.parse(day(120)+'T06:45:00+08:00'),Date.parse(day(120)+'T08:20:00+08:00')];
  const assertRange=row=>assert.deepEqual([Date.parse(row.scheduledAt),Date.parse(row.endsAt)],expected);
  assertRange((await request('/attendance/sessions/'+rangedSession.id)).session);
  assertRange((await request('/attendance/sessions')).find(row=>row.id===rangedSession.id));
  assertRange((await request('/calendar?from='+day(120)+'&to='+day(120))).sessions.find(row=>row.id===rangedSession.id));
  const schedule=await request('/training-schedule','reserve001');
  assertRange(schedule.sessions.find(row=>row.id===rangedSession.id));
  assertRange((await request('/leaves/training-options','reserve001')).find(row=>row.id===rangedSession.id));
});
test('单场或批量预览后修改结束时间须重新预览，发布精确保留逐星期结束时间', async () => {
  const body=rangeDraft(121), preview=await request('/attendance/sessions/preview','command001','POST',body);
  await request('/attendance/sessions','command001','POST',{...body,endTime:'08:30',expectedPriorityRevision:preview.priorityRevision},409);
  const weekday=new Date(day(130)+'T00:00:00Z').getUTCDay();
  const batchBody={name:'逐日时段验收',startDate:day(130),endDate:day(136),weekdays:[0,1,2,3,4,5,6],
    weekdayPlans:[0,1,2,3,4,5,6].map(weekday=>({weekday,trainingPeriod:'WEEKDAY',scheduledTime:'18:15',endTime:weekday%2?'19:00':'20:15'}))};
  const checked=await request('/attendance/sessions/batch-preview','command001','POST',batchBody);
  const changed=structuredClone(batchBody);changed.weekdayPlans.find(plan=>plan.weekday===weekday).endTime='22:15';
  await request('/attendance/sessions/batch','command001','POST',{...changed,expectedPriorityRevision:checked.priorityRevision},409);
  const result=await request('/attendance/sessions/batch','command001','POST',{...batchBody,expectedPriorityRevision:checked.priorityRevision});
  assert.equal(result.created,7);
  const rows=(await db.query(`SELECT EXTRACT(DOW FROM session_date)::int weekday,
    TO_CHAR(ends_at AT TIME ZONE 'Asia/Shanghai','HH24:MI') AS end FROM training_sessions WHERE name=$1`,[batchBody.name])).rows;
  for(const row of rows)assert.equal(row.end,batchBody.weekdayPlans.find(plan=>plan.weekday===row.weekday).endTime);
  for(const endTime of [undefined,'18:15','18:14']) {
    const bad=structuredClone(batchBody);bad.weekdayPlans[0].endTime=endTime;
    await request('/attendance/sessions/batch-preview','command001','POST',bad,400);
    await request('/attendance/sessions/batch','command001','POST',bad,400);
  }
});
test('编辑合并现有开始或结束时间校验，失败不改记录，已有请假继续保护基本信息', async () => {
  const endpoint='/attendance/sessions/'+rangedSession.id;
  await request(endpoint,'command001','PATCH',{endTime:'09:15'});
  await request(endpoint,'command001','PATCH',{scheduledTime:'07:00',endTime:'08:30'});
  const before=(await db.query('SELECT to_jsonb(ts) row FROM training_sessions ts WHERE id=$1',[rangedSession.id])).rows[0].row;
  for(const patch of [{endTime:'07:00'},{endTime:''},{scheduledTime:'08:30'},{scheduledTime:'23:30',endTime:'00:15'}]) {
    await request(endpoint,'command001','PATCH',patch,400);
    assert.deepEqual((await db.query('SELECT to_jsonb(ts) row FROM training_sessions ts WHERE id=$1',[rangedSession.id])).rows[0].row,before);
  }
  await request('/leaves','reserve001','POST',{trainingSessionId:rangedSession.id,leaveType:'PRIVATE',reason:'时段编辑保护验收'});
  await request(endpoint,'command001','PATCH',{endTime:'09:30'},400);
});
test('历史未知结束时间不被推测，旧场次可在允许编辑时补齐，数据库拒绝跨日或倒置时段', async () => {
  const legacy=(await db.query(`INSERT INTO training_sessions(semester_id,name,session_type,session_date,training_period,scheduled_at,created_by)
    VALUES($1,'历史时段兼容验收','TRAINING',$2,'WEEKDAY',$3,$4) RETURNING id`,[semesterId,day(140),day(140)+'T00:00:00+08:00',ids.command001])).rows[0];
  let row=(await request('/calendar?from='+day(140)+'&to='+day(140))).sessions.find(row=>row.id===legacy.id);
  assert.equal(row.endsAt,null);
  await request('/attendance/sessions/'+legacy.id,'command001','PATCH',{name:'历史时段保留未知'});
  assert.equal((await request('/attendance/sessions/'+legacy.id)).session.endsAt,null);
  await request('/attendance/sessions/'+legacy.id,'command001','PATCH',{endTime:'00:15'});
  row=(await request('/attendance/sessions/'+legacy.id)).session;assert.equal(Date.parse(row.endsAt)-Date.parse(row.scheduledAt),15*60000);
  for(const end of [day(140)+'T00:00:00+08:00',day(141)+'T01:00:00+08:00']) {
    await assert.rejects(db.query('UPDATE training_sessions SET ends_at=$1 WHERE id=$2',[end,legacy.id]),error=>error.code==='23514');
  }
  await request('/attendance/sessions/'+legacy.id,'reserve001','PATCH',{endTime:'01:00'},403);
});

const automationPath = '/attendance/automation-settings';
function automationHelpers(endpoint) {
  const update = (closeAfterHours, sealAfterHours, expectedRevision, status = 200, actor = 'command001') =>
    request(endpoint, actor, 'PATCH', { closeAfterHours, sealAfterHours, expectedRevision }, status);
  const detail = async id => (await request(`/attendance/sessions/${id}`)).session;
  const deadline = (offset, hours) => Date.parse(`${day(offset + 1)}T00:00:00+08:00`) + hours * 3600_000;
  return { update, detail, deadline };
}

test('保存自动处理时间立即按训练日补关、补封，提前关闭和缺少关闭时间的训练按同一规则处理', async () => {
  const { update, detail, deadline } = automationHelpers(automationPath);
  const initial = await request(automationPath);
  const taskSettings = await request(automationPath + '/tasks');
  assert.equal(initial.closeAfterHours, 72);
  assert.equal(initial.sealAfterHours, 168);
  await update(6, 12, initial.revision, 403, 'reserve001');
  await update(-1, 12, initial.revision, 400);
  await update(2_147_483_647, 1, initial.revision, 400);

  const runner = {
    query: (...args) => db.query(...args),
    transaction: async (handle) => {
      const client = await db.connect();
      try { await client.query('BEGIN'); const result = await handle(client); await client.query('COMMIT'); return result; }
      catch (error) { await client.query('ROLLBACK'); throw error; }
      finally { client.release(); }
    },
  };
  const { TrainingLifecycleService } = require('../dist/training-lifecycle.service.js');
  const { ScoringConfigService } = require('../dist/scoring-config.service.js');
  const lifecycle = new TrainingLifecycleService(runner, new ScoringConfigService(runner));
  const make = async (name, offset, type = 'TRAINING') => (await db.query(`INSERT INTO training_sessions
    (semester_id,name,session_type,session_date,training_period,created_by)
    VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [semesterId, name, type, day(offset), type === 'TASK' ? 'TASK' : 'WEEKDAY', ids.command001])).rows[0].id;
  const ready = await make('自定义考勤时限', -2);
  const pending = await make('自定义时限等待审批', -2);
  const before = await detail(ready);
  assert.equal(Date.parse(before.automaticCloseAt), deadline(-2, 72));
  assert.equal(Date.parse(before.automaticSealAt), deadline(-2, 72 + 168));
  await lifecycle.runDue();
  assert.equal((await detail(ready)).status, 'OPEN');

  const manual = await make('人工提前关闭', -2);
  await saveRecords(manual, [{ userId: ids.logistics001, status: 'PRESENT' }], { closeSession: true });
  const { rows: [original] } = await db.query(`UPDATE training_sessions SET closed_at=NOW()-INTERVAL '8 days'
    WHERE id=$1 RETURNING closed_at`, [manual]);
  const overdue = await make('两段等待均已到期', -5);
  await saveRecords(overdue, [{ userId: ids.logistics001, status: 'ABSENT' }]);
  const absent = await attendanceRow(overdue, 'logistics001');
  assert.ok(Number(absent.score_points) < 0);
  const legacy = await make('无关闭时间的历史训练', -6);
  await db.query("UPDATE training_sessions SET status='CLOSED',closed_at=NULL WHERE id=$1", [legacy]);
  assert.equal(Date.parse((await detail(legacy)).automaticSealAt), deadline(-6, 72 + 168));
  const future = await make('尚未到期', 1);
  const task = await make('旧版无大小任务保留人工操作', -7, 'TASK');
  const cancelled = await make('取消训练排除自动处理', -8);
  await request(`/attendance/sessions/${cancelled}/cancel`, 'command001', 'POST', { reason: '已取消训练核验' });
  await db.query(`INSERT INTO leave_requests(user_id,semester_id,approver_id,leave_type,training_date,
    training_period,reason,status,training_session_id) VALUES ($1,$2,$3,'PRIVATE',$4,'WEEKDAY','等待审批','PENDING',$5)`,
  [ids.reserve001,semesterId,ids.command001,day(-2),pending]);
  try {
    // Two days ago ended 24–48 hours ago, so it is past the first deadline only.
    const first = await update(6, 48, initial.revision);
    assert.deepEqual(await request(automationPath + '/tasks'), taskSettings);
    assert.equal(first.processing.interrupted, false);
    assert.ok(first.processing.closed >= 3);
    assert.ok(first.processing.finalized >= 2);
    await update(24, 24, initial.revision, 409);
    for (const id of [ready, manual, pending]) {
      const session = await detail(id);
      assert.equal(session.status, 'CLOSED');
      assert.equal(session.finalizedAt, null);
      assert.equal(session.automaticCloseAt, null);
      assert.equal(Date.parse(session.automaticSealAt), deadline(-2, 6 + 48));
    }
    for (const id of [overdue, legacy]) {
      const session = await detail(id);
      assert.ok(session.finalizedAt);
      assert.equal(session.automaticCloseAt, null);
      assert.equal(session.automaticSealAt, null);
    }
    assert.equal(await sourceNet([absent.id]), Number(absent.score_points));
    const futureDetail = await detail(future);
    assert.equal(futureDetail.status, 'OPEN');
    assert.equal(Date.parse(futureDetail.automaticCloseAt), deadline(1, 6));
    assert.equal(Date.parse(futureDetail.automaticSealAt), deadline(1, 6 + 48));
    for (const [id, status] of [[task, 'OPEN'], [cancelled, 'CANCELLED']]) {
      const excluded = await detail(id);
      assert.equal(excluded.status, status);
      assert.equal(excluded.automaticCloseAt, null);
      assert.equal(excluded.automaticSealAt, null);
      assert.equal(excluded.recordedCount, 0);
    }

    const extended = await update(72, 48, first.revision);
    const delayed = await detail(ready);
    assert.equal(delayed.status, 'CLOSED');
    assert.equal(Date.parse(delayed.automaticSealAt), deadline(-2, 72 + 48));
    assert.equal(delayed.finalizedAt, null);
    const shortened = await update(6, 2, extended.revision);
    assert.ok(shortened.processing.finalized >= 2);
    assert.ok(shortened.processing.pending >= 1);
    assert.ok((await detail(ready)).finalizedAt);
    assert.ok((await detail(manual)).finalizedAt);
    assert.equal((await db.query('SELECT closed_at FROM training_sessions WHERE id=$1', [manual])).rows[0].closed_at.getTime(),
      original.closed_at.getTime());
    assert.equal(Date.parse((await detail(pending)).automaticSealAt), deadline(-2, 6 + 2));
    assert.equal((await detail(pending)).finalizedAt, null);
    await db.query("UPDATE leave_requests SET status='REJECTED' WHERE training_session_id=$1", [pending]);
    await lifecycle.runDue();
    assert.ok((await detail(pending)).finalizedAt);
    const repeated = await update(6, 2, shortened.revision);
    assert.equal(repeated.revision, shortened.revision);
    assert.equal((await db.query("SELECT COUNT(*)::int AS count FROM score_events WHERE source_type='attendance_record' AND source_id=$1",
      [absent.id])).rows[0].count, 1);
    const audits = await db.query(`SELECT action FROM audit_logs WHERE entity_id=$1 AND action LIKE 'attendance.session.auto_%' ORDER BY action`, [overdue]);
    assert.deepEqual(audits.rows.map(row => row.action), ['attendance.session.auto_close', 'attendance.session.auto_finalize']);
  } finally {
    const current = await request(automationPath);
    await update(initial.closeAfterHours, initial.sealAfterHours, current.revision);
  }
});

test('任务时限独立回算，按发布名单与分值补登记，人工关闭和到期关闭均只入账一次', async () => {
  const path = automationPath + '/tasks';
  const { update, detail, deadline } = automationHelpers(path);
  const training = await request(automationPath);
  const initial = await request(path);
  await request(path, 'reserve001', 'GET', undefined, 403);
  await update(0, 0, initial.revision, 403, 'reserve001');
  await update(-1, 12, initial.revision, 400);
  await update(1, 2_147_483_647, initial.revision, 400);
  assert.deepEqual(await request(path), initial);

  // Use non-default snapshots so a fallback to the current term's points fails the test.
  const task = async (name, offset, size, points) => {
    const { rows: [{ id }] } = await db.query(`INSERT INTO training_sessions
      (semester_id,name,session_type,session_date,training_period,scheduled_at,created_by,roster_frozen,task_size,task_rule_snapshot)
      VALUES ($1,$2,'TASK',$3::date,'TASK',($3::date + TIME '07:10') AT TIME ZONE 'Asia/Shanghai',$4,TRUE,$5,$6::jsonb)
      RETURNING id`, [semesterId,name,day(offset),ids.command001,size,JSON.stringify({ version: 'task-snapshot', points })]);
    await db.query('INSERT INTO training_session_participants(session_id,user_id) VALUES ($1,$2),($1,$3)',
      [id,ids.logistics001,ids.reserve001]);
    return id;
  };
  const large = await task('到期大任务', -2, 'LARGE', 4.5);
  const manual = await task('已关闭小任务', -3, 'SMALL', 2);
  const overdue = await task('已过两段时限', -7, 'SMALL', 1.5);
  const pending = await task('有转入的待审批请假', -17, 'SMALL', 0);
  await db.query(`INSERT INTO leave_requests(user_id,semester_id,approver_id,leave_type,training_date,
    training_period,reason,status,training_session_id) VALUES ($1,$2,$3,'PRIVATE',$4,'WEEKDAY','等待审批','PENDING',$5)`,
  [ids.reserve001,semesterId,ids.command001,day(-17),pending]);
  const future = await task('未来任务', 1, 'LARGE', 3);
  const cancelled = await task('取消任务不补记', -6, 'SMALL', 1);
  await request(`/attendance/sessions/${cancelled}/cancel`, 'command001', 'POST', { reason: '取消任务时限核验' });
  await saveRecords(large, [{ userId: ids.reserve001, status: 'TASK_LATE', notes: '人工登记保留' }]);
  await saveRecords(manual, [{ userId: ids.logistics001, status: 'PRESENT' }], { closeSession: true });
  const unrelated = (await db.query(`INSERT INTO training_sessions
    (semester_id,name,session_type,session_date,training_period,created_by)
    VALUES ($1,'任务保存不触发训练','TRAINING',$2,'WEEKDAY',$3) RETURNING id`, [semesterId,day(-13),ids.command001])).rows[0].id;
  try {
    const changed = await update(6, 96, initial.revision);
    await update(0, 0, initial.revision, 409);
    assert.ok(changed.processing.pending >= 1);
    const waiting = await detail(pending);
    assert.equal(waiting.status, 'CLOSED');
    assert.equal(waiting.finalizedAt, null);
    await db.query("UPDATE leave_requests SET status='REJECTED' WHERE training_session_id=$1", [pending]);
    assert.equal(changed.processing.failed, 0);
    assert.equal(changed.processing.interrupted, false);
    assert.deepEqual(await request(automationPath), training);
    assert.equal((await detail(unrelated)).status, 'OPEN');
    assert.equal((await detail(cancelled)).recordedCount, 0);
    assert.equal((await detail(cancelled)).status, 'CANCELLED');
    assert.ok((await detail(overdue)).finalizedAt);
    assert.equal(await sourceNet([(await attendanceRow(overdue, 'reserve001')).id]), 1.5);
    const list = await request('/attendance/sessions?sessionType=TASK');
    for (const [id, offset] of [[large, -2], [manual, -3], [future, 1]]) {
      const row = await detail(id);
      assert.equal(row.status, id === future ? 'OPEN' : 'CLOSED');
      assert.equal(row.finalizedAt, null);
      assert.equal(row.automaticCloseAt && Date.parse(row.automaticCloseAt), id === future ? deadline(offset, 6) : null);
      assert.equal(Date.parse(row.automaticSealAt), deadline(offset, 102));
      assert.equal(list.find(item => item.id === id).automaticSealAt, row.automaticSealAt);
    }
    const present = await attendanceRow(large, 'logistics001');
    const late = await attendanceRow(large, 'reserve001');
    assert.equal((await detail(large)).recordedCount, 2);
    assert.equal(present.status, 'PRESENT');
    assert.equal(present.policy_version, 'task-snapshot');
    assert.equal(Number(present.score_points), 4.5);
    assert.equal(late.status, 'TASK_LATE');
    assert.equal(late.notes, '人工登记保留');
    assert.equal(present.score_event_id, null);
    assert.equal(late.score_event_id, null);

    const immediate = await update(0, 0, changed.revision);
    assert.ok((await detail(pending)).finalizedAt);
    assert.equal((await attendanceRow(pending, 'reserve001')).score_event_id, null);
    assert.ok((await detail(large)).finalizedAt);
    assert.ok((await detail(manual)).finalizedAt);
    assert.equal((await detail(future)).recordedCount, 0);
    assert.equal((await detail(unrelated)).status, 'OPEN');
    const repeated = await update(0, 0, immediate.revision);
    assert.equal(repeated.revision, immediate.revision);
    const missing = await attendanceRow(manual, 'reserve001');
    assert.equal(missing.status, 'PRESENT');
    assert.equal(await sourceNet([missing.id]), 2);
    assert.equal(await sourceNet([present.id]), 4.5);
    assert.equal(await sourceNet([late.id]), -4.5);
    const events = (await db.query(`SELECT event_type FROM score_events WHERE source_type='attendance_record'
      AND source_id=ANY($1::uuid[]) ORDER BY event_type`, [[present.id,late.id,missing.id]])).rows;
    assert.deepEqual(events.map(row => row.event_type), ['TASK_LARGE_PRESENT','TASK_LATE','TASK_SMALL_PRESENT']);
    const logs = await db.query(`SELECT action,details FROM audit_logs WHERE entity_id=$1
      AND action LIKE 'attendance.session.auto_%' ORDER BY action`, [large]);
    assert.deepEqual(logs.rows.map(x=>[x.action,x.details.sessionType,x.details.defaultedCount]), [
      ['attendance.session.auto_close','TASK',1], ['attendance.session.auto_finalize','TASK',0],
    ]);
  } finally {
    await update(initial.closeAfterHours, initial.sealAfterHours, (await request(path)).revision);
  }
});

test('按训练身份套用独立默认，允许同日两类分别发布并冻结各自名单', async () => {
  const original = await config();
  const profiles = {
    RESERVE: { smallTime: '07:25', largeTime: '08:20', location: '预备役集合点', weekdays: [2, 4] },
    FORMAL: { smallTime: '17:40', largeTime: '16:20', location: '正式役集合点', weekdays: [3, 5] },
  };
  const path = '/attendance/sessions';
  const date = day(151);
  const common = { name: '同日两类训练回归', sessionType: 'TRAINING', sessionDate: date, trainingPeriod: 'WEEKDAY' };
  try {
    await saveConfig({ ...original, defaults: { ...original.defaults, byMemberCategory: profiles } });
    const stored = await config();
    assert.deepEqual(stored.defaults.byMemberCategory, profiles);
    const { byMemberCategory: _profiles, ...legacyDefaults } = stored.defaults;
    await saveConfig({ ...stored, defaults: { ...legacyDefaults, location: '共用集合点' } });
    const scheduling = await request('/attendance/scheduling-context', 'saber001');
    assert.deepEqual(scheduling.defaults.byMemberCategory, profiles);
    assert.equal(scheduling.defaults.location, '共用集合点');

    const sessions = {};
    for (const [category, endTime] of [['RESERVE', '08:25'], ['FORMAL', '18:40']]) {
      const draft = { ...common, targetMemberCategory: category, endTime };
      const preview = await request(path + '/preview', 'saber001', 'POST', draft);
      assert.equal(preview.createCount, 1);
      assert.equal(preview.items[0].scheduledTime, profiles[category].smallTime);
      assert.equal(preview.items[0].location, profiles[category].location);
      assert.ok(preview.members.length);
      assert.ok(preview.members.every(member => category === 'FORMAL' ? member.memberType === 'formal' : member.memberType.startsWith('reserve_')));
      const session = await request(path, 'saber001', 'POST', {
        ...draft, expectedPriorityRevision: preview.priorityRevision, expectedPolicyVersion: preview.policyVersion,
      });
      sessions[category] = session.id;
      const detail = await request(`${path}/${session.id}`);
      assert.equal(detail.session.targetMemberCategory, category);
      assert.equal(detail.session.location, profiles[category].location);
      assert.deepEqual(detail.members.map(member => member.id).sort(), preview.members.map(member => member.id).sort());
    }
    await request(path + '/preview', 'saber001', 'POST', {
      ...common, targetMemberCategory: 'RESERVE', endTime: '08:25', participantIds: [ids.logistics001],
    }, 400);
    await request(`${path}/${sessions.RESERVE}/audience-preview`, 'saber001', 'POST', { participantIds: [ids.logistics001] }, 400);
    const overlap = await request(path + '/preview', 'saber001', 'POST', { ...common, scheduledTime: '20:00', endTime: '21:00' });
    assert.equal(overlap.createCount, 0);

    const batchDate = day(152);
    const weekday = new Date(`${batchDate}T00:00:00Z`).getUTCDay();
    const scheduledTime = weekday === 0 || weekday === 6 ? profiles.RESERVE.largeTime : profiles.RESERVE.smallTime;
    const draft = { name: '身份默认批量回归', startDate: batchDate, endDate: batchDate, weekdays: [weekday], endTime: '09:00', targetMemberCategory: 'RESERVE' };
    const preview = await request(path + '/batch-preview', 'saber001', 'POST', draft);
    assert.equal(preview.createCount, 1);
    assert.equal(preview.location, profiles.RESERVE.location);
    assert.equal(preview.items[0].scheduledTime, scheduledTime);
    const batch = await request(path + '/batch', 'saber001', 'POST', {
      ...draft, expectedPriorityRevision: preview.priorityRevision, expectedPolicyVersion: preview.policyVersion,
    });
    const detail = await request(`${path}/${batch.firstId}`);
    assert.equal(detail.session.targetMemberCategory, 'RESERVE');
    assert.ok(detail.members.every(member => member.memberType.startsWith('reserve_')));
    assert.equal(detail.session.location, profiles.RESERVE.location);
  } finally {
    const current = await config();
    await saveConfig({ ...original, version: current.version, defaults: { ...original.defaults, byMemberCategory: original.defaults.byMemberCategory ?? {} } });
  }
});

test('各身份的大小训练日用于单场、批量和请假扣分，旧客户端保存不清空已有配置', async () => {
  const path = '/attendance/sessions';
  const initial = await config();
  const shared = { ...initial.defaults, smallTime: '09:00', weekdays: [3, 0], largeWeekdays: [3], enabledPeriods: ['WEEKDAY', 'WEEKEND'] };
  const profiles = {
    RESERVE: { smallTime: '07:20', largeTime: '08:30', location: '预备役集合点', weekdays: [3, 0], largeWeekdays: [3] },
    FORMAL: { smallTime: '17:15', largeTime: '18:20', location: '正式役集合点', weekdays: [3, 0], largeWeekdays: [0] },
  };
  const sundayOffset = 160 + (7 - new Date(day(160) + 'T00:00:00Z').getUTCDay()) % 7;
  const sunday = day(sundayOffset), wednesday = day(sundayOffset + 3);
  const singleBody = { name: '周日独立默认', sessionDate: sunday, sessionType: 'TRAINING', endTime: '19:30' };
  const batchBody = { name: '周三独立默认', startDate: wednesday, endDate: wednesday, weekdays: [3], endTime: '19:30' };
  await saveConfig({ ...initial, defaults: { ...shared, byMemberCategory: profiles } });
  const stored = await config();
  assert.deepEqual(stored.defaults.byMemberCategory, profiles);
  assert.deepEqual(stored.defaults.largeWeekdays, [3]);
  const invalid = { ...shared, byMemberCategory: { RESERVE: { ...profiles.RESERVE, largeWeekdays: [6] } } };
  await request('/scoring/training-config/' + semesterId, 'command001', 'PATCH',
    { defaults: invalid, penalties: stored.penalties, expectedVersion: stored.version }, 400);
  const publish = (suffix, body) => request(path + suffix, 'saber001', 'POST', body);
  const overridden = await publish('/preview', { ...singleBody, targetMemberCategory: 'RESERVE', trainingPeriod: 'WEEKEND' });
  assert.equal(overridden.items[0].scheduledTime, profiles.RESERVE.largeTime);
  const common = await publish('/preview', singleBody);
  assert.equal(common.items[0].trainingPeriod, 'WEEKDAY');
  const created = [];
  for (const targetMemberCategory of ['RESERVE', 'FORMAL']) {
    const profile = profiles[targetMemberCategory];
    for (const [body, batch] of [[singleBody, false], [batchBody, true]]) {
      const draft = { ...body, targetMemberCategory };
      const preview = await publish(batch ? '/batch-preview' : '/preview', draft);
      const large = (targetMemberCategory === 'RESERVE') === batch;
      const period = large ? 'WEEKEND' : 'WEEKDAY';
      const time = large ? profile.largeTime : profile.smallTime;
      assert.equal(preview.createCount, 1);
      assert.equal(preview.items[0].trainingPeriod, period);
      assert.equal(preview.items[0].scheduledTime, time);
      const result = await publish(batch ? '/batch' : '', {
        ...draft, expectedPolicyVersion: preview.policyVersion, expectedPriorityRevision: preview.priorityRevision,
      });
      const id = batch ? result.firstId : result.id;
      const { rows: [session] } = await db.query(`SELECT training_period, leave_rule_snapshot,
        TO_CHAR(scheduled_at AT TIME ZONE 'Asia/Shanghai','HH24:MI') AS time FROM training_sessions WHERE id=$1`, [id]);
      assert.equal(session.training_period, period);
      assert.equal(session.time, time);
      assert.deepEqual(session.leave_rule_snapshot.penalty, stored.penalties[period + '_LEAVE']);
      created.push(id);
    }
  }
  const legacy = JSON.parse(JSON.stringify(stored.defaults));
  delete legacy.largeWeekdays;
  delete legacy.byMemberCategory.RESERVE.largeWeekdays;
  delete legacy.byMemberCategory.FORMAL.largeWeekdays;
  legacy.byMemberCategory.FORMAL.weekdays = [3];
  await saveConfig({ ...stored, defaults: legacy });
  const updated = await config();
  assert.deepEqual(updated.defaults.largeWeekdays, [3]);
  assert.deepEqual(updated.defaults.byMemberCategory.RESERVE.largeWeekdays, [3]);
  assert.deepEqual(updated.defaults.byMemberCategory.FORMAL.largeWeekdays, []);
  updated.defaults.largeWeekdays = [];
  updated.defaults.enabledPeriods = ['WEEKDAY'];
  await saveConfig(updated);
  assert.deepEqual((await config()).defaults.largeWeekdays, []);
  const disabled = { ...singleBody, targetMemberCategory: 'RESERVE', sessionDate: day(sundayOffset + 10) };
  await request(path + '/preview', 'saber001', 'POST', disabled, 400);
  await request(path, 'saber001', 'POST', disabled, 400);
  assert.equal((await request(path + '/' + created[1])).session.trainingPeriod, 'WEEKEND');
});

test('两个设置入口共享请假规则，调整时重算待封账及已封账分数，出勤、原名单与封账时间受保护', async () => {
  const path = '/scoring/score-settings';
  const first = await request(path);
  const patch = (sections, expectedVersion, status = 200, actor = 'command001') =>
    request(path + '/' + semesterId, actor, 'PATCH', { sections, expectedVersion }, status);
  const { leave, schedule, incidents } = first.sections;
  const legacy = await config();
  assert.equal(leave.WEEKDAY_LEAVE.reserve, -legacy.penalties.WEEKDAY_LEAVE.reserve || 0);
  await patch({leave}, first.version, 403, 'reserve001');
  await patch({leave, incidents}, first.version, 400);
  for (const reserve of [null, '', '3', 3.001, -1001, 1001]) {
    await patch({leave: {...leave, WEEKDAY_LEAVE: {reserve, other: 0}}}, first.version, 400);
  }
  const signed = { ...leave, WEEKDAY_LEAVE: { reserve: 2.5, other: -3 }, SICK_LEAVE: { reserve: -1, other: 1.5 },
    SPECIAL_LEAVE: { reserve: 3, other: -2 } };
  const saved = await patch({leave:signed}, first.version);
  await patch({leave}, first.version, 409);
  const updated = await request(path);
  assert.deepEqual(updated.sections,{...first.sections,leave:signed});
  assert.equal((await config()).defaults.specialLeavePenalty.reserve, -3);
  const published = await request('/attendance/sessions','command001','POST', single(day(145)));
  const rows = [{userId:ids.reserve001,status:'LEAVE_PERSONAL',notes:'事假核验'}, {userId:ids.logistics001,status:'LEAVE_SICK'}];
  await saveRecords(published.id, rows, {closeSession:true});
  const lockedFacts = async () => (await db.query(`SELECT t.status,t.closed_at,t.finalized_at,t.finalized_by,
    ARRAY(SELECT user_id FROM training_session_participants WHERE session_id=t.id ORDER BY user_id) AS roster,
    (SELECT jsonb_agg(jsonb_build_array(id,user_id,status,notes,recorded_by,recorded_at) ORDER BY user_id)
      FROM attendance_records WHERE session_id=t.id) AS attendance
    FROM training_sessions t WHERE t.id=$1`,[published.id])).rows[0];
  const pendingFacts = await lockedFacts();
  assert.equal(pendingFacts.status,'CLOSED');
  assert.equal(pendingFacts.finalized_at,null);
  assert.equal(Number((await attendanceRow(published.id,'reserve001')).score_points),2.5);
  assert.equal(Number((await attendanceRow(published.id,'logistics001')).score_points),1.5);
  const res = await patch({leave, schedule}, saved.version);
  assert.ok(res.changedRecords >= 2);
  assert.deepEqual(await lockedFacts(),pendingFacts);
  const beforeSeal = await attendanceRow(published.id,'reserve001');
  assert.equal(Number(beforeSeal.score_points),leave.WEEKDAY_LEAVE.reserve);
  assert.equal(beforeSeal.score_event_id,null);
  const latest = await request(path);
  assert.equal(latest.version, res.version);
  assert.deepEqual(latest.sections.leave,leave);
  await saveRecords(published.id, rows, {finalizeSession:true});
  const sealedFacts = await lockedFacts();
  assert.ok(sealedFacts.finalized_at);
  const original = await attendanceRow(published.id,'reserve001');
  assert.ok(original.score_event_id);
  assert.equal(await sourceNet([original.id]),leave.WEEKDAY_LEAVE.reserve);
  const sick = await attendanceRow(published.id,'logistics001');
  assert.equal(await sourceNet([sick.id]),leave.SICK_LEAVE.other);
  const revised = await patch({ leave:signed },latest.version);
  assert.ok(revised.changedRecords >= 2);
  assert.deepEqual(await lockedFacts(),sealedFacts);
  assert.equal((await attendanceRow(published.id,'reserve001')).score_event_id, original.score_event_id);
  assert.equal(await sourceNet([original.id]), 2.5);
  assert.equal(await sourceNet([sick.id]), 1.5);
  await saveRecords(published.id, [{ userId:ids.reserve001, status:'PRESENT' }], {}, 'command001', 400);
  const idsBeforeZero = (await db.query('SELECT id FROM score_events WHERE source_id=ANY($1::uuid[]) ORDER BY id', [[original.id,sick.id]])).rows;
  assert.equal(idsBeforeZero.length,2);
  const zeroed = await patch({leave:{...signed,WEEKDAY_LEAVE:{reserve:0,other:-3}}}, revised.version);
  assert.equal(await sourceNet([original.id]),0);
  assert.equal((await attendanceRow(published.id,'reserve001')).score_event_id, original.score_event_id);
  await patch({leave}, zeroed.version);
  assert.equal(await sourceNet([original.id]),leave.WEEKDAY_LEAVE.reserve);
  assert.deepEqual((await db.query('SELECT id FROM score_events WHERE source_id=ANY($1::uuid[]) ORDER BY id', [[original.id,sick.id]])).rows,idsBeforeZero);
  assert.deepEqual(await lockedFacts(),sealedFacts);
});
