---
name: artifact-api
description: Reference for the in-page APIs of Nimbus live artifacts (window.NimbusArtifacts db/files/assets/messages/permissions/sample, window.ArtifactStore) and the preloaded offline Chart.js, Grid.js and Mermaid libraries and fonts. Use before writing or changing an artifact page that needs persistence, queries, uploads, permissions, AI completions, charts, tables or diagrams.
---
# Nimbus artifact page APIs

All APIs are auto-injected into artifact previews before your scripts run. Never add CDN, script, link or webfont tags: CreateArtifact/UpdateArtifact reject external URLs.

## Persistence
- `window.ArtifactStore`: `get/set/remove/keys`, stored per artifact. Falls back to localStorage in the Browser pane. Prefer it over raw localStorage.
- `window.NimbusArtifacts.db`:
  - `db.collection(name)`: CRUD plus query builders: `.where(field, op, value)` with ops `==, !=, <, <=, >, >=, in, not-in, array-contains, array-contains-any`; `.orderBy(field, 'asc'|'desc')`; `.limit/.limitToLast/.offset/.search`; `.get()` returns rows; `.onSnapshot(handler)` returns an unsubscribe function.
  - `doc(id).get/set/update/delete/onSnapshot`.
  - `db.batch` / `db.transaction`: up to 500 ops, per-op results.
  - Sentinels: `db.increment(n)`, `deleteField()`.
  - History: `db.diff({from,to})`, `db.restoreCheckpoint({historyId|at})`.

## Files, assets, messages
- Files under `data/` (needs user permission); `projectFiles.list/read` for read-only `project/` sources.
- `assets.upload(blob,{type})/list/delete`: blobs served from the preview origin (images, audio, video, fonts, pdf, zip, text; 32MB max, SVG 2MB). URLs work in img, font CSS and AJAX.
- `messages.send(text)` sends a message to the agent (e.g. a button click or comment). The agent reads them with the artifact-messages tool.
- `download()` saves a file for the user.

## Permissions and AI
- `permissions.request(capability)` / `state` / `list`. Capabilities: files.read, files.write, notify/notifications, clipboard, camera, microphone, geolocation, midi, speech, screenshare, motion.
- `sample(promptOrTurns, {images, modelTier, model, effort, onText, signal})` (also `window.sample`) returns an AI completion from the page.

## Preloaded offline libraries and fonts
- `window.Chart` (Chart.js 4): `new Chart(canvas, {type, data, options})`.
- `window.Grid` or `window.gridjs.Grid` (Grid.js 6 + theme CSS): `new Grid({columns, data}).render(el)`.
- `window.mermaid` (Mermaid 13): `mermaid.initialize({startOnLoad:false})` then `await mermaid.render(id, code)`, or `<pre class="mermaid">text</pre>`.
- `window.NimbusArtifacts.loadLibrary("chart"|"gridjs"|"mermaid")` loads one on demand.
- Fonts via `font-family: Inter / "JetBrains Mono" / "Source Serif 4"` (@font-face preloaded).
