// Upgrade a disposable version-030 production database, never the business database.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync, readdirSync } = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createServer } = require('node:net');
const { randomBytes } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { Pool } = require('pg');
const { hash } = require('bcryptjs');

test('生产增量升级及重复启动保留开发者账号、已改密码、注册申请和业务记录', async()=>{
  const apiDirectory = path.resolve(__dirname, '..');
  const env={};
  try { for(const line of readFileSync(path.resolve(apiDirectory, '../../.env'),'utf8').split(/\r?\n/)) {
    const m=line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/); if(m) env[m[1]]=m[2].replace(/^(["'])(.*)\1$/,'$2');
  }} catch(error) { if(error.code!=='ENOENT') throw error; }
  const owner=new Pool({host:'127.0.0.1',port:5432,user:process.env.POSTGRES_USER ?? env.POSTGRES_USER??'flag_guard',password:process.env.POSTGRES_PASSWORD ?? env.POSTGRES_PASSWORD??'flag_guard_dev',database:'postgres'});
  const suffix=`${Date.now()}_${randomBytes(3).toString('hex')}`;
  const database=`flag_upgrade_test_${suffix}`, role=`flag_upgrade_role_${suffix}`;
  const databasePassword=randomBytes(32).toString('hex');
  const adminPassword=`Upgrade7!${randomBytes(12).toString('hex')}`;
  let db,server,roleCreated=false,databaseCreated=false,logs='';
  async function stop() { const child=server;server=undefined;if(child && child.exitCode===null && !child.signalCode) { const done=once(child,'exit'); child.kill(); await done; } }
  try {
    await owner.query(`CREATE ROLE "${role}" LOGIN PASSWORD '${databasePassword}'`);roleCreated=true;
    await owner.query(`CREATE DATABASE "${database}" OWNER "${role}"`);databaseCreated=true;
    const databaseUrl=`postgresql://${role}:${databasePassword}@127.0.0.1:5432/${database}`;
    db=new Pool({connectionString:databaseUrl});
    const directory=path.join(apiDirectory, 'db', 'migrations');
    for(const file of readdirSync(directory).filter((file)=>file.endsWith('.sql') && file<'031').sort()) {
      await db.query('BEGIN');
      await db.query(readFileSync(path.join(directory,file),'utf8'));
      await db.query('INSERT INTO schema_migrations(version) VALUES($1)',[file]);
      await db.query('COMMIT');
    }
    assert.equal((await db.query('SELECT COUNT(*)::int n FROM schema_migrations')).rows[0].n,30);
    await db.query('UPDATE registration_settings SET is_open=FALSE WHERE id=TRUE');
    const semester=(await db.query("INSERT INTO semesters(name,starts_on,ends_on,is_active,status) VALUES('升级验收学期','2026-08-24','2027-01-17',TRUE,'ACTIVE') RETURNING id")).rows[0].id;
    const passwordHash=await hash(adminPassword,12);
    const admin=(await db.query("INSERT INTO users(username,display_name,password_hash,role,member_type,org_unit,must_change_password) VALUES('flagadmin','开发者',$1,'admin','retained','主席团',FALSE) RETURNING id",[passwordHash])).rows[0].id;
    const captain=(await db.query("INSERT INTO users(username,display_name,password_hash,role,member_type,org_unit,must_change_password) VALUES('99000101','既有已批准分队长',$1,'member','formal','训练组',FALSE) RETURNING id",[passwordHash])).rows[0].id;
    const reserve=(await db.query("INSERT INTO users(username,display_name,password_hash,role,member_type,org_unit,grade_label,must_change_password) VALUES('99000102','既有队员',$1,'member','reserve_second','预备役','原始自由填写年级',FALSE) RETURNING id",[passwordHash])).rows[0].id;
    await db.query(`INSERT INTO semester_memberships(semester_id,user_id,member_type,org_unit,duty_group,account_role)
      VALUES($1,$2,'retained','主席团',NULL,'admin'),($1,$3,'formal','训练组','TRAINING','member'),($1,$4,'reserve_second','预备役',NULL,'member')`,[semester,admin,captain,reserve]);
    await db.query(`INSERT INTO registration_applications(student_no,display_name,semester_id,member_type,duty_group,position_codes,status,reviewed_by,approved_user_id,approved_profile)
      VALUES('99000101','既有已批准分队长',$1,'formal','TRAINING',ARRAY['SQUAD_CAPTAIN'],'APPROVED',$2,$3,$4::jsonb)`,[semester,admin,captain,JSON.stringify({memberType:'formal',dutyGroup:'TRAINING',positionCodes:['SQUAD_CAPTAIN']})]);
    await db.query(`INSERT INTO registration_applications(student_no,password_hash,display_name,semester_id,member_type,grade_label)
      VALUES('99000103',$1,'等待审核的既有申请',$2,'reserve_second','原始年级')`,[passwordHash,semester]);
    await db.query("INSERT INTO leave_requests(user_id,semester_id,approver_id,leave_type,training_date,training_period,reason,status) VALUES($1,$2,$3,'PRIVATE','2026-09-09','WEEKDAY','升级前请假记录','PENDING')",[reserve,semester,admin]);
    const snapshot=async()=>{
      const users=(await db.query('SELECT id,username,display_name,password_hash,role,member_type,grade_label,must_change_password,auth_version,ui_theme FROM users ORDER BY id')).rows;
      const tables={};
      for(const table of ['registration_applications','leave_requests','training_squads','training_squad_captains','score_events','semester_final_results'])
        tables[table]=(await db.query(`SELECT COALESCE(jsonb_agg(legacy ORDER BY legacy::text),'[]') AS rows
          FROM (SELECT to_jsonb(t) - 'college' - 'policy_snapshot' - 'leave_rule_snapshot'
            - 'training_session_id' AS legacy FROM ${table} t) records`)).rows[0].rows;
      return {users,tables};
    };
    const before=await snapshot();
    const probe=createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');const port=probe.address().port;await new Promise((resolve)=>probe.close(resolve));
    const request=async(endpoint,method='GET',body,token)=>{
      const response=await fetch(`http://127.0.0.1:${port}/api${endpoint}`,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(10000)});
      return {status:response.status,body:await response.json()};
    };
    const start=async()=>{
      server=spawn(process.execPath,['dist/main.js'],{cwd:apiDirectory,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,NODE_ENV:'production',DATABASE_INIT_MODE:'production',DATABASE_URL:databaseUrl,JWT_SECRET:randomBytes(32).toString('hex'),WEB_ORIGIN:'http://127.0.0.1:5174',API_HOST:'127.0.0.1',API_PORT:String(port)}});
      for(const stream of [server.stdout,server.stderr]) stream.on('data',(part)=>{logs=(logs+part.toString()).slice(-8000);});
      for(let attempt=0;attempt<100;attempt++){
        if(server.exitCode!==null) throw new Error(`Upgrade API exited: ${logs}`);
        try {if((await request('/health')).status===200)return;}catch{}
        await new Promise((resolve)=>setTimeout(resolve,150));
      }
      throw new Error(`Upgrade API failed to start: ${logs}`);
    };
    for(let phase=0;phase<2;phase++) {
      await start();
      const registrationOptions = (await request('/registration/options')).body;
      assert.equal(registrationOptions.isOpen, false, 'Upgrade must preserve the registration switch');
      assert.deepEqual(registrationOptions.allowedCategories, phase === 0 ? ['PRESIDIUM', 'FORMAL', 'RESERVE'] : ['RESERVE']);
      if (phase === 0) {
        // 051 adds empty personal info. 076 links the existing duty group to its new department.
        const { rows: [training] } = await db.query(
          "SELECT id FROM organization_departments WHERE code='TRAINING' AND legacy_duty_group='TRAINING'",
        );
        assert.ok(training);
        before.tables.registration_applications = before.tables.registration_applications.map(row => ({
          ...row, personal_info: {}, department_id: row.duty_group === 'TRAINING' ? training.id : null,
        }));
      }
      // Compare password hashes too, without including them in assertion output.
      assert.ok(isDeepStrictEqual(await snapshot(), before), 'Existing credentials and business data must be unchanged');
      const registrationDepartments = await db.query(`
        SELECT a.student_no, d.code
        FROM registration_applications a
        LEFT JOIN organization_departments d ON d.id = a.department_id
        ORDER BY a.student_no
      `);
      assert.deepEqual(registrationDepartments.rows, [
        { student_no: '99000101', code: 'TRAINING' },
        { student_no: '99000103', code: null },
      ], 'Upgrade should map legacy department codes without inventing a department for a pending application');
      assert.equal((await db.query('SELECT COUNT(*)::int n FROM schema_migrations')).rows[0].n,readdirSync(directory).filter((f)=>f.endsWith('.sql')).length);
      assert.equal((await db.query('SELECT COUNT(*)::int n FROM users WHERE college IS NOT NULL')).rows[0].n,0,'Upgrade must not guess existing colleges');
      assert.equal((await db.query("SELECT COUNT(*)::int n FROM users WHERE ui_color_mode <> 'light'")).rows[0].n,0,'Migration 054 must preserve the light appearance for old accounts');
      const expectedAdminSize = phase === 0 ? 'default' : 'large';
      const sizes = await db.query('SELECT id,ui_font_size FROM users ORDER BY id');
      assert.deepEqual(sizes.rows, before.users.map(({id}) => ({
        id, ui_font_size: id === admin ? expectedAdminSize : 'default',
      })));
      const login=await request('/auth/login','POST',{username:'flagadmin',password:adminPassword});
      assert.equal(login.status,201);assert.equal(login.body.user.displayName,'开发者');assert.equal(login.body.mustChangePassword,false);
      if (phase === 0) {
        // Previous server code still uses the singleton during a rolling upgrade.
        await db.query(`UPDATE attendance_automation_settings SET task_close_after_hours=0,
          task_seal_after_hours=24, task_revision=task_revision+1 WHERE id`);
      }
      const deadlineSettings = async suffix => (await request('/attendance/automation-settings'+suffix,
        'GET', undefined, login.body.accessToken)).body;
      assert.deepEqual(await deadlineSettings(''), {closeAfterHours:72,sealAfterHours:168,revision:1});
      assert.deepEqual(await deadlineSettings('/tasks'), {closeAfterHours:0,sealAfterHours:24,revision:2});
      assert.equal(login.body.user.uiFontSize, expectedAdminSize);
      const squads=await request('/squads','GET',undefined,login.body.accessToken);
      assert.ok(squads.body.captainCandidates.some((candidate)=>candidate.id===captain),'Confirmed existing captain retains qualification');
      assert.equal((await request('/members','GET',undefined,login.body.accessToken)).body.length,3);
      if (phase === 0) {
        assert.equal((await request('/registration/admin/settings', 'PATCH', { allowedCategories: ['RESERVE'] }, login.body.accessToken)).status, 200);
        const saved = await request('/auth/preferences', 'PATCH', { uiFontSize: 'large' }, login.body.accessToken);
        assert.equal(saved.status, 200);
        assert.equal(saved.body.uiFontSize, 'large');
      }
      await stop();
    }
  } finally {
    await stop();if(db)await db.end();
    assert.match(database,/^flag_upgrade_test_[0-9]+_[a-f0-9]{6}$/);assert.match(role,/^flag_upgrade_role_[0-9]+_[a-f0-9]{6}$/);
    if(databaseCreated)await owner.query(`DROP DATABASE "${database}" WITH (FORCE)`);
    if(roleCreated)await owner.query(`DROP ROLE "${role}"`);
    await owner.end();
  }
});
