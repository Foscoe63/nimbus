// All ipcMain handlers (the main-process half of src/types/preload.d.ts).
import { checkpointRoot, pendingRestores, restoreFiles } from '../agent/checkpoints'
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import type { IpcMainInvokeEvent } from 'electron'
import type { AgentRunRequest, AppConfig, Conversation, McpServerConfig, McpServerState, Project } from '../../shared/types'
import {
  clearConversations, dataDir, deleteConversation, deleteProject, getConfigSync, loadConfig, loadConversations, loadProjects,
  upsertConversation, upsertProject
} from '../store'
import { check, listModels, streamChat } from '../providers/registry'
import * as mlx from '../services/mlx'
import { setConfig, updateConfig } from '../services/appConfig'
import { agentHost, allAgentsList, createSkill, deleteSkill, importSkillFromFolder, mcpManager, openPluginsFolder, openSkillsFolder, configuredMcpServers, pluginCheck, pluginCommand, pluginMigrate, pluginsList, pluginsSetEnabled, skillsList } from '../services/agentHost'
import { prepareForRun, coworkApply } from '../services/cowork'
import { sshTest } from '../agent/ssh'
import { electronComputerDriver } from '../services/computer'
import { artifactCreate, artifactDbAdd, artifactDbBatch, artifactDbClear, artifactDbDelete, artifactDbGet, artifactDbHistory, artifactDbList, artifactDbPut, artifactDbRestore, artifactDelete, artifactFileDelete, artifactFileDir, artifactFileList, artifactFileRead, artifactFileWrite, artifactKvDelete, artifactKvGet, artifactKvKeys, artifactKvSet, artifactMessageAdd, artifactMessagesList, artifactMessagesMarkRead, artifactPermission, artifactRename, artifactSetPinned, artifactsList, saveChatArtifact, setArtifactsFolder, templateCreateFromArtifact, templateDelete, templatesList } from '../services/artifacts'
import { routineCreate, routineDelete, routineUpdate, routinesList, runRoutineById } from '../services/routines'
import { listVoices, speak, stopSpeaking, transcribeWav, voiceStatus } from '../services/voice'
import { importClaudeConfig } from '../services/claudeImport'
import { cancelExtensionInstall, confirmExtensionInstall, getPendingExtensionInstall } from '../services/openImport'
import { googleConnect, googleDisconnect, googleStatus } from '../services/google'
import { simErase, simInstall, simLaunch, simList, simOpenUrl, simShutdown, simBoot } from '../agent/simulator'
import { registerModsIpc } from '../services/modsGlue'
import { registerLayoutIpc } from './ipcLayout'
import { registerDevicesIpc } from './ipcDevices'
import { registerWatchIpc } from './ipcWatch'
import { registerArtifactRuntimeIpc } from './ipcArtifactRuntime'
import { registerProjectFilesIpc } from './ipcProjectFiles'
import { simScreenshotDataUrl } from '../services/simulator'
import { createMainWindow, createSessionWindow, focusedMain, setUiState, showMainWindow } from '../services/windows'
import { submitQuick, hideQuick, getFrontFile, captureQuickScreenshot } from '../services/quick'
import { prewarmFrontFile } from '../services/frontFile'
import * as quickAction from '../services/quickAction'
import { artifactExportPdf, artifactExportPptx } from '../services/artifactExport'
import { installArtifactApp, listArtifactApps, uninstallArtifactApp } from '../services/artifactApp'
import { artifactGet, artifactReadExtra, artifactWriteExtra } from '../services/artifacts'
import { scheduleSpotlightSync, syncSpotlightNow } from '../services/spotlight'
import { notify } from '../services/notify'
import * as files from '../services/files'
import * as git from '../services/git'
import * as term from '../services/terminal'
import { log } from '../services/log'
import { indexConversationAsync, rebuildConversationIndexAsync, removeConversationFromIndexAsync, searchConversationsFtsAsync, searchFileContentsAsync } from '../services/searchIndex'
import { addDesignSystem, listDesignSystems, removeDesignSystem, setDefaultDesignSystem, updateDesignSystem } from '../services/designSystems'
import { exportBackup, importBackup, importCliSessions } from '../services/migration'
import { closeDictationHud, insertDictatedText, toggleDictationHud } from '../services/dictationHud'
import { listOutputStyles } from '../services/outputStyles'
import { previewCleanup, runCleanup } from '../services/cleanup'
import { allowFrontApp, listAllowedApps, removeAllowedApp } from '../services/computerApps'
import { startWatch, stopWatch, watchStatus } from '../services/watchRecord'
import { chromeBridgeStatus, enableChromeBridge, openChromeExtensionFolder } from '../services/chromeBridge'
import { checkForUpdatesNow, downloadUpdate, getUpdaterStatus, initUpdater, quitAndInstallUpdate } from '../services/updater'

const chatAborts = new Map<string, AbortController>()

function winOf(e: IpcMainInvokeEvent): BrowserWindow | null {
  return BrowserWindow.fromWebContents(e.sender)
}

function notifyOthers(sender: Electron.WebContents): void {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed() && w.webContents.id !== sender.id) w.webContents.send('conversations:changed')
  }
}

export function registerIpc(): void {
  const h = ipcMain.handle.bind(ipcMain)
  registerModsIpc(ipcMain)
  registerLayoutIpc(ipcMain)
  registerDevicesIpc(ipcMain)
  registerArtifactRuntimeIpc(ipcMain)
  registerProjectFilesIpc(ipcMain)

  // ---- config / data ----
  h('config:get', () => loadConfig())
  h('config:set', async (_e, cfg: AppConfig) => { const saved = await setConfig(cfg); scheduleSpotlightSync(); return saved })
  h('conversations:get', () => loadConversations())
  h('conversations:upsert', async (e, conv: Conversation) => { const l = await upsertConversation(conv); await indexConversationAsync(conv); notifyOthers(e.sender); scheduleSpotlightSync(); return l })
  h('conversations:delete', async (e, id: string) => { const l = await deleteConversation(id); await removeConversationFromIndexAsync(id); notifyOthers(e.sender); scheduleSpotlightSync(); return l })
  h('conversations:clear', async (e) => { const l = await clearConversations(); await rebuildConversationIndexAsync([]); notifyOthers(e.sender); scheduleSpotlightSync(); return l })
  h('search:chats', (_e, query: string, limit?: number) => searchConversationsFtsAsync(String(query || ''), Number(limit) || 20))
  h('search:files', (_e, root: string, query: string, limit?: number) => searchFileContentsAsync(String(root || ''), String(query || ''), Number(limit) || 50))
  h('projects:get', () => loadProjects())
  h('projects:upsert', (_e, p: Project) => upsertProject(p))
  h('projects:delete', (_e, id: string) => deleteProject(id))

  // ---- providers / chat ----
  const sendMlxProgress = (p: import('../../shared/types').MlxProgress): void => {
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('mlx:progress', p)
  }
  h('mlx:status', async () => ({ ...(await mlx.checkMlxAvailability()), models: mlx.scanMlxModels(), locations: mlx.mlxLocations() }))
  h('mlx:locations', async (_e, patch?: { dir?: string; extra?: string[] }) => {
    if (patch && (patch.dir !== undefined || patch.extra !== undefined)) {
      await updateConfig((c) => {
        c.mlx = c.mlx || { modelsDir: '', extraFolders: [] }
        if (patch.dir !== undefined) c.mlx.modelsDir = String(patch.dir || '')
        if (patch.extra !== undefined) c.mlx.extraFolders = [...new Set(patch.extra.map(String).filter(Boolean))]
      })
    }
    return { locations: mlx.mlxLocations(), models: mlx.scanMlxModels() }
  })
  h('mlx:loaded', () => mlx.loadedMlxModel())
  h('mlx:unload', () => mlx.unloadMlxModel())
  h('mlx:search', (_e, query: string) => mlx.searchMlxHub(query).then((models) => ({ models }), (e) => ({ models: [], error: e instanceof Error ? e.message : String(e) })))
  h('mlx:install', (_e) => mlx.ensureMlxRuntime((message) => sendMlxProgress({ kind: 'install', message }), { force: true }))
  h('mlx:download', (_e, repo: string) => mlx.downloadMlxModel(repo, (p) => sendMlxProgress(p)).catch((e) => ({ ok: false, error: e instanceof Error ? e.message : String(e) })))
  h('models:list', (_e, id: string, cfg: { baseURL?: string; apiKey?: string }) => { const pcfg = getConfigSync().providers[id] || ({} as any); return listModels(id, { baseURL: cfg?.baseURL ?? pcfg.baseURL, apiKey: cfg?.apiKey ?? pcfg.apiKey, enabled: pcfg.enabled }) })
  h('provider:check', (_e, id: string, cfg: { baseURL?: string; apiKey?: string }) => { const pcfg = getConfigSync().providers[id] || ({} as any); return check(id, { baseURL: cfg?.baseURL ?? pcfg.baseURL, apiKey: cfg?.apiKey ?? pcfg.apiKey, enabled: pcfg.enabled }) })
  h('chat:abort', (_e, id: string) => { chatAborts.get(id)?.abort() })
  h('chat:stream', async (e, req: Record<string, any>) => {
    const sender = e.sender
    const id: string = String(req.requestId || '')
    const emit = (chunk: unknown): void => { if (!sender.isDestroyed()) sender.send('chat:chunk', { id, chunk }) }
    const ac = new AbortController()
    if (id) chatAborts.set(id, ac)
    try {
      const pcfg = getConfigSync().providers[String(req.providerId || '')]
      if (pcfg && pcfg.enabled === false) { emit({ type: 'error', error: 'This provider is turned off in Settings → Providers.' }); return }
      for await (const chunk of streamChat({ ...(req as any), signal: ac.signal })) {
        if (ac.signal.aborted) break
        emit(chunk)
      }
    } catch (err) {
      if (!ac.signal.aborted) emit({ type: 'error', error: String(err instanceof Error ? err.message : err) })
    } finally {
      if (id) chatAborts.delete(id)
      emit({ type: 'done' })
    }
  })

  // ---- agent ----
  h('checkpoint:pending', (_e, conv: string, keys: string[]) => pendingRestores(checkpointRoot(), conv, keys))
  h('checkpoint:restore', (_e, conv: string, keys: string[]) => restoreFiles(checkpointRoot(), conv, keys))
  h('agent:run', async (e, req: AgentRunRequest) => {
    const sender = e.sender
    const cfg = getConfigSync()
    const prov = cfg.providers[req.providerId]
    const full: AgentRunRequest = {
      ...req,
      baseURL: req.baseURL || (prov && prov.baseURL) || undefined,
      apiKey: req.apiKey || (prov && prov.apiKey) || undefined,
      maxSteps: req.maxSteps || cfg.code.maxAgentSteps,
      // Settings > Capabilities gates what the renderer asked for
      tools: {
        files: Boolean(req.tools?.files) && cfg.capabilities.fileTools,
        shell: Boolean(req.tools?.shell) && cfg.capabilities.shellTool,
        browser: Boolean(req.tools?.browser) && cfg.capabilities.browserTools,
        mcp: Boolean(req.tools?.mcp)
      },
      trustedFolders: Array.from(new Set([...(req.trustedFolders || []), ...cfg.code.trustedFolders])),
      // The setting only makes bypass available; the session itself must have chosen it.
      bypassPermissions: req.permissionMode === 'bypassPermissions' && Boolean(req.bypassPermissions) && cfg.code.bypassPermissions,
      parallelAgents: req.parallelAgents ?? cfg.code.dynamicWorkflows
    }
    if (full.sandboxed && !full.coworkDir) {
      const prep = await prepareForRun(req.runId, full.cwd)
      if ('error' in prep) { sender.send('agent:event', { runId: req.runId, event: { type: 'error', error: prep.error } }); sender.send('agent:event', { runId: req.runId, event: { type: 'done', reason: 'error' } }); return }
      full.cwd = prep.cwd
      full.coworkDir = prep.coworkDir
    } else if (full.sandboxed && full.coworkDir) {
      full.cwd = full.coworkDir.endsWith('/work') || full.coworkDir.endsWith('\\work') ? full.coworkDir : full.coworkDir + '/work'
    }
    const emit = (event: unknown): void => { if (!sender.isDestroyed()) sender.send('agent:event', { runId: req.runId, event }) }
    const onGone = (): void => agentHost.abort(req.runId)
    sender.once('destroyed', onGone)
    try {
      await agentHost.start(full, emit)
    } catch (err) {
      log.error('agent run crashed', err)
      emit({ type: 'error', error: String(err instanceof Error ? err.message : err) })
      emit({ type: 'done', reason: 'error' })
    } finally {
      sender.removeListener('destroyed', onGone)
    }
  })
  h('agent:abort', (_e, runId: string) => { agentHost.abort(runId) })
  h('agent:permission', (_e, id: string, decision: 'allow' | 'allow-always' | 'deny') => { agentHost.respondPermission(id, decision) })
  h('agent:question', (_e, id: string, answers: Record<string, string> | null) => { agentHost.respondQuestion(id, answers) })
  h('agent:plan', (_e, id: string, decision: 'approve' | 'approve-auto' | 'reject', feedback?: string) => { agentHost.respondPlan(id, decision, feedback) })
  h('agent:plan-mode', (_e, runId: string, on: boolean) => { agentHost.setPlanMode(runId, on) })
  h('agent:stop-task', (_e, runId: string, taskId: string) => { agentHost.stopTask(runId, taskId) })
  h('agent:send', (_e, runId: string, to: string, message: string) => agentHost.sendToAgent(runId, to, message))
  h('agents:list', (_e, cwd?: string) => allAgentsList(cwd))

  // ---- OS integration ----
  h('dialog:pick-folder', (e) => files.pickFolder(winOf(e)))
  h('dialog:pick-files', (e, opts?: { images?: boolean }) => files.pickFiles(winOf(e), opts))
  h('fs:reveal', (_e, p: string) => files.revealPath(p))
  h('shell:open-external', (_e, url: string) => files.openExternal(url))
  h('fs:list-dir', (_e, dir: string) => files.listDir(dir))
  h('fs:read-text', (_e, p: string, maxBytes?: number) => files.readTextFile(p, maxBytes))
  h('fs:save-text', (e, name: string, content: string) => files.saveTextFile(winOf(e), name, content))
  h('app:reveal-data', () => { void shell.openPath(dataDir()) })
  h('app:info', () => files.getAppInfo())
  h('app:storage-usage', () => files.storageUsage())
  h('app:export', (e, kind: 'conversations' | 'memory') => files.exportData(winOf(e), kind))
  h('app:reset-data', () => { files.wipeAppData(); app.relaunch(); app.exit(0) })
  h('app:relaunch', () => { app.relaunch(); app.exit(0) })
  h('app:notify', (_e, title: string, body: string, opts?: { silent?: boolean; bounce?: boolean }) => { notify(title, body, opts) })
  h('window:action', (e, a: string) => {
    const w = winOf(e) || focusedMain()
    switch (a) {
      case 'new-window': createMainWindow(); break
      case 'close': w?.close(); break
      case 'minimize': w?.minimize(); break
      case 'zoom': if (w) { if (w.isMaximized()) w.unmaximize(); else w.maximize() } break
      case 'fullscreen': w?.setFullScreen(!w.isFullScreen()); break
      case 'reload': w?.webContents.reload(); break
      case 'devtools': if (w) { if (w.webContents.isDevToolsOpened()) w.webContents.closeDevTools(); else w.webContents.openDevTools({ mode: 'detach' }) } break
    }
  })
  h('chrome:status', () => chromeBridgeStatus())
  h('chrome:open-extension', async () => {
    if (getConfigSync().capabilities.chromeBridge !== true) await updateConfig((c) => { c.capabilities.chromeBridge = true })
    await enableChromeBridge()
    openChromeExtensionFolder()
  })
  h('computer:allowed-apps', () => listAllowedApps())
  h('computer:allow-front-app', () => allowFrontApp())
  h('computer:remove-allowed-app', (_e, id: string) => removeAllowedApp(String(id)))
  h('watch:start', () => startWatch())
  h('watch:stop', () => stopWatch())
  h('watch:status', () => watchStatus())
  h('output-styles:list', () => listOutputStyles())
  h('cleanup:preview', () => previewCleanup())
  h('cleanup:run', () => runCleanup())
  h('dictation:toggle', () => toggleDictationHud())
  h('dictation:close', () => closeDictationHud())
  h('dictation:insert', (_e, text: string) => insertDictatedText(String(text || '')))
  h('design-systems:list', () => listDesignSystems())
  h('design-systems:add', (_e, folder: string) => addDesignSystem(folder || ''))
  h('design-systems:update', (_e, id: string, folder: string) => updateDesignSystem(String(id), folder || ''))
  h('design-systems:remove', (_e, id: string) => removeDesignSystem(String(id)))
  h('design-systems:set-default', (_e, id: string) => setDefaultDesignSystem(String(id || '')))
  h('app:backup-export', (e) => exportBackup(winOf(e)))
  h('app:backup-import', (e, mode: 'own' | 'sessions' | 'merge') => importBackup(winOf(e), mode || 'sessions'))
  h('app:import-cli-sessions', () => importCliSessions())
  h('window:popout-session', (_e, id: string) => { if (id) createSessionWindow(String(id)) })
  h('quick:submit', (_e, prompt: string, file?: string, image?: string) => { submitQuick(prompt, file, image) })
  h('quick:screenshot', () => captureQuickScreenshot())
  h('quick:close', () => { hideQuick() })
  h('quick:front-file', () => getFrontFile())
  h('files:attachments-from-paths', (e, paths: string[]) => files.filesToAttachments(Array.isArray(paths) ? paths : [], winOf(e)))
  h('quick-action:status', () => quickAction.quickActionStatus())
  h('quick-action:install', () => quickAction.installQuickAction())
  h('spotlight:sync', () => syncSpotlightNow())
  prewarmFrontFile()
  scheduleSpotlightSync()
  h('ui:state', (e, s: { sidebarOpen: boolean; sidePanelOpen: boolean; mode: 'chat' | 'code' }) => {
    setUiState(e.sender.id, { sidebarOpen: Boolean(s.sidebarOpen), sidePanelOpen: Boolean(s.sidePanelOpen), mode: s.mode === 'code' ? 'code' : 'chat' })
  })

  // ---- git ----
  h('git:status', (_e, cwd: string) => git.gitStatus(cwd))
  h('git:diff', (_e, cwd: string, file?: string, staged?: boolean) => git.gitDiff(cwd, file, staged))
  h('git:worktree', (_e, cwd: string, branch: string, location: 'inside' | 'home') => git.gitCreateWorktree(cwd, branch, location))
  h('git:pr', (_e, cwd: string, title: string, body: string, draft: boolean) => git.createPullRequest(cwd, title, body, draft))

  // ---- terminal ----
  h('term:open', (e, opts: { cwd?: string; cols: number; rows: number }) => term.termOpen(e.sender, opts))
  h('term:write', (_e, id: string, data: string) => { term.termWrite(id, data) })
  h('term:resize', (_e, id: string, cols: number, rows: number) => { term.termResize(id, cols, rows) })
  h('term:close', (_e, id: string) => { term.termClose(id) })

  // ---- MCP / skills ----
  const withConfigured = (): McpServerState[] => {
    const live = new Map(mcpManager.list().map((s) => [s.id, s]))
    const configured = configuredMcpServers()
    return configured.map((c) => live.get(c.id) || { ...c, status: 'stopped' as const, tools: [] })
  }
  h('mcp:list', () => withConfigured())
  h('mcp:apply', async (_e, servers: McpServerConfig[]) => {
    await updateConfig((c) => { c.capabilities.mcpServers = servers })
    return mcpManager.apply(configuredMcpServers(servers))
  })
  h('skills:list', () => skillsList())
  h('skills:open-folder', () => { openSkillsFolder() })
  h('skills:delete', (_e, p: string) => deleteSkill(p))
  h('skills:create', (_e, input: { name: string; description: string; body: string }) => createSkill(input))
  h('skills:import', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender) || undefined
    const opts: Electron.OpenDialogOptions = { properties: ['openDirectory'], message: 'Choose a skill folder containing SKILL.md' }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (r.canceled || !r.filePaths[0]) return skillsList()
    return importSkillFromFolder(r.filePaths[0])
  })
  h('plugins:list', () => pluginsList())
  h('plugins:set-enabled', (_e, ids: string[]) => pluginsSetEnabled(ids))
  h('plugins:command', (_e, text: string) => pluginCommand(text))
  h('plugins:check', (_e, target: string) => pluginCheck(target))
  h('plugins:migrate', (_e, target: string) => pluginMigrate(target))
  h('plugins:open-folder', () => { openPluginsFolder() })
  h('ssh:test', (_e, host: string) => sshTest(host))
  h('os:permissions', () => electronComputerDriver.permissions())
  h('google:status', () => googleStatus())
  h('google:connect', (_e, kind: any) => googleConnect(kind))
  h('google:disconnect', () => googleDisconnect())
  h('cowork:apply', (_e, sessionId: string) => coworkApply(sessionId))
  h('artifacts:list', () => artifactsList())
  h('artifact:create', (_e, kind: any, title?: string, templateId?: string) => artifactCreate(kind, title, templateId))
  h('templates:list', () => templatesList())
  h('template:create-from-artifact', (_e, artifactId: string, name: string) => templateCreateFromArtifact(artifactId, name))
  h('template:delete', (_e, id: string) => templateDelete(id))
  h('routines:list', () => routinesList())
  h('routine:create', (_e, input: any) => routineCreate(input))
  h('routine:update', (_e, id: string, patch: any) => routineUpdate(id, patch))
  h('routine:delete', (_e, id: string) => routineDelete(id))
  h('routine:run-now', (_e, id: string) => runRoutineById(id))
  h('claude:import', () => importClaudeConfig())
  h('extension:pending-install', () => getPendingExtensionInstall())
  h('extension:confirm-install', (_e, id: string, values: Record<string, string>) => confirmExtensionInstall(String(id || ''), values && typeof values === 'object' ? values : {}))
  h('extension:cancel-install', (_e, id: string) => cancelExtensionInstall(String(id || '')))
  h('artifact:rename', (_e, id: string, title: string) => artifactRename(id, title))
  h('artifact:delete', (_e, id: string) => artifactDelete(id))
  h('artifact:set-pinned', (_e, id: string, pinned: boolean) => artifactSetPinned(id, pinned))
  h('artifact:save-chat', (_e, input: any) => saveChatArtifact(input))
  h('artifact:set-folder', (_e, folder: string) => setArtifactsFolder(String(folder || '')))
  h('artifact:kv-get', (_e, id: string, key: string) => artifactKvGet(id, key))
  h('artifact:kv-set', (_e, id: string, key: string, value: unknown) => artifactKvSet(id, key, value))
  h('artifact:kv-delete', (_e, id: string, key: string) => artifactKvDelete(id, key))
  h('artifact:kv-keys', (_e, id: string) => artifactKvKeys(id))
  h('artifact:read-extra', (_e, id: string, name: string) => artifactReadExtra(String(id), String(name)))
  h('artifact:write-extra', (_e, id: string, name: string, content: string) => artifactWriteExtra(String(id), String(name), String(content)))
  h('artifact:db-list', (_e, id: string, collection: string) => artifactDbList(String(id), String(collection)))
  h('artifact:db-get', (_e, id: string, collection: string, recordId: string) => artifactDbGet(String(id), String(collection), String(recordId)))
  h('artifact:db-put', (_e, id: string, collection: string, recordId: string, value: unknown) => artifactDbPut(String(id), String(collection), String(recordId), value))
  h('artifact:db-add', (_e, id: string, collection: string, value: unknown) => artifactDbAdd(String(id), String(collection), value))
  h('artifact:db-delete', (_e, id: string, collection: string, recordId: string) => artifactDbDelete(String(id), String(collection), String(recordId)))
  h('artifact:db-clear', (_e, id: string, collection: string) => artifactDbClear(String(id), String(collection)))
  h('artifact:db-batch', (_e, id: string, ops: any[]) => artifactDbBatch(String(id), Array.isArray(ops) ? ops : []))
  h('artifact:db-history', (_e, id: string, collection?: string, recordId?: string) => artifactDbHistory(String(id), collection ? String(collection) : undefined, recordId ? String(recordId) : undefined))
  h('artifact:db-restore', (_e, id: string, historyId: string) => artifactDbRestore(String(id), String(historyId)))
  h('artifact:file-list', (_e, id: string) => artifactFileList(String(id)))
  h('artifact:file-read', (_e, id: string, rel: string) => artifactFileRead(String(id), String(rel)))
  h('artifact:file-write', (_e, id: string, rel: string, content: string) => artifactFileWrite(String(id), String(rel), String(content ?? '')))
  h('artifact:file-delete', (_e, id: string, rel: string) => artifactFileDelete(String(id), String(rel)))
  h('artifact:file-dir', (_e, id: string) => artifactFileDir(String(id)))
  h('artifact:message-add', (_e, id: string, text: string, anchor?: string) => artifactMessageAdd(String(id), String(text || ''), anchor ? String(anchor) : undefined))
  h('artifact:messages-list', (_e, id: string, unreadOnly?: boolean) => artifactMessagesList(String(id), Boolean(unreadOnly)))
  h('artifact:messages-mark-read', (_e, id: string, ids?: string[]) => artifactMessagesMarkRead(String(id), Array.isArray(ids) ? ids.map(String) : undefined))
  h('artifact:permission', (_e, id: string, capability: string) => artifactPermission(String(id), String(capability)))
  h('artifact:export-pdf', (e, id: string) => artifactExportPdf(String(id), winOf(e)))
  h('artifact:export-pptx', (e, id: string, model?: unknown) => artifactExportPptx(String(id), winOf(e), model))
  h('artifact-app:list', () => listArtifactApps())
  h('artifact-app:install', (_e, id: string) => {
    const info = artifactGet(String(id))
    if (!info) throw new Error('Artifact not found: ' + id)
    return installArtifactApp({ id: info.id, title: info.title, entry: info.entry, standalone: true })
  })
  h('artifact-app:uninstall', (_e, id: string) => uninstallArtifactApp(String(id)))
  h('sim:list', () => simList())
  h('sim:boot', (_e, udid: string) => simBoot(udid))
  h('sim:shutdown', (_e, udid: string) => simShutdown(udid))
  h('sim:erase', (_e, udid: string) => simErase(udid))
  h('sim:screenshot', (_e, udid: string) => simScreenshotDataUrl(udid))
  h('sim:install', (_e, udid: string, appPath: string) => simInstall(udid, appPath))
  h('sim:launch', (_e, udid: string, bundleId: string) => simLaunch(udid, bundleId))
  h('sim:open-url', (_e, udid: string, url: string) => simOpenUrl(udid, url))
  h('log:renderer', (_e, level: string, message: string) => {
    const msg = String(message || '').slice(0, 4000)
    if (level === 'error') log.error('[renderer]', msg)
    else if (level === 'warn') log.warn('[renderer]', msg)
    else log.info('[renderer]', msg)
  })
  h('voice:status', () => voiceStatus(getConfigSync().capabilities.voice?.whisperModel))
  h('voice:voices', () => listVoices())
  h('voice:transcribe', (_e, data: ArrayBuffer | Uint8Array, opts?: { language?: string; model?: string }) => transcribeWav(Buffer.from(data as any), opts || {}))
  h('voice:speak', (_e, text: string, opts?: { voiceName?: string; speed?: 'slow' | 'normal' | 'fast' }) => speak(String(text || ''), opts || {}))
  h('voice:stop', () => { stopSpeaking() })

  // ---- updates ----
  initUpdater()
  h('updater:check', () => checkForUpdatesNow())
  h('updater:download', () => downloadUpdate())
  h('updater:quit-install', () => quitAndInstallUpdate())
  h('updater:status', () => getUpdaterStatus())
  registerWatchIpc(ipcMain)
  void showMainWindow
}
