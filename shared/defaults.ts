import type { AppConfig } from './types'

export const DEFAULT_CONFIG: AppConfig = {
  theme: 'system',
  fontSize: 15,
  codeTheme: 'default',
  defaultProviderId: 'lmstudio',
  providers: {
    lmstudio: { baseURL: 'http://localhost:1234/v1', apiKey: '', model: '', enabled: true },
    ollama: { baseURL: 'http://localhost:11434/v1', apiKey: '', model: '', enabled: true },
    custom: { baseURL: '', apiKey: '', model: '', enabled: true },
    openrouter: { baseURL: 'https://openrouter.ai/api/v1', apiKey: '', model: '', enabled: true },
    omlx: { baseURL: 'http://127.0.0.1:8000/v1', apiKey: '', model: '', enabled: true },
    opencode: { baseURL: 'https://opencode.ai/zen/v1', apiKey: '', model: '', enabled: true },
    anthropic: { baseURL: 'https://api.anthropic.com/v1', apiKey: '', model: '', enabled: true },
    localmlx: { baseURL: 'mlx://in-process', apiKey: '', model: '', enabled: true }
  },
  mlx: { modelsDir: '', extraFolders: [] },
  activeConversationId: null,
  profile: { name: '' },
  defaults: { providerId: 'lmstudio', model: '', effort: 'medium', permissionMode: 'manual' },
  smallModel: { providerId: '', model: '', mods: true, memory: true, web: true, agent: false },
  ui: { mode: 'chat', sidebarOpen: true, sidePanelOpen: false, lastCodeSessionId: null, sidebarWidth: 318, sidePanelWidth: 327, newLook: true },
  modsEnabled: {},
  appearance: {
    colorTheme: 'default',
    interfaceFont: 'system',
    responseFont: 'match',
    transcriptWidth: 'normal',
    zoom: 100,
    motion: 'system',
    contrast: 'system',
    popups: 'auto-dismiss',
    dynamicConversations: true,
    scrollToBottomOnSend: true,
    singleKeyShortcuts: true,
    codeThemeLight: 'nimbus-light',
    codeThemeDark: 'tokyo-night',
    codeFont: '',
    codeFontSize: 13
  },
  yourNimbus: {
    instructions: '',
    memory: { useMemory: true, searchChats: true, generateFromChats: false, includeSensitive: false, items: [] }
  },
  capabilities: {
    artifacts: true,
    charts: true,
    createFiles: true,
    voice: { dictation: true, readAloud: false, language: 'auto', voiceName: '', speed: 'normal', whisperModel: '', micDeviceId: '' },
    fileTools: true,
    shellTool: true,
    browserTools: true,
    autoOpenFiles: true,
    keepCookies: 'quit',
    allowedSites: [],
    mcpServers: [],
    disabledSkills: [],
    disabledPlugins: [],
    enabledPlugins: [],
    disabledAgents: [],
    mcpToolPolicies: {},
    computerUse: false,
    chromeBridge: false,
    computerAllowedApps: [],
    iosSimulator: true,
    androidEmulator: true,
    googleConnectors: { clientId: '', clientSecret: '' }
  },
  artifacts: { folder: '' },
  notifications: {
    sound: true,
    desktop: true,
    soundChoice: 'system',
    dockBounce: false,
    events: {
      finishedResponses: true,
      questions: true,
      scheduledTasks: true,
      codeSessionUpdates: true,
      codePermissionRequests: true,
      projects: false
    },
    onThisComputer: { permissionRequests: 'unfocused', questions: 'unfocused', taskComplete: 'unfocused' }
  },
  privacy: { localConversations: true },
  wellbeing: {
    reduceMotion: false,
    breakReminders: { enabled: false, everyMinutes: 60 },
    quietHours: { days: [false, false, false, false, false, false, false], from: '22:00', to: '07:00' }
  },
  code: {
    dynamicWorkflows: true,
    promptSuggestions: true,
    summaryAndNextSteps: true,
    unrelatedTask: 'ask',
    autoPRs: false,
    prAsDraft: true,
    autoMemory: true,
    outputStyle: 'default',
    codeMode: false,
    branchPrefix: 'nimbus',
    labelSessions: true,
    defaultTranscriptView: 'normal',
    bypassPermissions: false,
    archiveInactive: 'never',
    worktreeLocation: 'inside',
    keepAwake: true,
    keepAwakeOnBattery: true,
    trustedFolders: [],
    pinnedFolders: [],
    hiddenFolders: [],
    maxAgentSteps: 40,
    projectMemory: true,
    autoClassifier: true,
    hooks: [],
    sandbox: 'off',
    sshHosts: [],
    buddyWebhook: '',
    autoBestModel: false,
    rememberedPermissions: []
  },
  desktop: {
    launchAtLogin: false,
    hardwareAcceleration: true,
    releaseChannel: 'stable',
    quickShortcut: 'option-twice',
    menuBar: true,
    askWhereToSave: true,
    storageFolder: '',
    compactionThreshold: 80,
    skillProfile: 'custom',
    skillPresets: [],
    broadcastMode: false,
    openLinksInBuiltInBrowser: false,
    enterSendsMessage: true,
    shortcuts: {},
    locale: '',
    autoCheckUpdates: true,
    autoDownloadUpdates: false,
    updateFeedUrl: '',
    spotlightIndexing: true
  }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** Deep-merge `patch` over `base`. Arrays and primitives in patch replace base. Unknown keys are kept. */
export function deepMerge<T>(base: T, patch: unknown): T {
  if (!isPlainObject(base) || !isPlainObject(patch)) return (patch === undefined ? base : (patch as T))
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) }
  for (const k of Object.keys(patch)) {
    const pv = (patch as Record<string, unknown>)[k]
    const bv = (base as Record<string, unknown>)[k]
    out[k] = isPlainObject(bv) && isPlainObject(pv) ? deepMerge(bv, pv) : pv === undefined ? bv : pv
  }
  return out as T
}

export function mergeConfig(parsed: unknown): AppConfig {
  const base: AppConfig = JSON.parse(JSON.stringify(DEFAULT_CONFIG))
  const merged = deepMerge(base, parsed)
  // migrate legacy single switches into the new sections once
  const p = (isPlainObject(parsed) ? parsed : {}) as Record<string, any>
  if (p.wellbeing && p.wellbeing.reduceMotion === true && !(p.appearance && p.appearance.motion)) {
    merged.appearance.motion = 'reduce'
  }
  return merged
}