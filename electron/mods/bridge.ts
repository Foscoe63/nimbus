// Bridge between the agent loop and the mod host. The loop imports this object (never the host directly, to avoid
// import cycles); electron/services/modsGlue wires the real implementations at startup. Defaults are inert.
export interface ModsBridge {
  promptSubmit(text: string): Promise<{ text: string; drop?: string }>
  promptCompose(model: string): Promise<Array<{ text: string }>>
  // Wrap a builtin tool execution so mods see (and may rewrite or refuse) the call.
  toolCall(name: string, input: Record<string, unknown>, toolUseId: string, exec: (input: Record<string, unknown>) => Promise<string>, agentId?: string): Promise<string>
  turnStart(info: Record<string, unknown>): Promise<void>
  turnStep(info: Record<string, unknown>, exec: () => Promise<unknown>): Promise<unknown>
  turnComplete(info: Record<string, unknown>): Promise<void>
  agentSpawn(info: Record<string, unknown>): Promise<any>
  agentOffer(info: Record<string, unknown>): Promise<{ isOffered: boolean }>
  agentOfferList(defs: Array<{ name: string; description?: string; source?: string }>): Promise<string[]>
  sessionAppend(info: Record<string, unknown>, exec: () => Promise<unknown>): Promise<any>
  sessionCompact(info: Record<string, unknown>, exec: () => Promise<unknown>): Promise<any>
  setSession(convId: string, cwd: string): void
  toolDefs(): Array<{ name: string; description: string; schema: Record<string, unknown> }>
  isModTool(name: string): boolean
  callModTool(name: string, input: Record<string, unknown>, toolUseId: string, agentId?: string): Promise<string>
}

export const modsBridge: ModsBridge = {
  promptSubmit: async (text) => ({ text }),
  promptCompose: async () => [],
  toolCall: async (_n, input, _id, exec) => exec(input),
  turnStart: async () => undefined,
  turnStep: async (_i, exec) => exec(),
  turnComplete: async () => undefined,
  agentSpawn: async (info: any) => ({ agentId: info.agentId, model: info.model }),
  agentOffer: async () => ({ isOffered: true }),
  agentOfferList: async (defs) => defs.map((d) => d.name),
  sessionAppend: async (_i, exec) => exec(),
  sessionCompact: async (_i, exec) => exec(),
  setSession: () => undefined,
  toolDefs: () => [],
  isModTool: () => false,
  callModTool: async () => '(mod tools are not available)'
}
