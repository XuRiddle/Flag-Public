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
const databaseName = `flag_observer_test_${Date.now()}_${randomBytes(3).toString('hex')}`;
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
function routePaths(controllerPath, handlerPath) {
  const paths = value => Array.isArray(value) ? value : [value ?? ''];
  return paths(controllerPath).flatMap(prefix => paths(handlerPath).map(route =>
    '/' + [prefix,route].filter(Boolean).join('/').replace(/:[^/]+/g,ids.reserve001).replace(/\/+$/,'')));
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
    assert.match(databaseName, /^flag_observer_test_[0-9]+_[a-f0-9]{6}$/);
    await owner.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
  }
  await owner.end();
});


test('参观者固定为受限参观权限，旧职务和 ALLOW 不能扩大读写权限', async () => {
  const { user } = await request('/auth/me', 'visitor001');
  assert.equal(user.role, 'observer');
  assert.ok(user.capabilities.includes('member.read.managed'));
  await db.query(`INSERT INTO user_capability_overrides(user_id,capability_code,effect,scope_type)
    VALUES ($1,'member.manage','ALLOW','GLOBAL'),($1,'asset.uniform.dispatch','ALLOW','GLOBAL')`, [ids.visitor001]);
  await db.query(`INSERT INTO semester_memberships(semester_id,user_id,member_type,duty_group,account_role)
    VALUES ($1,$2,'formal','LOGISTICS','observer') ON CONFLICT (semester_id,user_id) DO UPDATE SET is_active=TRUE,member_type='formal',duty_group='LOGISTICS'`, [semesterId,ids.visitor001]);
  await db.query(`INSERT INTO member_position_assignments(semester_id,user_id,position_code) VALUES($1,$2,'LOGISTICS_LEAD')`, [semesterId,ids.visitor001]);
  const effective = (await request('/auth/me','visitor001')).user.capabilities;
  assert.deepEqual(effective,user.capabilities);
  await request('/assets/permissions','visitor001','GET',undefined,403);
  assert.ok(!effective.includes('score.read.managed'));
  await db.query('DELETE FROM member_position_assignments WHERE user_id=$1',[ids.visitor001]);
  await db.query('DELETE FROM semester_memberships WHERE user_id=$1',[ids.visitor001]);
});

test('逐一验证所有受保护业务写接口都拒绝参观者，数据库无业务变更', async () => {
  require('reflect-metadata');
  const { RequestMethod } = require('@nestjs/common');
  const { AppModule } = require('../dist/app.module');
  const { PATH_METADATA, METHOD_METADATA, GUARDS_METADATA, MODULE_METADATA } = require('@nestjs/common/constants');
  const { AppAuthGuard } = require('../dist/auth');
  const tables=(await db.query(`SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename NOT IN ('users','audit_logs') ORDER BY tablename`)).rows.map(r=>r.tablename);
  async function snapshot() {
    const result={};
    for(const table of tables) result[table]=(await db.query(`SELECT md5(COALESCE(string_agg(row_to_json(t)::text,'|' ORDER BY row_to_json(t)::text),'')) digest FROM "${table}" t`)).rows[0].digest;
    return result;
  }
  const before=await snapshot();
  let checked=0;
  const checkedEndpoints=new Set();
  for(const controller of Reflect.getMetadata(MODULE_METADATA.CONTROLLERS,AppModule)) {
    for(const name of Object.getOwnPropertyNames(controller.prototype)) {
      const handler=controller.prototype[name];
      const method=Reflect.getMetadata(METHOD_METADATA,handler);
      if(method===undefined || [RequestMethod.GET,RequestMethod.HEAD,RequestMethod.OPTIONS].includes(method)) continue;
      const guards=[...(Reflect.getMetadata(GUARDS_METADATA,controller)||[]),...(Reflect.getMetadata(GUARDS_METADATA,handler)||[])];
      if(!guards.includes(AppAuthGuard)) continue;
      for(const endpoint of routePaths(Reflect.getMetadata(PATH_METADATA,controller),Reflect.getMetadata(PATH_METADATA,handler))) {
        if(['/auth/password','/auth/preferences','/profile','/profile/college-requests','/inbox/read','/inbox/read-all','/tutorial/complete','/tutorial/skip'].includes(endpoint)) continue;
        const response=await call(endpoint,'visitor001',RequestMethod[method],{});
        assert.equal(response.status,403,endpoint);
        assert.match(response.body.message,/参观者账号仅可查看/);
        checkedEndpoints.add(endpoint);checked++;
      }
    }
  }
  console.log(`已逐项拒绝 ${checked} 个受保护业务写接口`);
  assert.ok(checked>=50,`Only checked ${checked} protected writes`);
  for(const route of ['members','invitations']) assert.ok(checkedEndpoints.has(`/squad-memberships/squads/${ids.reserve001}/${route}`));
  assert.deepEqual(await snapshot(),before);
});

function assertNoFields(value, forbidden) {
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    assert.ok(!forbidden.includes(key), 'Unexpected private field: ' + key);
    assertNoFields(child, forbidden);
  }
}
const scoringFields=['score','scorePoints','points','leavePoints','pendingDeduction','addition','deduction','coefficient','baseScore','baseHours','volunteerHours','collegeMultiplier','identityCoefficient','policySnapshot','leaveRuleSnapshot','specialLeavePenalty'];

test('逐一拒绝参观者访问未明确允许的受保护读取接口', async () => {
  require('reflect-metadata');
  const { RequestMethod }=require('@nestjs/common');
  const { AppModule }=require('../dist/app.module');
  const { AppAuthGuard }=require('../dist/auth');
  const { MODULE_METADATA,PATH_METADATA,METHOD_METADATA,GUARDS_METADATA }=require('@nestjs/common/constants');
  let checked=0;
  for(const controller of Reflect.getMetadata(MODULE_METADATA.CONTROLLERS,AppModule)) {
    for(const name of Object.getOwnPropertyNames(controller.prototype)) {
      const handler=controller.prototype[name];
      if(Reflect.getMetadata(METHOD_METADATA,handler)!==RequestMethod.GET)continue;
      const guards=[...(Reflect.getMetadata(GUARDS_METADATA,controller)||[]),...(Reflect.getMetadata(GUARDS_METADATA,handler)||[])];
      if(!guards.includes(AppAuthGuard)||Reflect.getMetadata('observerPublicRead',handler))continue;
      for(const endpoint of routePaths(Reflect.getMetadata(PATH_METADATA,controller),Reflect.getMetadata(PATH_METADATA,handler))) {
        await request(endpoint,'visitor001','GET',undefined,403);checked++;
      }
    }
  }
  assert.ok(checked>25); console.log('拒绝参观者访问 '+checked+' 个非公开读取接口');
});

test('参观视图只返回建设汇总和允许的组织字段，不包含个人资料、计分或申请明细', async () => {
  await db.query("UPDATE users SET student_no='2026123456',phone='13800000000',email='privacy@example.invalid',college='第一书院',grade_label='2031级' WHERE id=$1",[ids.reserve001]);
  const training=(await db.query("INSERT INTO training_sessions(semester_id,name,session_type,session_date,training_period,status,created_by) VALUES($1,'可参观训练','TRAINING',$2,'WEEKDAY','OPEN',$3) RETURNING id",[semesterId,day(2),ids.command001])).rows[0];
  const cancelled=(await db.query("INSERT INTO training_sessions(semester_id,name,session_type,session_date,training_period,status,created_by) VALUES($1,'已取消训练','TRAINING',$2,'WEEKDAY','CANCELLED',$3) RETURNING id",[semesterId,day(3),ids.command001])).rows[0];
  const publicData=await request('/visiting','visitor001');
  const reserveName=(await db.query('SELECT display_name FROM users WHERE id=$1',[ids.reserve001])).rows[0].display_name;
  assert.ok(publicData.members.some((m)=>m.displayName===reserveName));
  assert.ok(publicData.members.every((m)=>!Object.hasOwn(m,'id')));
  assert.ok(publicData.trainings.some((item)=>item.id===training.id));
  assert.ok(!publicData.trainings.some((item)=>item.id===cancelled.id));
  assert.equal(typeof publicData.recordedAttendanceCount,'number');
  assert.equal(typeof publicData.volunteer.totalHours,'number');
  assert.equal(publicData.volunteer.memberCount,publicData.members.length);
  assert.ok(publicData.members.every((member)=>'squadronName' in member && Array.isArray(member.squadNames)));
  assert.ok(Array.isArray(publicData.assets));assert.ok(Array.isArray(publicData.history));
  assertNoFields(publicData,[...scoringFields,'username','studentNo','student_no','gradeLabel','grade_label','college','phone','email','reason','notes','reviewNote','accountPermanent','lastLoginAt','joinedOn','leftOn',
    'dormitory','politicalStatus','political_status','ethnicity','shoulderWidthCm','shoulder_width_cm','sleeveLengthCm','sleeve_length_cm',
    'chestCircumferenceCm','chest_circumference_cm','waistCircumferenceCm','waist_circumference_cm','hipCircumferenceCm','hip_circumference_cm',
    'trouserLengthCm','trouser_length_cm','calfCircumferenceCm','calf_circumference_cm','footLengthCm','foot_length_cm']);
  assert.ok(!JSON.stringify(publicData).includes('2026123456'));
  assert.ok(!JSON.stringify(publicData).includes('2031级'));
  assert.ok(!JSON.stringify(publicData).includes('reserve_first'));
  assert.ok(!(await request('/auth/me','visitor001')).user.displayName.includes('监督者'));
  const adminMember=(await request('/members')).find((m)=>m.id===ids.reserve001);
  assert.equal(adminMember.studentNo,'2026123456');assert.equal(adminMember.college,'第一书院');
  assert.equal(typeof adminMember.score,'number');
  await request('/visiting','reserve001','GET',undefined,403);
});

test('参观者可见物资类别和已封账学期汇总，但看不到编号与少人数时长', async () => {
  const category=(await db.query("INSERT INTO asset_categories(name,tracking_mode) VALUES('参观测试装备','INDIVIDUAL') RETURNING id")).rows[0];
  await db.query("INSERT INTO asset_variants(category_id,label,item_code,total_quantity,available_quantity,serialized) VALUES($1,'展示规格','PRIVATE-VISITOR-CODE',1,1,TRUE)",[category.id]);
  const closed=(await db.query("INSERT INTO semesters(name,starts_on,ends_on,is_active,status) VALUES('参观测试已封账学期',$1,$2,FALSE,'CLOSED') RETURNING id",[day(-500),day(-400)])).rows[0];
  await db.query("INSERT INTO training_sessions(semester_id,name,session_type,session_date,training_period,status,created_by) VALUES($1,'已归档训练','TRAINING',$2,'WEEKDAY','CLOSED',$3)",[closed.id,day(-450),ids.command001]);
  await db.query("INSERT INTO semester_final_results(semester_id,user_id,username,display_name,role,member_type,is_active,base_score,addition,deduction,final_score,coefficient,base_hours,volunteer_hours,policy_version) VALUES($1,$2,'command001','测试成员','admin','formal',TRUE,100,0,0,100,1,100,88,'test')",[closed.id,ids.command001]);
  const result=await request('/visiting','visitor001');
  const asset=result.assets.find((item)=>item.name==='参观测试装备');
  assert.deepEqual(asset,{name:'参观测试装备',variantCount:1,totalQuantity:1,availableQuantity:1});
  assert.ok(!JSON.stringify(result).includes('PRIVATE-VISITOR-CODE'));
  const term=result.history.find((item)=>item.id===closed.id);
  assert.equal(term.trainingCount,1);assert.equal(term.taskCount,0);
  assert.equal(term.memberCount,1);assert.equal(term.finalHours,null);
  assertNoFields(result,[...scoringFields,'itemCode','item_code','borrowerId','borrowerName','attendanceStatus','scorePoints']);
  await request('/assets','visitor001','GET',undefined,403);
  await request('/reports/semester.xlsx','visitor001','GET',undefined,403);
});

test('非主席团的工作台不显示计分，刀手与分队长按各自范围查看计分明细', async () => {
  for(const actor of ['reserve001','captain001','saber001','logistics001','logisticslead001','publicity001']) {
    const dashboard=await request('/dashboard',actor);assertNoFields(dashboard,scoringFields);
    assert.equal(typeof dashboard.attendance.present,'number');assert.equal(typeof dashboard.attendance.leave,'number');
    assertNoFields(await request('/semesters/current',actor),scoringFields);
    const deductionOptions=await request('/scoring/deduction-options',actor);
    assert.equal(deductionOptions.semester.startsOn,startsOn);assert.equal(deductionOptions.semester.endsOn,endsOn);
    assertNoFields(deductionOptions.semester,scoringFields);
    assert.ok(!deductionOptions.targets.some((target)=>target.id===ids[actor]));
    for(const endpoint of ['/scoring/rules','/scoring/options','/scoring/config','/scoring/config/'+semesterId,'/scoring/training-config','/semesters/'+semesterId+'/results','/reports/semester.xlsx?semesterId='+semesterId]) {
      await request(endpoint,actor,'GET',undefined,403);
    }
    const canReadManaged = actor === 'saber001' || actor === 'captain001';
    await request('/scoring/summary', actor, 'GET', undefined, canReadManaged ? 200 : 403);
    await request('/scoring/members/' + ids.reserve001 + '/events', actor, 'GET', undefined, canReadManaged ? 200 : 403);
    await request('/scoring/members/' + ids[actor] + '/events', actor, 'GET', undefined, actor === 'saber001' ? 200 : 403);
    await request('/scoring/members/' + ids.command001 + '/events', actor, 'GET', undefined, 403);
  }
  await db.query("INSERT INTO user_capability_overrides(user_id,capability_code,effect,scope_type) VALUES($1,'score.read.managed','ALLOW','GLOBAL')",[ids.reserve001]);
  await request('/scoring/summary','reserve001','GET',undefined,403);
  assert.ok(!(await request('/auth/me','reserve001')).user.capabilities.includes('score.read.managed'));
  const adminScores=await request('/scoring/summary');assert.ok(adminScores.members.length>1);assert.equal(typeof adminScores.members[0].score,'number');
  assert.equal(typeof adminScores.members[0].volunteerHours,'number');assert.equal(typeof (await request('/scoring/rules')).config.baseScore,'number');
  const context=await request('/squad-insights/context','captain001');assertNoFields(context,scoringFields);
  const squad=context.squads.find((item)=>item.members.length);
  if(squad)assertNoFields(await request('/squad-insights/squads/'+squad.id+'/members/'+squad.members[0].userId,'captain001'),scoringFields);
});

test('本人考勤按场次统计，人工和审批请假不重复，取消场次排除且不能查询他人', async () => {
  const before=await request('/attendance/mine','reserve001');
  const cases=['PRESENT','UNEXCUSED_LATE','LEAVE_APPROVED','LEAVE_PERSONAL','LEAVE_SICK','ABSENT','LEAVE_PERSONAL'];
  const created=[];
  for(const [i,status] of cases.entries()) {
    const training=(await db.query("INSERT INTO training_sessions(semester_id,name,session_type,session_date,training_period,status,created_by) VALUES($1,$2,'TRAINING',$3,'WEEKDAY',$4,$5) RETURNING id",[semesterId,'查看权限测试'+i,day(i+10),i===6?'CANCELLED':'OPEN',ids.command001])).rows[0].id;
    created.push(training);
    await db.query('INSERT INTO attendance_records(session_id,user_id,status,recorded_by,score_points,notified_at) VALUES($1,$2,$3,$4,$5,NOW())',[training,ids.reserve001,status,ids.command001,status==='PRESENT'||status==='LEAVE_SICK'?0:-4]);
  }
  const result=await request('/attendance/mine?userId='+ids.command001,'reserve001');
  assert.equal(result.counts.present-before.counts.present,2);assert.equal(result.counts.leave-before.counts.leave,3);
  assert.equal(result.counts.absent-before.counts.absent,1);assert.equal(result.counts.recorded-before.counts.recorded,6);
  assert.ok(!result.records.some((row)=>row.sessionId===created[6]));assertNoFields(result,scoringFields);
  const adminOwn=await request('/attendance/mine');assert.ok(!adminOwn.records.some((row)=>created.includes(row.sessionId)));
  const adminDetail=await request('/attendance/sessions/'+created[3]);
  assert.equal(adminDetail.members.find((m)=>m.id===ids.reserve001).scorePoints,-4);
  assertNoFields(await request('/attendance/sessions/'+created[3],'saber001'),scoringFields);
  assertNoFields(await request('/attendance/scheduling-context','saber001'),scoringFields);
  assertNoFields(await request('/attendance/sessions/'+created[3]+'/deletion-preview','saber001'),scoringFields);
  const items=(await request('/inbox','reserve001')).items.filter((item)=>item.type==='ATTENDANCE');
  assert.ok(items.length);assert.ok(items.every((item)=>!/[0-9]+\s*分/.test(item.description)));assert.ok(items.every((item)=>item.actionLabel==='查看考勤'));
  await db.query("UPDATE training_sessions SET status='CANCELLED' WHERE id=$1",[created[3]]);
  const cancelled=await request('/attendance/mine','reserve001');assert.equal(cancelled.counts.leave,result.counts.leave-1);
});

test('原有架构管理授权仍可查看，未授权的普通账号保持拒绝', async () => {
  await request('/organization','reserve001','GET',undefined,403);
  const grant = await db.query(`INSERT INTO user_capability_overrides(user_id,capability_code,effect,scope_type)
    VALUES ($1,'organization.structure.manage','ALLOW','GLOBAL') RETURNING id`, [ids.reserve001]);
  try { await request('/organization','reserve001'); }
  finally { await db.query('DELETE FROM user_capability_overrides WHERE id=$1',[grant.rows[0].id]); }
  await request('/organization','reserve001','GET',undefined,403);
});

test('外观、已读、教程与资料只影响本人，首次改密可完成且不授予业务权限', async () => {
  const other=(await request('/auth/me')).user.uiTheme;
  assert.equal((await request('/auth/me','visitor001')).user.uiFontSize, 'default');
  const saved = await request('/auth/preferences','visitor001','PATCH',{uiFontSize:'smaller'});
  assert.equal(saved.uiFontSize, 'smaller');
  const oldClient = await request('/auth/preferences','visitor001','PATCH',{uiTheme:'dawn-formation'});
  assert.equal(oldClient.uiFontSize, 'smaller');
  assert.equal((await request('/auth/me','visitor001')).user.uiTheme,'dawn-formation');
  assert.equal((await request('/auth/me')).user.uiTheme,other);
  const otherMode=(await request('/auth/me')).user.uiColorMode;
  for (const uiTheme of ['crimson-documentary','dawn-formation','minimal']) {
    await request('/auth/preferences','visitor001','PATCH',{uiTheme});
    for (const uiColorMode of ['light','dark','auto','system']) {
      await request('/auth/preferences','visitor001','PATCH',{uiColorMode});
      const own=(await request('/auth/me','visitor001')).user;
      assert.equal(own.uiTheme,uiTheme);assert.equal(own.uiColorMode,uiColorMode);
      assert.equal(own.uiFontSize, 'smaller');
    }
  }
  const unaffected=(await request('/auth/me')).user;
  assert.equal(unaffected.uiTheme,other);assert.equal(unaffected.uiColorMode,otherMode);
  assert.equal(unaffected.uiFontSize, 'default');
  const relogin = await request('/auth/login','','POST',{username:'visitor001',password:'DemoOnly-1234'});
  assert.equal(relogin.user.uiFontSize, 'smaller');
  await request('/auth/preferences','visitor001','PATCH',{uiTheme:'crimson-documentary'});
  assert.equal((await request('/auth/me','visitor001')).user.uiColorMode,'system');
  for (const body of [{},{uiColorMode:'unknown'},{uiTheme:null},{uiColorMode:null},{uiFontSize:null},{uiFontSize:'unknown'}]) {
    await request('/auth/preferences','visitor001','PATCH',body,400);
  }
  await request('/auth/preferences','visitor001','PATCH',{uiTheme:'crimson-documentary',userId:ids.command001},400);
  await request('/inbox/read-all','visitor001','POST',{});
  assert.equal((await db.query('SELECT COUNT(*)::int n FROM notification_reads WHERE user_id<>$1',[ids.visitor001])).rows[0].n,0);
  const tutorial=await request('/tutorial/context','visitor001');
  assert.ok(JSON.stringify(tutorial).includes('BASICS'));
  const created=await request('/members','command001','POST',{username:'observer_new',displayName:'本地访客',role:'observer',memberType:'retired',dutyGroup:null,positionCodes:[],accountPermanent:true});
  ids.observer_new=created.id;
  const login=await request('/auth/login','','POST',{username:'observer_new',password:created.initialPassword});
  tokens.observer_new=login.accessToken;assert.equal(login.mustChangePassword,true);
  await request('/members','observer_new','GET',undefined,403);
  const changed=await request('/auth/password','observer_new','PATCH',{currentPassword:created.initialPassword,newPassword:'Observer7!localTest'});
  tokens.observer_new=changed.accessToken;
  await request('/visiting','observer_new');
  await request('/members','observer_new','GET',undefined,403);
  await request('/profile','observer_new','PATCH',{phone:'123'},400);
  await request('/profile','observer_new','PATCH',{phone:'13900000000',college:'第四书院',expectedRevision:0});
  const ownProfile=await request('/profile','observer_new');
  assert.equal(ownProfile.phone,'13900000000');assert.equal(ownProfile.college,'第四书院');
  await request('/profile','observer_new','PATCH',{phone:'13800000000',userId:ids.reserve001},400);
  assert.equal((await db.query('SELECT is_active FROM semester_memberships WHERE user_id=$1',[created.id])).rows[0].is_active,false);
});

test('新增组员与宣教组长贯通管理和注册校验，不能同组双身份或跨组任命', async () => {
  const initialPasswords = new Map();
  for(const [position,group] of [['LOGISTICS_MEMBER','LOGISTICS'],['PUBLICITY_LEAD','PUBLICITY'],['PUBLICITY_MEMBER','PUBLICITY']]) {
    const username=position.toLowerCase();
    const created=await request('/members','command001','POST',{username,displayName:position,role:'member',memberType:'formal',dutyGroup:group,positionCodes:[position],accountPermanent:true});
    initialPasswords.set(username, created.initialPassword);
    const record=(await request('/members')).find(r=>r.id===created.id);
    assert.deepEqual(record.positionCodes,[position]);
    await request(`/members/${created.id}`,'command001','PATCH',{positionCodes:[position],dutyGroup:'TRAINING'},400);
    await request(`/members/${created.id}`,'command001','PATCH',{positionCodes:group==='LOGISTICS'?['LOGISTICS_LEAD','LOGISTICS_MEMBER']:['PUBLICITY_LEAD','PUBLICITY_MEMBER']},400);
  }
  const options=await request('/organization');
  for(const code of ['LOGISTICS_MEMBER','PUBLICITY_LEAD','PUBLICITY_MEMBER']) assert.ok(options.positionOptions.some(p=>p.code===code));
  assert.equal(new Set(initialPasswords.values()).size, 3);
  const regular=(await request('/auth/login','','POST',{username:'publicity_member',password:initialPasswords.get('publicity_member')}));
  tokens.publicity_member=regular.accessToken;
  await db.query("UPDATE users SET must_change_password=FALSE WHERE username='publicity_member'");
  const perms=await request('/assets/permissions','publicity_member');
  assert.equal(perms.canDirectIssue,true);assert.equal(perms.canDispatchUniform,false);
});


test('后勤组员和宣教组长、组员均可申报，并在审核后保存正确身份', async () => {
  let index=0;
  for(const [position,group] of [['LOGISTICS_MEMBER','LOGISTICS'],['PUBLICITY_LEAD','PUBLICITY'],['PUBLICITY_MEMBER','PUBLICITY']]) {
    const profile={displayName:`身份验证${++index}`,college:'第二书院',memberType:'formal',gradeLabel:'大二',dutyGroup:group,positionCodes:[position],organizationNote:'隔离测试',notes:''};
    const result=await request('/registration','','POST',{...profile,studentNo:`20269999990${index}`,password:'Register7!groupTest'});
    const application=result.application;
    const approved=await request(`/registration/admin/${application.id}/review`,'command001','POST',{decision:'APPROVED',expectedRevision:application.revision,note:'已核验',profile:{...profile,role:'member',captainSquadIds:[]}});
    const member=(await request('/members')).find(r=>r.studentNo===application.studentNo);
    assert.ok(member);assert.deepEqual(member.positionCodes,[position]);assert.equal(member.role,'member');
  }
});

test('管理员转为参观者后旧会话即时只读，学期启用不重新授予旧管理权限', async () => {
  ids.former_admin=(await db.query(`INSERT INTO users(username,display_name,password_hash,role,member_type,org_unit,must_change_password,account_permanent)
    SELECT 'former_admin','退役主席团',password_hash,'admin','retained','主席团',FALSE,TRUE FROM users WHERE username='command001' RETURNING id`)).rows[0].id;
  await db.query(`INSERT INTO semester_memberships(semester_id,user_id,member_type,org_unit,duty_group,account_role)
    VALUES($1,$2,'retained','主席团','PRESIDIUM','admin')`,[semesterId,ids.former_admin]);
  tokens.former_admin=(await request('/auth/login','','POST',{username:'former_admin',password:'DemoOnly-1234'})).accessToken;
  // Prepare the draft before retirement, reproducing a stale administrator snapshot.
  const next=await request('/semesters','command001','POST',{name:'参观者换届保护',startsOn:day(101),endsOn:day(200),baseHours:20,copyCurrentMembers:true,activate:false});
  await request(`/members/${ids.former_admin}`,'command001','PATCH',{role:'observer',memberType:'retired',dutyGroup:null,orgUnit:'已退队',positionCodes:[],accountPermanent:true});
  assert.equal((await request('/auth/me','former_admin')).user.role,'observer');
  await request('/members','former_admin','POST',{},403);
  await db.query("UPDATE semesters SET status='CLOSED' WHERE id=$1",[semesterId]);
  await request(`/semesters/${next.id}/activate`,'command001','PATCH',{});
  const user=(await request('/auth/me','former_admin')).user;
  assert.equal(user.role,'observer');
  assert.equal((await request('/auth/me','observer_new')).user.role,'observer');
  await request('/members','former_admin','POST',{},403);
});
