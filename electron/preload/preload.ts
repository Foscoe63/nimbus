import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { NimbusApi } from '../../src/types/preload'
import type { SideSessionEventPayload } from '../../shared/types'
import type { MenuAction } from '../../shared/shortcuts'
import { layoutBridge } from './layout'
import { devicesApi } from './devices'
import { watchApi } from './watch'
import { artifactLibsApi } from './artifactLibs'
import { artifactsRuntimeApi } from './artifactsRuntime'
import { projectFilesApi } from './projectFiles'

const uid = (): string => Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
const invoke = <T = unknown>(channel: string, ...args: unknown[]): Promise<T> => ipcRenderer.invoke(channel, ...args) as Promise<T>

function subscribe<A extends unknown[]>(channel: string, cb: (...args: A) => void): () => void {
  const handler = (_e: IpcRendererEvent, ...args: unknown[]): void => cb(...(args as A))
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

// Menu actions can arrive before React has subscribed (deep links on cold start, quick-submit while the window
// loads). Buffer them until the first listener appears, then flush.
const menuListeners = new Set<(a: MenuAction) => void>()
const menuBuffer: MenuAction[] = []
ipcRenderer.on('menu:action', (_e, a: MenuAction) => {
  if (menuListeners.size === 0) { menuBuffer.push(a); return }
  for (const l of Array.from(menuListeners)) l(a)
})

const extensionRequestListeners = new Set<(req: import('../../shared/types').ExtensionInstallRequest) => void>()
const extensionRequestBuffer: import('../../shared/types').ExtensionInstallRequest[] = []
ipcRenderer.on('extension:install-request', (_e, req) => {
  if (extensionRequestListeners.size === 0) { extensionRequestBuffer.push(req); return }
  for (const l of Array.from(extensionRequestListeners)) l(req)
})

const api: NimbusApi = {
  ...artifactLibsApi,
  ...artifactsRuntimeApi,
  ...projectFilesApi,
  // ---- config / data ----
  getConfig: () => invoke('config:get'),
  saveConfig: (cfg) => invoke('config:set', cfg),
  getConversations: () => invoke('conversations:get'),
  upsertConversation: (conv) => invoke('conversations:upsert', conv),
  deleteConversation: (id) => invoke('conversations:delete', id),
  clearConversations: () => invoke('conversations:clear'),
  getProjects: () => invoke('projects:get'),
  upsertProject: (p) => invoke('projects:upsert', p),
  deleteProject: (id) => invoke('projects:delete', id),
  onConfigUpdated: (cb) => subscribe('config:updated', cb),
  onConversationsChanged: (cb) => subscribe('conversations:changed', () => cb()),
  onSideSessionEvent: (cb) => subscribe<[SideSessionEventPayload]>('side-session:event', (p) => cb(p)),

  // ---- providers / chat ----
  listModels: (id, cfg) => invoke('models:list', id, cfg),
  checkProvider: (id, cfg) => invoke('provider:check', id, cfg),
  mlxStatus: () => invoke('mlx:status'),
  mlxLocations: (patch) => invoke('mlx:locations', patch),
  mlxSearch: (query) => invoke('mlx:search', query),
  mlxDownload: (repo) => invoke('mlx:download', repo),
  mlxInstall: () => invoke('mlx:install'),
  mlxLoaded: () => invoke('mlx:loaded'),
  mlxUnload: () => invoke('mlx:unload'),
  onMlxProgress: (cb) => subscribe('mlx:progress', cb),
  sendChat: (req, onChunk) => {
    const id = uid()
    const handler = (_e: IpcRendererEvent, msg: { id: string; chunk: Parameters<typeof onChunk>[0] }): void => {
      if (!msg || msg.id !== id) return
      onChunk(msg.chunk)
      // Unsubscribe only once the terminal chunk has actually been delivered. Removing the listener when the
      // invoke promise settles races with queued 'chat:chunk' messages: the invoke reply can overtake
      // chunks still waiting to be dispatched in the renderer, silently dropping everything after the first delta.
      if (msg.chunk && (msg.chunk.type === 'done' || msg.chunk.type === 'error')) ipcRenderer.removeListener('chat:chunk', handler)
    }
    ipcRenderer.on('chat:chunk', handler)
    ipcRenderer
      .invoke('chat:stream', { ...req, requestId: id })
      .catch(() => ipcRenderer.removeListener('chat:chunk', handler))
      // Safety net for a stream that ends without a terminal chunk; normally the handler removes itself above.
      .finally(() => setTimeout(() => ipcRenderer.removeListener('chat:chunk', handler), 5000))
    return () => { void ipcRenderer.invoke('chat:abort', id) }
  },

  // ---- agent ----
  agentRun: (req, onEvent) => {
    const handler = (_e: IpcRendererEvent, msg: { runId: string; event: Parameters<typeof onEvent>[0] }): void => {
      if (!msg || msg.runId !== req.runId) return
      onEvent(msg.event)
      // Same unsubscribe race as sendChat: only drop the listener after the terminal event is delivered.
      if (msg.event && msg.event.type === 'done') ipcRenderer.removeListener('agent:event', handler)
    }
    ipcRenderer.on('agent:event', handler)
    ipcRenderer
      .invoke('agent:run', req)
      .catch((err: unknown) => {
        onEvent({ type: 'error', error: String(err instanceof Error ? err.message : err) })
        onEvent({ type: 'done', reason: 'error' })
        ipcRenderer.removeListener('agent:event', handler)
      })
      .finally(() => setTimeout(() => ipcRenderer.removeListener('agent:event', handler), 5000))
    return () => { void ipcRenderer.invoke('agent:abort', req.runId) }
  },
  abortAgent: (runId) => invoke('agent:abort', runId),
  respondPermission: (id, decision) => invoke('agent:permission', id, decision),
  respondQuestion: (id, answers) => invoke('agent:question', id, answers),
  respondPlan: (id, decision, feedback) => invoke('agent:plan', id, decision, feedback),
  setPlanMode: (runId, on) => invoke('agent:plan-mode', runId, on),
  stopTask: (runId, taskId) => invoke('agent:stop-task', runId, taskId),
  sendToAgent: (runId, to, message) => invoke('agent:send', runId, to, message),
  agentsList: (cwd) => invoke('agents:list', cwd),

  // ---- OS integration ----
  pickFolder: () => invoke('dialog:pick-folder'),
  pickFiles: (opts) => invoke('dialog:pick-files', opts),
  revealPath: (p) => invoke('fs:reveal', p),
  openExternal: (url) => invoke('shell:open-external', url),
  onBrowserOpenUrl: (cb) => subscribe('browser:open-url', cb),
  listDir: (dir) => invoke('fs:list-dir', dir),
  readTextFile: (p, maxBytes) => invoke('fs:read-text', p, maxBytes),
  saveTextFile: (name, content) => invoke('fs:save-text', name, content),
  revealDataFolder: () => invoke('app:reveal-data'),
  getAppInfo: () => invoke('app:info'),
  storageUsage: () => invoke('app:storage-usage'),
  exportData: (kind) => invoke('app:export', kind),
  resetAppData: () => invoke('app:reset-data'),
  relaunch: () => invoke('app:relaunch'),
  notify: (title, body, opts) => invoke('app:notify', title, body, opts),
  checkpointPending: (conv, keys) => invoke('checkpoint:pending', conv, keys),
  checkpointRestore: (conv, keys) => invoke('checkpoint:restore', conv, keys),
  windowAction: (a) => invoke('window:action', a),
  windowPopoutSession: (id) => invoke('window:popout-session', id),
  quickSubmit: (prompt, file, image) => invoke('quick:submit', prompt, file, image),
  quickScreenshot: () => invoke('quick:screenshot'),
  chromeStatus: () => invoke('chrome:status'),
  chromeOpenExtension: () => invoke('chrome:open-extension'),
  computerAllowedApps: () => invoke('computer:allowed-apps'),
  computerAllowFrontApp: () => invoke('computer:allow-front-app'),
  computerRemoveAllowedApp: (id) => invoke('computer:remove-allowed-app', id),
  outputStylesList: () => invoke('output-styles:list'),
  cleanupPreview: () => invoke('cleanup:preview'),
  cleanupRun: () => invoke('cleanup:run'),
  dictationToggle: () => invoke('dictation:toggle'),
  dictationClose: () => invoke('dictation:close'),
  dictationInsert: (text) => invoke('dictation:insert', text),
  designSystemsList: () => invoke('design-systems:list'),
  designSystemsAdd: (folder) => invoke('design-systems:add', folder),
  designSystemsUpdate: (id, folder) => invoke('design-systems:update', id, folder),
  designSystemsRemove: (id) => invoke('design-systems:remove', id),
  designSystemsSetDefault: (id) => invoke('design-systems:set-default', id),
  backupExport: () => invoke('app:backup-export'),
  backupImport: (mode) => invoke('app:backup-import', mode),
  importCliSessions: () => invoke('app:import-cli-sessions'),
  quickClose: () => invoke('quick:close'),
  quickFrontFile: () => invoke('quick:front-file'),
  searchChats: (q, limit) => invoke('search:chats', q, limit),
  searchFiles: (root, q, limit) => invoke('search:files', root, q, limit),
  attachmentsFromPaths: (paths) => invoke('files:attachments-from-paths', paths),
  quickActionStatus: () => invoke('quick-action:status'),
  quickActionInstall: () => invoke('quick-action:install'),
  spotlightSync: () => invoke('spotlight:sync'),

  // ---- menu / deep links ----
  onMenuAction: (cb) => {
    menuListeners.add(cb)
    if (menuBuffer.length) {
      const pending = menuBuffer.splice(0)
      // deliver asynchronously so the caller finishes subscribing first
      queueMicrotask(() => { for (const a of pending) cb(a) })
    }
    return () => { menuListeners.delete(cb) }
  },
  reportUiState: (s) => invoke('ui:state', s),

  // ---- git ----
  gitStatus: (cwd) => invoke('git:status', cwd),
  gitDiff: (cwd, file, staged) => invoke('git:diff', cwd, file, staged),
  gitCreateWorktree: (cwd, branch, location) => invoke('git:worktree', cwd, branch, location),
  createPullRequest: (cwd, title, body, draft) => invoke('git:pr', cwd, title, body, draft),

  // ---- terminal ----
  termOpen: (opts) => invoke('term:open', opts),
  termWrite: (id, data) => invoke('term:write', id, data),
  termResize: (id, cols, rows) => invoke('term:resize', id, cols, rows),
  termClose: (id) => invoke('term:close', id),
  onTermData: (cb) => subscribe('term:data', cb),
  onTermExit: (cb) => subscribe('term:exit', cb),

  // ---- MCP / skills ----
  mcpList: () => invoke('mcp:list'),
  mcpApply: (servers) => invoke('mcp:apply', servers),
  skillsList: () => invoke('skills:list'),
  openSkillsFolder: () => invoke('skills:open-folder'),
  deleteSkill: (p) => invoke('skills:delete', p),
  createSkill: (input) => invoke('skills:create', input),
  importSkill: () => invoke('skills:import'),
  pluginsList: () => invoke('plugins:list'),
  pluginsSetEnabled: (ids) => invoke('plugins:set-enabled', ids),
  pluginCommand: (text) => invoke('plugins:command', text),
  pluginCheck: (target) => invoke('plugins:check', target),
  pluginMigrate: (target) => invoke('plugins:migrate', target),
  openPluginsFolder: () => invoke('plugins:open-folder'),
  modsList: () => invoke('mods:list'),
  modsInfo: () => invoke('mods:info'),
  modsSetEnabled: (name, on) => invoke('mods:set-enabled', name, on),
  modsSession: (s) => invoke('mods:session', s),
  modsRender: (component, requestId, props) => invoke('mods:render', component, requestId, props),
  modsPress: (a) => invoke('mods:press', a),
  modsClosePane: (id) => invoke('mods:close-pane', id),
  modsCommand: (plugin, name, args) => invoke('mods:command', plugin, name, args),
  modsAskAnswer: (id, answer) => invoke('mods:ask-answer', id, answer),
  modsPickInstall: () => invoke('mods:pick-install'),
  modsCreate: (spec) => invoke('mods:create', spec),
  modsReload: (name) => invoke('mods:reload', name),
  modsReveal: (name) => invoke('mods:reveal', name),
  modsExport: (name) => invoke('mods:export', name),
  modsPort: (name) => invoke('mods:port', name),
  modsMigrate: (name) => invoke('mods:migrate', name),
  modsPublish: (name) => invoke('mods:publish', name),
  modsRemove: (name) => invoke('mods:remove', name),
  onModsDirty: (cb) => subscribe('mods:dirty', cb),
  onModsToast: (cb) => subscribe('mods:toast', cb),
  onModsLog: (cb) => subscribe('mods:log', cb),
  onModsAsk: (cb) => subscribe('mods:ask', cb),
  onModsOpenPane: (cb) => subscribe('mods:openPane', cb),
  onModsPrefill: (cb) => subscribe('mods:prefill', cb),
  onModsSendPrompt: (cb) => subscribe('mods:sendPrompt', cb),
  onModsSuggest: (cb) => subscribe('mods:suggest', cb),
  modsPromptBox: (detail) => invoke('mods:prompt-box', detail),
  sshTest: (host) => invoke('ssh:test', host),
  osPermissions: () => invoke('os:permissions'),
  coworkApply: (sessionId) => invoke('cowork:apply', sessionId),
  artifactsList: () => invoke('artifacts:list'),
  artifactCreate: (kind, title, templateId) => invoke('artifact:create', kind, title, templateId),
  templatesList: () => invoke('templates:list'),
  templateCreateFromArtifact: (artifactId, name) => invoke('template:create-from-artifact', artifactId, name),
  templateDelete: (id) => invoke('template:delete', id),
  routinesList: () => invoke('routines:list'),
  routineCreate: (input) => invoke('routine:create', input),
  routineUpdate: (id, patch) => invoke('routine:update', id, patch),
  routineDelete: (id) => invoke('routine:delete', id),
  routineRunNow: (id) => invoke('routine:run-now', id),
  importClaudeConfig: () => invoke('claude:import'),
  extensionPendingRequest: () => invoke('extension:pending-install'),
  extensionConfirmInstall: (id, values) => invoke('extension:confirm-install', id, values),
  extensionCancelInstall: (id) => invoke('extension:cancel-install', id),
  onExtensionInstallRequest: (cb) => {
    extensionRequestListeners.add(cb)
    if (extensionRequestBuffer.length) {
      const pending = extensionRequestBuffer.splice(0)
      queueMicrotask(() => { for (const r of pending) cb(r) })
    }
    return () => { extensionRequestListeners.delete(cb) }
  },
  artifactRename: (id, title) => invoke('artifact:rename', id, title),
  artifactDelete: (id) => invoke('artifact:delete', id),
  artifactSetPinned: (id, pinned) => invoke('artifact:set-pinned', id, pinned),
  artifactSaveChat: (a) => invoke('artifact:save-chat', a),
  setArtifactsFolder: (folder) => invoke('artifact:set-folder', folder),
  artifactKvGet: (id, key) => invoke('artifact:kv-get', id, key),
  artifactKvSet: (id, key, value) => invoke('artifact:kv-set', id, key, value),
  artifactKvDelete: (id, key) => invoke('artifact:kv-delete', id, key),
  artifactKvKeys: (id) => invoke('artifact:kv-keys', id),
  artifactReadExtra: (id, name) => invoke('artifact:read-extra', id, name),
  artifactWriteExtra: (id, name, content) => invoke('artifact:write-extra', id, name, content),
  artifactDbList: (id, collection) => invoke('artifact:db-list', id, collection),
  artifactDbGet: (id, collection, recordId) => invoke('artifact:db-get', id, collection, recordId),
  artifactDbPut: (id, collection, recordId, value) => invoke('artifact:db-put', id, collection, recordId, value),
  artifactDbAdd: (id, collection, value) => invoke('artifact:db-add', id, collection, value),
  artifactDbDelete: (id, collection, recordId) => invoke('artifact:db-delete', id, collection, recordId),
  artifactDbClear: (id, collection) => invoke('artifact:db-clear', id, collection),
  artifactDbBatch: (id, ops) => invoke('artifact:db-batch', id, ops),
  artifactDbHistory: (id, collection, recordId) => invoke('artifact:db-history', id, collection, recordId),
  artifactDbRestore: (id, historyId) => invoke('artifact:db-restore', id, historyId),
  artifactFileList: (id) => invoke('artifact:file-list', id),
  artifactFileRead: (id, rel) => invoke('artifact:file-read', id, rel),
  artifactFileWrite: (id, rel, content) => invoke('artifact:file-write', id, rel, content),
  artifactFileDelete: (id, rel) => invoke('artifact:file-delete', id, rel),
  artifactFileDir: (id) => invoke('artifact:file-dir', id),
  artifactMessageAdd: (id, text, anchor) => invoke('artifact:message-add', id, text, anchor),
  artifactMessagesList: (id, unreadOnly) => invoke('artifact:messages-list', id, unreadOnly),
  artifactMessagesMarkRead: (id, ids) => invoke('artifact:messages-mark-read', id, ids),
  artifactPermission: (id, capability) => invoke('artifact:permission', id, capability),
  artifactExportPdf: (id) => invoke('artifact:export-pdf', id),
  artifactExportPptx: (id, model) => invoke('artifact:export-pptx', id, model),
  artifactAppsList: () => invoke('artifact-app:list'),
  artifactAppInstall: (id) => invoke('artifact-app:install', id),
  artifactAppUninstall: (id) => invoke('artifact-app:uninstall', id),
  logRenderer: (level, message) => invoke('log:renderer', level, message),
  voiceStatus: () => invoke('voice:status'),
  voiceVoices: () => invoke('voice:voices'),
  voiceTranscribe: (wav, opts) => invoke('voice:transcribe', wav, opts),
  voiceSpeak: (text, opts) => invoke('voice:speak', text, opts),
  voiceStop: () => invoke('voice:stop'),
  simList: () => invoke('sim:list'),
  simBoot: (udid) => invoke('sim:boot', udid),
  simShutdown: (udid) => invoke('sim:shutdown', udid),
  simErase: (udid) => invoke('sim:erase', udid),
  simScreenshot: (udid) => invoke('sim:screenshot', udid),
  simInstall: (udid, appPath) => invoke('sim:install', udid, appPath),
  simLaunch: (udid, bundleId) => invoke('sim:launch', udid, bundleId),
  simOpenUrl: (udid, url) => invoke('sim:open-url', udid, url),
  ...devicesApi,
  googleStatus: () => invoke('google:status'),
  googleConnect: (kind?: string) => invoke('google:connect', kind),
  googleDisconnect: () => invoke('google:disconnect'),

  // ---- updates ----
  updaterCheck: () => invoke('updater:check'),
  updaterDownload: () => invoke('updater:download'),
  updaterQuitInstall: () => invoke('updater:quit-install'),
  updaterStatus: () => invoke('updater:status'),
  onUpdaterStatus: (cb) => subscribe('updater:status', cb),
  ...watchApi
}

Object.assign(api, { layout: layoutBridge })
contextBridge.exposeInMainWorld('nimbus', api)

export type { NimbusApi }
