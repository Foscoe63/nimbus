// Shared offline artifact runtime helpers: the sandboxed bridge shim (served both
// inline and as nimbus-artifact://lib/libs/bridge.js), library URLs and the
// artifact iframe CSP. Pure module (no Electron imports) so main, renderer and
// tests can all import it.

export const ARTIFACT_LIB_SCHEME = 'nimbus-artifact'
export const ARTIFACT_LIB_ORIGIN = ARTIFACT_LIB_SCHEME + '://lib'
export const ARTIFACT_PREVIEW_HOST = 'preview'

export const ARTIFACT_LIB_PATHS = {
  chart: 'libs/chart.umd.min.js',
  gridjs: 'libs/gridjs.umd.min.js',
  gridjsCss: 'libs/gridjs.css',
  compat: 'libs/nimbus-compat.js',
  mermaid: 'libs/mermaid.min.js',
  bridge: 'libs/bridge.js',
  fontsCss: 'fonts/fonts.css'
} as const

export const ARTIFACT_LIB_DEFS = {
  chart: { name: 'Chart.js', global: 'Chart', path: ARTIFACT_LIB_PATHS.chart, url: ARTIFACT_LIB_ORIGIN + '/' + ARTIFACT_LIB_PATHS.chart },
  gridjs: { name: 'Grid.js', global: 'Grid', path: ARTIFACT_LIB_PATHS.gridjs, cssUrl: ARTIFACT_LIB_ORIGIN + '/' + ARTIFACT_LIB_PATHS.gridjsCss, url: ARTIFACT_LIB_ORIGIN + '/' + ARTIFACT_LIB_PATHS.gridjs },
  mermaid: { name: 'Mermaid', global: 'mermaid', path: ARTIFACT_LIB_PATHS.mermaid, url: ARTIFACT_LIB_ORIGIN + '/' + ARTIFACT_LIB_PATHS.mermaid }
} as const

/** CSP for artifact preview documents: inline artifact code + bundled local libs/fonts only, no remote network. */
export const ARTIFACT_CSP =
  "default-src 'none'; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob: nimbus-artifact:; " +
  "style-src 'self' 'unsafe-inline' blob: nimbus-artifact:; " +
  "font-src 'self' data: blob: nimbus-artifact:; " +
  "img-src 'self' data: blob: nimbus-artifact:; " +
  "media-src 'self' data: blob: nimbus-artifact:; " +
  "connect-src 'self' data: blob: nimbus-artifact:; " +
  "frame-src 'self' data: blob: nimbus-artifact:; " +
  "worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'"

export function artifactLibUrl(rel: string): string {
  return ARTIFACT_LIB_ORIGIN + '/' + String(rel || '').replace(/^\/+/, '')
}

const SHIM_BODY = `(function () {
  if (window.__nimbusArtifactShimInstalled) return;
  window.__nimbusArtifactShimInstalled = true;
  try {
    var st = document.createElement('style');
    st.textContent = '[data-nimbus-anchor]{outline:3px solid #f59e0b !important;outline-offset:3px;border-radius:4px}';
    (document.head || document.documentElement).appendChild(st);
  } catch (e) {}
  function selectorFor(el) {
    if (!el || el.nodeType !== 1) return '';
    var parts = [];
    while (el && el.nodeType === 1 && el !== document.body && parts.length < 6) {
      var name = el.tagName.toLowerCase();
      if (el.parentElement) {
        var sibs = [];
        for (var i = 0; i < el.parentElement.children.length; i++) { if (el.parentElement.children[i].tagName === el.tagName) sibs.push(el.parentElement.children[i]); }
        if (sibs.length > 1) name += ':nth-of-type(' + (sibs.indexOf(el) + 1) + ')';
      }
      parts.unshift(name);
      el = el.parentElement;
    }
    return parts.join(' > ');
  }
  document.addEventListener('mouseup', function () {
    try {
      var sel = window.getSelection && window.getSelection();
      var text = sel ? String(sel).trim() : '';
      if (!text || text.length > 600) return;
      var node = sel.anchorNode;
      var el = node ? (node.nodeType === 1 ? node : node.parentElement) : null;
      parent.postMessage({ __nimbusArtifact: true, type: 'selection', text: text, selector: selectorFor(el) }, '*');
    } catch (e) {}
  });
  window.addEventListener('message', function (e) {
    var d = e.data;
    if (!d || d.__nimbusArtifact !== true) return;
    if (d.type === 'highlight' && d.selector) {
      try {
        var el = document.querySelector(d.selector);
        if (el) { el.scrollIntoView({ block: 'center' }); el.setAttribute('data-nimbus-anchor', '1'); setTimeout(function () { el.removeAttribute('data-nimbus-anchor'); }, 2400); }
      } catch (err) {}
    }
  });
  window.ArtifactStore = (function () {
    var seq = 0; var pending = {}; var available = null;
    window.addEventListener('message', function (e) {
      var d = e.data;
      if (d && d.__nimbusArtifact && d.type === 'response' && !d.runtime && pending[d.id]) {
        var resolve = pending[d.id]; delete pending[d.id]; available = true; resolve(d.value);
      }
    });
    function call(op, key, value) {
      return new Promise(function (resolve) {
        if (available === false) { resolve(undefined); return; }
        var id = ++seq; pending[id] = resolve;
        try { parent.postMessage({ __nimbusArtifact: true, type: 'request', id: id, op: op, key: key, value: value }, '*'); }
        catch (err) { delete pending[id]; resolve(undefined); return; }
        setTimeout(function () { if (pending[id]) { delete pending[id]; if (available === null) available = false; resolve(undefined); } }, 700);
      });
    }
    function lsGet(k) { try { var v = localStorage.getItem(k); return v == null ? undefined : JSON.parse(v); } catch (e) { return undefined; } }
    function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
    window.NimbusArtifact = {
      notify: function (title, body) { return call('notify', '', { title: String(title || 'Nimbus'), body: String(body || '') }); },
      openExternal: function (url) { return call('open', '', { url: String(url || '') }); }
    };
    return {
      get: function (k) { return call('get', k).then(function (v) { return available ? v : lsGet(k); }); },
      set: function (k, v) { lsSet(k, v); return call('set', k, v).then(function () { return undefined; }); },
      remove: function (k) { try { localStorage.removeItem(k); } catch (e) {} return call('delete', k).then(function () { return undefined; }); },
      keys: function () { return call('keys').then(function (v) { if (available && v) return v; try { return Object.keys(localStorage); } catch (e) { return []; } }); }
    };
  })();

  // NimbusArtifacts runtime: persistent collections + history, data/ files, messages, permissions.
  window.NimbusArtifacts = (function () {
    var seq = 0; var pending = {};
    window.addEventListener('message', function (e) {
      var d = e.data;
      if (!d || d.__nimbusArtifact !== true || d.type !== 'response' || !d.runtime || !pending[d.id]) return;
      var p = pending[d.id]; delete pending[d.id];
      if (d.error) p.reject(new Error(String(d.error))); else p.resolve(d.value);
    });
    function req(op, payload) {
      return new Promise(function (resolve, reject) {
        var id = ++seq; pending[id] = { resolve: resolve, reject: reject };
        try { parent.postMessage({ __nimbusArtifact: true, runtime: true, type: 'request', id: id, op: op, payload: payload || {} }, '*'); }
        catch (err) { delete pending[id]; reject(err); return; }
        setTimeout(function () { if (pending[id]) { delete pending[id]; reject(new Error('NimbusArtifacts request timed out: ' + op)); } }, 60000);
      });
    }
    function collection(name) {
      if (!name) throw new Error('collection(name) is required');
      return {
        list: function () { return req('db.list', { collection: name }); },
        all: function () { return req('db.list', { collection: name }).then(function (rows) { return rows.map(function (r) { return r.value; }); }); },
        get: function (id) { return req('db.get', { collection: name, id: id }); },
        put: function (id, value) { return req('db.put', { collection: name, id: id, value: value }); },
        add: function (value) { return req('db.add', { collection: name, value: value }).then(function (r) { return r.id; }); },
        delete: function (id) { return req('db.delete', { collection: name, id: id }); },
        remove: function (id) { return req('db.delete', { collection: name, id: id }); },
        clear: function () { return req('db.clear', { collection: name }); },
        history: function (id) { return req('db.history', { collection: name, id: id || '' }); }
      };
    }
    var db = {
      collection: collection,
      list: function (name) { return collection(name).list(); },
      get: function (name, id) { return collection(name).get(id); },
      put: function (name, id, value) { return collection(name).put(id, value); },
      add: function (name, value) { return collection(name).add(value); },
      delete: function (name, id) { return collection(name).delete(id); },
      remove: function (name, id) { return collection(name).remove(id); },
      clear: function (name) { return collection(name).clear(); },
      batch: function (ops) { return req('db.batch', { ops: Array.isArray(ops) ? ops : [] }); },
      history: function (name, id) { return req('db.history', { collection: name || '', id: id || '' }); },
      restore: function (historyId) { return req('db.restore', { historyId: historyId }); }
    };
    function filesCall(op, payload) {
      return req('permission', { capability: op === 'files.read' || op === 'files.list' ? 'files.read' : 'files.write' }).then(function (ok) {
        if (!ok) throw new Error('Permission denied: artifact files access');
        return req(op, payload);
      });
    }
    var files = {
      list: function () { return filesCall('files.list', {}); },
      read: function (path) { return filesCall('files.read', { path: path }); },
      write: function (path, content) { return filesCall('files.write', { path: path, content: content }); },
      delete: function (path) { return filesCall('files.delete', { path: path }); },
      remove: function (path) { return filesCall('files.delete', { path: path }); }
    };
    var messages = {
      send: function (text, anchor) { return req('messages.add', { text: text, anchor: anchor || '' }); },
      add: function (text, anchor) { return req('messages.add', { text: text, anchor: anchor || '' }); },
      list: function (unreadOnly) { return req('messages.list', { unreadOnly: !!unreadOnly }); },
      markRead: function (ids) { return req('messages.markRead', { ids: ids || [] }); }
    };
    function download(filename, content, mime) {
      var blob = new Blob([content == null ? '' : String(content)], { type: mime || 'application/octet-stream' });
      var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename || 'download.txt';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 3000);
    }
    return {
      info: function () { return req('info', {}); },
      db: db, collection: collection, files: files, messages: messages,
      requestPermission: function (capability) { return req('permission', { capability: String(capability || '') }); },
      download: download,
      onMessage: function (cb) {
        window.addEventListener('message', function (e) {
          var d = e.data;
          if (d && d.__nimbusArtifact && d.type === 'artifact-message') { try { cb(d.message); } catch (err) {} }
        });
      }
    };
  })();
})();

// --- NimbusArtifacts.libs + loadLibrary (offline preloaded libraries) ---
(function () {
  var LIBS = {
    chart: { name: 'Chart.js', global: 'Chart', url: 'nimbus-artifact://lib/libs/chart.umd.min.js' },
    gridjs: { name: 'Grid.js', global: 'Grid', url: 'nimbus-artifact://lib/libs/gridjs.umd.min.js', cssUrl: 'nimbus-artifact://lib/libs/gridjs.css' },
    mermaid: { name: 'Mermaid', global: 'mermaid', url: 'nimbus-artifact://lib/libs/mermaid.min.js' }
  };
  var pending = {};
  function globalFor(key) {
    try {
      if (key === 'gridjs') return window.Grid || (window.gridjs && window.gridjs.Grid) || window.gridjs;
      if (key === 'chart') return window.Chart;
      if (key === 'mermaid') return window.mermaid;
    } catch (e) {}
    return undefined;
  }
  function normalize(name) {
    var k = String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (k === 'grid' || k === 'gridjs') return 'gridjs';
    if (k === 'chart' || k === 'chartjs') return 'chart';
    if (k === 'mermaid') return 'mermaid';
    return k;
  }
  function loadLibrary(name) {
    var key = normalize(name);
    if (!LIBS[key]) return Promise.reject(new Error('Unknown artifact library: ' + name + ' (available: chart, gridjs, mermaid)'));
    var existing = globalFor(key);
    if (existing) return Promise.resolve(existing);
    if (pending[key]) return pending[key];
    pending[key] = new Promise(function (resolve, reject) {
      function done(ok) {
        if (ok) {
          if (key === 'gridjs' && typeof window.Grid === 'undefined' && window.gridjs && window.gridjs.Grid) { try { window.Grid = window.gridjs.Grid; } catch (e) {} }
          var g = globalFor(key);
          if (g) resolve(g);
          else { delete pending[key]; reject(new Error('Library loaded but global missing: ' + name)); }
        } else { delete pending[key]; reject(new Error('Failed to load artifact library: ' + name)); }
      }
      try {
        var s = document.createElement('script');
        s.src = LIBS[key].url;
        s.async = true;
        s.setAttribute('data-nimbus-lib', key);
        s.onload = function () { done(true); };
        s.onerror = function () { done(false); };
        (document.head || document.documentElement).appendChild(s);
        if (key === 'gridjs' && LIBS[key].cssUrl) {
          try {
            var l = document.createElement('link');
            l.rel = 'stylesheet'; l.href = LIBS[key].cssUrl;
            (document.head || document.documentElement).appendChild(l);
          } catch (e) {}
        }
      } catch (e) { delete pending[key]; reject(e); }
    });
    return pending[key];
  }
  var info = {
    version: 1,
    loadLibrary: loadLibrary,
    fonts: ['Inter', 'JetBrains Mono', 'Source Serif 4'],
    fontUrl: 'nimbus-artifact://lib/fonts/fonts.css',
    chart: LIBS.chart,
    gridjs: LIBS.gridjs,
    mermaid: LIBS.mermaid,
    urls: { chart: LIBS.chart.url, gridjs: LIBS.gridjs.url, gridjsCss: LIBS.gridjs.cssUrl, mermaid: LIBS.mermaid.url, fonts: 'nimbus-artifact://lib/fonts/fonts.css' }
  };
  try {
    if (window.NimbusArtifacts) {
      window.NimbusArtifacts.libs = info;
      window.NimbusArtifacts.loadLibrary = loadLibrary;
      window.NimbusArtifacts.fonts = info.fonts;
    }
    window.NimbusArtifactLibs = info;
  } catch (e) {}
})();
`

export const ARTIFACT_BRIDGE_SHIM_JS = SHIM_BODY

// Inline bridge script (legacy-compatible export); the runtime head also loads the
// external bridge.js from the custom protocol so it works under a strict parent CSP.
export const ARTIFACT_BRIDGE_SHIM = '<script>' + ARTIFACT_BRIDGE_SHIM_JS + '</scr' + 'ipt>'

/** Head markup injected into artifact HTML: CSP meta, fonts/grid CSS, offline libs and the bridge runtime. */
export function artifactRuntimeHead(): string {
  const u = (rel: string): string => artifactLibUrl(rel)
  return [
    '<meta charset="utf-8">',
    '<meta http-equiv="Content-Security-Policy" content="' + ARTIFACT_CSP.replace(/"/g, '&quot;') + '" data-nimbus-artifact-runtime="1">',
    '<!-- Nimbus artifact runtime: window.ArtifactStore / window.NimbusArtifact / window.NimbusArtifacts; offline libraries window.Chart, window.Grid, window.mermaid; fonts Inter, JetBrains Mono, Source Serif 4 (nimbus-artifact://) -->',
    '<link rel="stylesheet" href="' + u(ARTIFACT_LIB_PATHS.fontsCss) + '">',
    '<link rel="stylesheet" href="' + u(ARTIFACT_LIB_PATHS.gridjsCss) + '">',
    '<script src="' + u(ARTIFACT_LIB_PATHS.chart) + '"></scr' + 'ipt>',
    '<script src="' + u(ARTIFACT_LIB_PATHS.gridjs) + '"></scr' + 'ipt>',
    '<script src="' + u(ARTIFACT_LIB_PATHS.compat) + '"></scr' + 'ipt>',
    '<script src="' + u(ARTIFACT_LIB_PATHS.mermaid) + '"></scr' + 'ipt>',
    '<script src="' + u(ARTIFACT_LIB_PATHS.bridge) + '"></scr' + 'ipt>',
    ARTIFACT_BRIDGE_SHIM
  ].join('')
}

/** Prepend the artifact runtime without breaking the doctype: after <head> if present, else after the doctype. */
export function injectArtifactRuntime(html: string): string {
  if (html.includes('data-nimbus-artifact-runtime')) return html
  const head = /<head[^>]*>/i.exec(html)
  if (head) return html.slice(0, head.index + head[0].length) + artifactRuntimeHead() + html.slice(head.index + head[0].length)
  const doc = /<!doctype[^>]*>/i.exec(html)
  if (doc) return html.slice(0, doc.index + doc[0].length) + artifactRuntimeHead() + html.slice(doc.index + doc[0].length)
  return artifactRuntimeHead() + html
}

export interface ArtifactLibUsage { chart: boolean; gridjs: boolean; mermaid: boolean; fonts: boolean }
export function artifactLibsUsed(html: string): ArtifactLibUsage {
  const s = String(html || '')
  return {
    chart: /\bChart\b|chart\.js|chart\.umd|new\s+Chart\s*\(/i.test(s),
    gridjs: /\bGrid\b|gridjs|new\s+Grid\s*\(/i.test(s),
    mermaid: /mermaid/i.test(s),
    fonts: /(?:font-family|font)\s*:[^;}]*['"]?(?:Inter|JetBrains Mono|Source Serif 4)\b|['"](?:Inter|JetBrains Mono|Source Serif 4)['"]/i.test(s)
  }
}
