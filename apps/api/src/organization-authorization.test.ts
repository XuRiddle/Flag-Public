import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { AppAuthGuard } from './auth';
import { AuthorizationService, CAPABILITY_CODES, type CapabilityCode, type EffectiveCapabilityOverride, type OrganizationCapabilityGrant } from './authorization';
import { OrganizationAccessService, assertGlobalCapability, hasScopedOrgGrant, isGlobalCapability } from './organization-access';
import { organizationCapabilityOptions, validatePositionGrants } from './organization-grant-policy';
import { DatabaseService } from './database.service';
import type { AuthUser } from './types';

const id = '11111111-1111-4111-8111-111111111111';
const term = '22222222-2222-4222-8222-222222222222';
const department = '33333333-3333-4333-8333-333333333333';
const adminCodes = CAPABILITY_CODES.filter(code => !['audit.read','business.snapshot.export','leave.review.unassigned_reserve','asset.non_uniform.return_issued'].includes(code));
const baseCodes: CapabilityCode[] = ['auth.password.change','dashboard.read','leave.submit','leave.read.own','attendance.read.own','score.read.own','inventory.read','asset.loan.submit','asset.loan.read.own','semester.read'];
const permission = (capabilityCode: CapabilityCode, scopeType: OrganizationCapabilityGrant['scopeType'] = 'GLOBAL', positionCode = 'TEAM_ADMIN'): OrganizationCapabilityGrant => ({
  capabilityCode,scopeType,positionCode,positionName:'测试职务',departmentId:department,
});
function fixture() {
  let permissions: OrganizationCapabilityGrant[] = [];
  let overrides: EffectiveCapabilityOverride[] = [];
  let identities = [{ code:'P_CUSTOM',name:'无授权联络员',departmentId:department,departmentName:'联络部' }];
  let calls = 0;
  const db = { async query(sql: string, params: unknown[] = []) {
    calls++;
    if (sql.includes('FROM role_capabilities') && sql.includes("IN ('member','admin')")) return { rows: [
      ...baseCodes.map(capability_code => ({ role:'member',capability_code })), ...adminCodes.map(capability_code => ({ role:'admin',capability_code })),
      {role:'admin',capability_code:'business.snapshot.export'},
    ] };
    if (sql.includes('FROM role_capabilities') && params[0] === 'admin') return { rows:adminCodes.map(capability_code => ({capability_code})) };
    if (sql.includes('FROM effective_organization_position_grants')) return {rows:permissions};
    if (sql.includes('FROM user_capability_overrides')) return {rows:overrides.map(v=>({capability_code:v.capabilityCode,effect:v.effect,scope_type:v.scopeType,scope_id:v.scopeId}))};
    if (sql.includes('FROM effective_organization_position_assignments')) return {rows:identities};
    if (sql.includes('FROM organization_departments')) return {rows:[{id:department,name:'联络部',parentId:null}]};
    throw new Error('Unexpected authorization fixture query');
  } } as unknown as DatabaseService;
  return {service:new AuthorizationService(db),get calls(){return calls;},
    setPermissions(value: OrganizationCapabilityGrant[]) {permissions=value;}, setOverrides(value: EffectiveCapabilityOverride[]) {overrides=value;},
    clearIdentities(){identities=[];},
  };
}
const actor = (extra: Partial<AuthUser> = {}): AuthUser => ({id,username:'fixture',displayName:'测试',role:'member',memberType:'formal',orgUnit:null,capabilities:[],...extra});

test('旧admin身份不再自动赋权，岗位撤销/停用后的实时投影立即失权', async () => {
  const f=fixture();
  assert.equal((await f.service.resolveAccess(id,'admin')).role,'member');
  f.setPermissions(adminCodes.map(code=>permission(code)));
  const full=await f.service.resolveAccess(id,'admin');
  assert.equal(full.role,'admin');assert.equal(full.accountRole,'admin');
  assert.equal(await f.service.hasFullAdministratorPermissions(full),true);
  f.setPermissions([]);
  const ended=await f.service.resolveAccess(id,'admin');
  assert.equal(ended.role,'member');assert.equal(ended.capabilities.includes('member.manage'),false);
  assert.equal(ended.capabilities.includes('dashboard.read'),true);
  assert.equal(ended.capabilities.includes('score.read.own'),false);
});

test('部门/兼任岗位可提供入口能力，但不是GLOBAL授权，也不能伪装完整管理员', async () => {
  const f=fixture();f.setPermissions([permission('attendance.manage','DEPARTMENT','P_A'),permission('attendance.manage','SUBTREE','P_B')]);
  const access=await f.service.resolveAccess(id,'admin');
  assert.equal(access.role,'member');assert.equal(access.capabilities.filter(c=>c==='attendance.manage').length,1);
  assert.equal(access.globalCapabilities.includes('attendance.manage'),false);
  assert.equal(access.organizationGrants.length,2);
});

test('敏感业务备份仅保留原管理员固定身份，岗位和个人ALLOW不能授予新账号', async () => {
  const f=fixture();
  const legacy=await f.service.resolveAccess(id,'admin');
  assert.equal(legacy.role,'member');
  assert.equal(legacy.globalCapabilities.includes('business.snapshot.export'),true);
  f.setPermissions([permission('business.snapshot.export')]);
  f.setOverrides([{capabilityCode:'business.snapshot.export',effect:'ALLOW',scopeType:'GLOBAL',scopeId:null}]);
  assert.equal((await f.service.resolveAccess(id,'member')).capabilities.includes('business.snapshot.export'),false);
  f.setOverrides([{capabilityCode:'business.snapshot.export',effect:'DENY',scopeType:'GLOBAL',scopeId:null}]);
  assert.equal((await f.service.resolveAccess(id,'admin')).capabilities.includes('business.snapshot.export'),false);
});

test('GLOBAL拒绝优先；任何有效队务范围拒绝都会阻止admin捷径', async () => {
  const f=fixture();f.setPermissions(adminCodes.map(code=>permission(code)));
  f.setOverrides([{capabilityCode:'attendance.manage',effect:'DENY',scopeType:'SQUAD',scopeId:department}]);
  const partial=await f.service.resolveAccess(id,'admin');
  assert.equal(partial.role,'member');assert.equal(partial.capabilities.includes('attendance.manage'),true);
  assert.equal(isGlobalCapability(actor(partial),'attendance.manage'),false);
  assert.equal(hasScopedOrgGrant(actor(partial),'attendance.manage'),true);
  f.setOverrides([{capabilityCode:'attendance.manage',effect:'ALLOW',scopeType:'GLOBAL',scopeId:null},
    {capabilityCode:'attendance.manage',effect:'DENY',scopeType:'GLOBAL',scopeId:null}]);
  assert.equal((await f.service.resolveAccess(id,'admin')).capabilities.includes('attendance.manage'),false);
});

test('无权限岗位仍显示真实身份，系统开发者恢复入口与observer边界独立', async () => {
  const f=fixture();const ordinary=await f.service.resolveAccess(id,'member');
  assert.deepEqual(ordinary.organizationPositions,[{code:'P_CUSTOM',name:'无授权联络员',departmentId:department,departmentName:'联络部'}]);
  assert.equal(ordinary.organizationGrants.length,0);
  const owner=await f.service.resolveAccess(id,'admin','DEVELOPER');
  assert.equal(owner.role,'member');assert.equal(owner.globalCapabilities.includes('organization.structure.manage'),true);
  assert.equal(owner.capabilities.includes('member.manage'),false);
  const calls=f.calls;const observer=await f.service.resolveAccess(id,'observer','DEVELOPER');
  assert.equal(f.calls,calls);assert.equal(observer.role,'observer');assert.deepEqual(observer.organizationGrants,[]);
  assert.equal(observer.capabilities.includes('member.manage'),false);
});

test('岗位编辑只接受真正支持的scope，禁止系统权限与无效自审/自扣', () => {
  const choices=organizationCapabilityOptions();
  assert.equal(choices.some(item=>item.code==='audit.read'||item.code==='business.snapshot.export'),false);
  assert.deepEqual(choices.find(item=>item.code==='asset.stock.manage')?.allowedScopes,['GLOBAL']);
  assert.deepEqual(choices.find(item=>item.code==='asset.non_uniform.return_issued')?.allowedScopes,['GLOBAL']);
  for(const capabilityCode of ['leave.review.formal','leave.review.unassigned_reserve','leave.review.competition','asset.uniform.review','score.deduct']) {
    assert.throws(()=>validatePositionGrants([{capabilityCode,scopeType:'SELF'}]));
  }
  assert.throws(()=>validatePositionGrants([{capabilityCode:'asset.stock.manage',scopeType:'DEPARTMENT'}]));
  assert.throws(()=>validatePositionGrants([{capabilityCode:'audit.read',scopeType:'GLOBAL'}]));
  assert.deepEqual(validatePositionGrants([{capabilityCode:'member.read.managed',scopeType:'SUBTREE'}]),[{capabilityCode:'member.read.managed',scopeType:'SUBTREE'}]);
});

test('范围helper的GLOBAL路径不查询DB，scoped/deny路径委托SQL，未知目标拒绝', async () => {
  const queries: Array<{sql:string;params:unknown[]}> = [];
  const db={async query(sql:string,params:unknown[]=[]){queries.push({sql,params});return sql.includes(' AS allowed')?{rows:[{allowed:false}]}:{rows:[{user_id:department}]};}} as unknown as DatabaseService;
  const service=new OrganizationAccessService(db);
  const globalActor=actor({role:'admin',capabilities:['member.manage'],globalCapabilities:['member.manage'],organizationGrants:[]});
  assert.equal(await service.managedUserIds(globalActor,'member.manage',term),null);assert.equal(queries.length,0);
  assertGlobalCapability(globalActor,'member.manage');
  const scoped=actor({capabilities:['member.manage'],globalCapabilities:[],organizationGrants:[permission('member.manage','DEPARTMENT')]});
  assert.deepEqual(await service.managedUserIds(scoped,'member.manage',term),[department]);
  assert.match(queries[0].sql,/organization_position_allows/);assert.deepEqual(queries[0].params,[id,term,'member.manage']);
  await assert.rejects(service.assertMemberScope(scoped,'member.manage',department,term),/管理范围/);
  assert.throws(()=>assertGlobalCapability(scoped,'member.manage'),/全队范围/);
  const legacy=actor({capabilities:['member.manage']});
  const n=queries.length;assert.equal(await service.managedUserIds(legacy,'member.manage',term),null);assert.equal(queries.length,n);
});

test('AuthGuard按实时派生角色校验@Roles，不能依赖JWT或users旧admin值', async () => {
  const request={headers:{authorization:'Bearer fixture'}};
  const db={query:async()=>({rows:[{id,username:'fixture',display_name:'测试',role:'admin',member_type:'formal',org_unit:null,is_active:true,
    account_expired:false,must_change_password:false,auth_version:1,ui_theme:'minimal',ui_color_mode:'light',system_access_level:'TEAM'}]})};
  const authorization={resolveAccess:async()=>({role:'member',accountRole:'admin',capabilities:['dashboard.read'],globalCapabilities:['dashboard.read'],organizationGrants:[],capabilityOverrides:[],organizationPositions:[],organizationDepartments:[]})};
  const reflector={get:()=>undefined,getAllAndOverride:(key:string)=>key==='roles'?['admin']:undefined};
  const guard=new AppAuthGuard({verifyAsync:async()=>({sub:id,ver:1})} as never,db as never,reflector as never,authorization as never);
  await assert.rejects(guard.canActivate({switchToHttp:()=>({getRequest:()=>request}),getHandler:()=>()=>{},getClass:()=>class{}} as never),/无权/);
  assert.equal((request as unknown as {user:AuthUser}).user.role,'member');
});
