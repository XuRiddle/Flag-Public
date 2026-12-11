const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path'), vm = require('node:vm');
const ts = require('typescript'), vue = require('vue');
const source = readFileSync(path.join(__dirname, '../src/components/AppShell.vue'), 'utf8').match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1]
  .replaceAll('import.meta.env', '({ DEV: false, VITE_ENABLE_DEMO_ACCOUNTS: "false" })');
const ast = ts.createSourceFile('AppShell.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const code = ts.transpileModule(ast.statements.filter(n => !ts.isImportDeclaration(n)).map(n => n.getText(ast)).join('\n'), {compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
const flush = async () => { await vue.nextTick(); await new Promise(setImmediate); };
function fixture({mobile=false, saved='false', storageBlocked=false}={}) {
  const mounted=[],unmounted=[],classes=new Set(),listeners=new Map(),mediaListeners=new Set(),storage=new Map([['flag-guard-sidebar-collapsed',saved]]);
  const route=vue.reactive({path:'/',fullPath:'/'}),scope=vue.effectScope();
  const document={activeElement:null,documentElement:{classList:{add:n=>classes.add(n),remove:n=>classes.delete(n),toggle:(n,on)=>on?classes.add(n):classes.delete(n)}},
    addEventListener:(n,fn)=>listeners.set(n,fn),removeEventListener:(n,fn)=>{if(listeners.get(n)===fn)listeners.delete(n);}};
  const media={matches:mobile,addEventListener:(_n,fn)=>mediaListeners.add(fn),removeEventListener:(_n,fn)=>mediaListeners.delete(fn)};
  const control=name=>vue.markRaw({name,focus(){document.activeElement=this;},getClientRects:()=>[{}]});
  const brand=control('brand'),trigger=control('trigger'),link=control('link'),logout=control('logout'),controls=[brand,link,logout];
  const context=vm.createContext({...Object.fromEntries([...source.matchAll(/\bIcon[A-Z]\w*/g)].map(([n])=>[n,{}])),
    computed:vue.computed,ref:vue.ref,watch:vue.watch,nextTick:vue.nextTick,onMounted:fn=>mounted.push(fn),onBeforeUnmount:fn=>unmounted.push(fn),
    useRoute:()=>route,useRouter:()=>({push:()=>{}}),canUseDeveloperCapability:()=>false,canViewTrainingSchedule:()=>false,isSystemDeveloper:()=>false,visitorPaths:new Set(),
    teamManagementPath:'/team-management',accessibleTeamManagementPages:()=>[],attendanceWorkspaceCapabilities:[],
    appearance:{theme:'dawn-formation',colorMode:'light'},isObserver:vue.ref(false),appState:{},hasCapability:()=>true,logout:()=>{},
    session:{user:{role:'admin',displayName:'验收',memberType:'formal',capabilities:[]}},api:async endpoint=>endpoint==='/semesters/current'?{name:'测试学期'}:{unread:3},
    document,window:{matchMedia:()=>media,requestAnimationFrame:fn=>fn(),setInterval:()=>1,clearInterval:()=>{},addEventListener:()=>{},removeEventListener:()=>{}},
    localStorage:{getItem:key=>{if(storageBlocked)throw Error('blocked');return storage.get(key);},setItem:(key,value)=>{if(storageBlocked)throw Error('blocked');storage.set(key,value);}},
  });
  scope.run(()=>vm.runInContext(code+'\nthis.subject={sidebar,brandButton,mobileMenuButton,sidebarCollapsed,mobileLayout,mobileSidebarOpen,drawerOpen,sidebarCompact,sidebarToggleLabel,toggleSidebar,closeMobileSidebar,sidebarKeydown,showTutorialNavigation,updateSidebarLayout};',context));
  const state=context.subject;
  state.sidebar.value={contains:el=>controls.includes(el),querySelectorAll:()=>controls};state.brandButton.value=brand;state.mobileMenuButton.value=trigger;
  return {...state,route,document,brand,trigger,link,logout,storage,classes,listeners,mediaListeners,
    mount:async()=>{for(const fn of mounted)await fn();},
    resize:async value=>{media.matches=value;for(const fn of mediaListeners)fn();await flush();},
    stop:()=>{for(const fn of unmounted)fn();scope.stop();},
  };
}
function key(key,shiftKey=false){return {key,shiftKey,prevented:false,preventDefault(){this.prevented=true;}};}
test('桌面队徽切换折叠并记住选择，移动抽屉状态不覆盖桌面选择',async t=>{
  const state=fixture();t.after(state.stop);await state.mount();
  assert.equal(state.sidebarCompact.value,false);await state.toggleSidebar();await flush();
  assert.equal(state.sidebarCompact.value,true);assert.equal(state.storage.get('flag-guard-sidebar-collapsed'),'true');
  assert.equal(state.sidebarToggleLabel.value,'展开侧边栏');
  await state.resize(true);await state.toggleSidebar();assert.equal(state.drawerOpen.value,true);
  await state.resize(false);assert.equal(state.drawerOpen.value,false);assert.equal(state.sidebarCompact.value,true);
  assert.equal(state.classes.has('sidebar-drawer-open'),false);
});
test('手机默认关闭，打开后聚焦队徽并锁滚动，Esc关闭后焦点归还入口',async t=>{
  const state=fixture({mobile:true});t.after(state.stop);await state.mount();assert.equal(state.drawerOpen.value,false);
  await state.toggleSidebar();assert.equal(state.document.activeElement,state.brand);assert.ok(state.classes.has('sidebar-drawer-open'));
  const escape=key('Escape');state.sidebarKeydown(escape);await flush();
  assert.ok(escape.prevented);assert.equal(state.drawerOpen.value,false);assert.equal(state.document.activeElement,state.trigger);assert.equal(state.classes.has('sidebar-drawer-open'),false);
});
test('抽屉内Tab与Shift+Tab循环，不把键盘焦点放到背景页面',async t=>{
  const state=fixture({mobile:true});t.after(state.stop);await state.mount();await state.toggleSidebar();
  state.document.activeElement=state.logout;const tab=key('Tab');state.sidebarKeydown(tab);assert.ok(tab.prevented);assert.equal(state.document.activeElement,state.brand);
  const back=key('Tab',true);state.sidebarKeydown(back);assert.ok(back.prevented);assert.equal(state.document.activeElement,state.logout);
  state.document.activeElement={};state.sidebarKeydown(key('Tab'));assert.equal(state.document.activeElement,state.brand);
});
test('点击当前入口也可关闭，程序路由跳转关闭菜单，连续开关不会错误还焦点',async t=>{
  const state=fixture({mobile:true});t.after(state.stop);await state.mount();await state.toggleSidebar();await state.closeMobileSidebar();
  assert.equal(state.drawerOpen.value,false);await state.toggleSidebar();state.route.fullPath='/account?tab=appearance';await flush();assert.equal(state.drawerOpen.value,false);
  await state.toggleSidebar();const closing=state.closeMobileSidebar();const opening=state.toggleSidebar();await Promise.all([closing,opening]);
  assert.equal(state.drawerOpen.value,true);assert.equal(state.document.activeElement,state.brand);
});
test('旋转和卸载释放滚动锁与监听器，转入手机时隐藏侧栏不遗留焦点',async()=>{
  const state=fixture({saved:'true'});await state.mount();state.document.activeElement=state.link;await state.resize(true);
  assert.equal(state.document.activeElement,state.trigger);await state.toggleSidebar();state.stop();
  assert.equal(state.classes.has('sidebar-drawer-open'),false);assert.equal(state.listeners.size,0);assert.equal(state.mediaListeners.size,0);
});
test('浏览器存储被禁用时仍可展开折叠；仅桌面状态在重新进入时恢复',async t=>{
  const saved=fixture({saved:'true',mobile:true});t.after(saved.stop);await saved.mount();assert.equal(saved.drawerOpen.value,false);await saved.resize(false);assert.equal(saved.sidebarCompact.value,true);
  const blocked=fixture({storageBlocked:true});t.after(blocked.stop);await blocked.mount();await blocked.toggleSidebar();await flush();assert.equal(blocked.sidebarCompact.value,true);
});
test('手动教程导航步骤临时展开菜单，结束后恢复折叠偏好且不阻挡教程键盘操作',async t=>{
  const state=fixture({saved:'true'});t.after(state.stop);await state.mount();state.showTutorialNavigation(true);assert.equal(state.sidebarCompact.value,false);
  state.showTutorialNavigation(false);assert.equal(state.sidebarCompact.value,true);await state.resize(true);state.showTutorialNavigation(true);
  assert.ok(state.drawerOpen.value);const tab=key('Tab');state.sidebarKeydown(tab);assert.equal(tab.prevented,false);
  state.showTutorialNavigation(false);assert.equal(state.drawerOpen.value,false);assert.equal(state.sidebarCollapsed.value,true);
});
