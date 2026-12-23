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
const databaseName = `flag_schedule_test_${Date.now()}_${randomBytes(3).toString('hex')}`;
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
  await request(`/scoring/training-config/${semesterId}`,'command001','PATCH',{ expectedVersion:config.version,defaults:config.defaults,penalties:config.penalties });
});
after(async () => {
  if (server && server.exitCode === null && !server.signalCode) { const stopped = once(server,'exit'); server.kill(); await stopped; }
  if (db) await db.end();
  if (created) { assert.match(databaseName,/^flag_schedule_test_\d+_[a-f0-9]{6}$/); await owner.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`); }
  await owner.end();
});
async function publish({ groupMembers, taskMembers } = {}) {
  const offset = sequence++, draft = { name:'排期验收'+offset, sessionType:taskMembers ? 'TASK' : 'TRAINING', sessionDate:day(offset),scheduledTime:'18:30', endTime: '19:30',location:'隔离测试操场' };
  if (taskMembers) Object.assign(draft,{ taskSize:'SMALL',participantIds:taskMembers.map(name=>ids[name]) });
  else draft.trainingPeriod = groupMembers ? 'SPECIAL' : 'WEEKDAY';
  if (groupMembers) draft.targetGroupId = (await request('/training-groups','command001','POST',{ name:'排期小组'+offset,memberIds:groupMembers.map(name=>ids[name]) })).id;
  const preview = await request('/attendance/sessions/preview','command001','POST',draft);
  const result = await request('/attendance/sessions','command001','POST',{...draft,expectedAudienceRevision:preview.audienceRevision,expectedPolicyVersion:preview.policyVersion});
  return { ...draft,id:result.id };
}
test('普通队员、分队长与后勤可纵览排期，发布者拒绝访问，开发者例外，参观者仍隔离',async()=>{
  for (const actor of ['reserve001','captain001','logistics001','publicity001','developer001']) assert.ok(Array.isArray((await request('/training-schedule',actor)).sessions));
  for (const actor of ['saber001','command001','visitor001']) await request('/training-schedule',actor,'GET',undefined,403);
  await request('/training-schedule','','GET',undefined,401);
  const session = await publish();
  await request('/training-schedule/'+session.id,'command001','GET',undefined,403);
  await db.query(`INSERT INTO user_capability_overrides(user_id,capability_code,effect,scope_type) VALUES($1,'attendance.manage','ALLOW','GLOBAL')`,[ids.logistics001]);
  await request('/training-schedule','logistics001','GET',undefined,403);
  await db.query('DELETE FROM user_capability_overrides WHERE user_id=$1',[ids.logistics001]);
});
test('系统开发者是独立持久级别，每次请求校验，不由主席团、昵称或自助参数决定',async()=>{
  assert.equal((await request('/auth/me','developer001')).user.systemAccessLevel,'DEVELOPER');
  assert.equal((await request('/auth/me','command001')).user.systemAccessLevel,'TEAM');
  assert.equal((await request('/developer/overview','developer001')).status,'ok');
  for (const actor of ['command001','reserve001','saber001','visitor001']) await request('/developer/overview',actor,'GET',undefined,403);
  await db.query("UPDATE users SET display_name='【开发者】' WHERE id=$1",[ids.command001]);
  await request('/developer/overview','command001','GET',undefined,403);
  await request('/auth/preferences','command001','PATCH',{ systemAccessLevel:'DEVELOPER' },400);
  await db.query("UPDATE users SET system_access_level='TEAM' WHERE id=$1",[ids.developer001]);
  await request('/developer/overview','developer001','GET',undefined,403);
  await request('/training-schedule','developer001','GET',undefined,403);
  await db.query("UPDATE users SET system_access_level='DEVELOPER' WHERE id=$1",[ids.developer001]);
  assert.equal((await request('/auth/me','developer001')).user.systemAccessLevel,'DEVELOPER');
});

test('服务概览只展示汇总值，调整须明确确认、匹配版本、校验范围并写审计', async () => {
  const path = '/developer/overview/settings';
  const overview = await request('/developer/overview','developer001');
  assert.ok(overview.runtime.node && overview.runtime.uptimeSeconds >= 0);
  assert.ok(overview.database.bytes > 0 && overview.database.queryMs >= 0);
  assert.ok(overview.attendance.dueClose >= 0 && overview.attendance.dueSeal >= 0);
  assert.equal(overview.mail.enabled, false);
  assert.equal(overview.mail.todayAttempts, 0);
  assert.doesNotMatch(JSON.stringify(overview), /password|token|jwt|smtp|postgresql:|@|secret/i);
  const { intervalSeconds, slowMs, timeoutMs, revision } = overview.monitor;
  const body = { intervalSeconds: 300, slowMs: 1200, timeoutMs: 5000, expectedRevision: revision, confirmed: true };
  await request(path,'','PATCH',body,401);
  await request(path,'command001','PATCH',body,403);
  for (const invalid of [{confirmed:false},{confirmed:undefined},{intervalSeconds:1},{timeoutMs:60000},
    {slowMs:5000},{slowMs:99},{slowMs:1500.5},{slowMs:'1200'},{url:'https://example.org'}]) {
    await request(path,'developer001','PATCH',{...body,...invalid},400);
  }
  const saved = await request(path,'developer001','PATCH',body);
  assert.deepEqual(saved,{intervalSeconds:300,slowMs:1200,timeoutMs:5000,revision:revision+1});
  assert.deepEqual((await request('/developer/overview','developer001')).monitor,saved);
  await request(path,'developer001','PATCH',body,409);
  await request(path,'developer001','PATCH',{...body,expectedRevision:saved.revision});
  const audit = await db.query("SELECT actor_id,details FROM audit_logs WHERE action='developer.monitor.update'");
  assert.equal(audit.rowCount, 1);
  assert.equal(audit.rows[0].actor_id, ids.developer001);
  assert.deepEqual(audit.rows[0].details, { before:overview.monitor, after:saved });
  await request(path,'developer001','PATCH',{intervalSeconds,slowMs,timeoutMs,expectedRevision:saved.revision,confirmed:true});
});
test('开发者设置和操作日志可按职务分别授权，使用全队范围并随取消授权立即收回', async () => {
  const developer = 'developer001';
  const recipient = 'publicity001';
  const schemaPath = '/developer/organization-schema';
  const positionPath = schemaPath + '/positions/PUBLICITY_MEMBER';
  const logPath = '/admin/audit-logs';
  const developerPaths = ['/developer/overview', '/developer/login-appearance', '/developer/seasonal-effects', '/developer/christmas-decor'];
  const settings = { capabilityCode: 'developer.settings.manage', scopeType: 'GLOBAL' };
  const logs = { capabilityCode: 'audit.logs.read', scopeType: 'GLOBAL' };
  let catalog = await request(schemaPath, developer);
  const original = catalog.positions.find(item => item.code === 'PUBLICITY_MEMBER').grants;
  for (const grant of [settings, logs]) {
    assert.deepEqual(catalog.capabilityOptions.find(item => item.code === grant.capabilityCode).scopeTypes, ['GLOBAL']);
  }
  const configure = async (...grants) => {
    catalog = await request(positionPath, developer, 'PATCH', { expectedRevision:catalog.revision, grants:[...original, ...grants] });
  };
  for (const endpoint of [...developerPaths, logPath]) {
    await request(endpoint, developer);
    await request(endpoint, recipient, 'GET', undefined, 403);
    await request(endpoint, 'command001', 'GET', undefined, 403);
  }
  await request(positionPath, developer, 'PATCH', { expectedRevision:catalog.revision, grants:[...original, { ...settings, scopeType:'DEPARTMENT' }] }, 400);
  try {
    await configure(logs);
    const first = (await request('/auth/me', recipient)).user;
    assert.equal(first.systemAccessLevel, 'TEAM');
    assert.ok(first.globalCapabilities.includes(logs.capabilityCode));
    assert.ok(!first.capabilities.includes(settings.capabilityCode));
    assert.ok(Array.isArray((await request(`${logPath}?limit=5`, recipient)).items));
    await request('/developer/overview', recipient, 'GET', undefined, 403);
    await request('/developer/christmas-decor', recipient, 'PATCH', {}, 403);
    await request(logPath, recipient, 'PATCH', {}, 404);
    await request('/reports/backup.json', recipient, 'GET', undefined, 403);

    await configure(settings);
    const overview = await request('/developer/overview', recipient);
    assert.equal(overview.systemAccessLevel, 'TEAM');
    const { revision, ...monitor } = overview.monitor;
    const updated = await request('/developer/overview/settings',recipient,'PATCH',
      { ...monitor, intervalSeconds:0, expectedRevision:revision, confirmed:true });
    assert.equal(updated.intervalSeconds,0);
    await request('/developer/overview/settings',recipient,'PATCH',
      { ...monitor, expectedRevision:updated.revision, confirmed:true });
    await request(logPath, recipient, 'GET', undefined, 403);
    await request(schemaPath, recipient, 'GET', undefined, 403);
    await request(positionPath, recipient, 'PATCH', { expectedRevision:catalog.revision, grants:[...original, settings, logs] }, 403);
    await request('/auth/preferences', recipient, 'PATCH', { systemAccessLevel:'DEVELOPER' }, 400);
    for (const [endpoint, rotate] of [
      ['/developer/login-appearance', data => ({ ...data, crimsonStyle: data.crimsonStyle === 'trio-reveal' ? 'ribbon-orbit' : 'trio-reveal' })],
      ['/developer/seasonal-effects', data => ({ ...data, enabled: !data.enabled })],
      ['/developer/christmas-decor', data => ({ ...data, headerEnabled: !data.headerEnabled })],
    ]) {
      const { revision, ...old } = await request(endpoint, recipient);
      const changes = rotate(old);
      const saved = await request(endpoint, recipient, 'PATCH', { expectedRevision:revision, ...changes });
      assert.deepEqual(saved, { revision:revision+1,...changes });
      await request(endpoint, recipient, 'PATCH', { expectedRevision:saved.revision,...old });
    }
    await configure(settings, logs);
    await request('/developer/overview', recipient);
    await request(logPath, recipient);
    const audit = await request(`${logPath}?limit=100`, developer);
    assert.ok(audit.items.some(item => item.actorUsername === recipient && item.action === 'developer.seasonal_effects.update'));
    assert.equal((await request('/auth/me', recipient)).user.systemAccessLevel, 'TEAM');
  } finally {
    await configure();
  }
  for (const endpoint of [...developerPaths, logPath]) await request(endpoint, recipient, 'GET', undefined, 403);
  await request('/developer/overview/settings',recipient,'PATCH',{},403);
});
test('展示全队未来训练和任务，区分本人名单并仅公开姓名与身份，备赛和任务使用冻结名单',async()=>{
  const ordinary=await publish(), group=await publish({groupMembers:['reserve001','logistics001']}), task=await publish({taskMembers:['logistics001']});
  const listing=(await request('/training-schedule')).sessions;
  for(const item of [ordinary,group,task]) assert.ok(listing.some(row=>row.id===item.id));
  assert.equal(listing.find(row=>row.id===group.id).participantCount,2,'排期列表必须显示备赛冻结名单的实际人数');
  assert.equal(listing.find(row=>row.id===task.id).participantCount,1,'排期列表必须显示任务冻结名单的实际人数');
  assert.equal(listing.find(row=>row.id===task.id).isParticipant,false);
  assert.equal(listing.find(row=>row.id===task.id).canApplyForLeave,false);
  const detail=await request('/training-schedule/'+group.id);
  assert.deepEqual(detail.participants.map(p=>p.id).sort(),[ids.reserve001,ids.logistics001].sort());
  for(const member of detail.participants) assert.deepEqual(Object.keys(member).sort(),['displayName','id','isMe','memberType']);
  assert.ok(detail.participants.find(p=>p.id===ids.reserve001).isMe);
  const managed=await request('/attendance/sessions/'+ordinary.id,'command001');
  const ordinaryDetail=await request('/training-schedule/'+ordinary.id);
  assert.deepEqual(ordinaryDetail.participants.map(p=>p.id).sort(),managed.members.map(p=>p.id).sort());
  await db.query('DELETE FROM competition_group_members WHERE group_id=$1',[group.targetGroupId]);
  assert.deepEqual((await request('/training-schedule/'+group.id)).participants.map(p=>p.id).sort(),detail.participants.map(p=>p.id).sort());
  assert.deepEqual((await request('/training-schedule/'+task.id)).participants.map(p=>p.id),[ids.logistics001]);
});
test('从排期选定场次沿用现有请假与审批规则，不可为名单外或任务提交，成功后同步进度',async()=>{
  const session=await publish({groupMembers:['reserve001']});
  assert.equal((await request('/training-schedule/'+session.id)).canApplyForLeave,true);
  const context=await request('/leaves/routing-context?trainingSessionId='+session.id);
  assert.equal(context.routingType,'COMPETITION_PRESIDIUM');
  const leave=await request('/leaves','reserve001','POST',{trainingSessionId:session.id,leaveType:'PRIVATE',reason:'排期页选择本场申请请假'});
  const current=await request('/training-schedule/'+session.id);
  assert.equal(current.canApplyForLeave,false);assert.equal(current.myLeaveId,leave.id);assert.equal(current.myLeaveStatus,'PENDING');
  await request('/leaves','reserve001','POST',{trainingSessionId:session.id,leaveType:'PRIVATE',reason:'重复提交应被拒绝'},409);
  assert.equal((await request('/training-schedule/'+session.id,'logistics001')).canApplyForLeave,false);
  await request('/leaves','logistics001','POST',{trainingSessionId:session.id,leaveType:'PRIVATE',reason:'名单外不得申请请假'},400);
  await request('/leaves/'+leave.id+'/review','command001','PATCH',{status:'APPROVED'});
  assert.equal((await request('/training-schedule/'+session.id)).myLeaveStatus,'APPROVED');
});
test('混合历史场次与较大成员池时，列表人数、本人资格与冻结名单保持一致', async () => {
  const added = (await db.query(`INSERT INTO users(username,display_name,password_hash,role,member_type,org_unit,must_change_password)
    SELECT 'schedule_fixture_'||n,'排期测试成员'||n,source.password_hash,'member','reserve_first','预备役',FALSE
    FROM users source CROSS JOIN generate_series(1,110) n WHERE source.id=$1 RETURNING id`, [ids.reserve001])).rows;
  await db.query(`INSERT INTO semester_memberships(semester_id,user_id,member_type,account_role,org_unit)
    SELECT $1,id,'reserve_first','member','预备役' FROM users WHERE id=ANY($2::uuid[])`, [semesterId,added.map(r=>r.id)]);
  const fixtures = (await db.query(`INSERT INTO training_sessions(name,semester_id,session_type,session_date,scheduled_at,training_period,roster_frozen,created_by)
    SELECT '混合排期样本'||n,$1,'TRAINING',CASE WHEN n%3=0 THEN $2::date ELSE $3::date END,
      (CASE WHEN n%3=0 THEN $2::date ELSE $3::date END + TIME '20:00') AT TIME ZONE 'Asia/Shanghai',
      'SPECIAL',n%2=0,$4 FROM generate_series(1,80) n RETURNING id,roster_frozen,session_date::text`,
    [semesterId,day(-2),day(80),ids.command001])).rows;
  await db.query(`INSERT INTO training_session_participants(session_id,user_id)
    SELECT session_id,user_id FROM unnest($1::uuid[]) session_id CROSS JOIN unnest($2::uuid[]) user_id`,
    [fixtures.filter(s=>s.roster_frozen).map(s=>s.id),[ids.reserve001,ids.logistics001]]);
  await db.query('ANALYZE users; ANALYZE semester_memberships; ANALYZE training_sessions; ANALYZE training_session_participants;');
  const listing=(await request('/training-schedule')).sessions;
  for(const fixture of fixtures.filter(s=>s.session_date>=day(0))) {
    const item=listing.find(s=>s.id===fixture.id); assert.ok(item);
    const detail=await request('/training-schedule/'+fixture.id);
    assert.equal(item.participantCount,detail.participants.length,'列表人数与详情名单一致');
    assert.equal(item.isParticipant,detail.participants.some(p=>p.id===ids.reserve001),'列表本人资格与详情名单一致');
    if(fixture.roster_frozen) assert.equal(item.participantCount,2,'冻结名单始终显示发布的两名成员');
  }
});

test('已取消、关闭、封账、过期及其他学期场次不进入未来排期，失效详情返回404',async()=>{
  const cancelled=await publish(),closed=await publish(),past=await publish(),finalized=await publish();
  await db.query("UPDATE training_sessions SET status='CANCELLED' WHERE id=$1",[cancelled.id]);
  await db.query("UPDATE training_sessions SET status='CLOSED' WHERE id=$1",[closed.id]);
  await db.query("UPDATE training_sessions SET session_date=$2,scheduled_at=($2::date + TIME '07:00') AT TIME ZONE 'Asia/Shanghai',ends_at=($2::date + TIME '08:00') AT TIME ZONE 'Asia/Shanghai' WHERE id=$1",[past.id,day(-1)]);
  await db.query("UPDATE training_sessions SET status='CLOSED',closed_at=NOW(),finalized_at=NOW() WHERE id=$1",[finalized.id]);
  const listing=(await request('/training-schedule')).sessions;
  for(const session of [cancelled,closed,past,finalized]){assert.ok(!listing.some(row=>row.id===session.id));await request('/training-schedule/'+session.id,'reserve001','GET',undefined,404);}
  await request('/training-schedule/not-a-uuid','reserve001','GET',undefined,400);
  const other=(await db.query("INSERT INTO semesters(name,starts_on,ends_on,is_active,status) VALUES('其他学期',$1,$2,FALSE,'ACTIVE') RETURNING id",[day(1),day(100)])).rows[0];
  const session=await publish();await db.query('UPDATE training_sessions SET semester_id=$2 WHERE id=$1',[session.id,other.id]);
  await request('/training-schedule/'+session.id,'reserve001','GET',undefined,404);
});

test('日程中心首版仅向拥有发布和读取权限的账号开放，原成员排期规则保留', async () => {
  const url = `/calendar?from=${day(-5)}&to=${day(45)}`;
  for (const actor of ['saber001', 'command001']) assert.ok(Array.isArray((await request(url, actor)).sessions));
  for (const actor of ['reserve001', 'captain001', 'logistics001', 'publicity001', 'visitor001']) await request(url, actor, 'GET', undefined, 403);
  await request(url, '', 'GET', undefined, 401);
});

test('日程中心按日期读取过去和未来，包括已关闭、封账、取消及非当前学期记录', async () => {
  const future = await publish(), closed = await publish(), settled = await publish(), cancelled = await publish();
  await db.query("UPDATE training_sessions SET session_date=$2::date,scheduled_at=($2::date + TIME '07:00') AT TIME ZONE 'Asia/Shanghai',ends_at=($2::date + TIME '08:00') AT TIME ZONE 'Asia/Shanghai',status='CLOSED' WHERE id=$1", [closed.id, day(-2)]);
  await db.query("UPDATE training_sessions SET session_date=$2,scheduled_at=($2::date + TIME '18:30') AT TIME ZONE 'Asia/Shanghai',ends_at=($2::date + TIME '19:30') AT TIME ZONE 'Asia/Shanghai',status='CLOSED',closed_at=NOW(),finalized_at=NOW() WHERE id=$1", [settled.id, day(-1)]);
  await db.query("UPDATE training_sessions SET status='CANCELLED' WHERE id=$1", [cancelled.id]);
  const other = (await db.query("INSERT INTO semesters(name,starts_on,ends_on,is_active,status) VALUES('日历历史学期',$1,$2,FALSE,'CLOSED') RETURNING id", [day(-10), day(90)])).rows[0];
  await db.query('UPDATE training_sessions SET semester_id=$2 WHERE id=$1', [closed.id, other.id]);
  const url = `/calendar?from=${day(-5)}&to=${day(45)}`;
  const result = await request(url, 'command001');
  for (const item of [future, closed, settled, cancelled]) assert.ok(result.sessions.some(row => row.id === item.id));
  assert.equal(result.sessions.find(row => row.id === closed.id).isCurrentSemester, false);
  assert.ok(result.sessions.find(row => row.id === settled.id).finalizedAt);
  assert.equal(result.sessions.find(row => row.id === cancelled.id).status, 'CANCELLED');
  assert.equal(result.activeSemester.id, semesterId);
  assert.ok(result.semesters.some(row => row.id === other.id));
  const scoped = await request(url + '&semesterId=' + other.id, 'saber001');
  assert.deepEqual(scoped.sessions.map(row => row.id), [closed.id]);
  const exact = await request(`/calendar?from=${future.sessionDate}&to=${future.sessionDate}`, 'command001');
  assert.ok(exact.sessions.some(row => row.id === future.id));
  assert.ok(exact.sessions.every(row => row.sessionDate === future.sessionDate));
  for (const row of result.sessions) for (const key of ['username', 'email', 'phone', 'passwordHash', 'attendanceStatus', 'scorePoints']) assert.equal(key in row, false);
});

test('日程查询拒绝缺失、非法日期、反向或过大范围和非法学期，不执行无界查询', async () => {
  for (const query of ['', '?from=2026-10-01', '?from=2026-02-31&to=2026-03-01',
    '?from=2026-10-20&to=2026-10-01', '?from=2026-01-01&to=2026-12-31',
    '?from=2026-10-01T00:00:00Z&to=2026-10-30', '?from=2026-10-01&to=2026-10-30&semesterId=invalid']) {
    await request('/calendar' + query, 'command001', 'GET', undefined, 400);
  }
});

test('旧未冻结训练只向考勤范围内的队员开放请假，已冻结名单仍按发布快照判断', async () => {
  const ordinary = await publish();
  const frozen = await publish({groupMembers:['reserve001']});
  await db.query('UPDATE training_sessions SET roster_frozen=FALSE WHERE id=$1',[ordinary.id]);
  const { rows: [previous] } = await db.query('SELECT member_type FROM semester_memberships WHERE semester_id=$1 AND user_id=$2',[semesterId,ids.reserve001]);
  await db.query("UPDATE semester_memberships SET member_type='retained' WHERE semester_id=$1 AND user_id=$2",[semesterId,ids.reserve001]);
  try {
    const detail = await request('/training-schedule/'+ordinary.id);
    assert.equal(detail.isParticipant,false);
    assert.equal(detail.canApplyForLeave,false);
    const options = await request('/leaves/training-options');
    assert.ok(!options.some(row=>row.id===ordinary.id),'未进入旧场次名单的队员不应看到请假选项');
    assert.ok(options.some(row=>row.id===frozen.id),'已冻结场次按发布时名单判断');
    await request('/leaves/routing-context?trainingSessionId='+ordinary.id,'reserve001','GET',undefined,400);
    await request('/leaves','reserve001','POST',{trainingSessionId:ordinary.id,leaveType:'PRIVATE',reason:'不在旧场次名单不可请假'},400);
  } finally {
    await db.query('UPDATE semester_memberships SET member_type=$3 WHERE semester_id=$1 AND user_id=$2',[semesterId,ids.reserve001,previous.member_type]);
  }
});

test('批量考勤拒绝非法编号和大小写不同的重复队员，并保存有效的混合记录', async () => {
  const session = await publish({ groupMembers: ['reserve001', 'logistics001'] });
  const endpoint = '/attendance/sessions/' + session.id;
  const reserve = { userId: ids.reserve001, status: 'PRESENT' };
  const logistics = { userId: ids.logistics001.toUpperCase(), status: 'ABSENT' };

  await request(endpoint + '/records', 'command001', 'PUT', {
    records: [reserve, { ...logistics, userId: 'invalid' }],
  }, 400);
  await request(endpoint + '/records', 'command001', 'PUT', {
    records: [reserve, { ...reserve, userId: reserve.userId.toUpperCase() }],
  }, 400);
  await request(endpoint + '/records', 'command001', 'PUT', { records: [reserve, logistics] });

  const { members } = await request(endpoint, 'command001');
  assert.equal(members.find(member => member.id === ids.reserve001).attendanceStatus, 'PRESENT');
  assert.equal(members.find(member => member.id === ids.logistics001).attendanceStatus, 'ABSENT');
});
