import assert from 'node:assert/strict';
import test from 'node:test';
import { departmentContains, departmentIsUsable, departmentGrantCanBeDelegated } from './organization-appointments.policy';
const tree = [
  { id:'root',parentId:null,isActive:true },
  { id:'a',parentId:'root',isActive:true },
  { id:'b',parentId:'root',isActive:true },
  { id:'a1',parentId:'a',isActive:true },
  { id:'closed',parentId:'a',isActive:false },
  { id:'closed-child',parentId:'closed',isActive:true },
];
test('部门路径校验拒绝缺失、停用祖先与循环，正常子树保持可用', () => {
  assert.equal(departmentIsUsable(tree,'a1'),true);
  assert.equal(departmentIsUsable(tree,'missing'),false);
  assert.equal(departmentIsUsable(tree,'closed-child'),false);
  assert.equal(departmentIsUsable([{id:'x',parentId:'y',isActive:true},{id:'y',parentId:'x',isActive:true}],'x'),false);
  assert.equal(departmentContains(tree,'a','a1'),true);
  assert.equal(departmentContains(tree,'a','b'),false);
});
test('本部门授权不能委派为含下级范围，也不能越过兄弟部门', () => {
  const actor=[{capabilityCode:'member.manage',scopeType:'DEPARTMENT',departmentId:'a'}];
  assert.equal(departmentGrantCanBeDelegated(actor,{capabilityCode:'member.manage',scopeType:'DEPARTMENT'},'a',tree),true);
  for(const [scope,department] of [['SUBTREE','a'],['GLOBAL','a'],['DEPARTMENT','a1'],['DEPARTMENT','b']]) {
    assert.equal(departmentGrantCanBeDelegated(actor,{capabilityCode:'member.manage',scopeType:scope},department,tree),false);
  }
});
test('子树授权可委派下级同类功能，不能增加原来没有的功能或全队权', () => {
  const actor=[{capabilityCode:'member.manage',scopeType:'SUBTREE',departmentId:'a'}];
  assert.equal(departmentGrantCanBeDelegated(actor,{capabilityCode:'member.manage',scopeType:'SUBTREE'},'a1',tree),true);
  assert.equal(departmentGrantCanBeDelegated(actor,{capabilityCode:'member.manage',scopeType:'DEPARTMENT'},'a1',tree),true);
  assert.equal(departmentGrantCanBeDelegated(actor,{capabilityCode:'score.manage',scopeType:'DEPARTMENT'},'a1',tree),false);
  assert.equal(departmentGrantCanBeDelegated(actor,{capabilityCode:'member.manage',scopeType:'GLOBAL'},'a',tree),false);
});
