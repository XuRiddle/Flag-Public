// Uses only a uniquely named disposable database and a loopback API, with mail disabled.
const assert = require('node:assert/strict');
const { before, after, test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createServer } = require('node:net');
const { randomBytes } = require('node:crypto');
const { Pool } = require('pg');
const apiDirectory = path.resolve(__dirname, '..'), settings = {};
try { for (const line of readFileSync(path.resolve(apiDirectory, '../../.env'), 'utf8').split(/\r?\n/)) {
  const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/); if (match) settings[match[1]] = match[2].replace(/^(["'])(.*)\1$/, '$2');
} } catch (error) { if (error.code !== 'ENOENT') throw error; }
const databaseName = `flag_priority_test_${Date.now()}_${randomBytes(3).toString('hex')}`;
const connection = { host: '127.0.0.1', port: 5432, user: process.env.POSTGRES_USER ?? settings.POSTGRES_USER ?? 'flag_guard', password: process.env.POSTGRES_PASSWORD ?? settings.POSTGRES_PASSWORD ?? 'flag_guard_dev' };
const owner = new Pool({ ...connection, database: 'postgres' }), tokens = {}, ids = {};
let db, server, base, semesterId, created = false, logs = '', sequence = 20;
const day = offset => new Date(Date.now() + 8 * 3600000 + offset * 86400000).toISOString().slice(0,10);
async function request(endpoint, actor = 'reserve001', method = 'GET', body, expected = method === 'POST' ? 201 : 200) {
  const response = await fetch(base + endpoint, { method, headers: { 'Content-Type': 'application/json', ...(tokens[actor] ? { Authorization: 'Bearer ' + tokens[actor] } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(15000) });
  const result = await response.json(); assert.equal(response.status, expected, `${endpoint}: ${JSON.stringify(result)}`); return result;
}
before(async () => {
  await owner.query(`CREATE DATABASE "${databaseName}"`); created = true;
  db = new Pool({ ...connection, database: databaseName });
  const probe = createServer(); probe.listen(0, '127.0.0.1'); await once(probe, 'listening'); const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  base = `http://127.0.0.1:${port}/api`;
  server = spawn(process.execPath, ['dist/main.js'], { cwd: apiDirectory, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env,
    NODE_ENV: 'test', DATABASE_INIT_MODE: 'demo', DATABASE_URL: `postgresql://${encodeURIComponent(connection.user)}:${encodeURIComponent(connection.password)}@127.0.0.1:5432/${databaseName}`,
    JWT_SECRET: randomBytes(32).toString('hex'), API_HOST: '127.0.0.1', API_PORT: String(port), MAIL_ENABLED: 'false' } });
  for (const stream of [server.stdout, server.stderr]) stream.on('data', chunk => logs = (logs + chunk).slice(-12000));
  let ready = false;
  for (let i=0; i<150; i++) { if (server.exitCode !== null) throw new Error(logs); try { ready = (await request('/health')).status === 'ok'; } catch {} if (ready) break; await new Promise(resolve => setTimeout(resolve,200)); }
  assert.ok(ready, logs);
  semesterId = (await db.query('SELECT id FROM semesters WHERE is_active=TRUE')).rows[0].id;
  await db.query(`INSERT INTO user_capability_overrides(user_id,capability_code,effect,scope_type)
    SELECT id,'attendance.manage','ALLOW','GLOBAL' FROM users WHERE username='developer001'`);
  await db.query('UPDATE semesters SET starts_on=$1,ends_on=$2 WHERE id=$3', [day(-10),day(100),semesterId]);
  for (const username of ['reserve001','captain001','saber001','logistics001','publicity001','command001','developer001','visitor001']) {
    ids[username] = (await db.query('SELECT id FROM users WHERE username=$1', [username])).rows[0].id;
    tokens[username] = (await request('/auth/login','', 'POST', { username,password:'DemoOnly-1234' })).accessToken;
  }
  const config = await request('/scoring/training-config','command001');
  if (!config.defaults.enabledPeriods.includes('SPECIAL')) config.defaults.enabledPeriods.push('SPECIAL');
  config.defaults.specialLeavePenalty={reserve:7.5,other:2.5};
  await request(`/scoring/training-config/${semesterId}`,'command001','PATCH',{ expectedVersion:config.version,defaults:config.defaults,penalties:config.penalties });
});
after(async () => {
  if (server && server.exitCode === null && !server.signalCode) { const stopped = once(server,'exit'); server.kill(); await stopped; }
  if (db) await db.end();
  if (created) { assert.match(databaseName,/^flag_priority_test_\d+_[a-f0-9]{6}$/); await owner.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`); }
  await owner.end();
});
const people = (names) => names.map(name=>ids[name]);
const draft = (date,extra={}) => ({name:'优先级验收'+date,sessionType:'TRAINING',sessionDate:day(date),trainingPeriod:'WEEKEND',scheduledTime:'18:30', endTime: '19:30',location:'隔离验收操场',...extra});
async function group(date,names=['reserve001','logistics001']) {
  const id=(await request('/training-groups','command001','POST',{name:'优先级备赛'+date,memberIds:people(names)})).id;
  return draft(date,{name:'备赛训练'+date,trainingPeriod:'SPECIAL',targetGroupId:id});
}
async function preview(body) {return request('/attendance/sessions/preview','command001','POST',body);}
async function publish(body,inspection) {
  const checked=inspection ?? await preview(body);
  return request('/attendance/sessions','command001','POST',{...body,expectedPolicyVersion:checked.policyVersion,
    expectedAudienceRevision:checked.audienceRevision,expectedPriorityRevision:checked.priorityRevision});
}
const detail = id=>request('/attendance/sessions/'+id,'command001');
const leave = (sessionId,actor)=>request('/leaves',actor,'POST',{trainingSessionId:sessionId,leaveType:'PRIVATE',reason:'同一时间有事需要请假'});
const approve = id=>request('/leaves/'+id+'/review','command001','PATCH',{status:'APPROVED'});
async function task(date,names=['reserve001','logistics001']) {
  const body=draft(date,{name:'任务'+date,sessionType:'TASK',taskSize:'SMALL',participantIds:people(names)});
  delete body.trainingPeriod;return body;
}
test('备赛先发布：普通训练仍可发布，自动排除已有更高优先级安排的成员',async()=>{
  const higher=await publish(await group(20)); const body=draft(20);const checked=await preview(body);
  assert.equal(checked.createCount,1);assert.equal(checked.items[0].roster.excludedCount,2);
  for(const id of people(['reserve001','logistics001'])) {
    const member=checked.items[0].roster.members.find(member=>member.id===id);
    assert.equal(member.selected,false);assert.equal(member.selectable,false);assert.match(member.reason,/更高优先级/);
  }
  const lower=await publish(body,checked);const lowerPeople=(await detail(lower.id)).members.map(member=>member.id);
  assert.ok(!lowerPeople.includes(ids.reserve001));assert.ok(!lowerPeople.includes(ids.logistics001));assert.ok(lowerPeople.length>0);
  assert.deepEqual((await detail(higher.id)).members.map(member=>member.id).sort(),people(['reserve001','logistics001']).sort());
  assert.ok(!(await request('/leaves/training-options')).some(item=>item.id===lower.id));
});
test('普通训练先发布：备赛发布原子转移待审批和已批准请假，保留申请身份及审批结果',async()=>{
  const lower=await publish(draft(21));const pending=await leave(lower.id,'reserve001');const approved=await leave(lower.id,'logistics001');await approve(approved.id);
  const original=(await db.query('SELECT id,status,reviewed_by,reviewed_at,created_at FROM leave_requests WHERE id=$1',[approved.id])).rows[0];
  const higherBody=await group(21);const checked=await preview(higherBody);
  assert.equal(checked.items[0].roster.transferCount,2);assert.equal(checked.items[0].roster.transferLeaveCount,2);
  const higher=await publish(higherBody,checked);
  const rows=(await db.query('SELECT * FROM leave_requests WHERE id=ANY($1::uuid[])',[ [pending.id,approved.id] ])).rows;
  for(const row of rows)assert.equal(row.training_session_id,higher.id);
  const moved=rows.find(row=>row.id===approved.id);assert.equal(moved.status,'APPROVED');assert.equal(moved.reviewed_by,original.reviewed_by);
  assert.equal(moved.reviewed_at.getTime(),original.reviewed_at.getTime());assert.equal(moved.created_at.getTime(),original.created_at.getTime());
  assert.equal(rows.find(row=>row.id===pending.id).status,'PENDING');
  assert.equal((await db.query('SELECT 1 FROM attendance_records WHERE session_id=$1 AND user_id=ANY($2::uuid[])',[lower.id,people(['reserve001','logistics001'])])).rowCount,0);
  assert.equal((await detail(higher.id)).members.find(member=>member.id===ids.logistics001).hasApprovedLeave,true);
  assert.equal((await db.query('SELECT score_points FROM attendance_records WHERE session_id=$1 AND user_id=$2',[higher.id,ids.logistics001])).rows[0].score_points,'-2.50');
  assert.ok((await request('/leaves','saber001')).every(row=>row.id!==pending.id || !row.canReview));
  assert.equal((await request('/leaves','command001')).find(row=>row.id===pending.id).canReview,true);
  await approve(pending.id);assert.equal((await db.query('SELECT status FROM attendance_records WHERE session_id=$1 AND user_id=$2',[higher.id,ids.reserve001])).rows[0].status,'LEAVE_APPROVED');
});
test('任务最高优先级：请假及销假一并转入，任务异常扣分替换训练扣分并阻止重复封账',async()=>{
  const lower=await publish(await group(22));const pending=await leave(lower.id,'reserve001');const approved=await leave(lower.id,'logistics001');await approve(approved.id);
  const cancellation=await request('/leaves/'+approved.id+'/cancellation-request','logistics001','POST');
  const higher=await publish(await task(22));let members=(await detail(higher.id)).members;
  const approvedMember=members.find(member=>member.id===ids.logistics001);assert.equal(approvedMember.attendanceStatus,'LEAVE_APPROVED');assert.equal(approvedMember.hasApprovedLeave,true);assert.equal(approvedMember.scorePoints,-1);
  assert.equal((await request('/leaves','logistics001')).find(row=>row.id===approved.id).trainingPeriod,'TASK');
  await request('/attendance/sessions/'+higher.id+'/records','command001','PUT',{records:[{userId:ids.reserve001,status:'PRESENT'},{userId:ids.logistics001,status:'LEAVE_APPROVED'}],closeSession:true});
  let revision=(await detail(higher.id)).session.revision;
  await request('/attendance/sessions/'+higher.id+'/records','command001','PUT',{records:[{userId:ids.reserve001,status:'PRESENT'}],finalizeSession:true,expectedRevision:revision},400);
  await approve(pending.id);
  assert.equal((await db.query('SELECT score_points FROM attendance_records WHERE session_id=$1 AND user_id=$2',[higher.id,ids.reserve001])).rows[0].score_points,'-1.00');
  const requestRow=(await db.query("SELECT id FROM leave_cancellation_requests WHERE leave_request_id=$1 AND status='PENDING'",[approved.id])).rows[0];assert.ok(requestRow);
  await request('/leaves/cancellation-requests/'+requestRow.id+'/review','command001','PATCH',{status:'APPROVED'});
  const restored=(await db.query('SELECT status,score_points FROM attendance_records WHERE session_id=$1 AND user_id=$2',[higher.id,ids.logistics001])).rows[0];
  assert.equal(restored.status,'PRESENT');assert.equal(restored.score_points,'1.00');
  revision=(await detail(higher.id)).session.revision;
  await request('/attendance/sessions/'+higher.id+'/records','command001','PUT',{records:[{userId:ids.reserve001,status:'LEAVE_APPROVED'},{userId:ids.logistics001,status:'PRESENT'}],finalizeSession:true,expectedRevision:revision});
  assert.equal(Number((await db.query('SELECT SUM(points) AS total FROM score_events WHERE source_type=\'attendance_record\' AND source_id IN(SELECT id FROM attendance_records WHERE session_id=$1)',[higher.id])).rows[0].total),0);
  assert.equal((await db.query('SELECT 1 FROM attendance_records WHERE session_id=$1',[lower.id])).rowCount,0);
});
test('同优先级不得自动转移，可取消冲突成员并额外勾选组织外的有效队员',async()=>{
  await publish(await group(23,['reserve001']));const body=await group(28,['reserve001','logistics001']);body.sessionDate=day(23);body.name='同级另一个备赛';
  const checked=await preview(body);assert.equal(checked.createCount,0);assert.match(checked.items[0].roster.messages.join(''),/同优先级/);
  await request('/attendance/sessions','command001','POST',body,409);
  const adjusted={...body,participantIds:people(['logistics001','publicity001'])};const updated=await preview(adjusted);assert.equal(updated.createCount,1);
  const created=await publish(adjusted,updated);assert.deepEqual((await detail(created.id)).members.map(member=>member.id).sort(),people(['logistics001','publicity001']).sort());
});
test('预览后发布新任务或审批变化，旧预览拒绝执行，所有名单与请假保持原状',async()=>{
  const lower=await publish(draft(24));const requestRow=await leave(lower.id,'reserve001');
  const higherBody=await group(24,['reserve001']);const checked=await preview(higherBody);
  await approve(requestRow.id);
  const before=(await db.query('SELECT to_jsonb(lr) AS row FROM leave_requests lr WHERE id=$1',[requestRow.id])).rows[0].row;
  await request('/attendance/sessions','command001','POST',{...higherBody,expectedPriorityRevision:checked.priorityRevision},409);
  assert.deepEqual((await db.query('SELECT to_jsonb(lr) AS row FROM leave_requests lr WHERE id=$1',[requestRow.id])).rows[0].row,before);
  assert.ok((await detail(lower.id)).members.some(member=>member.id===ids.reserve001));
  assert.equal((await db.query('SELECT 1 FROM training_sessions WHERE target_group_id=$1',[higherBody.targetGroupId])).rowCount,0);
});
test('人工考勤、关闭场次和归属不明旧请假不会被自动覆盖',async()=>{
  const lower=await publish(draft(25));await request('/attendance/sessions/'+lower.id+'/records','command001','PUT',{records:[{userId:ids.reserve001,status:'PRESENT'}]});
  const body=await group(25,['reserve001']);const checked=await preview(body);
  assert.equal(checked.createCount,0);assert.match(checked.items[0].roster.members.find(member=>member.id===ids.reserve001).reason,/人工考勤/);
  await request('/attendance/sessions','command001','POST',body,409);
  const snapshot=(await db.query('SELECT to_jsonb(ar) AS row FROM attendance_records ar WHERE session_id=$1',[lower.id])).rows;
  assert.equal(snapshot[0].row.status,'PRESENT');
  await db.query("UPDATE training_sessions SET status='CLOSED',closed_at=NOW() WHERE id=$1",[lower.id]);
  assert.match((await preview(body)).items[0].roster.members.find(member=>member.id===ids.reserve001).reason,/关闭或封账/);
});
test('并发发布由学期事务锁串行化，最后仅高优先级场次包含重叠成员',async()=>{
  const high=await group(26,['reserve001']);const low=draft(26,{participantIds:people(['reserve001','logistics001'])});
  const [a,b]=await Promise.all([request('/attendance/sessions','command001','POST',low),request('/attendance/sessions','command001','POST',high)]);
  assert.ok(!(await detail(a.id)).members.some(member=>member.id===ids.reserve001));assert.ok((await detail(b.id)).members.some(member=>member.id===ids.reserve001));
});
test('批量预览逐场分配名单，支持逐场额外勾选并以整体版本核对发布',async()=>{
  await publish(await group(27,['reserve001']));const date=day(27), weekday=new Date(date+'T00:00:00Z').getUTCDay();
  const body={name:'批量优先级名单',startDate:date,endDate:date,weekdays:[weekday],weekdayPlans:[{weekday,trainingPeriod:'WEEKEND',scheduledTime:'18:30', endTime: '19:30'}]};
  const first=await request('/attendance/sessions/batch-preview','command001','POST',body);assert.equal(first.createCount,1);assert.equal(first.items[0].roster.excludedCount,1);
  const adjusted={...body,rosterSelections:[{sessionDate:date,trainingPeriod:'WEEKEND',scheduledTime:'18:30',participantIds:people(['logistics001','publicity001'])}]};
  const checked=await request('/attendance/sessions/batch-preview','command001','POST',adjusted);
  const created=await request('/attendance/sessions/batch','command001','POST',{...adjusted,expectedPriorityRevision:checked.priorityRevision});assert.equal(created.created,1);
  assert.deepEqual((await detail(created.firstId)).members.map(member=>member.id).sort(),people(['logistics001','publicity001']).sort());
});
test('旧版未绑定请假仅在归属唯一时转移，归属不明的申请和名单保持不变',async()=>{
  const lower=await publish(draft(30));
  await db.query('UPDATE training_sessions SET roster_frozen=FALSE WHERE id=$1',[lower.id]);
  await db.query(`INSERT INTO training_sessions(semester_id,name,session_type,session_date,training_period,scheduled_at,created_by)
    VALUES($1,'同日旧场次','TRAINING',$2,'SPECIAL',$3,$4)`,[semesterId,day(30),day(30)+'T20:00:00+08:00',ids.command001]);
  const legacy=(await db.query(`INSERT INTO leave_requests(user_id,semester_id,approver_id,leave_type,training_date,training_period,reason)
    VALUES($1,$2,$3,'PRIVATE',$4,'WEEKEND','旧版未关联具体场次的请假') RETURNING id`,[ids.reserve001,semesterId,ids.captain001,day(30)])).rows[0];
  const body=await group(30,['reserve001']);const checked=await preview(body);assert.equal(checked.createCount,0);
  assert.match(checked.items[0].roster.members.find(member=>member.id===ids.reserve001).reason,/旧请假归属不明确/);
  await request('/attendance/sessions','command001','POST',body,409);
  assert.equal((await db.query('SELECT training_session_id FROM leave_requests WHERE id=$1',[legacy.id])).rows[0].training_session_id,null);
  assert.ok((await detail(lower.id)).members.some(member=>member.id===ids.reserve001));
});
test('转移中任一步写入失败，目标场次、原名单、请假、考勤和扣分全部回滚',async()=>{
  const lower=await publish(draft(31));const approved=await leave(lower.id,'reserve001');await approve(approved.id);
  const snapshot=async()=> (await db.query(`SELECT to_jsonb(lr) AS leave,
    (SELECT jsonb_agg(to_jsonb(tp) ORDER BY user_id) FROM training_session_participants tp WHERE session_id=$1) AS participants,
    (SELECT jsonb_agg(to_jsonb(ar) ORDER BY id) FROM attendance_records ar WHERE session_id=$1) AS attendance,
    (SELECT jsonb_agg(to_jsonb(e) ORDER BY id) FROM score_events e WHERE source_id=$2) AS scores
    FROM leave_requests lr WHERE id=$2`,[lower.id,approved.id])).rows[0];
  const before=await snapshot();const body=await group(31,['reserve001']);
  await db.query(`CREATE FUNCTION reject_priority_transfer() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.user_id='${ids.reserve001}'::uuid AND NEW.session_id<>'${lower.id}'::uuid THEN
      RAISE EXCEPTION 'isolated rollback verification' USING ERRCODE='23505'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER reject_priority_transfer BEFORE INSERT ON attendance_records FOR EACH ROW EXECUTE FUNCTION reject_priority_transfer()`);
  try {await request('/attendance/sessions','command001','POST',body,409);}
  finally {await db.query('DROP TRIGGER reject_priority_transfer ON attendance_records; DROP FUNCTION reject_priority_transfer()');}
  assert.deepEqual(await snapshot(),before);
  assert.equal((await db.query('SELECT 1 FROM training_sessions WHERE target_group_id=$1',[body.targetGroupId])).rowCount,0);
});
test('已驳回申请保留结果随本人转移，已撤销历史不被重新激活',async()=>{
  const lower=await publish(draft(32));const rejected=await leave(lower.id,'reserve001');
  await request('/leaves/'+rejected.id+'/review','command001','PATCH',{status:'REJECTED',reviewNote:'原审批结果保留'});
  const cancelled=await leave(lower.id,'logistics001');await request('/leaves/'+cancelled.id+'/cancel','logistics001','PATCH');
  const higher=await publish(await group(32));
  const rows=(await db.query('SELECT id,status,training_session_id,review_note FROM leave_requests WHERE id=ANY($1::uuid[])',[[rejected.id,cancelled.id]])).rows;
  assert.equal(rows.find(row=>row.id===rejected.id).training_session_id,higher.id);assert.equal(rows.find(row=>row.id===rejected.id).status,'REJECTED');
  assert.equal(rows.find(row=>row.id===rejected.id).review_note,'原审批结果保留');
  assert.equal(rows.find(row=>row.id===cancelled.id).training_session_id,lower.id);assert.equal(rows.find(row=>row.id===cancelled.id).status,'CANCELLED');
});

test('调整特殊训练分值会补记并重算本学期已封账和待封账出勤，保留异常和原考勤事实', async () => {
  const historical = await publish(await group(34));
  const pending = await publish(await group(35, ['reserve001']));
  const historicalRecords = [
    { userId: ids.reserve001, status: 'PRESENT' },
    { userId: ids.logistics001, status: 'ABSENT' },
  ];
  const pendingRecords = [{ userId: ids.reserve001, status: 'PRESENT' }];
  const save = (id, body) => request(`/attendance/sessions/${id}/records`, 'command001', 'PUT', body);
  const finalize = async (id, records) => {
    const { session } = await detail(id);
    return save(id, { records, finalizeSession: true, expectedRevision: session.revision });
  };
  await save(historical.id, { records: historicalRecords, closeSession: true });
  await finalize(historical.id, historicalRecords);
  await save(pending.id, { records: pendingRecords, closeSession: true });
  const facts = async () => (await db.query(`SELECT t.id,t.status,t.closed_at,t.finalized_at,t.finalized_by,
    ARRAY(SELECT user_id FROM training_session_participants WHERE session_id=t.id ORDER BY user_id) AS roster,
    (SELECT jsonb_agg(jsonb_build_array(id,user_id,status,notes,recorded_by,recorded_at) ORDER BY user_id)
     FROM attendance_records WHERE session_id=t.id) AS attendance
    FROM training_sessions t WHERE t.id=ANY($1::uuid[]) ORDER BY t.id`, [[historical.id,pending.id]])).rows;
  const before = await facts();
  const specialEntry = async (sessionId) => (await db.query(`SELECT ar.score_event_id,ar.score_points::float8 AS points
    FROM attendance_records ar WHERE ar.session_id=$1 AND ar.user_id=$2`, [sessionId,ids.reserve001])).rows[0];

  const bonuses = async () => (await db.query(`SELECT ar.session_id,e.event_type,e.points::float8 AS points,
    e.source_id=ar.id AND ar.score_event_id=e.id AS linked,ar.score_points::float8 AS attendance_points,
    ar.policy_version=e.policy_version AS matches_version
    FROM attendance_records ar JOIN score_events e ON e.source_id=ar.id
    WHERE ar.session_id=ANY($1::uuid[]) AND e.event_type='SPECIAL_TRAINING_PRESENT' ORDER BY e.created_at`,
  [[historical.id,pending.id]])).rows;
  assert.deepEqual(await bonuses(), []);

  const policy = await request('/scoring/config', 'command001');
  assert.equal(policy.config.specialTrainingReward, null);
  const setPolicy = (config, expectedVersion) => request(`/scoring/config/${semesterId}`, 'command001', 'PATCH', { config,expectedVersion });
  const first = await setPolicy({ ...policy.config, specialTrainingReward: 2.5 }, policy.version);
  assert.ok(first.changedRecords >= 2);
  const expected = (sessionId, points) => ({ session_id:sessionId,event_type:'SPECIAL_TRAINING_PRESENT',points,
    linked:true,attendance_points:points,matches_version:true });
  assert.deepEqual(await bonuses(), [expected(historical.id,2.5)]);
  assert.deepEqual(await specialEntry(pending.id), { score_event_id:null, points:2.5 });
  const original = await specialEntry(historical.id);
  assert.ok(original.score_event_id);
  assert.deepEqual(await facts(),before);

  const second = await setPolicy({ ...policy.config, specialTrainingReward: 3 }, first.version);
  assert.deepEqual(await specialEntry(historical.id), { score_event_id:original.score_event_id, points:3 });
  assert.deepEqual(await specialEntry(pending.id), { score_event_id:null, points:3 });
  assert.deepEqual(await facts(),before);
  const { specialTrainingReward, ...legacyConfig } = policy.config;
  await setPolicy(legacyConfig, second.version);
  assert.equal((await request('/scoring/config', 'command001')).config.specialTrainingReward,3);
  await finalize(pending.id, pendingRecords);
  assert.deepEqual(await bonuses(), [expected(historical.id,3),expected(pending.id,3)]);
});

test('普通训练和任务计分可独立重算，转入请假、销假和自动封账均采用更新后的规则', async () => {
  const settings = await request('/scoring/score-settings', 'command001');
  let version = settings.version;
  async function saveSection(sections) {
    const saved = await request('/scoring/score-settings/' + semesterId, 'command001', 'PATCH',
      { expectedVersion: version, sections });
    version = saved.version;
  }
  const record = async (id, actor) => (await db.query(`SELECT ar.status,ar.score_points::float8 AS points,
    e.points::float8 AS posted FROM attendance_records ar LEFT JOIN score_events e ON ar.score_event_id=e.id
    WHERE ar.session_id=$1 AND ar.user_id=$2`, [id, ids[actor]])).rows[0];
  await saveSection({ training: { ...settings.sections.training, WEEKEND: 2.5 } });
  await saveSection({ tasks: { normal: { LARGE: 0, SMALL: -2 }, exception: { LARGE: 4, SMALL: 1.5 } } });
  const training = await publish(draft(-6));
  const taskDraft = await task(-7);
  const checked = await preview(taskDraft);
  assert.deepEqual(checked.taskRule, { version, points: -2, exceptionPoints: 1.5 });
  const automatic = await publish(taskDraft, checked);
  const source = await publish(draft(40));
  const transferred = await leave(source.id, 'reserve001');
  await approve(transferred.id);
  const replacement = await publish(await task(40));
  assert.deepEqual(await record(replacement.id, 'reserve001'), { status: 'LEAVE_APPROVED', points: 1.5, posted: null });

  const unchangedLeave = async () => (await db.query(`SELECT id,user_id,status,training_session_id,reviewed_by,reviewed_at
    FROM leave_requests WHERE id=$1`, [transferred.id])).rows[0];
  const approved = await unchangedLeave();
  assert.equal(approved.training_session_id,replacement.id);
  assert.equal(approved.status,'APPROVED');
  await saveSection({ training: { ...settings.sections.training, WEEKEND: -1.5 } });
  assert.deepEqual(await record(replacement.id, 'reserve001'), { status: 'LEAVE_APPROVED', points: 1.5, posted: null });
  await saveSection({ tasks: { normal: { LARGE: 0, SMALL: 1.25 }, exception: { LARGE: 4, SMALL: -0.5 } } });
  assert.deepEqual(await record(replacement.id, 'reserve001'), { status: 'LEAVE_APPROVED', points: -0.5, posted: null });
  assert.deepEqual(await unchangedLeave(), approved);
  await request('/leaves/' + transferred.id + '/cancellation-request', 'reserve001', 'POST');
  const cancellation = (await db.query("SELECT id FROM leave_cancellation_requests WHERE leave_request_id=$1 AND status='PENDING'", [transferred.id])).rows[0];
  await request('/leaves/cancellation-requests/' + cancellation.id + '/review', 'command001', 'PATCH', { status: 'APPROVED' });
  assert.deepEqual(await record(replacement.id, 'reserve001'), { status: 'PRESENT', points: 1.25, posted: null });

  const saveRow = (id, actor, status) => request('/attendance/sessions/' + id + '/records', 'command001', 'PUT',
    { records: [{ userId: ids[actor], status }] });
  await saveRow(training.id, 'logistics001', 'PRESENT');
  await saveRow(automatic.id, 'logistics001', 'TASK_LATE');
  for (const suffix of ['', '/tasks']) {
    const path = '/attendance/automation-settings' + suffix;
    const current = await request(path, 'command001');
    const result = await request(path, 'command001', 'PATCH', { closeAfterHours: 0, sealAfterHours: 0, expectedRevision: current.revision });
    assert.equal(result.processing.failed, 0);
  }
  for (const actor of ['reserve001', 'logistics001']) {
    assert.deepEqual(await record(training.id, actor), { status: 'PRESENT', points: -1.5, posted: -1.5 });
  }
  assert.deepEqual(await record(automatic.id, 'logistics001'), { status: 'TASK_LATE', points: -0.5, posted: -0.5 });
  assert.deepEqual(await record(automatic.id, 'reserve001'), { status: 'PRESENT', points: 1.25, posted: 1.25 });
});

const rosterPath = id => `/attendance/sessions/${id}/training-roster`;
const readRoster = id => request(rosterPath(id), 'saber001');
const rosterInput = (editor, participantIds) => ({
  expectedRevision: editor.revision, expectedRosterRevision: editor.rosterRevision, participantIds,
});
const previewRoster = (id, body, expected = 201) => request(rosterPath(id)+'-preview', 'saber001', 'POST', body, expected);
const saveRoster = (id, body, preview, expected = 200) =>
  request(rosterPath(id), 'saber001', 'PATCH', { ...body, impactRevision: preview.impactRevision }, expected);
const rosterIds = async id => (await detail(id)).members.map(member => member.id).sort();

test('普通训练按场换人并更新请假范围，拒绝跨类型、越权、空名单和重复保存', async () => {
  const { id } = await publish(draft(61, {trainingPeriod:'WEEKDAY', participantIds:people(['reserve001','logistics001'])}));
  const editor = await readRoster(id);
  assert.deepEqual(editor.participantIds, people(['reserve001','logistics001']).sort());
  const input = rosterInput(editor, people(['reserve001','publicity001']));
  await request(`/attendance/sessions/${id}/task-roster`, 'command001', 'GET', undefined, 400);
  const other = await publish(await task(62));
  await request(rosterPath(other.id), 'command001', 'GET', undefined, 400);
  for (const actor of ['captain001', 'reserve001', 'visitor001']) {
    await request(rosterPath(id), actor, 'GET', undefined, 403);
    await request(rosterPath(id)+'-preview', actor, 'POST', input, 403);
    await request(rosterPath(id), actor, 'PATCH', {...input, impactRevision:'0'.repeat(64)}, 403);
  }
  for (const invalid of [[], editor.participantIds, [ids.visitor001], [ids.reserve001,ids.reserve001], [ids.developer001]]) {
    await previewRoster(id, rosterInput(editor, invalid), 400);
  }
  const plan = await previewRoster(id, input);
  assert.deepEqual(plan.added.map(m => m.id), [ids.publicity001]);
  assert.deepEqual(plan.removed.map(m => m.id), [ids.logistics001]);
  await request(rosterPath(id),'command001','PATCH',input,400);
  await saveRoster(id, input, {impactRevision:'0'.repeat(64)}, 409);
  assert.deepEqual(await rosterIds(id), editor.participantIds);
  await saveRoster(id, input, plan);
  await saveRoster(id, input, plan, 409);
  assert.deepEqual(await rosterIds(id), [...input.participantIds].sort());
  for (const [actor, included] of [['publicity001',true],['logistics001',false]]) {
    assert.equal((await request('/leaves/training-options',actor)).some(item => item.id===id), included);
  }
  await request(`/attendance/sessions/${id}/records`,'command001','PUT',{records:[{userId:ids.logistics001,status:'PRESENT'}]},400);
  const audit = await db.query("SELECT details FROM audit_logs WHERE entity_id=$1 AND action='attendance.training.roster.update'", [id]);
  assert.equal(audit.rowCount,1);
  assert.deepEqual(audit.rows[0].details.removedIds,[ids.logistics001]);
  assert.deepEqual(audit.rows[0].details.addedIds,[ids.publicity001]);
});

test('批量中队训练只调整所选场次，不改变发布范围或其余场次，参训身份限制继续生效', async () => {
  const squadron = (await db.query("SELECT id FROM squadrons WHERE code='26'")).rows[0].id;
  const weekdays = [63,64].map(offset => new Date(day(offset)+'T00:00:00Z').getUTCDay());
  const body = {name:'逐场调人核验',startDate:day(63),endDate:day(64),targetSquadronId:squadron,weekdays,
    weekdayPlans:weekdays.map(weekday=>({weekday,trainingPeriod:'WEEKDAY',scheduledTime:'18:30',endTime:'19:30'}))};
  const batch = await request('/attendance/sessions/batch','command001','POST',body);
  assert.equal(batch.created,2);
  const id = batch.firstId;
  const second = (await db.query(`SELECT id FROM training_sessions WHERE target_squadron_id=$1 AND session_date BETWEEN $2 AND $3 AND id<>$4`,
    [squadron,day(63),day(64),id])).rows[0].id;
  const before = await readRoster(id), other = await readRoster(second);
  const change = rosterInput(before, [...before.participantIds,ids.logistics001]);
  await saveRoster(id,change,await previewRoster(id,change));
  assert.deepEqual(await rosterIds(id),[...change.participantIds].sort());
  assert.equal((await detail(id)).session.targetSquadronId,squadron);
  assert.deepEqual(await readRoster(second),other);
  const formal = await publish(draft(65,{targetMemberCategory:'FORMAL',participantIds:[ids.logistics001]}));
  const editor = await readRoster(formal.id);
  assert.ok(editor.members.every(m=>m.memberType==='formal'));
  await previewRoster(formal.id,rosterInput(editor,people(['logistics001','reserve001'])),400);
});

test('训练调人保留已登记考勤与本场请假，拦截陈旧预览、已关闭和取消的场次',async()=>{
  const {id}=await publish(draft(66,{participantIds:people(['reserve001','logistics001','publicity001'])}));
  const before=await readRoster(id);
  const stale=rosterInput(before,people(['publicity001']));
  const preview=await previewRoster(id,stale);
  await leave(id,'reserve001');
  const records=[{userId:ids.logistics001,status:'PRESENT',notes:'保留考勤备注'}];
  await request(`/attendance/sessions/${id}/records`,'command001','PUT',{records});
  await saveRoster(id,stale,preview,409);
  const editor=await readRoster(id);
  for(const memberId of people(['reserve001','logistics001'])){
    assert.equal(editor.members.find(m=>m.id===memberId).selectionDisabled,true);
    await previewRoster(id,rosterInput(editor,editor.participantIds.filter(value=>value!==memberId)),400);
  }
  const input=rosterInput(editor,people(['reserve001','logistics001']));
  await saveRoster(id,input,await previewRoster(id,input));
  assert.equal((await detail(id)).members.find(m=>m.id===ids.logistics001).notes,'保留考勤备注');
  const closed=await publish(draft(67,{participantIds:[ids.logistics001]}));
  await request(`/attendance/sessions/${closed.id}/records`,'command001','PUT',{records,closeSession:true});
  await request(rosterPath(closed.id),'saber001','GET',undefined,400);
  const cancelled=await publish(draft(68));
  await request(`/attendance/sessions/${cancelled.id}/cancel`,'command001','POST',{reason:'名单变动取消核验'});
  await request(rosterPath(cancelled.id),'saber001','GET',undefined,400);
});

test('备赛训练增员只转入新增队员及其请假，禁止同级和任务冲突，原小组不变', async () => {
  const lower = await publish(draft(69,{participantIds:people(['reserve001','publicity001'])}));
  const higherBody = await group(69,['logistics001']);
  const higher = await publish(higherBody);
  const taskAtSameTime = await publish(await task(69,['saber001']));
  const otherGroup = await group(70,['captain001']);
  await publish({...otherGroup,sessionDate:day(69)});
  const editor=await readRoster(higher.id);
  for(const blocked of people(['saber001','captain001'])){
    assert.equal(editor.members.find(m=>m.id===blocked).selectionDisabled,true);
    await previewRoster(higher.id,rosterInput(editor,[ids.logistics001,blocked]),409);
  }
  const input=rosterInput(editor,people(['logistics001','reserve001']));
  const old=await previewRoster(higher.id,input);
  const application=await leave(lower.id,'reserve001');
  await approve(application.id);
  await saveRoster(higher.id,input,old,409);
  const plan=await previewRoster(higher.id,input);
  assert.equal(plan.transferLeaveCount,1);
  assert.match(plan.added[0].transfer,/已批准/);
  assert.deepEqual(await rosterIds(lower.id),people(['reserve001','publicity001']).sort());
  await saveRoster(higher.id,input,plan);
  assert.deepEqual(await rosterIds(lower.id),[ids.publicity001]);
  assert.deepEqual(await rosterIds(taskAtSameTime.id),[ids.saber001]);
  assert.equal((await detail(higher.id)).members.find(m=>m.id===ids.reserve001).attendanceStatus,'LEAVE_APPROVED');
  assert.equal((await db.query('SELECT training_session_id FROM leave_requests WHERE id=$1',[application.id])).rows[0].training_session_id,higher.id);
  const stored=await db.query('SELECT user_id FROM competition_group_members WHERE group_id=$1',[higherBody.targetGroupId]);
  assert.deepEqual(stored.rows.map(m=>m.user_id),[ids.logistics001]);
});

test('旧训练首次编辑按真实考勤名单预填，保护未绑定请假，确认后保存本场快照',async()=>{
  const {rows:[legacy]}=await db.query(`INSERT INTO training_sessions(semester_id,name,session_type,session_date,training_period,created_by)
    VALUES($1,'旧训练名单调整','TRAINING',$2,'WEEKDAY',$3) RETURNING id`,[semesterId,day(71),ids.command001]);
  await db.query(`INSERT INTO leave_requests(user_id,semester_id,approver_id,leave_type,training_date,training_period,reason)
    VALUES($1,$2,$3,'PRIVATE',$4,'WEEKDAY','旧请假关联保护')`,[ids.reserve001,semesterId,ids.captain001,day(71)]);
  const editor=await readRoster(legacy.id);
  assert.deepEqual(editor.participantIds,await rosterIds(legacy.id));
  assert.ok(editor.members.find(m=>m.id===ids.reserve001).selectionDisabled);
  assert.ok(editor.rosterRevision);
  const body=rosterInput(editor,editor.participantIds.filter(id=>id!==ids.publicity001));
  await db.query('UPDATE semester_memberships SET is_active=FALSE WHERE semester_id=$1 AND user_id=$2',[semesterId,ids.publicity001]);
  try {
    assert.notEqual((await readRoster(legacy.id)).rosterRevision,editor.rosterRevision);
    await previewRoster(legacy.id,body,409);
  } finally {
    await db.query('UPDATE semester_memberships SET is_active=TRUE WHERE semester_id=$1 AND user_id=$2',[semesterId,ids.publicity001]);
  }
  const plan=await previewRoster(legacy.id,body);
  await saveRoster(legacy.id,body,plan);
  assert.deepEqual(await rosterIds(legacy.id),body.participantIds);
  assert.equal((await readRoster(legacy.id)).rosterRevision,undefined);
});

test('增员不会认领同日其他时间的旧请假，保留原场次和名单',async()=>{
  const original=await publish(draft(72,{participantIds:[ids.reserve001]}));
  const second=await publish(draft(72,{name:'另一场特殊训练',trainingPeriod:'SPECIAL',
    scheduledTime:'20:30',endTime:'21:30',participantIds:[ids.logistics001]}));
  const {rows:[legacy]}=await db.query(`INSERT INTO leave_requests(user_id,semester_id,approver_id,leave_type,training_date,training_period,reason)
    VALUES($1,$2,$3,'PRIVATE',$4,'WEEKEND','同日旧请假核对') RETURNING id`,[ids.reserve001,semesterId,ids.captain001,day(72)]);
  const input=rosterInput(await readRoster(second.id),people(['logistics001','reserve001']));
  const conflict=await previewRoster(second.id,input,409);
  assert.match(conflict.message,/未绑定场次/);
  assert.equal((await db.query('SELECT training_session_id FROM leave_requests WHERE id=$1',[legacy.id])).rows[0].training_session_id,null);
  assert.deepEqual(await rosterIds(original.id),[ids.reserve001]);
  assert.deepEqual(await rosterIds(second.id),[ids.logistics001]);
});
