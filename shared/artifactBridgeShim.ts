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

  // NimbusArtifacts runtime: persistent DB (query builders, doc refs, snapshots, transactions, diff/restore),
  // data/ + read-only project/ files, blob assets, messages, capabilities/permissions and AI sample().
  window.NimbusArtifacts = (function () {
    var seq = 0; var pending = {};
    var subSeq = 0; var subs = {}; var subCount = 0; var SUB_CAP = 32;
    var sampleCbs = {};
    var CAPABILITIES = ['files.read', 'files.write', 'notify', 'notifications', 'clipboard', 'camera', 'microphone', 'geolocation', 'midi', 'speech', 'screenshare', 'motion'];
    window.addEventListener('message', function (e) {
      var d = e.data;
      if (!d || d.__nimbusArtifact !== true) return;
      if (d.runtime && d.type === 'snapshot') {
        var s = subs[d.subId]; if (!s) return;
        if (d.error) { if (s.onError) { try { s.onError(new Error(String(d.error))); } catch (err) {} } return; }
        try { if (s.kind === 'doc') s.cb(d.value); else s.cb(d.rows || [], { count: (d.rows || []).length }); } catch (err) {}
        return;
      }
      if (d.runtime && d.type === 'sample-event') {
        var entry = sampleCbs[d.requestId]; if (!entry) return;
        var ev = d.event || {};
        if (ev.type === 'delta' && entry.onText) { try { entry.onText(String(ev.content || '')); } catch (err) {} }
        return;
      }
      if (d.type === 'response' && d.runtime && pending[d.id]) {
        var p = pending[d.id]; delete pending[d.id];
        if (d.error) p.reject(new Error(String(d.error))); else p.resolve(d.value);
      }
    });
    function req(op, payload, timeoutMs) {
      return new Promise(function (resolve, reject) {
        var id = ++seq; pending[id] = { resolve: resolve, reject: reject };
        try { parent.postMessage({ __nimbusArtifact: true, runtime: true, type: 'request', id: id, op: op, payload: payload || {} }, '*'); }
        catch (err) { delete pending[id]; reject(err); return; }
        setTimeout(function () { if (pending[id]) { delete pending[id]; reject(new Error('NimbusArtifacts request timed out: ' + op)); } }, timeoutMs || 60000);
      });
    }
    function notifyOp(op, payload) {
      try { parent.postMessage({ __nimbusArtifact: true, runtime: true, type: 'request', id: 0, op: op, payload: payload || {} }, '*'); } catch (err) {}
    }

    // ---- query builder + doc references ----
    function normalizeWhereArg(a, b, c) {
      if (a && typeof a === 'object' && !Array.isArray(a) && a.field !== undefined && a.op !== undefined) return { field: String(a.field), op: String(a.op), value: a.value };
      return { field: String(a), op: String(b), value: c };
    }
    function makeQuery(name, spec) {
      spec = spec || {};
      function cloneWith(extra) {
        var next = { where: (spec.where || []).slice(), orderBy: (spec.orderBy || []).slice(), limit: spec.limit, limitToLast: spec.limitToLast, offset: spec.offset, search: spec.search };
        for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) next[k] = extra[k];
        return makeQuery(name, next);
      }
      function payloadSpec() {
        var out = { collection: name, where: spec.where || [], orderBy: spec.orderBy || [] };
        if (spec.limit !== undefined) out.limit = spec.limit;
        if (spec.limitToLast !== undefined) out.limitToLast = spec.limitToLast;
        if (spec.offset !== undefined) out.offset = spec.offset;
        if (spec.search !== undefined) out.search = spec.search;
        return out;
      }
      function subscribe(kind, cb, onError) {
        if (typeof cb !== 'function') throw new Error('onSnapshot(handler) requires a function');
        if (subCount >= SUB_CAP) throw new Error('Subscription limit reached (max ' + SUB_CAP + ' per artifact).');
        var subId = 's' + (++subSeq);
        subs[subId] = { cb: cb, onError: onError || null, kind: kind };
        subCount++;
        notifyOp('db.subscribe', { subId: subId, kind: kind, collection: name, spec: payloadSpec() });
        var active = true;
        return function unsubscribe() {
          if (!active) return; active = false;
          if (subs[subId]) { delete subs[subId]; subCount--; }
          notifyOp('db.unsubscribe', { subId: subId });
        };
      }
      var q = {
        where: function (field, op, value) {
          var f = normalizeWhereArg(field, op, value);
          var ws = (spec.where || []).slice(); ws.push(f);
          return cloneWith({ where: ws });
        },
        orderBy: function (field, dir) {
          var os = (spec.orderBy || []).slice(); os.push({ field: String(field), dir: dir === 'desc' ? 'desc' : 'asc' });
          return cloneWith({ orderBy: os });
        },
        limit: function (n) { return cloneWith({ limit: n, limitToLast: undefined }); },
        limitToLast: function (n) { return cloneWith({ limitToLast: n, limit: undefined }); },
        offset: function (n) { return cloneWith({ offset: n }); },
        search: function (text) { return cloneWith({ search: String(text || '') }); },
        get: function () { return req('db.query', { collection: name, spec: payloadSpec() }).then(function (res) { return (res && res.rows) || []; }); },
        values: function () { return q.get().then(function (rows) { return rows.map(function (r) { return r.value; }); }); },
        getMeta: function () { return req('db.query', { collection: name, spec: payloadSpec() }); },
        count: function () { return req('db.query', { collection: name, spec: payloadSpec() }).then(function (res) { return res && typeof res.total === 'number' ? res.total : ((res && res.rows) || []).length; }); },
        onSnapshot: function (cb, onError) { return subscribe('query', cb, onError); }
      };
      return q;
    }
    function makeDoc(name, id) {
      if (id === undefined || id === null || String(id) === '') throw new Error('doc(id) requires a document id');
      var docId = String(id);
      return {
        id: docId, collection: name,
        get: function () { return req('db.get', { collection: name, id: docId }); },
        set: function (value, opts) { return req('db.set', { collection: name, id: docId, value: value, merge: !!(opts && opts.merge) }); },
        put: function (value) { return req('db.put', { collection: name, id: docId, value: value }); },
        update: function (patch) { return req('db.update', { collection: name, id: docId, patch: patch }); },
        delete: function () { return req('db.delete', { collection: name, id: docId }); },
        remove: function () { return req('db.delete', { collection: name, id: docId }); },
        onSnapshot: function (cb, onError) {
          if (typeof cb !== 'function') throw new Error('onSnapshot(handler) requires a function');
          if (subCount >= SUB_CAP) throw new Error('Subscription limit reached (max ' + SUB_CAP + ' per artifact).');
          var subId = 's' + (++subSeq);
          subs[subId] = { cb: cb, onError: onError || null, kind: 'doc' };
          subCount++;
          notifyOp('db.subscribe', { subId: subId, kind: 'doc', collection: name, id: docId });
          var active = true;
          return function unsubscribe() {
            if (!active) return; active = false;
            if (subs[subId]) { delete subs[subId]; subCount--; }
            notifyOp('db.unsubscribe', { subId: subId });
          };
        }
      };
    }
    function collection(name) {
      if (!name) throw new Error('collection(name) is required');
      var base = makeQuery(name, {});
      return {
        name: name,
        where: base.where, orderBy: base.orderBy, limit: base.limit, limitToLast: base.limitToLast, offset: base.offset, search: base.search,
        get: function (id) { if (id === undefined || id === null) return base.get(); return makeDoc(name, id).get(); },
        getMeta: base.getMeta,
        doc: function (id) { return makeDoc(name, id); },
        list: function () { return req('db.list', { collection: name }); },
        all: function () { return req('db.list', { collection: name }).then(function (rows) { return rows.map(function (r) { return r.value; }); }); },
        put: function (id, value) { return req('db.put', { collection: name, id: id, value: value }); },
        add: function (value) { return req('db.add', { collection: name, value: value }).then(function (r) { return r.id; }); },
        delete: function (id) { return req('db.delete', { collection: name, id: id }); },
        remove: function (id) { return req('db.delete', { collection: name, id: id }); },
        clear: function () { return req('db.clear', { collection: name }); },
        history: function (id) { return req('db.history', { collection: name, id: id || '' }); },
        onSnapshot: base.onSnapshot
      };
    }
    function buildQuerySpec(name, spec) {
      spec = spec || {};
      var q = makeQuery(name, {});
      var ws = spec.where || spec.filters || [];
      for (var i = 0; i < ws.length; i++) {
        var w = ws[i];
        if (Array.isArray(w)) q = q.where(w[0], w[1], w[2]);
        else if (w && typeof w === 'object') q = q.where(w.field, w.op, w.value);
      }
      var ob = spec.orderBy;
      if (ob) {
        var list = Array.isArray(ob) ? ob : [ob];
        for (var j = 0; j < list.length; j++) {
          var o = list[j];
          if (Array.isArray(o)) q = q.orderBy(o[0], o[1]);
          else if (typeof o === 'string') q = q.orderBy(o, 'asc');
          else if (o && typeof o === 'object') q = q.orderBy(o.field, o.dir || o.direction || 'asc');
        }
      }
      if (spec.limit !== undefined && spec.limit !== null) q = q.limit(spec.limit);
      if (spec.limitToLast !== undefined && spec.limitToLast !== null) q = q.limitToLast(spec.limitToLast);
      if (spec.offset !== undefined && spec.offset !== null) q = q.offset(spec.offset);
      if (spec.search !== undefined && spec.search !== null) q = q.search(spec.search);
      return q;
    }
    function runTx(opsOrFn) {
      if (typeof opsOrFn === 'function') {
        var ops = [];
        var tx = {
          put: function (c, id, v) { ops.push({ op: 'put', collection: c, id: id, value: v }); return tx; },
          set: function (c, id, v, o) { ops.push({ op: 'set', collection: c, id: id, value: v, merge: !!(o && o.merge) }); return tx; },
          update: function (c, id, patch) { ops.push({ op: 'update', collection: c, id: id, value: patch }); return tx; },
          add: function (c, v) { ops.push({ op: 'add', collection: c, value: v }); return tx; },
          delete: function (c, id) { ops.push({ op: 'delete', collection: c, id: id }); return tx; },
          clear: function (c) { ops.push({ op: 'clear', collection: c }); return tx; }
        };
        var ret = opsOrFn(tx);
        if (ret && typeof ret.then === 'function') return ret.then(function () { return req('db.tx', { ops: ops }); });
        return req('db.tx', { ops: ops });
      }
      return req('db.tx', { ops: Array.isArray(opsOrFn) ? opsOrFn : [] });
    }
    var db = {
      collection: collection,
      doc: function (name, id) { return makeDoc(name, id); },
      query: function (name, spec) { return buildQuerySpec(name, spec || {}); },
      list: function (name) { return collection(name).list(); },
      get: function (name, id) { return collection(name).get(id); },
      put: function (name, id, value) { return collection(name).put(id, value); },
      add: function (name, value) { return collection(name).add(value); },
      set: function (name, id, value, opts) { return makeDoc(name, id).set(value, opts); },
      update: function (name, id, patch) { return makeDoc(name, id).update(patch); },
      delete: function (name, id) { return collection(name).delete(id); },
      remove: function (name, id) { return collection(name).remove(id); },
      clear: function (name) { return collection(name).clear(); },
      increment: function (n) { if (typeof n !== 'number' || !isFinite(n)) throw new Error('increment(delta) requires a finite number'); var o = {}; o.__nimbusIncrement = n; return o; },
      deleteField: function () { var o = {}; o.__nimbusDelete = true; return o; },
      batch: function (ops) { return req('db.tx', { ops: Array.isArray(ops) ? ops : [] }); },
      transaction: runTx,
      runTransaction: runTx,
      history: function (name, id) { return req('db.history', { collection: name || '', id: id || '' }); },
      restore: function (historyId) { return req('db.restore', { historyId: historyId }); },
      diff: function (opts) { return req('db.diff', opts || {}); },
      restoreCheckpoint: function (opts) { return req('db.restoreCheckpoint', opts || {}); }
    };

    // ---- files (data/ + read-only project/) ----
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
    var projectFiles = {
      list: function () { return filesCall('project.list', {}); },
      read: function (path) { return filesCall('project.read', { path: path }); }
    };

    // ---- messages ----
    var messages = {
      send: function (text, anchor) { return req('messages.add', { text: text, anchor: anchor || '' }); },
      add: function (text, anchor) { return req('messages.add', { text: text, anchor: anchor || '' }); },
      list: function (unreadOnly) { return req('messages.list', { unreadOnly: !!unreadOnly }); },
      markRead: function (ids) { return req('messages.markRead', { ids: ids || [] }); }
    };

    // ---- blob assets ----
    function bytesToBase64(bytes) {
      var bin = ''; var CH = 0x8000;
      for (var i = 0; i < bytes.length; i += CH) {
        var sub = bytes.subarray ? bytes.subarray(i, i + CH) : bytes.slice(i, i + CH);
        bin += String.fromCharCode.apply(null, Array.prototype.slice.call(sub));
      }
      try { return btoa(bin); } catch (e) { throw new Error('Failed to encode binary data'); }
    }
    function assetUrl(meta) {
      try {
        var loc = window.location || {};
        var proto = loc.protocol || '';
        if (proto === 'nimbus-artifact:' && (loc.hostname === 'preview' || loc.host === 'preview')) {
          var origin = loc.origin && loc.origin !== 'null' ? loc.origin : (proto + '//preview');
          var segs = String(loc.pathname || '').split('/').filter(function (x) { return !!x; });
          var token = segs[0] || '';
          if (!token) return '';
          return String(origin).replace(/\\/+$/, '') + '/' + encodeURIComponent(token) + '/assets/' + encodeURIComponent(meta.id) + '/' + encodeURIComponent(meta.name || 'asset');
        }
      } catch (e) {}
      return '';
    }
    var assets = {
      upload: function (blobOrFile, opts) {
        opts = opts || {};
        function toBase64(ab) { return bytesToBase64(new Uint8Array(ab)); }
        function readData() {
          if (typeof blobOrFile === 'string') {
            if (blobOrFile.indexOf('data:') === 0) return Promise.resolve(blobOrFile);
            return Promise.resolve('data:' + (opts.type || 'application/octet-stream') + ';base64,' + blobOrFile);
          }
          if (blobOrFile && typeof blobOrFile.arrayBuffer === 'function') {
            return blobOrFile.arrayBuffer().then(function (ab) {
              return 'data:' + (opts.type || blobOrFile.type || 'application/octet-stream') + ';base64,' + toBase64(ab);
            });
          }
          if (Object.prototype.toString.call(blobOrFile) === '[object ArrayBuffer]') {
            return Promise.resolve('data:' + (opts.type || 'image/png') + ';base64,' + toBase64(blobOrFile));
          }
          if (blobOrFile && blobOrFile.buffer && Object.prototype.toString.call(blobOrFile.buffer) === '[object ArrayBuffer]') {
            var off = blobOrFile.byteOffset || 0; var len = blobOrFile.byteLength || 0;
            return Promise.resolve('data:' + (opts.type || 'application/octet-stream') + ';base64,' + toBase64(blobOrFile.buffer.slice(off, off + len)));
          }
          return Promise.reject(new Error('assets.upload expects a Blob, File, ArrayBuffer, typed array, base64 string or data URL'));
        }
        return readData().then(function (dataUrl) {
          var type = opts.type || (blobOrFile && blobOrFile.type) || '';
          var name = opts.name || (blobOrFile && blobOrFile.name) || 'asset';
          return req('assets.upload', { name: name, type: type, data: dataUrl }, 120000);
        }).then(function (meta) {
          var url = assetUrl(meta);
          if (!url && blobOrFile && typeof blobOrFile !== 'string' && typeof URL !== 'undefined' && URL.createObjectURL) {
            try { url = URL.createObjectURL(blobOrFile); } catch (e) {}
          }
          return { id: meta.id, name: meta.name, type: meta.type, size: meta.size, url: url, createdAt: meta.createdAt };
        });
      },
      list: function () {
        return req('assets.list', {}).then(function (list) {
          return (list || []).map(function (m) { return { id: m.id, name: m.name, type: m.type, size: m.size, createdAt: m.createdAt, url: assetUrl(m) }; });
        });
      },
      delete: function (idOrUrl) { return req('assets.delete', { id: String(idOrUrl || '') }); },
      remove: function (idOrUrl) { return req('assets.delete', { id: String(idOrUrl || '') }); },
      url: function (meta) { return assetUrl(meta); }
    };

    // ---- capabilities / device permissions ----
    function requestCap(capability) { return req('permission', { capability: String(capability || '') }); }
    function capHelper(cap) { return function () { return requestCap(cap); }; }
    var permissions = {
      request: requestCap,
      state: function (capability) { return req('permission.state', { capability: String(capability || '') }); },
      list: function () { return req('permission.list', {}); },
      manage: function () { return req('permission.list', {}); },
      isSupported: function (capability) { return CAPABILITIES.indexOf(String(capability || '')) >= 0; },
      camera: capHelper('camera'),
      microphone: capHelper('microphone'),
      geolocation: capHelper('geolocation'),
      midi: capHelper('midi'),
      speech: capHelper('speech'),
      screenshare: capHelper('screenshare'),
      motion: capHelper('motion'),
      notifications: capHelper('notifications')
    };

    // ---- AI sample() ----
    function convertImage(img, index) {
      if (typeof img === 'string') {
        if (img.indexOf('data:image/') === 0) return Promise.resolve(img);
        return Promise.reject(new Error('sample() images[' + index + '] must be a data URL, Blob/File or ArrayBuffer'));
      }
      if (img && typeof img.arrayBuffer === 'function') {
        return img.arrayBuffer().then(function (ab) {
          var mime = img.type || 'image/png';
          return 'data:' + mime + ';base64,' + bytesToBase64(new Uint8Array(ab));
        });
      }
      if (Object.prototype.toString.call(img) === '[object ArrayBuffer]') {
        return Promise.resolve('data:image/png;base64,' + bytesToBase64(new Uint8Array(img)));
      }
      if (img && img.buffer && Object.prototype.toString.call(img.buffer) === '[object ArrayBuffer]') {
        var off = img.byteOffset || 0; var len = img.byteLength || 0;
        return Promise.resolve('data:' + (img.type || 'image/png') + ';base64,' + bytesToBase64(new Uint8Array(img.buffer, off, len)));
      }
      return Promise.reject(new Error('sample() images[' + index + '] must be a data URL, Blob/File or ArrayBuffer'));
    }
    function convertImages(images) {
      if (images === undefined || images === null) return Promise.resolve([]);
      if (!Array.isArray(images)) return Promise.reject(new Error('sample() images must be an array'));
      return Promise.all(images.map(convertImage));
    }
    function sample(promptOrTurns, opts) {
      opts = opts || {};
      var turns;
      if (typeof promptOrTurns === 'string') turns = [{ role: 'user', content: promptOrTurns }];
      else if (Array.isArray(promptOrTurns)) turns = promptOrTurns;
      else return Promise.reject(new Error('sample(promptOrTurns) expects a prompt string or an array of { role, content } turns'));
      var requestId = 'sp' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8) + (++seq);
      var onText = typeof opts.onText === 'function' ? opts.onText : null;
      var signal = opts.signal;
      return new Promise(function (resolve, reject) {
        var settled = false;
        var timer = setTimeout(function () {
          if (settled) return; settled = true; delete sampleCbs[requestId];
          reject(new Error('NimbusArtifacts.sample timed out'));
        }, 300000);
        sampleCbs[requestId] = { onText: onText };
        function cleanup() {
          clearTimeout(timer);
          delete sampleCbs[requestId];
          if (signal) { try { signal.removeEventListener('abort', onAbort); } catch (e) {} }
        }
        function onAbort() {
          if (settled) return; settled = true; cleanup();
          notifyOp('sample.cancel', { requestId: requestId });
          var err = new Error('Sample request cancelled'); err.name = 'AbortError'; reject(err);
        }
        if (signal) {
          if (signal.aborted) { onAbort(); return; }
          try { signal.addEventListener('abort', onAbort, { once: true }); } catch (e) {}
        }
        convertImages(opts.images).then(function (dataUrls) {
          if (settled) return;
          var payload = {
            requestId: requestId, turns: turns, images: dataUrls, modelTier: opts.modelTier || '', model: opts.model || '',
            effort: opts.effort || '', fast: !!opts.fast, cache: opts.cache !== false
          };
          if (opts.tools !== undefined) payload.tools = opts.tools;
          return req('sample', payload, 300000).then(function (res) {
            if (settled) return; settled = true; cleanup();
            var text = typeof res === 'string' ? res : (res && typeof res.text === 'string' ? res.text : '');
            resolve(text);
          });
        }).catch(function (err) {
          if (settled) return; settled = true; cleanup(); reject(err);
        });
      });
    }

    function download(filename, content, mime) {
      var blob = new Blob([content == null ? '' : String(content)], { type: mime || 'application/octet-stream' });
      var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename || 'download.txt';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 3000);
    }
    var api = {
      info: function () { return req('info', {}); },
      db: db, collection: collection, query: function (name, spec) { return db.query(name, spec); },
      files: files, projectFiles: projectFiles, assets: assets, messages: messages, permissions: permissions,
      requestPermission: requestCap,
      sample: sample,
      capabilities: CAPABILITIES.slice(),
      download: download,
      onMessage: function (cb) {
        window.addEventListener('message', function (e) {
          var d = e.data;
          if (d && d.__nimbusArtifact && d.type === 'artifact-message') { try { cb(d.message); } catch (err) {} }
        });
      }
    };
    try { window.sample = sample; } catch (e) {}
    return api;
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
