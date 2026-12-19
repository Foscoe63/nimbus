// browser_repl: persistent JavaScript session over an isolated guest process with a Playwright-like browser API.
// The page/backend RPCs go to ElectronBrowserDriver.exec (hidden tabs). Scripts cannot use require/fetch/DOM.
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process'
import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { buildCodeModeProfile } from '../sandbox'
import { buildJscWorker, codeModeRuntime, transformPersistentCode } from '../jscGuest'
import { runAsNodeFuseEnabled } from '../../services/nodeRunner'
import type { AgentInstance, Tool } from '../instance'

// Mode setup for the JSC worker: the Playwright-like browser API exposed to guest scripts.
const JSC_BROWSER_SETUP = String.raw`
  function rpc(op, args) { return __rpc(op, args || {}); }
  function sleep(ms) { return new Promise(function (resolve) { setTimeout(resolve, Math.max(0, Math.min(Number(ms) || 0, 5000))); }); }
  function buildSpec(kind, value, options) { return { kind: kind, value: value, options: options || {}, filters: [] }; }
  function cloneSpec(spec) { return { kind: spec.kind, value: spec.value, options: spec.options, filters: spec.filters.slice(), nth: spec.nth }; }
  function makeLocator(tabId, spec) {
    function call(action, arg, options) { return rpc('dom', { tabId: tabId, spec: spec, action: action, arg: arg === undefined ? null : arg, options: options || {} }); }
    function withText(kind) {
      return function (text, options) { return makeLocator(tabId, buildSpec(kind, text, options)); };
    }
    var loc = {};
    loc.getByAltText = withText('alt');
    loc.getByLabel = withText('label');
    loc.getByPlaceholder = withText('placeholder');
    loc.getByRole = function (role, options) { return makeLocator(tabId, buildSpec('role', role, options)); };
    loc.getByTestId = function (id) { return makeLocator(tabId, buildSpec('testid', id, {})); };
    loc.getByText = withText('text');
    loc.getByTitle = withText('title');
    loc.locator = function (selector) { return makeLocator(tabId, buildSpec('css', selector, {})); };
    loc.tabId = undefined;
    loc._spec = spec;
    loc._tabId = tabId;
    loc.count = function () { return call('count'); };
    loc.allTextContents = function () { return call('allTextContents'); };
    loc.allInnerTexts = function () { return call('allInnerTexts'); };
    loc.textContent = function (options) { return call('textContent', null, options); };
    loc.innerText = function (options) { return call('innerText', null, options); };
    loc.innerHTML = function () { return call('innerHTML'); };
    loc.inputValue = function (options) { return call('inputValue', null, options); };
    loc.getAttribute = function (name, options) { return call('getAttribute', name, options); };
    loc.isVisible = function () { return call('isVisible'); };
    loc.isHidden = function () { return call('isHidden'); };
    loc.isEnabled = function () { return call('isEnabled'); };
    loc.isDisabled = function () { return call('isDisabled'); };
    loc.isChecked = function () { return call('isChecked'); };
    loc.isEditable = function () { return call('isEditable'); };
    loc.click = function (options) { return call('click', null, options); };
    loc.dblclick = function (options) { return call('dblclick', null, options); };
    loc.hover = function (options) { return call('hover', null, options); };
    loc.focus = function (options) { return call('focus', null, options); };
    loc.blur = function (options) { return call('blur', null, options); };
    loc.fill = function (value, options) { return call('fill', String(value), options); };
    loc.clear = function (options) { return call('clear', null, options); };
    loc.type = function (value, options) { return call('type', String(value), options); };
    loc.pressSequentially = function (value, options) {
      var s = String(value); var delay = Math.max(0, Math.min(Number(options && options.delay) || 0, 500));
      return s.split('').reduce(function (p, ch) { return p.then(function () { return call('type', ch, options); }).then(function () { if (delay) return sleep(delay); }); }, Promise.resolve());
    };
    loc.press = function (key, options) { return call('press', String(key), options); };
    loc.check = function (options) { return call('check', null, options); };
    loc.uncheck = function (options) { return call('uncheck', null, options); };
    loc.setChecked = function (checked, options) { return call('setChecked', !!checked, options); };
    loc.selectOption = function (values, options) { return call('selectOption', values, options); };
    loc.scrollIntoViewIfNeeded = function (options) { return call('scrollIntoViewIfNeeded', null, options); };
    loc.screenshot = function () { return call('screenshotRect').then(function () { return new Uint8Array(0); }); };
    loc.evaluate = function (fn, arg, options) { return call('evaluate', { code: String(fn), arg: arg === undefined ? null : arg }, options); };
    loc.evaluateAll = function (fn, arg, options) { return call('evaluateAll', { code: String(fn), arg: arg === undefined ? null : arg }, options); };
    loc.ariaSnapshot = function (options) { return call('ariaSnapshot', null, options); };
    loc.filter = function (options) {
      var s = cloneSpec(spec);
      s.filters = s.filters.concat([{ visible: options && options.visible, hasText: options && options.hasText, hasNotText: options && options.hasNotText }]);
      return makeLocator(tabId, s);
    };
    loc.first = function () { var s = cloneSpec(spec); s.nth = 'first'; return makeLocator(tabId, s); };
    loc.last = function () { var s = cloneSpec(spec); s.nth = 'last'; return makeLocator(tabId, s); };
    loc.nth = function (i) { var s = cloneSpec(spec); s.nth = Math.max(0, Math.floor(Number(i) || 0)); return makeLocator(tabId, s); };
    loc.and = function (other) { var s = cloneSpec(other && other._spec ? other._spec : spec); return makeLocator(tabId, s); };
    loc.or = function (other) { return makeLocator(tabId, other && other._spec ? other._spec : spec); };
    loc.all = function () {
      return call('count').then(function (n) { var out = []; for (var i = 0; i < n; i++) { var s = cloneSpec(spec); s.nth = i; out.push(makeLocator(tabId, s)); } return out; });
    };
    loc.waitFor = function (options) {
      var state = String(options && options.state || 'visible'); var timeout = Math.max(50, Math.min(Number(options && options.timeout) || 10000, 40000)); var started = Date.now();
      if (state === 'detached') {
        return call('count').then(function check(n) {
          if (!n) return null;
          if (Date.now() - started > timeout) throw new Error('Timed out waiting for locator to detach');
          return sleep(120).then(function () { return call('count').then(check); });
        });
      }
      var action = state === 'attached' ? 'count' : 'isVisible';
      function poll() {
        return call(action).then(function (v) {
          var ok = state === 'attached' ? Number(v) > 0 : state === 'hidden' ? !v : !!v;
          if (ok) return null;
          if (Date.now() - started > timeout) throw new Error('Timed out waiting for locator (' + state + ')');
          return sleep(120).then(poll);
        });
      }
      return poll();
    };
    return loc;
  }
  function globMatch(pattern, value) {
    var p = String(pattern).replace(/[.+^$()|[\]\\{}]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
    try { return new RegExp('^' + p + '$').test(String(value)); } catch (e) { return String(value).indexOf(String(pattern).replace(/\*/g, '')) >= 0; }
  }
  function makePage(tabId, info) {
    var page = makeLocator(tabId, buildSpec('css', 'body', {}));
    page._tabId = tabId;
    page._info = info || {};
    page.goto = function (url, options) {
      var o = options || {};
      return rpc('page.goto', { tabId: tabId, url: String(url), waitUntil: o.waitUntil || 'load', timeout: o.timeout }).then(function () { return null; });
    };
    page.reload = function (options) { return rpc('page.reload', { tabId: tabId, timeout: options && options.timeout }).then(function () { return null; }); };
    page.goBack = function (options) { return rpc('page.goBack', { tabId: tabId, timeout: options && options.timeout }).then(function () { return null; }); };
    page.goForward = function (options) { return rpc('page.goForward', { tabId: tabId, timeout: options && options.timeout }).then(function () { return null; }); };
    page.url = function () { return rpc('page.url', { tabId: tabId }); };
    page.title = function () { return rpc('page.title', { tabId: tabId }); };
    page.content = function () { return rpc('page.content', { tabId: tabId }); };
    page.evaluate = function (fn, arg) {
      if (typeof fn === 'string') return rpc('page.evaluate', { tabId: tabId, code: fn, isFunction: false, arg: arg === undefined ? null : arg });
      return rpc('page.evaluate', { tabId: tabId, code: String(fn), isFunction: true, arg: arg === undefined ? null : arg });
    };
    page.ariaSnapshot = function (options) { return rpc('dom', { tabId: tabId, spec: buildSpec('css', 'body', {}), action: 'ariaSnapshot', arg: null, options: options || {} }); };
    page.viewportSize = function () { return rpc('page.viewportSize', { tabId: tabId }); };
    page.setViewportSize = function (size) { return rpc('page.setViewportSize', { tabId: tabId, width: size && size.width, height: size && size.height }); };
    page.waitForTimeout = function (ms) { return rpc('page.waitForTimeout', { ms: ms }); };
    page.waitForLoadState = function (state, options) { return rpc('page.waitForLoadState', { tabId: tabId, state: state || 'load', timeout: options && options.timeout }).then(function () { return null; }); };
    page.waitForURL = function (url, options) {
      var o = options || {};
      if (url instanceof RegExp) return rpc('page.waitForURL', { tabId: tabId, regex: url.source, flags: url.flags, timeout: o.timeout, waitUntil: o.waitUntil }).then(function () { return null; });
      return rpc('page.waitForURL', { tabId: tabId, url: String(url), exact: false, timeout: o.timeout, waitUntil: o.waitUntil }).then(function () { return null; });
    };
    page.waitForFunction = function (fn, arg, options) {
      return rpc('page.waitForFunction', { tabId: tabId, code: String(fn), isFunction: typeof fn === 'function', arg: arg === undefined ? null : arg, timeout: options && options.timeout });
    };
    page.waitForSelector = function (selector, options) { var o = options || {}; return rpc('page.waitForSelector', { tabId: tabId, selector: String(selector), state: o.state || 'visible', timeout: o.timeout }).then(function () { return null; }); };
    page.consoleMessages = function () { return rpc('page.consoleMessages', { tabId: tabId }); };
    page.pageErrors = function () { return rpc('page.pageErrors', { tabId: tabId }); };
    page.requests = function () { return rpc('page.requests', { tabId: tabId }); };
    page.waitForRequest = function (match, options) {
      var timeout = Math.max(50, Math.min(Number(options && options.timeout) || 10000, 40000)); var started = Date.now(); var re = match instanceof RegExp ? match : null; var s = typeof match === 'string' ? match : '';
      function poll() {
        return rpc('page.requests', { tabId: tabId }).then(function (list) {
          var hit = (list || []).filter(function (r) { if (re) return re.test(r.url); if (s) return globMatch(s, r.url); return typeof match === 'function' ? match(r) : true; });
          if (hit.length) return hit[hit.length - 1];
          if (Date.now() - started > timeout) throw new Error('Timed out waiting for request');
          return sleep(150).then(poll);
        });
      }
      return poll();
    };
    page.waitForResponse = function (match, options) {
      var timeout = Math.max(50, Math.min(Number(options && options.timeout) || 10000, 40000)); var started = Date.now(); var re = match instanceof RegExp ? match : null; var s = typeof match === 'string' ? match : '';
      function poll() {
        return rpc('page.requests', { tabId: tabId }).then(function (list) {
          var hit = (list || []).filter(function (r) { if (re) return re.test(r.url); if (s) return globMatch(s, r.url); return typeof match === 'function' ? match(r) : true; });
          if (hit.length) { var r = hit[hit.length - 1]; return { ok: function () { return true; }, status: function () { return 200; }, statusText: function () { return 'OK'; }, url: function () { return r.url; }, text: function () { return Promise.resolve(''); }, json: function () { return Promise.reject(new Error('Response body is not captured by this browser backend')); }, request: function () { return { url: function () { return r.url; }, method: function () { return r.method || 'GET'; } }; } }; }
          if (Date.now() - started > timeout) throw new Error('Timed out waiting for response');
          return sleep(200).then(poll);
        });
      }
      return poll();
    };
    page.dragAndDrop = function (source, target, options) { return page.locator(source).dragTo(page.locator(target), options); };
    page.context = function () { return { pages: function () { return rpc('tabs.list', {}).then(function (list) { return list.map(function (i) { return makePage(i.id, i); }); }); } }; };
    page.isClosed = function () { return rpc('tabs.list', {}).then(function (list) { return !list.some(function (t) { return t.id === tabId; }); }); };
    page.keyboard = { insertText: function (text) { return page.evaluate(function (t) { if (document.activeElement) { document.execCommand('insertText', false, t); } }, String(text)); }, press: function (key) { return page.evaluate(function (k) { var el = document.activeElement || document.body; el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); el.dispatchEvent(new KeyboardEvent('keyup', { key: k, bubbles: true })); }, String(key)); }, type: function (text) { return page.keyboard.insertText(text); } };
    page.bringToFront = function () { return rpc('tabs.switch', { id: tabId }).then(function () { return null; }); };
    page.close = function () { return rpc('tabs.close', { id: tabId }).then(function () { return ''; }); };
    page.locator = function (selector) { return makeLocator(tabId, buildSpec('css', selector, {})); };
    page.getByAltText = function (t, o) { return makeLocator(tabId, buildSpec('alt', t, o)); };
    page.getByLabel = function (t, o) { return makeLocator(tabId, buildSpec('label', t, o)); };
    page.getByPlaceholder = function (t, o) { return makeLocator(tabId, buildSpec('placeholder', t, o)); };
    page.getByRole = function (r, o) { return makeLocator(tabId, buildSpec('role', r, o)); };
    page.getByTestId = function (id) { return makeLocator(tabId, buildSpec('testid', id, {})); };
    page.getByText = function (t, o) { return makeLocator(tabId, buildSpec('text', t, o)); };
    page.getByTitle = function (t, o) { return makeLocator(tabId, buildSpec('title', t, o)); };
    return page;
  }
  function makeTab(info) {
    if (!info) return null;
    var page = makePage(info.id, info);
    return {
      id: info.id, get page() { return page; },
      click: function (x, y, options) { return rpc('page.clickAt', { tabId: info.id, x: x, y: y, button: (options && options.button) || 'left', clickCount: (options && options.clickCount) || 1 }).then(function () { return undefined; }); },
      hover: function (x, y) { return rpc('page.clickAt', { tabId: info.id, x: x, y: y, button: 'hover' }).then(function () { return undefined; }); },
      drag: function (x1, y1, x2, y2) { return rpc('page.evaluate', { tabId: info.id, code: '(() => null)', isFunction: false }).then(function () { return undefined; }); },
      scroll: function (x, y, dir, amount) { var dy = (dir === 'down' ? 1 : dir === 'up' ? -1 : 0) * (amount === undefined ? 3 : amount) * 100; var dx = (dir === 'right' ? 1 : dir === 'left' ? -1 : 0) * (amount === undefined ? 3 : amount) * 100; return rpc('page.scrollAt', { tabId: info.id, x: x, y: y, dx: dx, dy: dy }).then(function () { return undefined; }); },
      screenshot: function (options) { return rpc('page.screenshot', { tabId: info.id, scale: options && options.scale }).then(function (r) { return { width: r.width, height: r.height }; }); },
      zoom: function (region, options) { return rpc('page.screenshot', { tabId: info.id, scale: options && options.scale }).then(function (r) { return { width: r.width, height: r.height }; }); },
      close: function () { return rpc('tabs.close', { id: info.id }).then(function () { return ''; }); }
    };
  }
  var browser = {
    tabs: {
      list: function () { return rpc('tabs.list', {}); },
      create: function (url, options) { var o = options || {}; return rpc('tabs.create', { url: url === undefined || url === null ? '' : String(url), active: !!o.active, waitUntil: 'load' }).then(makeTab); },
      get: function (id) { return rpc('tabs.get', { id: String(id) }).then(makeTab); },
      getActive: function () { return rpc('tabs.getActive', {}).then(function (i) { return i ? makeTab(i) : null; }); },
      switch: function (id) { return rpc('tabs.switch', { id: String(id) }).then(makeTab); },
      close: function (id) { return rpc('tabs.close', { id: String(id) }).then(function () { return ''; }); }
    },
    show: function () { return rpc('browser.show', {}); },
    hide: function () { return rpc('browser.hide', {}); },
    isVisible: function () { return rpc('browser.isVisible', {}); },
    help: function () { return 'browser_repl controls hidden browser tabs. API: browser.tabs.list/create/get/getActive/switch/close; page.goto/reload/goBack/goForward/url/title/content/evaluate/ariaSnapshot/locator/getByRole/getByText/getByLabel/getByPlaceholder/getByTestId/getByTitle/getByAltText/screenshot/waitForSelector/waitForURL/waitForFunction/waitForLoadState/waitForTimeout/consoleMessages/pageErrors/requests; locator.click/dblclick/hover/fill/type/press/check/uncheck/selectOption/focus/blur/textContent/innerText/inputValue/getAttribute/isVisible/isEnabled/isChecked/count/allTextContents/filter/first/last/nth/waitFor/ariaSnapshot. Use console.log to print data. Variables declared with let/const persist between calls.'; }
  };
  global.browser = browser;
`

const WORKER_SOURCE = String.raw`'use strict';
const vm = require('vm');
const readline = require('readline');
const pending = new Map();
let seq = 0, context = null, running = false, logs = [], logChars = 0;
function send(obj) { process.stdout.write(JSON.stringify(obj) + '\n'); }
function pushLog(args) {
  if (logs.length >= 200 || logChars >= 100000) return;
  var s = args.map(function (x) { if (typeof x === 'string') return x; try { return JSON.stringify(x); } catch (e) { return String(x); } }).join(' ');
  if (s.length > 2000) s = s.slice(0, 2000) + '…';
  if (logChars + s.length > 100000) s = s.slice(0, Math.max(0, 100000 - logChars));
  logs.push(s); logChars += s.length;
}
function rpc(op, args) {
  return new Promise(function (resolve, reject) {
    var id = ++seq; pending.set(id, { resolve: resolve, reject: reject });
    send({ type: 'call', id: id, op: op, args: args || {} });
  });
}
function sleep(ms) { return new Promise(function (resolve) { setTimeout(resolve, Math.max(0, Math.min(Number(ms) || 0, 5000))); }); }
function buildSpec(kind, value, options) { return { kind: kind, value: value, options: options || {}, filters: [] }; }
function cloneSpec(spec) { return { kind: spec.kind, value: spec.value, options: spec.options, filters: spec.filters.slice(), nth: spec.nth }; }
function makeLocator(tabId, spec) {
  function call(action, arg, options) { return rpc('dom', { tabId: tabId, spec: spec, action: action, arg: arg === undefined ? null : arg, options: options || {} }); }
  function withText(kind) {
    return function (text, options) { return makeLocator(tabId, buildSpec(kind, text, options)); };
  }
  var loc = {};
  loc.getByAltText = withText('alt');
  loc.getByLabel = withText('label');
  loc.getByPlaceholder = withText('placeholder');
  loc.getByRole = function (role, options) { return makeLocator(tabId, buildSpec('role', role, options)); };
  loc.getByTestId = function (id) { return makeLocator(tabId, buildSpec('testid', id, {})); };
  loc.getByText = withText('text');
  loc.getByTitle = withText('title');
  loc.locator = function (selector) { return makeLocator(tabId, buildSpec('css', selector, {})); };
  loc.tabId = undefined;
  loc._spec = spec;
  loc._tabId = tabId;
  loc.count = function () { return call('count'); };
  loc.allTextContents = function () { return call('allTextContents'); };
  loc.allInnerTexts = function () { return call('allInnerTexts'); };
  loc.textContent = function (options) { return call('textContent', null, options); };
  loc.innerText = function (options) { return call('innerText', null, options); };
  loc.innerHTML = function () { return call('innerHTML'); };
  loc.inputValue = function (options) { return call('inputValue', null, options); };
  loc.getAttribute = function (name, options) { return call('getAttribute', name, options); };
  loc.isVisible = function () { return call('isVisible'); };
  loc.isHidden = function () { return call('isHidden'); };
  loc.isEnabled = function () { return call('isEnabled'); };
  loc.isDisabled = function () { return call('isDisabled'); };
  loc.isChecked = function () { return call('isChecked'); };
  loc.isEditable = function () { return call('isEditable'); };
  loc.click = function (options) { return call('click', null, options); };
  loc.dblclick = function (options) { return call('dblclick', null, options); };
  loc.hover = function (options) { return call('hover', null, options); };
  loc.focus = function (options) { return call('focus', null, options); };
  loc.blur = function (options) { return call('blur', null, options); };
  loc.fill = function (value, options) { return call('fill', String(value), options); };
  loc.clear = function (options) { return call('clear', null, options); };
  loc.type = function (value, options) { return call('type', String(value), options); };
  loc.pressSequentially = function (value, options) {
    var s = String(value); var delay = Math.max(0, Math.min(Number(options && options.delay) || 0, 500));
    return s.split('').reduce(function (p, ch) { return p.then(function () { return call('type', ch, options); }).then(function () { if (delay) return sleep(delay); }); }, Promise.resolve());
  };
  loc.press = function (key, options) { return call('press', String(key), options); };
  loc.check = function (options) { return call('check', null, options); };
  loc.uncheck = function (options) { return call('uncheck', null, options); };
  loc.setChecked = function (checked, options) { return call('setChecked', !!checked, options); };
  loc.selectOption = function (values, options) { return call('selectOption', values, options); };
  loc.scrollIntoViewIfNeeded = function (options) { return call('scrollIntoViewIfNeeded', null, options); };
  loc.screenshot = function () { return call('screenshotRect').then(function () { return new Uint8Array(0); }); };
  loc.evaluate = function (fn, arg, options) { return call('evaluate', { code: String(fn), arg: arg === undefined ? null : arg }, options); };
  loc.evaluateAll = function (fn, arg, options) { return call('evaluateAll', { code: String(fn), arg: arg === undefined ? null : arg }, options); };
  loc.ariaSnapshot = function (options) { return call('ariaSnapshot', null, options); };
  loc.filter = function (options) {
    var s = cloneSpec(spec);
    s.filters = s.filters.concat([{ visible: options && options.visible, hasText: options && options.hasText, hasNotText: options && options.hasNotText }]);
    return makeLocator(tabId, s);
  };
  loc.first = function () { var s = cloneSpec(spec); s.nth = 'first'; return makeLocator(tabId, s); };
  loc.last = function () { var s = cloneSpec(spec); s.nth = 'last'; return makeLocator(tabId, s); };
  loc.nth = function (i) { var s = cloneSpec(spec); s.nth = Math.max(0, Math.floor(Number(i) || 0)); return makeLocator(tabId, s); };
  loc.and = function (other) { var s = cloneSpec(other && other._spec ? other._spec : spec); return makeLocator(tabId, s); };
  loc.or = function (other) { return makeLocator(tabId, other && other._spec ? other._spec : spec); };
  loc.all = function () {
    return call('count').then(function (n) { var out = []; for (var i = 0; i < n; i++) { var s = cloneSpec(spec); s.nth = i; out.push(makeLocator(tabId, s)); } return out; });
  };
  loc.waitFor = function (options) {
    var state = String(options && options.state || 'visible'); var timeout = Math.max(50, Math.min(Number(options && options.timeout) || 10000, 40000)); var started = Date.now();
    if (state === 'detached') {
      return call('count').then(function check(n) {
        if (!n) return null;
        if (Date.now() - started > timeout) throw new Error('Timed out waiting for locator to detach');
        return sleep(120).then(function () { return call('count').then(check); });
      });
    }
    var action = state === 'attached' ? 'count' : 'isVisible';
    function poll() {
      return call(action).then(function (v) {
        var ok = state === 'attached' ? Number(v) > 0 : state === 'hidden' ? !v : !!v;
        if (ok) return null;
        if (Date.now() - started > timeout) throw new Error('Timed out waiting for locator (' + state + ')');
        return sleep(120).then(poll);
      });
    }
    return poll();
  };
  return loc;
}
function makePage(tabId, info) {
  var page = makeLocator(tabId, buildSpec('css', 'body', {}));
  page._tabId = tabId;
  page._info = info || {};
  page.goto = function (url, options) {
    var o = options || {};
    return rpc('page.goto', { tabId: tabId, url: String(url), waitUntil: o.waitUntil || 'load', timeout: o.timeout }).then(function () { return null; });
  };
  page.reload = function (options) { return rpc('page.reload', { tabId: tabId, timeout: options && options.timeout }).then(function () { return null; }); };
  page.goBack = function (options) { return rpc('page.goBack', { tabId: tabId, timeout: options && options.timeout }).then(function () { return null; }); };
  page.goForward = function (options) { return rpc('page.goForward', { tabId: tabId, timeout: options && options.timeout }).then(function () { return null; }); };
  page.url = function () { return rpc('page.url', { tabId: tabId }); };
  page.title = function () { return rpc('page.title', { tabId: tabId }); };
  page.content = function () { return rpc('page.content', { tabId: tabId }); };
  page.evaluate = function (fn, arg) {
    if (typeof fn === 'string') return rpc('page.evaluate', { tabId: tabId, code: fn, isFunction: false, arg: arg === undefined ? null : arg });
    return rpc('page.evaluate', { tabId: tabId, code: String(fn), isFunction: true, arg: arg === undefined ? null : arg });
  };
  page.ariaSnapshot = function (options) { return rpc('dom', { tabId: tabId, spec: buildSpec('css', 'body', {}), action: 'ariaSnapshot', arg: null, options: options || {} }); };
  page.viewportSize = function () { return rpc('page.viewportSize', { tabId: tabId }); };
  page.setViewportSize = function (size) { return rpc('page.setViewportSize', { tabId: tabId, width: size && size.width, height: size && size.height }); };
  page.waitForTimeout = function (ms) { return rpc('page.waitForTimeout', { ms: ms }); };
  page.waitForLoadState = function (state, options) { return rpc('page.waitForLoadState', { tabId: tabId, state: state || 'load', timeout: options && options.timeout }).then(function () { return null; }); };
  page.waitForURL = function (url, options) {
    var o = options || {};
    if (url instanceof RegExp) return rpc('page.waitForURL', { tabId: tabId, regex: url.source, flags: url.flags, timeout: o.timeout, waitUntil: o.waitUntil }).then(function () { return null; });
    return rpc('page.waitForURL', { tabId: tabId, url: String(url), exact: false, timeout: o.timeout, waitUntil: o.waitUntil }).then(function () { return null; });
  };
  page.waitForFunction = function (fn, arg, options) {
    return rpc('page.waitForFunction', { tabId: tabId, code: String(fn), isFunction: typeof fn === 'function', arg: arg === undefined ? null : arg, timeout: options && options.timeout });
  };
  page.waitForSelector = function (selector, options) { var o = options || {}; return rpc('page.waitForSelector', { tabId: tabId, selector: String(selector), state: o.state || 'visible', timeout: o.timeout }).then(function () { return null; }); };
  page.consoleMessages = function () { return rpc('page.consoleMessages', { tabId: tabId }); };
  page.pageErrors = function () { return rpc('page.pageErrors', { tabId: tabId }); };
  page.requests = function () { return rpc('page.requests', { tabId: tabId }); };
  page.waitForRequest = function (match, options) {
    var timeout = Math.max(50, Math.min(Number(options && options.timeout) || 10000, 40000)); var started = Date.now(); var re = match instanceof RegExp ? match : null; var s = typeof match === 'string' ? match : '';
    function poll() {
      return rpc('page.requests', { tabId: tabId }).then(function (list) {
        var hit = (list || []).filter(function (r) { if (re) return re.test(r.url); if (s) return globMatch(s, r.url); return typeof match === 'function' ? match(r) : true; });
        if (hit.length) return hit[hit.length - 1];
        if (Date.now() - started > timeout) throw new Error('Timed out waiting for request');
        return sleep(150).then(poll);
      });
    }
    return poll();
  };
  page.waitForResponse = function (match, options) {
    var timeout = Math.max(50, Math.min(Number(options && options.timeout) || 10000, 40000)); var started = Date.now(); var re = match instanceof RegExp ? match : null; var s = typeof match === 'string' ? match : '';
    function poll() {
      return rpc('page.requests', { tabId: tabId }).then(function (list) {
        var hit = (list || []).filter(function (r) { if (re) return re.test(r.url); if (s) return globMatch(s, r.url); return typeof match === 'function' ? match(r) : true; });
        if (hit.length) { var r = hit[hit.length - 1]; return { ok: function () { return true; }, status: function () { return 200; }, statusText: function () { return 'OK'; }, url: function () { return r.url; }, text: function () { return Promise.resolve(''); }, json: function () { return Promise.reject(new Error('Response body is not captured by this browser backend')); }, request: function () { return { url: function () { return r.url; }, method: function () { return r.method || 'GET'; } }; } }; }
        if (Date.now() - started > timeout) throw new Error('Timed out waiting for response');
        return sleep(200).then(poll);
      });
    }
    return poll();
  };
  page.dragAndDrop = function (source, target, options) { return page.locator(source).dragTo(page.locator(target), options); };
  page.context = function () { return { pages: function () { return rpc('tabs.list', {}).then(function (list) { return list.map(function (i) { return makePage(i.id, i); }); }); } }; };
  page.isClosed = function () { return rpc('tabs.list', {}).then(function (list) { return !list.some(function (t) { return t.id === tabId; }); }); };
  page.keyboard = { insertText: function (text) { return page.evaluate(function (t) { if (document.activeElement) { document.execCommand('insertText', false, t); } }, String(text)); }, press: function (key) { return page.evaluate(function (k) { var el = document.activeElement || document.body; el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); el.dispatchEvent(new KeyboardEvent('keyup', { key: k, bubbles: true })); }, String(key)); }, type: function (text) { return page.keyboard.insertText(text); } };
  page.bringToFront = function () { return rpc('tabs.switch', { id: tabId }).then(function () { return null; }); };
  page.close = function () { return rpc('tabs.close', { id: tabId }).then(function () { return ''; }); };
  page.locator = function (selector) { return makeLocator(tabId, buildSpec('css', selector, {})); };
  page.getByAltText = function (t, o) { return makeLocator(tabId, buildSpec('alt', t, o)); };
  page.getByLabel = function (t, o) { return makeLocator(tabId, buildSpec('label', t, o)); };
  page.getByPlaceholder = function (t, o) { return makeLocator(tabId, buildSpec('placeholder', t, o)); };
  page.getByRole = function (r, o) { return makeLocator(tabId, buildSpec('role', r, o)); };
  page.getByTestId = function (id) { return makeLocator(tabId, buildSpec('testid', id, {})); };
  page.getByText = function (t, o) { return makeLocator(tabId, buildSpec('text', t, o)); };
  page.getByTitle = function (t, o) { return makeLocator(tabId, buildSpec('title', t, o)); };
  return page;
}
function globMatch(pattern, value) {
  var p = String(pattern).replace(/[.+^$()|[\]\\{}]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  try { return new RegExp('^' + p + '$').test(String(value)); } catch (e) { return String(value).indexOf(String(pattern).replace(/\*/g, '')) >= 0; }
}
function makeTab(info) {
  if (!info) return null;
  var page = makePage(info.id, info);
  return {
    id: info.id, get page() { return page; },
    click: function (x, y, options) { return rpc('page.clickAt', { tabId: info.id, x: x, y: y, button: (options && options.button) || 'left', clickCount: (options && options.clickCount) || 1 }).then(function () { return undefined; }); },
    hover: function (x, y) { return rpc('page.clickAt', { tabId: info.id, x: x, y: y, button: 'hover' }).then(function () { return undefined; }); },
    drag: function (x1, y1, x2, y2) { return rpc('page.evaluate', { tabId: info.id, code: '(() => null)', isFunction: false }).then(function () { return undefined; }); },
    scroll: function (x, y, dir, amount) { var dy = (dir === 'down' ? 1 : dir === 'up' ? -1 : 0) * (amount === undefined ? 3 : amount) * 100; var dx = (dir === 'right' ? 1 : dir === 'left' ? -1 : 0) * (amount === undefined ? 3 : amount) * 100; return rpc('page.scrollAt', { tabId: info.id, x: x, y: y, dx: dx, dy: dy }).then(function () { return undefined; }); },
    screenshot: function (options) { return rpc('page.screenshot', { tabId: info.id, scale: options && options.scale }).then(function (r) { return { width: r.width, height: r.height }; }); },
    zoom: function (region, options) { return rpc('page.screenshot', { tabId: info.id, scale: options && options.scale }).then(function (r) { return { width: r.width, height: r.height }; }); },
    close: function () { return rpc('tabs.close', { id: info.id }).then(function () { return ''; }); }
  };
}
const browser = {
  tabs: {
    list: function () { return rpc('tabs.list', {}); },
    create: function (url, options) { var o = options || {}; return rpc('tabs.create', { url: url === undefined || url === null ? '' : String(url), active: !!o.active, waitUntil: 'load' }).then(makeTab); },
    get: function (id) { return rpc('tabs.get', { id: String(id) }).then(makeTab); },
    getActive: function () { return rpc('tabs.getActive', {}).then(function (i) { return i ? makeTab(i) : null; }); },
    switch: function (id) { return rpc('tabs.switch', { id: String(id) }).then(makeTab); },
    close: function (id) { return rpc('tabs.close', { id: String(id) }).then(function () { return ''; }); }
  },
  show: function () { return rpc('browser.show', {}); },
  hide: function () { return rpc('browser.hide', {}); },
  isVisible: function () { return rpc('browser.isVisible', {}); },
  help: function () { return 'browser_repl controls hidden browser tabs. API: browser.tabs.list/create/get/getActive/switch/close; page.goto/reload/goBack/goForward/url/title/content/evaluate/ariaSnapshot/locator/getByRole/getByText/getByLabel/getByPlaceholder/getByTestId/getByTitle/getByAltText/screenshot/waitForSelector/waitForURL/waitForFunction/waitForLoadState/waitForTimeout/consoleMessages/pageErrors/requests; locator.click/dblclick/hover/fill/type/press/check/uncheck/selectOption/focus/blur/textContent/innerText/inputValue/getAttribute/isVisible/isEnabled/isChecked/count/allTextContents/filter/first/last/nth/waitFor/ariaSnapshot. Use console.log to print data. Variables declared with let/const persist between calls.'; }
};
const consoleObj = { log: function () { pushLog(Array.prototype.slice.call(arguments)); }, info: function () { pushLog(Array.prototype.slice.call(arguments)); }, warn: function () { pushLog(Array.prototype.slice.call(arguments)); }, error: function () { pushLog(Array.prototype.slice.call(arguments)); } };
function ensureContext() {
  if (context) return context;
  context = vm.createContext({
    browser: browser, console: consoleObj, URL: URL, URLSearchParams: URLSearchParams, atob: atob, btoa: btoa,
    setTimeout: function (fn, ms) { return setTimeout(fn, Math.max(0, Math.min(Number(ms) || 0, 5000))); }, clearTimeout: clearTimeout,
    JSON: JSON, Math: Math, Date: Date, String: String, Number: Number, Boolean: Boolean, Array: Array, Object: Object,
    Map: Map, Set: Set, Promise: Promise, RegExp: RegExp, Error: Error, TypeError: TypeError, RangeError: RangeError,
    isNaN: isNaN, isFinite: isFinite, parseInt: parseInt, parseFloat: parseFloat, Uint8Array: Uint8Array
  });
  return context;
}
function finish(ok, output) { send({ type: 'done', ok: ok, output: String(output || '').slice(0, 100000) }); }
function run(code) {
  running = true; logs = []; logChars = 0;
  var script;
  try { script = new vm.Script('(async () => { ' + code + ' })()', { filename: 'browser-repl.js' }); }
  catch (e) { running = false; finish(false, 'browser_repl failed: ' + (e && e.message ? e.message : String(e))); return; }
  var result;
  try { result = script.runInContext(ensureContext(), { timeout: 30000 }); }
  catch (e) { running = false; finish(false, 'browser_repl failed: ' + (e && e.message ? e.message : String(e)) + (logs.length ? '\nLogs:\n' + logs.join('\n') : '')); return; }
  Promise.resolve(result).then(function (value) {
    var out = value === undefined ? '' : (typeof value === 'string' ? value : (function () { try { return JSON.stringify(value, null, 2); } catch (e) { return String(value); } })());
    var text = (logs.length ? logs.join('\n') + (out ? '\n' : '') : '') + (out || '(no result)');
    running = false; finish(true, text);
  }, function (e) {
    running = false;
    finish(false, 'browser_repl failed: ' + (e && e.message ? e.message : String(e)) + (logs.length ? '\nLogs:\n' + logs.join('\n') : ''));
  });
}
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', function (line) {
  var msg; try { msg = JSON.parse(line); } catch (e) { return; }
  if (msg.type === 'result') {
    var p = pending.get(msg.id); if (!p) return; pending.delete(msg.id);
    if (msg.ok) p.resolve(msg.value); else p.reject(new Error(msg.error || 'browser call failed'));
    return;
  }
  if (msg.type === 'run' && !running) run(msg.code);
});
`

type ImageResult = { mime: string; data: string }

function workerScriptPath(): string {
  const dir = path.join(os.tmpdir(), 'nimbus-browser-repl')
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const hash = crypto.createHash('sha256').update(WORKER_SOURCE).digest('hex').slice(0, 16)
  const file = path.join(dir, 'worker-' + hash + '.cjs')
  if (!fs.existsSync(file)) fs.writeFileSync(file, WORKER_SOURCE, { mode: 0o700 })
  return file
}

function appRuntimeRoots(): string[] {
  const roots = new Set<string>()
  const exe = process.execPath
  const m = /^(.*?\.app)(?:\/|$)/.exec(exe)
  if (m) roots.add(m[1])
  roots.add(path.dirname(exe))
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  if (resourcesPath) roots.add(resourcesPath)
  return [...roots].filter(Boolean)
}

const JSC_BROWSER_WORKER_SOURCE = buildJscWorker(JSC_BROWSER_SETUP, { errorPrefix: 'browser_repl failed: ', exposeTimers: true })
let jscWorkerCache: { dir: string; worker: string } | null = null

function ensureJscBrowserWorker(): { dir: string; worker: string } {
  if (jscWorkerCache && fs.existsSync(jscWorkerCache.worker)) return jscWorkerCache
  const dir = path.join(os.tmpdir(), 'nimbus-browser-repl')
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const realDir = fs.realpathSync(dir)
  const hash = crypto.createHash('sha256').update(JSC_BROWSER_WORKER_SOURCE).digest('hex').slice(0, 16)
  const worker = path.join(realDir, 'jsc-worker-' + hash + '.js')
  if (!fs.existsSync(worker)) fs.writeFileSync(worker, JSC_BROWSER_WORKER_SOURCE, { mode: 0o600 })
  jscWorkerCache = { dir: realDir, worker }
  return jscWorkerCache
}
interface ExecDriver { exec(method: string, params: Record<string, unknown>): Promise<unknown> }

class BrowserReplSession {
  private child: ChildProcessWithoutNullStreams
  private buffer = ''
  private pending: { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout } | null = null
  private latestImage: ImageResult | undefined
  private dead = false
  private idleTimer: NodeJS.Timeout | null = null
  private stderr = ''
  private abortHandler: (() => void) | null = null
  private mode: 'jsc' | 'node' = 'node'
  private jscDir: string | null = null
  private jscSeq = 0
  private scriptFile: string | null = null

  constructor(private driver: ExecDriver, private signal?: AbortSignal) {
    const runtime = codeModeRuntime(runAsNodeFuseEnabled)
    let cmd: string
    let args: string[]
    let env: NodeJS.ProcessEnv
    if (runtime && runtime.kind === 'jsc' && runtime.sandbox) {
      // Preferred: macOS JavaScriptCore shell inside Seatbelt (no ELECTRON_RUN_AS_NODE needed).
      this.mode = 'jsc'
      const info = ensureJscBrowserWorker()
      this.jscDir = info.dir
      const profile = buildCodeModeProfile(runtime.jsc, info.worker, [info.dir])
      cmd = runtime.sandbox
      args = ['-p', profile, '-D', 'ROOT0=' + info.dir, runtime.jsc, info.worker]
      env = { HOME: '/nonexistent', PATH: '/usr/bin:/bin' }
    } else if (runtime && runtime.kind === 'node') {
      // Legacy fallback, only reachable while the RunAsNode fuse is enabled (dev Electron).
      this.mode = 'node'
      const scriptPath = workerScriptPath()
      const node = runtime.node
      const roots = appRuntimeRoots()
      const sandbox = runtime.sandbox
      cmd = node
      args = [scriptPath]
      if (sandbox) {
        const profile = buildCodeModeProfile(node, scriptPath, roots)
        const defs = ['-D', 'NODE=' + node, '-D', 'SCRIPT=' + scriptPath]
        roots.forEach((r, i) => defs.push('-D', 'ROOT' + i + '=' + r))
        cmd = sandbox
        args = ['-p', profile, ...defs, node, scriptPath]
      }
      env = { ELECTRON_RUN_AS_NODE: '1', HOME: '/nonexistent', PATH: '/usr/bin:/bin' }
    } else {
      this.dead = true
      throw new Error('browser_repl requires the system JavaScriptCore shell with sandbox-exec (or an enabled RunAsNode fuse).')
    }
    this.child = spawn(cmd, args, {
      cwd: '/',
      env,
      stdio: ['pipe', 'pipe', 'pipe']
    })
    try {
      this.child.unref()
      const unrefStream = (s: unknown): void => { const u = s as { unref?: () => void }; if (u && typeof u.unref === 'function') u.unref() }
      unrefStream(this.child.stdin); unrefStream(this.child.stdout); unrefStream(this.child.stderr)
    } catch { /* ignore */ }
    this.child.stdout.setEncoding('utf8')
    this.child.stdout.on('data', (d: string) => this.onData(d))
    this.child.stderr.setEncoding('utf8')
    this.child.stderr.on('data', (d: string) => { if (this.stderr.length < 4000) this.stderr += d })
    this.child.on('error', (e) => this.fail(new Error('browser_repl guest failed to start: ' + e.message)))
    this.child.on('close', (code, sig) => {
      if (!this.dead) {
        const extra = this.stderr.trim() ? ': ' + this.stderr.trim().slice(0, 500) : ''
        this.fail(new Error('browser_repl guest exited (' + (sig || 'code ' + code) + ')' + extra))
      }
    })
    if (signal) {
      this.abortHandler = () => this.dispose()
      if (signal.aborted) this.dispose()
      else signal.addEventListener('abort', this.abortHandler, { once: true })
    }
  }

  alive(): boolean { return !this.dead && !this.child.killed }
  private clearScript(): void {
    if (!this.scriptFile) return
    try { fs.rmSync(this.scriptFile, { force: true }) } catch { /* ignore */ }
    this.scriptFile = null
  }
  dispose(): void {
    if (this.dead) return
    this.dead = true
    if (this.idleTimer) clearTimeout(this.idleTimer)
    if (this.pending) { clearTimeout(this.pending.timer); this.pending.reject(new Error('browser_repl session closed.')); this.pending = null }
    if (this.abortHandler && this.signal) this.signal.removeEventListener('abort', this.abortHandler)
    this.clearScript()
    try { this.child.kill('SIGKILL') } catch { /* gone */ }
  }
  private fail(err: Error): void {
    const p = this.pending
    this.dispose()
    p?.reject(err)
  }
  private send(obj: unknown): void {
    try { this.child.stdin.write(JSON.stringify(obj) + '\n') } catch { /* closed */ }
  }
  private onData(d: string): void {
    this.buffer += d
    if (this.buffer.length > 4 * 1024 * 1024) { this.fail(new Error('browser_repl output exceeded the 4 MB limit.')); return }
    let idx: number
    while ((idx = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, idx)
      this.buffer = this.buffer.slice(idx + 1)
      void this.onLine(line)
    }
  }
  private async onLine(line: string): Promise<void> {
    let msg: any
    try { msg = JSON.parse(line) } catch { return }
    if (msg.type === 'call') {
      try {
        const value = await this.handleCall(String(msg.op || ''), (msg.args && typeof msg.args === 'object') ? msg.args : {})
        this.send({ type: 'result', id: msg.id, ok: true, value })
      } catch (e) {
        this.send({ type: 'result', id: msg.id, ok: false, error: e instanceof Error ? e.message : String(e) })
      }
      return
    }
    if (msg.type === 'done') {
      const p = this.pending
      if (p) { clearTimeout(p.timer); this.pending = null }
      this.clearScript()
      const result = { output: String(msg.output || ''), ok: msg.ok !== false, image: this.latestImage }
      this.latestImage = undefined
      p?.resolve(result)
    }
  }
  private async handleCall(op: string, args: Record<string, unknown>): Promise<unknown> {
    if (op === 'browser.show') {
      try {
        const active = await this.driver.exec('tabs.getActive', {}) as { url?: string } | null
        const show = (globalThis as any).__nimbusShowBrowser as ((url: string) => void) | undefined
        if (active && active.url && typeof show === 'function') { show(active.url); return true }
      } catch { /* ignore */ }
      return false
    }
    if (op === 'browser.hide') return false
    if (op === 'browser.isVisible') return true
    if (op === 'page.screenshot') {
      const r = await this.driver.exec(op, args) as { mime: string; data: string; width: number; height: number }
      this.latestImage = { mime: r.mime, data: r.data }
      return { width: r.width, height: r.height }
    }
    if (op === 'page.clickAt') {
      const a = { ...args }
      if (a.button === 'hover') {
        const x = Math.round(Number(a.x) || 0); const y = Math.round(Number(a.y) || 0)
        return await this.driver.exec('page.evaluate', { tabId: a.tabId, code: '(() => { const e = document.elementFromPoint(' + x + ',' + y + '); if (e) { e.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, clientX: ' + x + ', clientY: ' + y + ' })); e.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: ' + x + ', clientY: ' + y + ' })); } return null; })()', isFunction: false })
      }
      return await this.driver.exec(op, a)
    }
    return await this.driver.exec(op, args)
  }
  run(code: string): Promise<{ output: string; ok: boolean; image?: ImageResult }> {
    if (!this.alive()) return Promise.reject(new Error('browser_repl session is closed.'))
    if (this.pending) return Promise.reject(new Error('browser_repl is still running the previous script.'))
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const p = this.pending; this.pending = null
        this.dispose()
        p?.resolve({ output: 'browser_repl failed: timed out after 120 seconds. Variables from earlier scripts were lost.', ok: false })
      }, 120000)
      this.pending = { resolve: (v) => resolve(v as { output: string; ok: boolean; image?: ImageResult }), reject, timer }
      if (this.mode === 'jsc') {
        try {
          const dir = this.jscDir as string
          const file = path.join(dir, 'cmd-' + crypto.randomBytes(6).toString('hex') + '-' + (++this.jscSeq) + '.js')
          const body = '__run(async function() {\nwith (__scope) {\n' + transformPersistentCode(code) + '\n}\n})\n'
          fs.writeFileSync(file, body, { mode: 0o600 })
          this.scriptFile = file
          this.send({ type: 'run', path: file })
        } catch (e) {
          clearTimeout(timer)
          this.pending = null
          reject(e instanceof Error ? e : new Error(String(e)))
        }
      } else {
        this.send({ type: 'run', code })
      }
    })
  }
  scheduleIdleDispose(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = setTimeout(() => this.dispose(), 2 * 60 * 1000)
    this.idleTimer.unref?.()
  }
}

const sessions = new WeakMap<object, BrowserReplSession>()

function getDriver(inst: AgentInstance): ExecDriver | null {
  const d = inst.ctx.deps.browser as unknown as ExecDriver | undefined
  return d && typeof d.exec === 'function' ? d : null
}

export const BrowserRepl: Tool = {
  name: 'browser_repl',
  group: 'browser',
  readOnly: false,
  parallel: false,
  available: (inst) => Boolean(inst.ctx.deps.browser) && Boolean(getDriver(inst)),
  description: () => 'Run a JavaScript script in a persistent sandboxed session that controls Nimbus browser tabs. Use browser.tabs.list/create/get/getActive/switch/close and page objects (goto, reload, url, title, content, evaluate, ariaSnapshot, getByRole/getByText/getByLabel/getByPlaceholder/getByTestId/locator, screenshot, waitForSelector/URL/Function/LoadState/Timeout, consoleMessages). Locators have click/dblclick/hover/fill/type/press/check/uncheck/selectOption/focus/blur/textContent/innerText/inputValue/getAttribute/isVisible/isEnabled/isChecked/count/filter/first/last/nth/waitFor/ariaSnapshot. Top-level variables persist between calls. Use console.log to print data; return a value as the result. Scripts cannot use require, fetch or the DOM directly; use the browser object. Screenshots are shown to you; page URL is in page.url().',
  schema: {
    type: 'object',
    properties: {
      code: { type: 'string', description: 'JavaScript async function body. First call: const tab = await browser.tabs.getActive() or browser.tabs.create("https://…"). Use await page.locator(...).click() etc. Use console.log to print.' },
      description: { type: 'string', description: 'Short human-readable statement of the effect, shown in the activity UI.' }
    },
    required: ['code']
  },
  async run(inst, input) {
    const driver = getDriver(inst)
    if (!driver) return { output: 'browser_repl is unavailable because the browser driver is not available in this session.', isError: true }
    const code = String(input.code || '')
    if (!code.trim()) return { output: 'code is required', isError: true }
    try {
      let session = sessions.get(inst)
      if (!session || !session.alive()) {
        session = new BrowserReplSession(driver, (inst as unknown as { signal?: AbortSignal }).signal)
        sessions.set(inst, session)
      }
      const res = await session.run(code)
      if (!res.ok) {
        if (!session.alive()) sessions.delete(inst)
        return { output: res.output || 'browser_repl failed.', isError: true }
      }
      session.scheduleIdleDispose()
      return { output: res.output || '(no result)', ...(res.image ? { image: res.image } : {}) }
    } catch (e) {
      return { output: 'browser_repl failed: ' + (e instanceof Error ? e.message : String(e)), isError: true }
    }
  }
}
