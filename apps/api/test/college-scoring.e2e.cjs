// Real HTTP regression against a disposable database. Existing local/cloud databases are not modified.
const assert = require('node:assert/strict');
const { test, before, after } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createServer } = require('node:net');
const { randomBytes, randomUUID } = require('node:crypto');
const { Pool } = require('pg');
const ExcelJS = require('exceljs');
const apiDirectory = path.resolve(__dirname, '..');
const env = {};
try {
  for (const line of readFileSync(path.resolve(apiDirectory, '../../.env'), 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/); if (m) env[m[1]] = m[2].replace(/^(["'])(.*)\1$/, '$2');
  }
} catch (e) { if (e.code !== 'ENOENT') throw e; }
const databaseName = `flag_college_test_${Date.now()}_${randomBytes(3).toString('hex')}`;
const connection = { host:'127.0.0.1',port:5432,user:process.env.POSTGRES_USER ?? env.POSTGRES_USER ?? 'flag_guard',password:process.env.POSTGRES_PASSWORD ?? env.POSTGRES_PASSWORD ?? 'flag_guard_dev' };
const owner = new Pool({...connection,database:'postgres'});
const tokens = {}, ids = {};
let db, server, base, semesterId, squadId, otherSquad, created=false, logs='', recorded;
async function request(endpoint, actor='command001', method='GET', body, expected=method==='POST'?201:200) {
  const response = await fetch(base+endpoint,{method,headers:{'Content-Type':'application/json',...(tokens[actor]?{Authorization:`Bearer ${tokens[actor]}`}:{})},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(15000)});
  if (response.status>=500) throw new Error(`${endpoint}: HTTP ${response.status}: ${logs.slice(-5000)}`);
  const value = await response.json(); assert.equal(response.status,expected,`${endpoint}: ${JSON.stringify(value)}`); return value;
}
async function fixture(username, group, memberType='formal', positions=[], squad=null, role='member') {
  const user=(await db.query(`INSERT INTO users(username,display_name,password_hash,role,member_type,org_unit,must_change_password)
    SELECT $1,$1,password_hash,$2,$3,$4,FALSE FROM users WHERE username='command001' RETURNING id`,[username,role,memberType,group])).rows[0].id;
  await db.query('INSERT INTO semester_memberships(semester_id,user_id,member_type,org_unit,duty_group,account_role) VALUES($1,$2,$3,$4,$4,$5)',[semesterId,user,memberType,group,role]);
  await db.query(`INSERT INTO member_department_memberships(semester_id,user_id,department_id,is_primary)
    SELECT $1,$2,id,TRUE FROM organization_departments WHERE code=$3`,[semesterId,user,group]);
  if (role === 'admin') await db.query("INSERT INTO member_position_assignments(user_id,position_code) VALUES($1,'TEAM_ADMIN')",[user]);
  for (const position of positions) await db.query('INSERT INTO member_position_assignments(semester_id,user_id,position_code) VALUES($1,$2,$3)',[semesterId,user,position]);
  if(squad) await db.query("INSERT INTO training_squad_memberships(semester_id,squad_id,user_id,source) VALUES($1,$2,$3,'ADMIN')",[semesterId,squad,user]);
  ids[username]=user;tokens[username]=(await request('/auth/login','','POST',{username,password:'DemoOnly-1234'})).accessToken;return user;
}
async function saveConfig(config) {
  const old=await request('/scoring/config');
  return request(`/scoring/config/${semesterId}`,'command001','PATCH',{config,expectedVersion:old.version});
}
function deduction(user='reserve001', extra={}) { return {userId:ids[user],reason:'OTHER',description:'隔离测试独立事项',points:1.25,occurredOn:'2026-10-07',submissionId:randomUUID(),...extra}; }
before(async()=>{
  await owner.query(`CREATE DATABASE "${databaseName}"`);created=true;db=new Pool({...connection,database:databaseName});
  const probe=createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');const port=probe.address().port;await new Promise(r=>probe.close(r));
  const databaseUrl=`postgresql://${encodeURIComponent(connection.user)}:${encodeURIComponent(connection.password)}@127.0.0.1:5432/${databaseName}`;
  base=`http://127.0.0.1:${port}/api`;
  server=spawn(process.execPath,['dist/main.js'],{cwd:apiDirectory,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,NODE_ENV:'test',DATABASE_INIT_MODE:'demo',DATABASE_URL:databaseUrl,JWT_SECRET:randomBytes(32).toString('hex'),API_HOST:'127.0.0.1',API_PORT:String(port)}});
  for(const stream of [server.stdout,server.stderr])stream.on('data',chunk=>{logs=(logs+chunk.toString()).slice(-20000)});
  let ready=false;for(let i=0;i<100;i++){
    if(server.exitCode!==null)throw new Error(logs);
    try{ready=(await request('/health')).status==='ok';}catch{}
    if(ready)break;await new Promise(r=>setTimeout(r,200));
  }assert.ok(ready,logs);
  semesterId=(await db.query('SELECT id FROM semesters WHERE is_active=TRUE')).rows[0].id;
  for(const row of (await db.query('SELECT id,username FROM users')).rows){ids[row.username]=row.id;tokens[row.username]=(await request('/auth/login','','POST',{username:row.username,password:'DemoOnly-1234'})).accessToken;}
  squadId=(await db.query('SELECT id FROM training_squads WHERE semester_id=$1',[semesterId])).rows[0].id;
  otherSquad=(await db.query("INSERT INTO training_squads(semester_id,trainee_squadron_id,name) SELECT semester_id,trainee_squadron_id,'隔离第二分队' FROM training_squads WHERE id=$1 RETURNING id",[squadId])).rows[0].id;
  await fixture('observer001','PRESIDIUM','retained',[],null,'admin');
  await fixture('peersaber001','TRAINING','formal',['SABER_BEARER']);
  await fixture('peerloglead001','LOGISTICS','formal',['LOGISTICS_LEAD']);
  await fixture('otherreserve001','TRAINING','reserve_first',[],otherSquad);
  await fixture('logreserve001','LOGISTICS','reserve_first');
});
after(async()=>{
  if(server && server.exitCode===null && !server.signalCode){const done=once(server,'exit');server.kill();await done;}
  if(db)await db.end();
  if(created){assert.match(databaseName,/^flag_college_test_[0-9]+_[a-f0-9]{6}$/);await owner.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);}
  await owner.end();
});

test('新注册必选六个书院之一，审批后资料与学期归属一致',async()=>{
  const profile={displayName:'书院注册测试',memberType:'formal',dutyGroup:'PUBLICITY',gradeLabel:'大二',positionCodes:[]};
  for(const college of [undefined,'不存在的书院']) await request('/registration','','POST',{...profile,college,studentNo:'9909110100',password:'CollegeTest@582'},400);
  const colleges=['第一书院','第二书院','第三书院','第四书院','第五书院','第六书院'];
  for(const [index,college] of colleges.entries()){
    const application=(await request('/registration','','POST',{...profile,college,studentNo:String(9909110200+index),password:'CollegeTest@582'})).application;
    const result=await request(`/registration/admin/${application.id}/review`,'command001','POST',{decision:'APPROVED',expectedRevision:application.revision,note:'核验书院',profile:{...profile,college,role:'member',captainSquadIds:[]}});
    const user=result.application.approvedUserId;
    assert.equal((await db.query('SELECT college FROM users WHERE id=$1',[user])).rows[0].college,college);
    assert.equal((await db.query('SELECT college FROM semester_memberships WHERE user_id=$1 AND semester_id=$2',[user,semesterId])).rows[0].college,college);
  }
});
test('本人联系方式可单字段保存和清空，身份不可自行改写，书院变更须携带版本号',async()=>{
  const before=(await db.query('SELECT password_hash,role,member_type,student_no FROM users WHERE id=$1',[ids.reserve001])).rows[0];
  await request('/profile','reserve001','PATCH',{phone:'13800138000'});
  assert.equal((await request('/profile','reserve001')).phone,'13800138000');
  await request('/profile','reserve001','PATCH',{email:'tester@example.com'});
  await request('/profile','reserve001','PATCH',{email:''});
  assert.equal((await request('/profile','reserve001')).email,null);
  for(const body of [{college:'第一书院'},{role:'admin'},{displayName:'覆盖'},{gradeLabel:'大三'},{phone:'abc'},{email:'bad'}])await request('/profile','reserve001','PATCH',body,400);
  await request(`/members/${ids.reserve001}`,'reserve001','PATCH',{college:'第一书院'},403);
  assert.deepEqual((await db.query('SELECT password_hash,role,member_type,student_no FROM users WHERE id=$1',[ids.reserve001])).rows[0],before);
});
test('本人及旧客户端直接保存书院，版本号避免并发覆盖且不创建申请或待办',async()=>{
  const own=await request('/profile','reserve001');assert.equal(own.college,null);
  const countBefore=(await db.query('SELECT COUNT(*) FROM college_change_requests')).rows[0].count;
  const applied=await request('/profile/college-requests','reserve001','POST',{college:'第一书院',expectedRevision:own.collegeRevision,reason:'补充资料'});
  assert.equal(applied.approvalRequired,false);
  const saved=await request('/profile','reserve001');assert.equal(saved.college,'第一书院');assert.equal(saved.collegeRevision,1);
  const attempts=await Promise.all(['第五书院','第三书院'].map(async college=>{
    const response=await fetch(base+'/profile',{method:'PATCH',headers:{'Content-Type':'application/json',Authorization:`Bearer ${tokens.reserve001}`},body:JSON.stringify({college,expectedRevision:saved.collegeRevision})});return{college,status:response.status};
  }));assert.deepEqual(attempts.map(r=>r.status).sort(),[200,409]);
  const after=await request('/profile','reserve001');assert.equal(after.college,attempts.find(r=>r.status===200).college);assert.equal(after.collegeRevision,2);
  for(const actor of ['command001','observer001','reserve001']){
    assert.ok((await request('/inbox',actor)).items.every(i=>i.type!=='COLLEGE_CHANGE'));
  }
  assert.equal((await db.query('SELECT COUNT(*) FROM college_change_requests')).rows[0].count,countBefore);
  await request('/profile','reserve001','PATCH',{college:'第一书院',expectedRevision:after.collegeRevision,userId:ids.command001},400);
  assert.equal((await request('/profile/college-requests','logistics001')).length,0);
  assert.equal((await request('/profile','command001')).requests.length,0);
});
test('管理员修改后旧版本被拒绝，旧审批关闭且迁移保留历史、不套用未处理申请',async()=>{
  const own=await request('/profile','reserve001');
  await request(`/members/${ids.reserve001}`,'command001','PATCH',{college:'第六书院'});
  await request('/profile','reserve001','PATCH',{college:'第一书院',expectedRevision:own.collegeRevision},409);
  const next=await request('/profile','reserve001');
  await request('/profile','reserve001','PATCH',{college:'第一书院',expectedRevision:next.collegeRevision});
  const longNote='a'.repeat(300);
  const old=(await db.query(`INSERT INTO college_change_requests(user_id,previous_college,requested_college,expected_revision,reason,review_note)
    VALUES ($1,'第六书院','第五书院',$2,'旧申请说明',$3) RETURNING id`,[ids.reserve001,next.collegeRevision,longNote])).rows[0];
  await request(`/profile/college-requests/${old.id}/review`,'command001','POST',{decision:'APPROVED'},410);
  await request(`/profile/college-requests/${old.id}/review`,'reserve001','POST',{decision:'APPROVED'},403);
  await request(`/profile/college-requests/${old.id}/cancel`,'reserve001','POST',{},410);
  assert.ok((await request('/inbox','command001')).items.every(i=>i.type!=='COLLEGE_CHANGE'));
  await db.query(readFileSync(path.join(apiDirectory,'db/migrations/056_self_service_college.sql'),'utf8'));
  const history=(await db.query('SELECT status,reason,review_note FROM college_change_requests WHERE id=$1',[old.id])).rows[0];
  assert.deepEqual(history,{status:'CANCELLED',reason:'旧申请说明',review_note:longNote});
  assert.equal((await request('/profile','reserve001')).college,'第一书院');
  assert.equal((await db.query("SELECT COUNT(*) FROM audit_logs WHERE action='college.approval_retired' AND entity_id=$1",[old.id])).rows[0].count,'1');
});
test('制度只允许主席团修改，数字约束和并发版本检查有效，书院系数立即生效',async()=>{
  const old=await request('/scoring/config');const config=structuredClone(old.config);
  await request('/scoring/config','reserve001','GET',undefined,403);
  await request(`/scoring/config/${semesterId}`,'saber001','PATCH',{config,expectedVersion:old.version},403);
  for(const invalid of [{...config,baseScore:'100'},{...config,baseScore:0},{...config,fullHours:-1},{...config,extra:true},{...config,decimals:0.1}])await request(`/scoring/config/${semesterId}`,'command001','PATCH',{config:invalid,expectedVersion:old.version},400);
  config.baseScore=200;config.fullHours=30;config.decimals=2;config.colleges['第一书院']={fullHours:40,multiplier:0.8};
  config.penalties.UNEXCUSED_LATE.reserve=7.25;config.penalties.ABSENT.reserve=12;
  await saveConfig(config);
  await request(`/scoring/config/${semesterId}`,'command001','PATCH',{config,expectedVersion:old.version},409);
  await request('/scoring/rules','reserve001','GET',undefined,403);
  const rules=await request('/scoring/rules');assert.deepEqual(rules.config,config);assert.equal(rules.members,undefined);
  const score=(await request('/scoring/summary')).members.find(m=>m.id===ids.reserve001);assert.equal(score.score,200);assert.equal(score.volunteerHours,32);assert.equal(score.college,'第一书院');
});
test('实时职务决定可扣分名单，训练刀手、分队长、后勤组长各有严格边界',async()=>{
  const names=async actor=>(await request('/scoring/deduction-options',actor)).targets.map(m=>m.id);
  assert.deepEqual(await names('reserve001'),[]);
  assert.deepEqual(await names('captain001'),[ids.reserve001]);
  const saber=await names('saber001');assert.ok(saber.includes(ids.captain001));assert.ok(saber.includes(ids.otherreserve001));assert.ok(!saber.includes(ids.peersaber001));assert.ok(!saber.includes(ids.logreserve001));
  const log=await names('logisticslead001');assert.ok(log.includes(ids.logistics001));assert.ok(log.includes(ids.logreserve001));assert.ok(!log.includes(ids.peerloglead001));assert.ok(!log.includes(ids.reserve001));
  const admin=await names('command001');assert.ok(admin.includes(ids.logisticslead001));assert.ok(!admin.includes(ids.command001));assert.ok(!admin.includes(ids.observer001));
  for(const [actor,target] of [['captain001','otherreserve001'],['captain001','saber001'],['saber001','peersaber001'],['saber001','logistics001'],['logisticslead001','publicity001'],['reserve001','reserve001'],['command001','command001'],['command001','observer001']])await request('/scoring/deductions',actor,'POST',deduction(target),403);
});
test('预设扣分不可伪造分值，其他必须理由和正数，重复提交不会重复扣分',async()=>{
  for(const value of [0,-2,'3',1.001,1001]) await request('/scoring/deductions','captain001','POST',deduction('reserve001',{points:value}),400);
  await request('/scoring/deductions','captain001','POST',deduction('reserve001',{description:' '}),400);
  await request('/scoring/deductions','captain001','POST',deduction('reserve001',{reason:'TRAINING_LATE',points:1}),400);
  const body=deduction('reserve001',{reason:'TRAINING_LATE',points:undefined,occurredOn:'2026-11-11'});
  const [a,b]=await Promise.all([request('/scoring/deductions','captain001','POST',body),request('/scoring/deductions','captain001','POST',body)]);
  assert.equal(a.id,b.id);assert.equal(a.points,-7.25);recorded=a.id;
  assert.equal((await db.query("SELECT COUNT(*)::int n FROM score_events WHERE source_id=$1 AND source_type='manual_deduction'",[body.submissionId])).rows[0].n,1);
  await request('/scoring/deductions','captain001','POST',{...body,submissionId:randomUUID()},409);
  const score=(await request('/scoring/summary')).members.find(m=>m.id===ids.reserve001);assert.equal(score.score,192.75);assert.equal(score.volunteerHours,30.84);
  await request(`/scoring/members/${ids.otherreserve001}/events`,'captain001','GET',undefined,403);
  await request(`/scoring/events/${recorded}/reverse`,'captain001','POST',undefined,403);
});
test('保存新制度保留已记扣分，主席团名单、学期结果及 Excel 数值一致，队员工作台隐藏分数',async()=>{
  const before=(await db.query('SELECT points,policy_version FROM score_events WHERE id=$1',[recorded])).rows[0];
  const config=(await request('/scoring/config')).config;config.baseScore=100;config.colleges['第一书院']={fullHours:20,multiplier:1};config.penalties.UNEXCUSED_LATE.reserve=8;
  await saveConfig(config);assert.deepEqual((await db.query('SELECT points,policy_version FROM score_events WHERE id=$1',[recorded])).rows[0],before);
  const dashboard=await request('/dashboard','reserve001');assert.equal(dashboard.score,undefined);assert.equal(dashboard.volunteerHours,undefined);
  const summary=(await request('/scoring/summary')).members.find(m=>m.id===ids.reserve001);const roster=(await request('/members')).find(m=>m.id===ids.reserve001);
  const results=(await request(`/semesters/${semesterId}/results`)).members.find(m=>m.id===ids.reserve001);
  for(const value of [summary,roster,results]){assert.equal(value.score,92.75);assert.equal(value.volunteerHours,18.55);}
  const response=await fetch(base+`/reports/semester.xlsx?semesterId=${semesterId}`,{headers:{Authorization:`Bearer ${tokens.command001}`}});assert.equal(response.status,200);
  const book=new ExcelJS.Workbook();await book.xlsx.load(await response.arrayBuffer());
  const rows=book.getWorksheet('志愿时长汇总').getRows(2,100).filter(Boolean);const row=rows.find(r=>r.getCell(1).value==='reserve001');assert.ok(row);
  assert.equal(row.getCell(8).value,92.75);assert.equal(row.getCell(11).value,18.55);assert.equal(row.getCell(13).value,'第一书院');
});
test('撤销保留原规则版本且不能并发冲销两次，自动考勤采用配置并阻止同日重复扣分',async()=>{
  const created=await request('/attendance/sessions','command001','POST',{name:'书院制度验证训练',sessionType:'TRAINING',endTime:'22:15',sessionDate:'2026-11-11'});
  await request(`/attendance/sessions/${created.id}/records`,'command001','PUT',{records:[{userId:ids.reserve001,status:'ABSENT'}]},409);
  const attempts=await Promise.all([0,1].map(async()=>{
    const response=await fetch(base+`/scoring/events/${recorded}/reverse`,{method:'POST',headers:{Authorization:`Bearer ${tokens.command001}`}});return response.status;
  }));assert.deepEqual(attempts.sort(),[201,400]);
  const versions=(await db.query('SELECT e.policy_version original,r.policy_version reversal FROM score_events e JOIN score_events r ON r.reversed_event_id=e.id WHERE e.id=$1',[recorded])).rows;assert.equal(versions.length,1);assert.equal(versions[0].original,versions[0].reversal);
  await request(`/attendance/sessions/${created.id}/records`,'command001','PUT',{records:[{userId:ids.reserve001,status:'ABSENT'}],closeSession:true});
  const event=(await request(`/scoring/members/${ids.reserve001}/events`)).find(e=>e.sourceType==='attendance_pending'&&e.occurredOn==='2026-11-11');assert.equal(event.points,-12);assert.equal(event.isPending,true);assert.equal(event.policyVersion,(await request('/scoring/config')).version);
  await request('/scoring/deductions','captain001','POST',deduction('reserve001',{reason:'TRAINING_LATE',points:undefined,occurredOn:'2026-11-11'}),409);
});
test('请假预扣分使用场次配置，封账前不写入正式流水',async()=>{
  const config=(await request('/scoring/config')).config;config.penalties.WEEKDAY_LEAVE.reserve=5.5;await saveConfig(config);
  const training=await request('/attendance/sessions','command001','POST',{name:'新制度请假测试',sessionType:'TRAINING',endTime:'22:15',sessionDate:'2026-11-18',trainingPeriod:'WEEKDAY'});
  const leave=await request('/leaves','reserve001','POST',{trainingSessionId:training.id,leaveType:'PRIVATE',trainingDate:'2026-11-18',reason:'验证新制度请假扣分'});
  await request(`/leaves/${leave.id}/review`,'captain001','PATCH',{status:'APPROVED'});
  assert.equal((await db.query('SELECT score_points::float8 points FROM attendance_records WHERE session_id=$1 AND user_id=$2',[training.id,ids.reserve001])).rows[0].points,-5.5);
  assert.equal((await db.query('SELECT 1 FROM score_events WHERE source_id=$1',[leave.id])).rowCount,0);
});
test('销假和考勤更正清除预扣分，改制度不重算已保存预扣，零分病假不重复处罚',async()=>{
  const training=await request('/attendance/sessions','command001','POST',{name:'销假返分测试',sessionType:'TRAINING',endTime:'22:15',sessionDate:'2026-11-23',trainingPeriod:'WEEKDAY'});
  const leave=await request('/leaves','reserve001','POST',{trainingSessionId:training.id,leaveType:'PRIVATE',trainingDate:'2026-11-23',reason:'验证销假按原制度返还'});
  await request(`/leaves/${leave.id}/review`,'captain001','PATCH',{status:'APPROVED'});
  const session=await request('/attendance/sessions','command001','POST',{name:'更正制度追溯测试',sessionType:'TRAINING',endTime:'22:15',sessionDate:'2026-11-25'});
  await request(`/attendance/sessions/${session.id}/records`,'command001','PUT',{records:[{userId:ids.reserve001,status:'ABSENT'}]});
  const config=(await request('/scoring/config')).config;config.penalties.WEEKDAY_LEAVE.reserve=8;config.penalties.ABSENT.reserve=15;await saveConfig(config);
  assert.equal((await db.query('SELECT score_points::float8 points FROM attendance_records WHERE session_id=$1 AND user_id=$2',[session.id,ids.reserve001])).rows[0].points,-12);
  await request(`/leaves/${leave.id}/cancellation-request`,'reserve001','POST');
  const cancellation=(await db.query('SELECT id FROM leave_cancellation_requests WHERE leave_request_id=$1',[leave.id])).rows[0];
  await request(`/leaves/cancellation-requests/${cancellation.id}/review`,'captain001','PATCH',{status:'APPROVED'});
  await request(`/attendance/sessions/${session.id}/records`,'command001','PUT',{records:[{userId:ids.reserve001,status:'PRESENT'}],closeSession:true});
  const cleared=(await db.query('SELECT score_points FROM attendance_records WHERE session_id=ANY($1::uuid[]) AND user_id=$2',[[training.id,session.id],ids.reserve001])).rows;
  assert.equal(cleared.length,2);assert.ok(cleared.every((row)=>Number(row.score_points)===0));
  assert.equal((await db.query(`SELECT 1 FROM score_events WHERE source_id=$1 OR (source_type='attendance_record' AND occurred_on='2026-11-25')`,[leave.id])).rowCount,0);
  await request('/scoring/deductions','captain001','POST',deduction('reserve001',{reason:'TRAINING_LATE',points:undefined,occurredOn:'2026-11-23'}));
  const sickTraining=await request('/attendance/sessions','command001','POST',{name:'病假扣分测试',sessionType:'TRAINING',endTime:'22:15',sessionDate:'2026-11-30',trainingPeriod:'WEEKDAY'});
  const sick=await request('/leaves','reserve001','POST',{trainingSessionId:sickTraining.id,leaveType:'SICK',trainingDate:'2026-11-30',reason:'已批准病假不应登记旷训'});
  await request(`/leaves/${sick.id}/review`,'captain001','PATCH',{status:'APPROVED'});
  await request('/scoring/deductions','captain001','POST',deduction('reserve001',{reason:'ABSENT',points:undefined,occurredOn:'2026-11-30'}),409);
  await request('/scoring/config/not-a-uuid','command001','GET',undefined,400);
  await request('/profile/college-requests/not-a-uuid/review','command001','POST',{decision:'APPROVED'},400);
});
test('撤任、分队调配和明确禁用扣分权限对旧令牌立即生效',async()=>{
  await db.query("UPDATE training_squad_captains SET ended_at=NOW() WHERE user_id=$1 AND squad_id=$2 AND ended_at IS NULL",[ids.captain001,squadId]);
  assert.deepEqual((await request('/scoring/deduction-options','captain001')).targets,[]);
  await request('/scoring/deductions','captain001','POST',deduction(),403);
  await db.query('UPDATE training_squad_captains SET ended_at=NULL WHERE user_id=$1 AND squad_id=$2',[ids.captain001,squadId]);
  await db.query("INSERT INTO user_capability_overrides(user_id,capability_code,effect,scope_type,scope_id) VALUES($1,'score.deduct','DENY','SEMESTER',$2)",[ids.saber001,semesterId]);
  assert.deepEqual((await request('/scoring/deduction-options','saber001')).targets,[]);
  await request('/scoring/deductions','saber001','POST',deduction(),403);
  await db.query('UPDATE user_capability_overrides SET revoked_at=NOW() WHERE user_id=$1',[ids.saber001]);
});
test('封账冻结书院、制度和最终结果，新建学期继承制度与最新个人书院',async()=>{
  for(const row of (await db.query("SELECT id FROM leave_requests WHERE status='PENDING'")).rows)await request(`/leaves/${row.id}/review`,'command001','PATCH',{status:'REJECTED'});
  for(const row of (await db.query("SELECT id FROM training_sessions WHERE semester_id=$1 AND status IN ('PLANNED','OPEN')",[semesterId])).rows){
    const detail=await request(`/attendance/sessions/${row.id}`);
    assert.ok(detail.members.length,`场次 ${row.id} 应有可登记队员`);
    await request(`/attendance/sessions/${row.id}/records`,'command001','PUT',{records:[{userId:detail.members[0].id,status:detail.members[0].attendanceStatus}],closeSession:true});
  }
  for(const row of (await db.query("SELECT id FROM training_sessions WHERE semester_id=$1 AND status='CLOSED' AND finalized_at IS NULL",[semesterId])).rows){
    const detail=await request(`/attendance/sessions/${row.id}`);
    const records=detail.members.map((member)=>({userId:member.id,status:member.attendanceStatus}));
    assert.ok(records.length,`场次 ${row.id} 应有可登记队员`);
    await request(`/attendance/sessions/${row.id}/records`,'command001','PUT',{records,finalizeSession:true,expectedRevision:detail.session.revision});
  }
  const before=(await request('/scoring/summary')).members.find(m=>m.id===ids.reserve001);const config=await request('/scoring/config');
  await request(`/semesters/${semesterId}/start-review`,'command001','PATCH');
  await request(`/semesters/${semesterId}/close`,'command001','PATCH');
  await request(`/members/${ids.reserve001}`,'command001','PATCH',{college:'第四书院'});
  const final=(await request(`/semesters/${semesterId}/results`)).members.find(m=>m.id===ids.reserve001);assert.equal(final.college,'第一书院');assert.equal(final.score,before.score);assert.equal(final.volunteerHours,before.volunteerHours);
  assert.equal((await request('/dashboard','reserve001')).volunteerHours,undefined);
  await request(`/semesters/${semesterId}/results`,'reserve001','GET',undefined,403);
  await request(`/scoring/config/${semesterId}`,'command001','PATCH',{config:config.config,expectedVersion:config.version},400);
  await request('/scoring/deductions','command001','POST',deduction(),400);
  await request(`/scoring/events/${recorded}/reverse`,'command001','POST',undefined,400);
  const next=await request('/semesters','command001','POST',{name:'2027年书院制度继承测试',startsOn:'2027-02-22',endsOn:'2027-07-11',baseHours:40,copyCurrentMembers:true,activate:true});
  const inherited=await request('/scoring/config');assert.equal(inherited.semester.id,next.id);assert.equal(inherited.config.fullHours,40);assert.deepEqual(inherited.config.penalties,config.config.penalties);assert.deepEqual(inherited.config.trainingDefaults,config.config.trainingDefaults);
  assert.equal((await db.query('SELECT college FROM semester_memberships WHERE semester_id=$1 AND user_id=$2',[next.id,ids.reserve001])).rows[0].college,'第四书院');
  assert.equal((await request(`/semesters/${semesterId}/results`)).members.find(m=>m.id===ids.reserve001).volunteerHours,before.volunteerHours);
});
