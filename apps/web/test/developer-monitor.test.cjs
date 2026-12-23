const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const code = ts.transpileModule(readFileSync(path.join(__dirname, '../src/developer-monitor.ts'), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
function fixture(fetch, performanceClock = performance) {
  const exports = {};
  vm.runInNewContext(code, { exports, URL, fetch, AbortController, setTimeout, clearTimeout,
    performance: performanceClock, window: { location: { origin: 'https://site.test' } } });
  return exports;
}
const settings = { intervalSeconds: 60, timeoutMs: 8000, slowMs: 1500, revision: 1 };

test('只检查本站白名单接口，禁止随请求带入凭据或跟随重定向，核实响应结构', async () => {
  const calls = [];
  const app = fixture(async (url, options) => {
    calls.push({ url, options });
    if (url.pathname === '/api/health') return Response.json({ status:'ok', service:'flag-guard-api' });
    if (url.pathname.includes('login-appearance')) return new Response('<!doctype html>');
    return Response.json({positions:[],departments:[]});
  });
  const results = await app.checkPublicApis(settings, new AbortController().signal);
  assert.deepEqual(calls.map(c => c.url.pathname), ['/api/health','/api/public/login-appearance','/api/public/organization-catalog']);
  for (const { url, options } of calls) {
    assert.equal(url.origin, 'https://site.test');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.mode, 'same-origin');
    assert.equal(options.redirect, 'error');
    assert.equal(options.cache, 'no-store');
    assert.equal(options.headers, undefined);
  }
  assert.deepEqual(Array.from(results, r => r.state), ['正常','返回异常','正常']);
});

test('慢响应、HTTP 异常与连接中断分别显示，不把异常正文或环境信息带回页面', async () => {
  let now = 0;
  const app = fixture(async (url) => {
    if (url.pathname === '/api/health') { now = 1600; return Response.json({status:'ok',service:'flag-guard-api'}); }
    if (url.pathname.includes('login-appearance')) return new Response('private response',{status:503});
    throw new Error('private failure');
  }, { now:()=>now });
  const results = await app.checkPublicApis(settings,new AbortController().signal);
  assert.deepEqual(Array.from(results,r=>r.state), ['响应慢','请求失败','连接失败']);
  assert.equal(results[1].status,503);
  assert.doesNotMatch(JSON.stringify(results),/private/);
});

test('接口在阈值内无响应时取消请求，离开页面可提前取消整轮', async () => {
  let aborts=0;
  const app=fixture((url,opts)=>new Promise((resolve,reject)=>{
    opts.signal.addEventListener('abort',()=>{aborts++;reject(new Error('aborted'));},{once:true});
  }));
  const results=await app.checkPublicApis({...settings,timeoutMs:5},new AbortController().signal);
  assert.ok(results.every(row=>row.state==='超时'));
  assert.equal(aborts,3);
  const stop=new AbortController();
  const checks=app.checkPublicApis(settings,stop.signal);
  stop.abort();await checks;
  assert.equal(aborts,6);
});

test('检查设置按允许范围校验，预览仅包含真实变化', () => {
  const app=fixture();
  assert.equal(app.validateMonitor(settings),'');
  assert.equal(app.validateMonitor({...settings,intervalSeconds:0}),'');
  for(const patch of [{intervalSeconds:1},{timeoutMs:500},{slowMs:0},{slowMs:8000},{slowMs:100.5},{slowMs:'100'}]){
    assert.ok(app.validateMonitor({...settings,...patch}));
  }
  assert.equal(app.settingsChanges(settings,settings).length,0);
  assert.deepEqual(Array.from(app.settingsChanges(settings,{...settings,intervalSeconds:0}),x=>[x.label,x.before,x.after]),
    [['自动检查','每 1 分钟','仅手动']]);
  assert.equal(app.formatUptime(90000),'1 天 1 小时');
  assert.equal(app.formatBytes(1024 ** 2),'1.0 MiB');
});
