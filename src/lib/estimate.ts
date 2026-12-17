// Shared token estimation: CJK characters cost ~1 token each, everything else
// ~1 token per 4 chars. Used by the agent compaction check (main) and the
// renderer's context-usage display so both agree.
const CJK_RE = /[\u1100-\u11ff\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff]/g

export function estimateTextTokens(s: string): number {
  if (!s) return 0
  const cjk = s.match(CJK_RE)?.length || 0
  return cjk + Math.ceil((s.length - cjk) / 4)
}