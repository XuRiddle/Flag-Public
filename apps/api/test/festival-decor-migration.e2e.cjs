// Each upgrade runs in a private transaction in the local postgres maintenance database.
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { Client } = require('pg');

const env = {};
try {
  for (const line of readFileSync(path.resolve(__dirname, '../../../.env'), 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (match) env[match[1]] = match[2].replace(/^(["'])(.*)\1$/, '$2');
  }
} catch (error) { if (error.code !== 'ENOENT') throw error; }
const defaults = {
  headerEnabled: false, footerEnabled: false, overlayEnabled: false, snowmenEnabled: false,
  lightsEnabled: true, trimScale: 100, density: 45, speed: 70,
};
const christmas = { ...defaults, headerEnabled: true, footerEnabled: true, lightsEnabled: false };
const spring = { ...defaults, overlayEnabled: true, snowmenEnabled: true, trimScale: 115, density: 65, speed: 120 };

async function checkUpgrade(festival, history, expected) {
  const db = new Client({
    host: '127.0.0.1', port: 5432, database: 'postgres',
    user: process.env.POSTGRES_USER ?? env.POSTGRES_USER ?? 'flag_guard',
    password: process.env.POSTGRES_PASSWORD ?? env.POSTGRES_PASSWORD ?? 'flag_guard_dev',
  });
  const schema = 'flag_decor_' + randomBytes(8).toString('hex');
  const migrate = name => db.query(readFileSync(path.join(__dirname, '../db/migrations', name), 'utf8'));
  await db.connect();
  try {
    await db.query(`BEGIN;
      CREATE SCHEMA ${schema};
      SET LOCAL search_path TO ${schema};
      CREATE TABLE users (id uuid PRIMARY KEY);
      CREATE TABLE audit_logs (action text, entity_type text, details jsonb, created_at timestamptz);`);
    await migrate('079_christmas_decor_settings.sql');
    await migrate('080_module_snowmen.sql');
    await migrate('091_decor_festival.sql');
    await db.query('UPDATE christmas_decor_settings SET festival=$1, revision=16, speed=148, header_enabled=true', [festival]);
    for (const [index, record] of history.entries()) {
      await db.query(`INSERT INTO audit_logs VALUES
        ('developer.christmas_decor.update', 'christmas_decor_settings', $1, to_timestamp($2))`, [record, index]);
    }
    const before = (await db.query('SELECT * FROM christmas_decor_settings')).rows[0];
    await migrate('092_festival_decor_profiles.sql');
    const { inactive_profile, ...active } = (await db.query('SELECT * FROM christmas_decor_settings')).rows[0];
    assert.deepEqual(active, before);
    assert.deepEqual(inactive_profile, expected);
    for (const bad of [{ density: '45' }, { speed: 201 }, { trimScale: 90.5 }, { extra: true }, { lightsEnabled: 1 }]) {
      const result = await db.query('SELECT valid_festival_decor_profile($1) AS valid', [{ ...expected, ...bad }]);
      assert.equal(result.rows[0].valid, false);
    }
  } finally {
    await db.query('ROLLBACK');
    await db.end();
  }
}

test('春节生效时，从首次切换前的旧版记录恢复圣诞设置', () => checkUpgrade('spring-festival', [
  { before: { ...christmas, revision: 8 }, after: { ...spring, revision: 9, festival: 'spring-festival' } },
], christmas));

test('圣诞生效时取最近完整的春节配置，忽略异常快照', () => checkUpgrade('christmas', [
  { after: { ...defaults, festival: 'spring-festival', revision: 9 } },
  { before: { ...spring, festival: 'spring-festival', revision: 14 }, after: { ...christmas, festival: 'christmas', revision: 15 } },
  { after: { ...spring, festival: 'spring-festival', density: 0 } },
], spring));

test('没有另一个节日的历史时使用独立默认值', () => checkUpgrade('christmas', [], defaults));
