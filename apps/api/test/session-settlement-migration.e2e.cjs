const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync, readdirSync } = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { Pool } = require('pg');

test('旧扣分转预扣分保留原金额与冲销记录，旧人工请假修正，已封账学期金额不变', async () => {
  const env = {};
  try {
    for (const line of readFileSync(path.resolve(__dirname,'../../../.env'),'utf8').split(/\r?\n/)) {
      const match=line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if(match) env[match[1]]=match[2].replace(/^(["'])(.*)\1$/,'$2');
    }
  } catch(error) { if(error.code!=='ENOENT') throw error; }
  const database=`flag_settlement_migration_${Date.now()}_${randomBytes(3).toString('hex')}`;
  const connection={host:'127.0.0.1',port:5432,user:process.env.POSTGRES_USER??env.POSTGRES_USER??'flag_guard',password:process.env.POSTGRES_PASSWORD??env.POSTGRES_PASSWORD??'flag_guard_dev'};
  const owner=new Pool({...connection,database:'postgres'});let db,created=false;
  try {
    await owner.query(`CREATE DATABASE "${database}"`);created=true;db=new Pool({...connection,database});
    const migrations=path.resolve(__dirname,'../db/migrations');
    for(const file of readdirSync(migrations).filter((name)=>name.endsWith('.sql')&&name<'036').sort()) {
      await db.query(readFileSync(path.join(migrations,file),'utf8'));
    }
    const user=(await db.query("INSERT INTO users(username,password_hash,display_name,role,member_type) VALUES('migration-test','unused','迁移验证','member','reserve_first') RETURNING id")).rows[0].id;
    const active=(await db.query("INSERT INTO semesters(name,starts_on,ends_on,status,is_active) VALUES('迁移活动学期','2026-09-01','2027-01-01','ACTIVE',FALSE) RETURNING id")).rows[0].id;
    const closed=(await db.query("INSERT INTO semesters(name,starts_on,ends_on,status,is_active,closed_at) VALUES('迁移封账学期','2026-01-01','2026-08-01','CLOSED',FALSE,NOW()) RETURNING id")).rows[0].id;
    for(const semester of [active,closed]) await db.query('INSERT INTO semester_memberships(semester_id,user_id,member_type) VALUES($1,$2,\'reserve_first\')',[semester,user]);
    const sessions=[],records=[];
    for(const [index,status] of ['LEAVE_APPROVED','ABSENT','LEAVE_APPROVED','ABSENT'].entries()) {
      const semester=index===3?closed:active,date=index===3?'2026-07-01':`2026-09-0${index+1}`;
      const id=(await db.query("INSERT INTO training_sessions(semester_id,name,session_type,session_date,training_period,status,created_by) VALUES($1,$2,'TRAINING',$3,'WEEKDAY',$4,$5) RETURNING id",[semester,`迁移场次${index}`,date,index===0||index===2?'OPEN':'CLOSED',user])).rows[0].id;
      sessions.push(id);
      const record=(await db.query('INSERT INTO attendance_records(session_id,user_id,status,recorded_by) VALUES($1,$2,$3,$2) RETURNING id',[id,user,status])).rows[0].id;records.push(record);
      if(index===2) continue;
      let source=record,type='attendance_record';
      if(index===0) {
        source=(await db.query("INSERT INTO leave_requests(user_id,semester_id,leave_type,training_date,training_period,reason,status,training_session_id) VALUES($1,$2,'PRIVATE',$3,'WEEKDAY','旧请假','APPROVED',$4) RETURNING id",[user,semester,date,id])).rows[0].id;type='leave_request';
      }
      const event=(await db.query("INSERT INTO score_events(user_id,semester_id,source_type,source_id,event_type,points,description,policy_version,occurred_on,created_by) VALUES($1,$2,$3,$4,'TEST',$5,'原始扣分','original-policy',$6,$1) RETURNING id",[user,semester,type,source,index===0?-6.5:index===1?-10:-8.25,date])).rows[0].id;
      if(index!==0) await db.query('UPDATE attendance_records SET score_event_id=$2 WHERE id=$1',[record,event]);
    }
    const archivedBefore=(await db.query('SELECT to_jsonb(e) AS row FROM score_events e WHERE semester_id=$1 ORDER BY id',[closed])).rows;
    // A legacy date alone cannot assign one deduction to two trainings.
    await db.query('UPDATE leave_requests SET training_session_id=NULL WHERE training_session_id=$1',[sessions[0]]);
    const ambiguous=(await db.query("INSERT INTO training_sessions(semester_id,name,session_type,session_date,training_period) VALUES($1,'同日旧训练','TRAINING','2026-09-01','WEEKDAY') RETURNING id",[active])).rows[0].id;
    await db.query('BEGIN');
    await assert.rejects(db.query(readFileSync(path.join(migrations,'036_session_settlement.sql'),'utf8')), /归属不明确/);
    await db.query('ROLLBACK');
    assert.equal((await db.query("SELECT 1 FROM information_schema.columns WHERE table_name='training_sessions' AND column_name='finalized_at'")).rowCount,0);
    await db.query('DELETE FROM training_sessions WHERE id=$1',[ambiguous]);
    await db.query('BEGIN');
    await db.query(readFileSync(path.join(migrations,'036_session_settlement.sql'),'utf8'));
    await db.query('COMMIT');
    const amounts=(await db.query('SELECT id,status,score_points::float8 AS points,policy_version,score_event_id FROM attendance_records WHERE id=ANY($1::uuid[])',[records])).rows;
    assert.equal(amounts.find((r)=>r.id===records[0]).points,-6.5);
    assert.equal(amounts.find((r)=>r.id===records[0]).policy_version,'original-policy');
    assert.equal(amounts.find((r)=>r.id===records[1]).points,-10);
    assert.equal(amounts.find((r)=>r.id===records[2]).status,'LEAVE_PERSONAL');
    assert.equal(amounts.find((r)=>r.id===records[2]).points,-4);
    assert.equal(amounts.find((r)=>r.id===records[3]).points,-8.25);
    assert.equal(Number((await db.query('SELECT SUM(points) AS total FROM score_events WHERE semester_id=$1',[active])).rows[0].total),0);
    assert.equal((await db.query("SELECT 1 FROM score_events WHERE source_type='settlement_migration'")).rowCount,2);
    assert.deepEqual((await db.query('SELECT to_jsonb(e) AS row FROM score_events e WHERE semester_id=$1 ORDER BY id',[closed])).rows,archivedBefore);
    assert.ok((await db.query('SELECT finalized_at FROM training_sessions WHERE id=$1',[sessions[3]])).rows[0].finalized_at);
    assert.equal((await db.query('SELECT finalized_at FROM training_sessions WHERE id=$1',[sessions[1]])).rows[0].finalized_at,null);
    await db.query(readFileSync(path.join(migrations,'037_multiple_special_sessions.sql'),'utf8'));
    assert.equal((await db.query('SELECT training_session_id FROM leave_requests WHERE user_id=$1 AND training_date=$2',[user,'2026-09-01'])).rows[0].training_session_id,sessions[0]);
  } finally {
    if(db)await db.end();
    if(created){assert.match(database,/^flag_settlement_migration_\d+_[a-f0-9]{6}$/);await owner.query(`DROP DATABASE "${database}" WITH (FORCE)`);}
    await owner.end();
  }
});
