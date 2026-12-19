// Shared helpers for the JSC-based sandboxed guest used by RunCode and browser_repl.
// The packaged app disables the RunAsNode fuse, so JavaScript guests run under the
// macOS system JavaScriptCore shell (JavaScriptCore.framework/.../Helpers/jsc) inside
// Seatbelt (sandbox-exec) instead of Electron-as-Node. RunCode is one-shot with promise
// support; browser_repl persists top-level declarations across commands by mapping
// them onto a persistent scope object (__scope).
import { execFileSync } from 'child_process'
import fs from 'fs'
import { sandboxExecPath } from './sandbox'

const JSC_PATH = '/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc'
let jscChecked: string | null | undefined

/** Path to the system JSC shell when present and exposing the APIs the guest needs. */
export function jscShellPath(): string | null {
  if (jscChecked !== undefined) return jscChecked
  jscChecked = null
  try {
    fs.accessSync(JSC_PATH, fs.constants.X_OK)
    const probe = execFileSync(JSC_PATH, ['-e', 'print(typeof print + "," + typeof readline + "," + typeof load + "," + typeof drainMicrotasks)'], { encoding: 'utf8', timeout: 4000 }).trim()
    if (probe === 'function,function,function,function') jscChecked = JSC_PATH
  } catch { /* missing or unsupported: keep null */ }
  return jscChecked
}

export interface JscRuntime { kind: 'jsc'; jsc: string; sandbox: string | null }
export interface NodeRuntime { kind: 'node'; node: string; sandbox: string | null }

/** Pick the sandboxed guest runtime: JSC + Seatbelt preferred; Electron-as-node only if the fuse allows it. */
export function codeModeRuntime(runAsNodeEnabled: () => boolean): JscRuntime | NodeRuntime | null {
  const sandbox = sandboxExecPath()
  const jsc = jscShellPath()
  if (jsc) return { kind: 'jsc', jsc, sandbox }
  if (runAsNodeEnabled()) return { kind: 'node', node: process.execPath, sandbox }
  return null
}

/** Build the JSC worker source: shared runtime core + mode-specific API + stdin command loop. */
export function buildJscWorker(modeSetup: string, opts: { errorPrefix: string; exposeTimers?: boolean }): string {
  const prefix = JSON.stringify(opts.errorPrefix)
  const timers = opts.exposeTimers ? 'global.setTimeout = __setTimeout; global.clearTimeout = __clearTimeout;' : ''
  return String.raw`(function (global) {
  var __print = global.print;
  var __readline = global.readline;
  var __load = global.load;
  var __drain = global.drainMicrotasks;
  var __jsonParse = JSON.parse.bind(JSON);
  var __jsonStringify = JSON.stringify.bind(JSON);
  var __Promise = Promise;
  var __Error = Error;
  var __Date = Date;
  try {
    delete global.print; delete global.readline; delete global.load; delete global.loadString; delete global.drainMicrotasks;
    delete global.readFile; delete global.writeFile; delete global.quit; delete global.gc; delete global.debug; delete global.describe;
    delete global.setTimeout; delete global.clearTimeout;
  } catch (e) { /* ignore */ }
  global.print = undefined; global.readline = undefined; global.load = undefined; global.loadString = undefined; global.drainMicrotasks = undefined;
  global.readFile = undefined; global.writeFile = undefined; global.quit = undefined; global.gc = undefined; global.debug = undefined; global.describe = undefined;
  global.setTimeout = undefined; global.clearTimeout = undefined;
  var __timers = [], __tid = 0, __done = false, __result, __error, __seq = 0, __logs = [], __logChars = 0;
  var __prefix = ${prefix};
  function __send(o) { __print(__jsonStringify(o)); }
  function __setTimeout(fn, ms) {
    var extra = Array.prototype.slice.call(arguments, 2);
    var id = ++__tid;
    __timers.push({ id: id, fn: fn, args: extra, at: __Date.now() + Math.max(0, Number(ms) || 0) });
    return id;
  }
  function __clearTimeout(id) { __timers = __timers.filter(function (t) { return t.id !== id; }); }
  function __busy(ms) { var end = __Date.now() + ms; while (__Date.now() < end) { } }
  function __rpc(op, args) {
    var id = ++__seq;
    __send({ type: 'call', id: id, op: op, args: args || {} });
    for (;;) {
      var line = __readline();
      if (!line) return __Promise.reject(new __Error('guest input closed'));
      var m; try { m = __jsonParse(line); } catch (e) { continue; }
      if (m && m.type === 'result' && m.id === id) {
        if (m.ok) return __Promise.resolve((m.value !== undefined) ? m.value : m.content);
        return __Promise.reject(new __Error(m.error || 'call failed'));
      }
    }
  }
  function __pushLog(args) {
    if (__logs.length >= 200 || __logChars >= 100000) return;
    var s = Array.prototype.map.call(args, function (x) {
      if (typeof x === 'string') return x;
      try { return __jsonStringify(x); } catch (e) { return String(x); }
    }).join(' ');
    if (s.length > 2000) s = s.slice(0, 2000) + '\u2026';
    if (__logChars + s.length > 100000) s = s.slice(0, Math.max(0, 100000 - __logChars));
    __logs.push(s); __logChars += s.length;
  }
  global.console = {
    log: function () { __pushLog(arguments); }, info: function () { __pushLog(arguments); },
    warn: function () { __pushLog(arguments); }, error: function () { __pushLog(arguments); }
  };
  global.__run = function (fn) {
    __done = false; __result = undefined; __error = undefined; __timers = [];
    __Promise.resolve().then(fn).then(function (v) { __result = v; __done = true; }, function (e) { __error = e; __done = true; });
  };
  function __drive() {
    var guard = 0;
    while (guard++ < 200000) {
      __drain();
      if (__done) return true;
      if (!__timers.length) return false;
      __timers.sort(function (a, b) { return a.at - b.at; });
      var t = __timers.shift();
      var wait = t.at - __Date.now();
      if (wait > 0) __busy(wait);
      try { t.fn.apply(null, t.args); } catch (e) { __done = true; __error = e; }
    }
    return __done;
  }
  var __scope = Object.create(null);
  global.__scope = __scope;

  // Minimal URL / URLSearchParams polyfill (JSC shell does not ship WHATWG URL).
  function __decodePart(s) { s = String(s).replace(/\+/g, ' '); try { return decodeURIComponent(s); } catch (e) { return s; } }
  function __encodePart(s) { return encodeURIComponent(String(s)).replace(/!/g, '%21').replace(/'/g, '%27').replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/%20/g, '+'); }
  function __URLSearchParams(init) {
    this._pairs = [];
    if (init == null) return;
    if (typeof init === 'string') {
      var s = init.charAt(0) === '?' ? init.slice(1) : init;
      if (!s) return;
      var parts = s.split('&');
      for (var i = 0; i < parts.length; i++) {
        if (!parts[i]) continue;
        var eq = parts[i].indexOf('=');
        var k = eq >= 0 ? parts[i].slice(0, eq) : parts[i];
        var v = eq >= 0 ? parts[i].slice(eq + 1) : '';
        this._pairs.push([__decodePart(k), __decodePart(v)]);
      }
    } else if (typeof init === 'object') {
      if (Object.prototype.toString.call(init) === '[object Array]') {
        for (var j = 0; j < init.length; j++) this._pairs.push([String(init[j][0]), String(init[j][1])]);
      } else {
        for (var key in init) if (Object.prototype.hasOwnProperty.call(init, key)) this._pairs.push([String(key), String(init[key])]);
      }
    }
  }
  __URLSearchParams.prototype.append = function (k, v) { this._pairs.push([String(k), String(v)]); };
  __URLSearchParams.prototype.delete = function (k) { k = String(k); this._pairs = this._pairs.filter(function (p) { return p[0] !== k; }); };
  __URLSearchParams.prototype.get = function (k) { k = String(k); for (var i = 0; i < this._pairs.length; i++) if (this._pairs[i][0] === k) return this._pairs[i][1]; return null; };
  __URLSearchParams.prototype.getAll = function (k) { k = String(k); var out = []; for (var i = 0; i < this._pairs.length; i++) if (this._pairs[i][0] === k) out.push(this._pairs[i][1]); return out; };
  __URLSearchParams.prototype.has = function (k) { return this.get(k) !== null; };
  __URLSearchParams.prototype.set = function (k, v) {
    k = String(k); var done = false; var out = [];
    for (var i = 0; i < this._pairs.length; i++) {
      if (this._pairs[i][0] === k) { if (!done) { out.push([k, String(v)]); done = true; } }
      else out.push(this._pairs[i]);
    }
    if (!done) out.push([k, String(v)]);
    this._pairs = out;
  };
  __URLSearchParams.prototype.forEach = function (fn, thisArg) { for (var i = 0; i < this._pairs.length; i++) fn.call(thisArg, this._pairs[i][1], this._pairs[i][0], this); };
  __URLSearchParams.prototype.keys = function () { return this._pairs.map(function (p) { return p[0]; })[Symbol.iterator](); };
  __URLSearchParams.prototype.values = function () { return this._pairs.map(function (p) { return p[1]; })[Symbol.iterator](); };
  __URLSearchParams.prototype.entries = function () { return this._pairs.map(function (p) { return [p[0], p[1]]; })[Symbol.iterator](); };
  __URLSearchParams.prototype.toString = function () { return this._pairs.map(function (p) { return __encodePart(p[0]) + '=' + __encodePart(p[1]); }).join('&'); };
  if (typeof Symbol !== 'undefined' && Symbol.iterator) __URLSearchParams.prototype[Symbol.iterator] = function () { return this.entries(); };
  function __normalizePath(p) {
    var abs = p.charAt(0) === '/';
    var segs = p.split('/'), out = [];
    for (var i = 0; i < segs.length; i++) {
      var seg = segs[i];
      if (seg === '' || seg === '.') continue;
      if (seg === '..') { if (out.length) out.pop(); continue; }
      out.push(seg);
    }
    return (abs ? '/' : '') + out.join('/') + (p.length > 1 && p.charAt(p.length - 1) === '/' && out.length ? '/' : '');
  }
  function __URL(input, base) {
    if (!(this instanceof __URL)) throw new TypeError("Constructor URL requires 'new'");
    var raw = String(input == null ? '' : input).replace(/^[\s\u0000-\u0020]+|[\s\u0000-\u0020]+$/g, '');
    var baseObj = null;
    if (base != null) baseObj = (base instanceof __URL) ? base : new __URL(String(base));
    var m = /^([a-zA-Z][a-zA-Z0-9+.-]*:)(\/\/[^\/?#]*)?([^?#]*)(\?[^#]*)?(#.*)?$/.exec(raw);
    if (!m) {
      if (!baseObj) throw new TypeError('Invalid URL: ' + raw);
      this._protocol = baseObj._protocol; this._host = baseObj._host; this._pathname = baseObj._pathname; this._search = baseObj._search; this._hash = '';
      if (raw.charAt(0) === '#') { this._hash = raw; }
      else {
        var p = raw, suffix = '';
        var qi = p.search(/[?#]/);
        if (qi >= 0) { suffix = p.slice(qi); p = p.slice(0, qi); }
        if (p) {
          if (p.charAt(0) === '/') this._pathname = __normalizePath(p);
          else { var dir = this._pathname.slice(0, this._pathname.lastIndexOf('/') + 1) || '/'; this._pathname = __normalizePath(dir + p); }
        }
        var sm = /^(\?[^#]*)?(#.*)?$/.exec(suffix) || [];
        if (sm[1] !== undefined) this._search = sm[1];
        if (sm[2] !== undefined) this._hash = sm[2];
      }
    } else {
      this._protocol = m[1].toLowerCase();
      var auth = m[2] || '';
      if (auth.slice(0, 2) === '//') auth = auth.slice(2);
      this._host = auth.toLowerCase();
      this._pathname = m[3] ? __normalizePath(m[3]) : (this._host ? '/' : '');
      this._search = m[4] || '';
      this._hash = m[5] || '';
    }
    this._params = null;
  }
  Object.defineProperties(__URL.prototype, {
    protocol: { get: function () { return this._protocol; }, set: function (v) { this._protocol = String(v).replace(/:?$/, ':').toLowerCase(); } },
    host: { get: function () { return this._host; }, set: function (v) { this._host = String(v).toLowerCase(); } },
    hostname: { get: function () { return this._host.replace(/:\d+$/, ''); } },
    port: { get: function () { var m = /:(\d+)$/.exec(this._host); return m ? m[1] : ''; } },
    origin: { get: function () { return this._protocol + '//' + this._host; } },
    pathname: { get: function () { return this._pathname; }, set: function (v) { this._pathname = __normalizePath('/' + String(v).replace(/^\/+/, '')); } },
    search: { get: function () { return this._search; }, set: function (v) { v = String(v); this._search = v && v.charAt(0) !== '?' ? '?' + v : v; this._params = null; } },
    hash: { get: function () { return this._hash; }, set: function (v) { v = String(v); this._hash = v && v.charAt(0) !== '#' ? '#' + v : v; } },
    href: {
      get: function () { return this._protocol + '//' + this._host + this._pathname + this._search + this._hash; },
      set: function (v) { var u = new __URL(v); this._protocol = u._protocol; this._host = u._host; this._pathname = u._pathname; this._search = u._search; this._hash = u._hash; this._params = null; }
    },
    searchParams: { get: function () { if (!this._params) this._params = new __URLSearchParams(this._search); return this._params; } }
  });
  __URL.prototype.toString = function () { return this.href; };
  __URL.prototype.toJSON = function () { return this.href; };
  global.URL = __URL;
  global.URLSearchParams = __URLSearchParams;
  ${timers}

  ${modeSetup}

  var __line;
  while (true) {
    __line = __readline();
    if (!__line) break;
    var __msg; try { __msg = __jsonParse(__line); } catch (e) { continue; }
    if (__msg.type === 'exit') break;
    if (__msg.type === 'run') {
      __logs = []; __logChars = 0; __done = false; __result = undefined; __error = undefined; __timers = [];
      try { __load(__msg.path); } catch (e) { __done = true; __error = e; }
      if (!__done) {
        if (!__drive()) { for (;;) { var __l2 = __readline(); if (!__l2) break; } }
      }
      if (__error) {
        var __errMsg = (__error && __error.message) ? __error.message : String(__error);
        __send({ type: 'done', ok: false, output: (__prefix + __errMsg + (__logs.length ? '\nLogs:\n' + __logs.join('\n') : '')).slice(0, 100000) });
      } else {
        var __out;
        if (__result === undefined) __out = '';
        else if (typeof __result === 'string') __out = __result;
        else { try { __out = __jsonStringify(__result, null, 2); } catch (e2) { __out = String(__result); } }
        if (__out === undefined) __out = '';
        var __text = (__logs.length ? __logs.join('\n') + (__out ? '\n' : '') : '') + (__out || '(no result)');
        __send({ type: 'done', ok: true, output: __text.slice(0, 100000) });
      }
    }
  }
  __send({ type: 'bye' });
})(this);`
}

// ---------------------------------------------------------------- persistence transform

function isIdStart(c: string): boolean { return /[A-Za-z_$]/.test(c) }
function isIdChar(c: string): boolean { return /[A-Za-z0-9_$]/.test(c) }
function isRegexStart(prev: string): boolean { return prev === '' || /[=(:,[!&|?{};+\-*%<>~^]/.test(prev) }

/** Rewrite the binding pattern (destructuring or identifier) to assign into __scope. */
function rewritePattern(src: string, start: number): { target: string; end: number } | null {
  let i = start
  const n = src.length
  const skipWs = (): void => {
    for (;;) {
      while (i < n && /\s/.test(src[i])) i++
      if (src[i] === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i++; continue }
      if (src[i] === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; continue }
      break
    }
  }
  const readIdent = (): string => {
    const s = i
    if (i < n && isIdStart(src[i])) { i++; while (i < n && isIdChar(src[i])) i++; return src.slice(s, i) }
    return ''
  }
  const readBalancedRaw = (): string | null => {
    const open = src[i]; const close = open === '{' ? '}' : open === '[' ? ']' : open === '(' ? ')' : ''
    if (!close) return null
    const s = i; let depth = 0; let q: string | null = null
    while (i < n) {
      const c = src[i]
      if (q) { if (c === '\\') { i += 2; continue } if (c === q) q = null; i++; continue }
      if (c === '"' || c === "'" || c === '`') { q = c; i++; continue }
      if (c === open) depth++
      else if (c === close) { depth--; if (depth === 0) { i++; return src.slice(s, i) } }
      i++
    }
    return null
  }
  const readDefault = (): string | null => {
    skipWs(); const s = i; let depth = 0; let q: string | null = null
    while (i < n) {
      const c = src[i]
      if (q) { if (c === '\\') { i += 2; continue } if (c === q) q = null; i++; continue }
      if (c === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i++; continue }
      if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; continue }
      if (c === '"' || c === "'" || c === '`') { q = c; i++; continue }
      if (c === '(' || c === '[' || c === '{') depth++
      else if (c === ')' || c === ']' || c === '}') { if (depth === 0) break; depth-- }
      else if (c === ',' && depth === 0) break
      i++
    }
    return src.slice(s, i).trim()
  }
  const parseTarget = (): string | null => {
    skipWs()
    if (i >= n) return null
    if (src[i] === '{' || src[i] === '[') {
      const open = src[i]; const close = open === '{' ? '}' : ']'
      i++
      const parts: string[] = []
      for (;;) {
        skipWs()
        if (i >= n) return null
        if (src[i] === close) { i++; break }
        if (open === '[') {
          if (src[i] === ',') { i++; parts.push(''); continue }
          if (src[i] === '.' && src[i + 1] === '.' && src[i + 2] === '.') {
            i += 3; skipWs(); const rid = readIdent(); if (!rid) return null
            parts.push('...__scope.' + rid)
            skipWs()
            if (src[i] === ',') { i++; continue }
            if (src[i] === close) { i++; break }
            return null
          }
          const t = parseTarget(); if (t === null) return null
          skipWs()
          let text = t
          if (src[i] === '=' && src[i + 1] !== '=' && src[i + 1] !== '>') { i++; const d = readDefault(); if (d === null) return null; text += ' = ' + d }
          parts.push(text)
          skipWs()
          if (src[i] === ',') { i++; continue }
          if (src[i] === close) { i++; break }
          return null
        }
        if (src[i] === '.' && src[i + 1] === '.' && src[i + 2] === '.') {
          i += 3; skipWs(); const id = readIdent(); if (!id) return null
          parts.push('...__scope.' + id)
          skipWs(); if (src[i] === ',') { i++; continue } if (src[i] === close) { i++; break } return null
        }
        let key = ''
        if (src[i] === '[') { const k = readBalancedRaw(); if (k === null) return null; key = k }
        else if (src[i] === '"' || src[i] === "'") { const q = src[i]; const s = i; i++; while (i < n) { if (src[i] === '\\') { i += 2; continue } if (src[i] === q) { i++; break } i++ } key = src.slice(s, i) }
        else { const id = readIdent(); if (!id) return null; key = id }
        skipWs()
        if (src[i] === ':') {
          i++; const t = parseTarget(); if (t === null) return null
          skipWs(); let text = key + ': ' + t
          if (src[i] === '=' && src[i + 1] !== '=' && src[i + 1] !== '>') { i++; const d = readDefault(); if (d === null) return null; text += ' = ' + d }
          parts.push(text)
        } else {
          if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)) return null
          let text = key + ': __scope.' + key
          if (src[i] === '=' && src[i + 1] !== '=' && src[i + 1] !== '>') { i++; const d = readDefault(); if (d === null) return null; text += ' = ' + d }
          parts.push(text)
        }
        skipWs()
        if (src[i] === ',') { i++; continue }
        if (src[i] === close) { i++; break }
        return null
      }
      return open + parts.join(', ') + close
    }
    const id = readIdent()
    if (!id) return null
    return '__scope.' + id
  }
  const target = parseTarget()
  if (target === null) return null
  return { target, end: i }
}

/** Transform top-level declarations in a browser_repl command into assignments on __scope. */
export function transformPersistentCode(code: string): string {
  const src = code
  const n = src.length
  let out = ''
  let i = 0
  let brace = 0, paren = 0, bracket = 0
  let prevSig = ''
  let atStmtStart = true

  const updatePrev = (ch: string): void => {
    if (!/\s/.test(ch)) { prevSig = ch; atStmtStart = ch === ';' || ch === '}' }
    else if (ch === '\n') { atStmtStart = atStmtStart || /[A-Za-z0-9_$)\]}'"`]/.test(prevSig) }
  }
  const copyPlain = (count: number): void => {
    for (let k = 0; k < count && i < n; k++) { const ch = src[i++]; out += ch; updatePrev(ch) }
  }
  const copyString = (): void => {
    const q = src[i]
    out += q; i++; prevSig = q; atStmtStart = false
    while (i < n) {
      const c = src[i]
      if (q === '`' && c === '$' && src[i + 1] === '{') {
        out += '${'; i += 2; let d = 1
        while (i < n && d > 0) {
          const e = src[i]
          if (e === '{') { d++; out += e; i++ }
          else if (e === '}') { d--; out += e; i++ }
          else if (e === '"' || e === "'" || e === '`') { copyString() }
          else if (e === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') out += src[i++] }
          else if (e === '/' && src[i + 1] === '*') { const end = src.indexOf('*/', i + 2); const stop = end < 0 ? n : end + 2; out += src.slice(i, stop); i = stop }
          else { out += e; i++ }
        }
        continue
      }
      out += c; i++
      if (c === '\\' && i < n) { out += src[i++]; continue }
      if (c === q) break
    }
  }
  const copyComment = (): boolean => {
    if (src[i] === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') out += src[i++]; return true }
    if (src[i] === '/' && src[i + 1] === '*') { const end = src.indexOf('*/', i + 2); const stop = end < 0 ? n : end + 2; out += src.slice(i, stop); i = stop; return true }
    return false
  }
  const copyRegex = (): void => {
    out += src[i++]
    let inClass = false
    while (i < n) {
      const c = src[i]
      if (c === '\\') { out += c + (src[i + 1] || ''); i += 2; continue }
      out += c; i++
      if (c === '[') inClass = true
      else if (c === ']') inClass = false
      else if (c === '/' && !inClass) break
      else if (c === '\n') break
    }
    while (i < n && /[a-z]/i.test(src[i])) out += src[i++]
    prevSig = '/'; atStmtStart = false
  }
  const skipWsAndComments = (from: number): number => {
    let j = from
    for (;;) {
      while (j < n && /\s/.test(src[j])) j++
      if (src[j] === '/' && src[j + 1] === '/') { while (j < n && src[j] !== '\n') j++; continue }
      if (src[j] === '/' && src[j + 1] === '*') { const e = src.indexOf('*/', j + 2); j = e < 0 ? n : e + 2; continue }
      break
    }
    return j
  }
  const readWordAt = (p: number): string => {
    let j = p
    if (j < n && isIdStart(src[j])) { j++; while (j < n && isIdChar(src[j])) j++ }
    return src.slice(p, j)
  }

  const scanInitializer = (from: number): number => {
    let j = from
    let dParen = 0, dBrace = 0, dBracket = 0
    let q: string | null = null
    let prev = '='
    while (j < n) {
      const c = src[j]
      if (q) { if (c === '\\') { j += 2; continue } if (c === q) q = null; j++; continue }
      if (c === '/' && src[j + 1] === '/') { while (j < n && src[j] !== '\n') j++; continue }
      if (c === '/' && src[j + 1] === '*') { const e = src.indexOf('*/', j + 2); j = e < 0 ? n : e + 2; continue }
      if (c === '"' || c === "'" || c === '`') { q = c; j++; continue }
      if (c === '(') dParen++
      else if (c === ')') { if (dParen === 0) break; dParen-- }
      else if (c === '{') dBrace++
      else if (c === '}') { if (dBrace === 0) break; dBrace-- }
      else if (c === '[') dBracket++
      else if (c === ']') { if (dBracket === 0) break; dBracket-- }
      if (dParen === 0 && dBrace === 0 && dBracket === 0) {
        if (c === ';' || c === ',') break
        if (c === '\n') {
          const before = src.slice(from, j).replace(/\s+$/, '')
          const lastCh = before.charAt(before.length - 1)
          const k = skipWsAndComments(j)
          const contBefore = /[=,+\-*/%&|^?:.([{<>!~]$/.test(before) || /(?:=>|&&|\|\||\?\?|\*\*)\s*$/.test(before)
          const contNext = /^(\.|\?\.|\?|:|\+|-|\*|\/|%|&|\||\^|,|\)|\]|\}|=)/.test(src.slice(k, k + 2)) || /^(?:instanceof|in|as)\b/.test(src.slice(k, k + 12))
          if (!contBefore && !contNext && lastCh !== '') break
        }
        if (c === '/' && isRegexStart(prev)) {
          j++
          let inClass = false
          while (j < n) {
            const r = src[j]
            if (r === '\\') { j += 2; continue }
            if (r === '[') inClass = true
            else if (r === ']') inClass = false
            else if (r === '/' && !inClass) { j++; break }
            else if (r === '\n') break
            j++
          }
          prev = '/'
          continue
        }
      }
      if (!/\s/.test(c)) prev = c
      j++
    }
    return j
  }

  const parseVarDeclaration = (afterKeyword: number): { text: string; end: number } | null => {
    let j = afterKeyword
    const decls: string[] = []
    for (;;) {
      j = skipWsAndComments(j)
      if (j >= n) return null
      let target: string | null = null
      let endPattern = j
      if (src[j] === '{' || src[j] === '[') {
        const r = rewritePattern(src, j)
        if (!r) return null
        target = r.target; endPattern = r.end
      } else if (isIdStart(src[j])) {
        const id = readWordAt(j)
        target = '__scope.' + id; endPattern = j + id.length
      } else return null
      let k = endPattern
      while (k < n && /\s/.test(src[k])) k++
      let init: string | null = null
      if (src[k] === '=' && src[k + 1] !== '=' && src[k + 1] !== '>') {
        const initStart = skipWsAndComments(k + 1)
        const initEnd = scanInitializer(initStart)
        init = src.slice(initStart, initEnd).trim()
        k = initEnd
      }
      const initText = init === null ? 'undefined' : init
      const isPattern = target.charAt(0) === '{' || target.charAt(0) === '['
      decls.push(isPattern ? '(' + target + ' = ' + initText + ')' : target + ' = ' + initText)
      let d = k
      while (d < n && /[ \t\r\n]/.test(src[d])) d++
      if (src[d] === ',') { j = d + 1; continue }
      if (src[d] === ';') j = d + 1
      else j = d
      break
    }
    return { text: decls.join('; ') + ';', end: j }
  }

  const parseFunctionOrClass = (at: number, isAsync: boolean): { text: string; end: number } | null => {
    const kw = src.slice(at, at + 8) === 'function' ? 'function' : 'class'
    let j = at + kw.length
    if (kw === 'function') {
      j = skipWsAndComments(j)
      if (src[j] === '*') j++
    }
    j = skipWsAndComments(j)
    const name = readWordAt(j)
    if (!name) return null
    j += name.length
    if (kw === 'class') {
      // Find class body '{' and match it.
      let b = j; let q: string | null = null
      for (; b < n; b++) {
        const c = src[b]
        if (q) { if (c === '\\') { b++; continue } if (c === q) q = null; continue }
        if (c === '"' || c === "'" || c === '`') { q = c; continue }
        if (c === '{') break
      }
      if (b >= n) return null
      let depth = 0; q = null
      for (; b < n; b++) {
        const c = src[b]
        if (q) { if (c === '\\') { b++; continue } if (c === q) q = null; continue }
        if (c === '/' && src[b + 1] === '/') { while (b < n && src[b] !== '\n') b++; continue }
        if (c === '/' && src[b + 1] === '*') { const e = src.indexOf('*/', b + 2); b = e < 0 ? n : e + 2; continue }
        if (c === '"' || c === "'" || c === '`') { q = c; continue }
        if (c === '{') depth++
        else if (c === '}') { depth--; if (depth === 0) { b++; break } }
      }
      if (depth !== 0) return null
      return { text: '__scope.' + name + ' = ' + (isAsync ? 'async ' : '') + src.slice(at, b) + ';', end: b }
    }
    // function: find parameter list then body
    let k = j; let q: string | null = null
    for (; k < n; k++) {
      const c = src[k]
      if (q) { if (c === '\\') { k++; continue } if (c === q) q = null; continue }
      if (c === '"' || c === "'" || c === '`') { q = c; continue }
      if (c === '/' && src[k + 1] === '/') { while (k < n && src[k] !== '\n') k++; continue }
      if (c === '/' && src[k + 1] === '*') { const e = src.indexOf('*/', k + 2); k = e < 0 ? n : e + 2; continue }
      if (c === '(') break
    }
    if (k >= n) return null
    let depth = 0; q = null
    for (; k < n; k++) {
      const c = src[k]
      if (q) { if (c === '\\') { k++; continue } if (c === q) q = null; continue }
      if (c === '"' || c === "'" || c === '`') { q = c; continue }
      if (c === '(') depth++
      else if (c === ')') { depth--; if (depth === 0) { k++; break } }
    }
    if (depth !== 0) return null
    let b = skipWsAndComments(k)
    if (src[b] !== '{') return null
    depth = 0; q = null
    for (; b < n; b++) {
      const c = src[b]
      if (q) { if (c === '\\') { b++; continue } if (c === q) q = null; continue }
      if (c === '/' && src[b + 1] === '/') { while (b < n && src[b] !== '\n') b++; continue }
      if (c === '/' && src[b + 1] === '*') { const e = src.indexOf('*/', b + 2); b = e < 0 ? n : e + 2; continue }
      if (c === '"' || c === "'" || c === '`') { q = c; continue }
      if (c === '{') depth++
      else if (c === '}') { depth--; if (depth === 0) { b++; break } }
    }
    if (depth !== 0) return null
    return { text: '__scope.' + name + ' = ' + (isAsync ? 'async ' : '') + src.slice(at, b) + ';', end: b }
  }

  while (i < n) {
    const c = src[i]
    if (c === '/' && copyComment()) continue
    if (c === '/' && isRegexStart(prevSig)) { copyRegex(); continue }
    if (c === '"' || c === "'" || c === '`') { copyString(); continue }
    if (isIdStart(c)) {
      const word = readWordAt(i)
      const canDeclare = brace === 0 && paren === 0 && bracket === 0 && prevSig !== '.' && atStmtStart
      if (canDeclare && (word === 'let' || word === 'const' || word === 'var')) {
        const after = i + word.length
        const peek = skipWsAndComments(after)
        const startsBinding = peek < n && (isIdStart(src[peek]) || src[peek] === '{' || src[peek] === '[')
        if (startsBinding) {
          const parsed = parseVarDeclaration(after)
          if (parsed) {
            out += parsed.text
            i = parsed.end
            prevSig = ';'; atStmtStart = true
            continue
          }
        }
      }
      if (canDeclare && (word === 'function' || word === 'class')) {
        const parsed = parseFunctionOrClass(i, false)
        if (parsed) {
          out += parsed.text
          i = parsed.end
          prevSig = ';'; atStmtStart = true
          continue
        }
      }
      if (canDeclare && word === 'async') {
        const after = skipWsAndComments(i + word.length)
        if (src.slice(after, after + 8) === 'function' && !isIdChar(src[after + 8] || '')) {
          const parsed = parseFunctionOrClass(after, true)
          if (parsed) {
            out += parsed.text
            i = parsed.end
            prevSig = ';'; atStmtStart = true
            continue
          }
        }
      }
      out += word
      i += word.length
      prevSig = word.charAt(word.length - 1)
      atStmtStart = false
      continue
    }
    if (c === '{') { brace++; copyPlain(1); continue }
    if (c === '}') { if (brace > 0) brace--; copyPlain(1); continue }
    if (c === '(') { paren++; copyPlain(1); continue }
    if (c === ')') { if (paren > 0) paren--; copyPlain(1); continue }
    if (c === '[') { bracket++; copyPlain(1); continue }
    if (c === ']') { if (bracket > 0) bracket--; copyPlain(1); continue }
    copyPlain(1)
  }
  return out
}