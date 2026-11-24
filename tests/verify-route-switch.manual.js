'use strict';
const { setup } = require('./route-switch.harness.js');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const STATS = (platform, hostname, n) => ({ ok:true, platform, hostname,
  stats:{scanned:n,hiddenBySalary:0,hiddenByBlacklist:0,hiddenByKeyword:0,salaryUnrecognized:0} });

function report(name, env) {
  console.log(`${name}: body=${env.bodyPlatform()} badge=${env.badge()} defaultHidden=${env.defaultHidden()} mainHidden=${env.mainHidden()}`);
}
let failed = false;
function check(cond, msg){ if(cond) console.log('  ✅ '+msg); else { console.log('  ❌ '+msg); failed = true; } }

(async () => {
  console.log('=== 场景 1：BOSS → 普通网页（离开平台后应重置默认页）===');
  {
    // 用可变 currentPage 模拟「当前活动标签页里运行的内容脚本」：
    // 平台页有 content script 应答，普通网页没有任何应答。
    const page = { resp: STATS('boss','www.zhipin.com',1) };
    const env = setup({ responder: (id,msg) => {
      if (msg.type === 'BOSS_FILTER_STATS') return page.resp;
      if (msg.type === 'BOSS_FILTER_PROBE') return page.resp ? undefined : undefined; // 普通页无信标
      return undefined;
    }});
    await sleep(5);
    report('初始 BOSS 页', env);
    check(env.bodyPlatform()==='boss', '初始识别为 BOSS');

    // 切到普通网页：该页面没有插件内容脚本，也无信标
    page.resp = undefined;
    env.state.tab = { id: 2, url: 'https://example.com/' };
    env.eventHandlers.activated();
    await sleep(10);
    report('切到普通网页', env);
    check(env.bodyPlatform()==='none', '离开平台后 body 变为 none（默认页）');
    check(env.defaultHidden()===false, '默认页引导卡显示');
    check(env.mainHidden()===true, '平台实操区隐藏');
  }

  console.log('\n=== 场景 2：BOSS → 智联（稳定智联，无闪烁）===');
  {
    const page = { resp: STATS('boss','www.zhipin.com',1) };
    const env = setup({ responder: (id,msg) => msg.type==='BOSS_FILTER_STATS' ? page.resp : undefined });
    await sleep(5);
    report('初始 BOSS 页', env);

    const states = [];
    const origSet = document.body.setAttribute.bind(document.body);
    document.body.setAttribute = function(k,v){ if(k==='data-platform'){ states.push('body:'+v); } return origSet(k,v); };
    const origBadge = env.el('platformBadge').setAttribute.bind(env.el('platformBadge'));
    env.el('platformBadge').setAttribute = function(k,v){ if(k==='data-platform'){ states.push('badge:'+v); } return origBadge(k,v); };

    // 切到智联招聘页
    page.resp = STATS('zhaopin','www.zhaopin.com',2);
    env.state.tab = { id: 3, url: 'https://www.zhaopin.com/jobs/' };
    env.eventHandlers.activated();
    await sleep(10);
    report('切到智联页', env);
    console.log('  data-platform 变更序列:', JSON.stringify(states));
    check(env.bodyPlatform()==='zhaopin', '最终稳定为智联');
    check(env.defaultHidden()===true && env.mainHidden()===false, '显示智联实操区');
    const bodyStates = states.filter(s=>s.indexOf('body:')===0).map(s=>s.slice(5));
    console.log('  body 平台态序列:', JSON.stringify(bodyStates));
    const flips = bodyStates.filter(s=>s==='boss'||s==='zhaopin').length;
    check(flips===1, `切换后仅写入一次平台态（实际 ${flips} 次，无反复闪烁）`);
  }

  console.log('\n=== 场景 3：延迟旧响应应被序号守卫丢弃 ===');
  {
    let delayOld = true;
    const env = setup({ responder: (id,msg) => {
      if (msg.type!=='BOSS_FILTER_STATS') return undefined;
      if (delayOld && id===1) {
        return new Promise(resolve => setTimeout(()=>resolve(STATS('boss','www.zhipin.com',1)), 30));
      }
      return STATS('zhaopin','www.zhaopin.com',2);
    }});
    await sleep(5);
    // 切到智联，旧 BOSS 响应 30ms 后才到
    env.state.tab = { id: 4, url: 'https://www.zhaopin.com/jobs/' };
    env.eventHandlers.activated();
    await sleep(50);
    report('竞态后最终态', env);
    check(env.bodyPlatform()==='zhaopin', '过期 BOSS 响应未覆盖新平台');
  }

  console.log('\n=== 场景 4：非招聘平台页（只有信标）也能识别平台 ===');
  {
    const env = setup({ responder: (id,msg) => {
      if (msg.type==='BOSS_FILTER_STATS') return undefined;      // 非招聘页无统计脚本
      if (msg.type==='BOSS_FILTER_PROBE') return { ok:true, url:'https://www.zhaopin.com/', hostname:'www.zhaopin.com' };
      return undefined;
    }});
    await sleep(10);
    report('智联首页（仅信标）', env);
    check(env.bodyPlatform()==='zhaopin', '信标降级识别为智联');
  }

  process.exit(failed?1:0);
})();
