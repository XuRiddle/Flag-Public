import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bootstrapAdminConfig, databaseInitMode, jwtSecret, trustedProxyHops, validateDeploymentEnvironment } from './deployment-config';

const settings = {
  NODE_ENV: 'production', DATABASE_INIT_MODE: 'production',
  DATABASE_URL: `postgresql://owner:${'dbSecret9'.repeat(4)}@db:5432/flag_guard`,
  JWT_SECRET: 'testOnlyRandomSecret78'.repeat(4), WEB_ORIGIN: 'https://flag.example.com', TRUST_PROXY_HOPS: '1',
  BOOTSTRAP_ADMIN_USERNAME: 'flagadmin', BOOTSTRAP_ADMIN_PASSWORD: 'InitialPrivate987654!',
  BOOTSTRAP_ADMIN_NAME: '系统管理员', BOOTSTRAP_SEMESTER_NAME: '秋季学期',
  BOOTSTRAP_SEMESTER_START: '2026-08-24', BOOTSTRAP_SEMESTER_END: '2027-01-17',
};

test('production defaults to real initialization; local demo mode is explicit in Docker', () => {
  assert.equal(databaseInitMode({ NODE_ENV: 'production' }), 'production');
  assert.equal(databaseInitMode({ NODE_ENV: 'test' }), 'demo');
  assert.equal(databaseInitMode({ NODE_ENV: 'production', DATABASE_INIT_MODE: 'demo' }), 'demo');
  assert.throws(() => databaseInitMode({ DATABASE_INIT_MODE: 'prodution' }));
});

test('production refuses missing/default secrets, database passwords and wildcard origins', () => {
  assert.doesNotThrow(() => validateDeploymentEnvironment(settings));
  assert.throws(() => jwtSecret({ NODE_ENV: 'production' }));
  for (const changes of [
    { JWT_SECRET: 'flag-guard-local-development-secret' },
    { DATABASE_URL: 'postgresql://owner:flag_guard_dev@db:5432/flag_guard' },
    { DATABASE_URL: '' }, { WEB_ORIGIN: '*' }, { WEB_ORIGIN: 'https://flag.example.com/path' },
    { WEB_ORIGIN: '' }, { TRUST_PROXY_HOPS: 'true' }, { TRUST_PROXY_HOPS: '2' },
  ]) assert.throws(() => validateDeploymentEnvironment({ ...settings, ...changes }));
  assert.equal(trustedProxyHops({}), 0);
});

test('bootstrap rejects demo identities, weak credentials and invalid semester dates', () => {
  assert.equal(bootstrapAdminConfig(settings).username, 'flagadmin');
  for (const changes of [
    { BOOTSTRAP_ADMIN_USERNAME: 'command001' }, { BOOTSTRAP_ADMIN_USERNAME: 'ADMIN001' },
    { BOOTSTRAP_ADMIN_PASSWORD: 'DemoOnly-1234' }, { BOOTSTRAP_ADMIN_PASSWORD: 'a'.repeat(80) + '1' },
    { BOOTSTRAP_ADMIN_PASSWORD: 'flagadmin-private87654' }, { BOOTSTRAP_ADMIN_NAME: '' },
    { BOOTSTRAP_SEMESTER_START: '2026-02-30' }, { BOOTSTRAP_SEMESTER_END: '2026-01-01' },
  ]) assert.throws(() => bootstrapAdminConfig({ ...settings, ...changes }));
});
