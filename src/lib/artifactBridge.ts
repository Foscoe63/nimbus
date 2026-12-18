// Artifact bridge: pages persist state through Nimbus instead of localStorage
// (blocked in sandboxed previews). The host injects this shim into artifact
// previews; pages opened elsewhere (Browser pane webview) should include the
// same snippet themselves — it then falls back to localStorage transparently.
import { useEffect, useRef, type RefObject } from 'react'
import { api } from './api'

export const ARTIFACT_BRIDGE_SHIM = `<script>
(function () {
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
})();
window.ArtifactStore = (function () {
  var seq = 0; var pending = {}; var available = null;
  window.addEventListener('message', function (e) {
    var d = e.data;
    if (d && d.__nimbusArtifact && d.type === 'response' && pending[d.id]) {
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
</scr` + `ipt>`

/** Prepend the shim without breaking the doctype: after <head> if present, else after the doctype. */
export function injectArtifactBridge(html: string): string {
  if (html.includes('window.ArtifactStore')) return html
  const head = /<head[^>]*>/i.exec(html)
  if (head) return html.slice(0, head.index + head[0].length) + ARTIFACT_BRIDGE_SHIM + html.slice(head.index + head[0].length)
  const doc = /<!doctype[^>]*>/i.exec(html)
  if (doc) return html.slice(0, doc.index + doc[0].length) + ARTIFACT_BRIDGE_SHIM + html.slice(doc.index + doc[0].length)
  return ARTIFACT_BRIDGE_SHIM + html
}

/** Folder id for KV storage from an artifact entry path (…/<folder>/index.html). */
export function kvIdForEntry(entryPath: string | undefined): string | undefined {
  if (!entryPath) return undefined
  const parts = entryPath.split('/').filter(Boolean)
  return parts.length >= 2 ? parts[parts.length - 2] : undefined
}

/**
 * Answer bridge requests from ONE artifact iframe. The artifact id comes from
 * host state (never from the page), and only messages whose source is exactly
 * that iframe's window are honored.
 */
export function useArtifactBridge(
  iframeRef: RefObject<HTMLIFrameElement | null>,
  kvId: string | undefined,
  onEvent?: (d: { type?: string; text?: string; selector?: string; [k: string]: unknown }) => void
): void {
  const eventRef = useRef(onEvent)
  eventRef.current = onEvent
  useEffect(() => {
    if (!kvId) return undefined
    const handler = (e: MessageEvent): void => {
      const frame = iframeRef.current
      if (!frame || e.source !== frame.contentWindow) return
      const d = e.data as { __nimbusArtifact?: boolean; type?: string; id?: number; op?: string; key?: string; value?: unknown; text?: string; selector?: string } | null
      if (!d || d.__nimbusArtifact !== true) return
      if (d.type !== 'request') { try { eventRef.current?.(d) } catch { /* listener error */ } return }
      if (typeof d.id !== 'number') return
      const reply = (value: unknown): void => {
        try { frame.contentWindow?.postMessage({ __nimbusArtifact: true, type: 'response', id: d.id, value }, '*') } catch { /* frame gone */ }
      }
      const key = String(d.key || '')
      try {
        if (d.op === 'get') void api.artifactKvGet(kvId, key).then(reply, () => reply(null))
        else if (d.op === 'set') void api.artifactKvSet(kvId, key, d.value).then(() => reply(true), () => reply(false))
        else if (d.op === 'delete') void api.artifactKvDelete(kvId, key).then((v) => reply(v), () => reply(false))
        else if (d.op === 'keys') void api.artifactKvKeys(kvId).then(reply, () => reply([]))
        else if (d.op === 'notify') { const v = d.value as { title?: string; body?: string } | null; void api.notify(String(v?.title || 'Nimbus'), String(v?.body || '')).catch(() => undefined); reply(true) }
        else if (d.op === 'open') { const v = d.value as { url?: string } | null; const u = String(v?.url || ''); if (/^(https?:|mailto:)/i.test(u)) void api.openExternal(u).catch(() => undefined); reply(true) }
        else reply(null)
      } catch { reply(null) }
    }
    window.addEventListener('message', handler)
    return () => window.removeEventListener('message', handler)
  }, [iframeRef, kvId])
}