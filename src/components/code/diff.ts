export type DiffLineKind = 'add' | 'del' | 'ctx' | 'hunk' | 'meta'
export interface DiffLine {
  kind: DiffLineKind
  text: string
  oldNo?: number
  newNo?: number
}
export interface DiffFile {
  path: string
  oldPath?: string
  lines: DiffLine[]
  additions: number
  deletions: number
  binary?: boolean
}

/** Line diff via LCS (with common prefix/suffix trimmed). Falls back to delete-all/add-all for huge inputs. */
export function diffLines(a: string[], b: string[]): DiffLine[] {
  let s = 0
  while (s < a.length && s < b.length && a[s] === b[s]) s++
  let ea = a.length
  let eb = b.length
  while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) { ea--; eb-- }
  const A = a.slice(s, ea)
  const B = b.slice(s, eb)
  const mid: DiffLine[] = []
  if (A.length * B.length > 600_000) {
    for (const t of A) mid.push({ kind: 'del', text: t })
    for (const t of B) mid.push({ kind: 'add', text: t })
  } else {
    const n = A.length
    const m = B.length
    const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    let i = 0
    let j = 0
    while (i < n && j < m) {
      if (A[i] === B[j]) { mid.push({ kind: 'ctx', text: A[i] }); i++; j++ }
      else if (dp[i + 1][j] >= dp[i][j + 1]) mid.push({ kind: 'del', text: A[i++] })
      else mid.push({ kind: 'add', text: B[j++] })
    }
    while (i < n) mid.push({ kind: 'del', text: A[i++] })
    while (j < m) mid.push({ kind: 'add', text: B[j++] })
  }
  const out: DiffLine[] = []
  const CTX = 2
  for (let i = Math.max(0, s - CTX); i < s; i++) out.push({ kind: 'ctx', text: a[i] })
  out.push(...mid)
  for (let i = ea; i < Math.min(a.length, ea + CTX); i++) out.push({ kind: 'ctx', text: a[i] })
  // number lines (relative to the snippet)
  let o = Math.max(0, s - CTX) + 1
  let nn = Math.max(0, s - CTX) + 1
  for (const l of out) {
    if (l.kind === 'ctx') { l.oldNo = o++; l.newNo = nn++ }
    else if (l.kind === 'del') l.oldNo = o++
    else if (l.kind === 'add') l.newNo = nn++
  }
  return out
}

export function editToDiff(oldStr: string, newStr: string): DiffLine[] {
  return diffLines(oldStr.split('\n'), newStr.split('\n'))
}

export function countDiff(lines: DiffLine[]): { add: number; del: number } {
  let add = 0
  let del = 0
  for (const l of lines) { if (l.kind === 'add') add++; else if (l.kind === 'del') del++ }
  return { add, del }
}

/** Parse git's unified diff output (possibly several files). */
export function parseUnifiedDiff(text: string): DiffFile[] {
  const files: DiffFile[] = []
  let cur: DiffFile | null = null
  let o = 0
  let n = 0
  for (const raw of text.split('\n')) {
    if (raw.startsWith('diff --git ')) {
      const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(raw)
      cur = { path: m ? m[2] : raw.slice(11), oldPath: m ? m[1] : undefined, lines: [], additions: 0, deletions: 0 }
      files.push(cur)
      continue
    }
    if (!cur) {
      if (!raw) continue
      cur = { path: '', lines: [], additions: 0, deletions: 0 }
      files.push(cur)
    }
    if (raw.startsWith('@@')) {
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(raw)
      if (m) { o = Number(m[1]); n = Number(m[2]) }
      cur.lines.push({ kind: 'hunk', text: raw })
    } else if (raw.startsWith('Binary files') || raw.startsWith('GIT binary patch')) {
      cur.binary = true
      cur.lines.push({ kind: 'meta', text: raw })
    } else if (/^(index |--- |\+\+\+ |new file|deleted file|old mode|new mode|similarity|rename |copy )/.test(raw) && !cur.lines.some((l) => l.kind === 'hunk')) {
      if (raw.startsWith('+++ ') && cur.path === '') cur.path = raw.slice(6)
      cur.lines.push({ kind: 'meta', text: raw })
    } else if (raw.startsWith('+')) {
      cur.lines.push({ kind: 'add', text: raw.slice(1), newNo: n++ }); cur.additions++
    } else if (raw.startsWith('-')) {
      cur.lines.push({ kind: 'del', text: raw.slice(1), oldNo: o++ }); cur.deletions++
    } else if (raw.startsWith('\\')) {
      cur.lines.push({ kind: 'meta', text: raw })
    } else if (raw.length || cur.lines.length) {
      cur.lines.push({ kind: 'ctx', text: raw.slice(1), oldNo: o++, newNo: n++ })
    }
  }
  // drop trailing empty ctx line produced by the final newline
  for (const f of files) {
    const last = f.lines[f.lines.length - 1]
    if (last && last.kind === 'ctx' && last.text === '' && !last.oldNo) f.lines.pop()
  }
  return files
}

/** Pair del/add runs for the split view. */
export interface SplitRow { left?: DiffLine; right?: DiffLine; hunk?: DiffLine }
export function toSplit(lines: DiffLine[]): SplitRow[] {
  const rows: SplitRow[] = []
  let dels: DiffLine[] = []
  let adds: DiffLine[] = []
  const flush = (): void => {
    const k = Math.max(dels.length, adds.length)
    for (let i = 0; i < k; i++) rows.push({ left: dels[i], right: adds[i] })
    dels = []; adds = []
  }
  for (const l of lines) {
    if (l.kind === 'del') dels.push(l)
    else if (l.kind === 'add') adds.push(l)
    else {
      flush()
      if (l.kind === 'hunk') rows.push({ hunk: l })
      else if (l.kind === 'ctx') rows.push({ left: l, right: l })
    }
  }
  flush()
  return rows
}
