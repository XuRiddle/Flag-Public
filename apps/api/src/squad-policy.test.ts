import assert from 'node:assert/strict';
import test from 'node:test';
import { canConfigureAllSquads, isTrainingSquadCaptainCandidate } from './squad-policy';

test('只有当前有效的训练组正式役可以担任分队长', () => {
  assert.equal(isTrainingSquadCaptainCandidate('formal', 'TRAINING'), true);
  assert.equal(isTrainingSquadCaptainCandidate('formal', 'LOGISTICS'), false);
  assert.equal(isTrainingSquadCaptainCandidate('reserve_second', null), false);
  assert.equal(isTrainingSquadCaptainCandidate('formal', 'TRAINING', false), false);
});

test('全队分队配置使用独立能力，分队长和只读能力不能扩大范围', () => {
  assert.equal(canConfigureAllSquads({ capabilities: ['organization.squad.configure.all'] }), true);
  assert.equal(canConfigureAllSquads({ capabilities: ['organization.structure.manage'] }), true);
  assert.equal(canConfigureAllSquads({ capabilities: ['organization.squad.manage'] }), false);
  assert.equal(canConfigureAllSquads({ capabilities: ['organization.squad.read.managed'] }), false);
});

