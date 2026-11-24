'use strict';
/**
 * 运行时验证 harness：真实执行 popup.js，模拟标签页切换与异步响应时序，
 * 直接观测 body[data-platform] 与面板 hidden 状态。
 */
const fs = require('fs');
const path = require('path');
const ROOT = require('path').resolve(__dirname, '..');
const fontApi = require(path.join(ROOT, 'src/core/font.js'));
const salaryApi = require(path.join(ROOT, 'src/core/salary.js'));
const fieldsApi = require(path.join(ROOT, 'src/core/fields.js'));
const blacklistApi = require(path.join(ROOT, 'src/core/blacklist.js'));
const realStorage = require(path.join(ROOT, 'src/core/storage.js'));

class El {
  constructor(tag, id) {
    this.tagName = tag; this.id = id || ''; this._text = ''; this.innerHTML = '';
    this.hidden = false; this.value = ''; this.checked = true; this.className = '';
    this.files = []; this.children = []; this._attrs = {}; this._listeners = {};
    const self = this;
    this.classList = {
      add(c){const p=self.className.split(/\s+/).filter(Boolean);if(!p.includes(c))p.push(c);self.className=p.join(' ');},
      remove(c){self.className=self.className.split(/\s+/).filter(x=>x&&x!==c).join(' ');},
      contains(c){return self.className.split(/\s+/).includes(c);}
    };
  }
  get textContent(){return this._text;} set textContent(v){this._text=String(v);}
  addEventListener(t,f){(this._listeners[t]=this._listeners[t]||[]).push(f);}
  fire(t,e){(this._listeners[t]||[]).slice().forEach(f=>f(e||{}));}
  getAttribute(k){return Object.prototype.hasOwnProperty.call(this._attrs,k)?this._attrs[k]:null;}
  setAttribute(k,v){this._attrs[k]=String(v);} removeAttribute(k){delete this._attrs[k];}
  appendChild(c){this.children.push(c);return c;} removeChild(c){this.children=this.children.filter(x=>x!==c);return c;}
  click(){} focus(){}
}

function setup(opts) {
  const els = new Map();
  const domReady = [];
  const el = (id) => { if(!els.has(id)) els.set(id,new El('div',id)); return els.get(id); };
  globalThis.document = {
    body: new El('body'),
    getElementById: el,
    addEventListener(t,f){ if(t==='DOMContentLoaded') domReady.push(f); },
    createElement(tag){ return new El(tag); },
    querySelector(){ return null; }
  };
  globalThis.window = { setTimeout(){return 1;}, clearTimeout(){}, addEventListener(){}, open(){} };
  globalThis.URL = class extends (globalThis.URL||Object) {};
  globalThis.Blob = class {};

  // active tab controlled by harness
  const state = { tab: { id: 1, url: opts&&opts.url||'' } };
  const eventHandlers = {};
  const sent = [];
  globalThis.chrome = {
    runtime: { getURL(p){return 'ext://'+p;}, lastError: undefined,
      onMessage:{addListener(){},removeListener(){}}, sendMessage(){} },
    tabs: {
      query(q,cb){ cb([state.tab]); },
      sendMessage(tabId,msg,cb){
        sent.push({tabId,type:msg.type});
        // response decided per-test via opts.responder
        const r = opts.responder ? opts.responder(tabId,msg) : undefined;
        if (cb) cb(r);
      },
      create(){},
      onActivated:{ addListener(f){eventHandlers.activated=f;}, removeListener(){} },
      onUpdated:{ addListener(f){eventHandlers.updated=f;}, removeListener(){} }
    },
    storage: {
      local:{ get(k,cb){const o={}; if(cb)cb(o); return Promise.resolve(o);}, set(o,cb){if(cb)cb();return Promise.resolve();} },
      onChanged:{addListener(){},removeListener(){}}
    }
  };
  globalThis.BossFilterCore = {
    font: fontApi, salary: salaryApi, fields: fieldsApi, blacklist: blacklistApi,
    storage: {
      createDefaultData(){return realStorage.createDefaultData();},
      async getAllData(){return realStorage.createDefaultData();},
      subscribe(){return ()=>{};},
      setSettings(){}, removeJob(){}, clearJobs(){}, importBackup(){},
      buildCompanyBackup(d){return realStorage.buildCompanyBackup(d);},
      buildJobBackup(d){return realStorage.buildJobBackup(d);}
    }
  };
  delete require.cache[path.join(ROOT,'src/popup/popup.js')];
  require(path.join(ROOT,'src/popup/popup.js'));
  domReady.forEach(f=>f());
  return {
    el, state, sent, eventHandlers,
    bodyPlatform(){ return document.body.getAttribute && document.body.getAttribute('data-platform'); },
    defaultHidden(){ return el('noPlatformView').hidden; },
    mainHidden(){ return el('platformMain').hidden; },
    badge(){ return el('platformBadge').textContent; }
  };
}

module.exports = { setup };
