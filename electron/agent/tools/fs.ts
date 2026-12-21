import fs from 'fs'
import { createHash } from 'crypto'
import path from 'path'
import { execFile } from 'child_process'
import type { Tool } from '../instance'
import { childEnv } from '../env'
import { IMAGE_EXT, errText, looksBinary, replacementDiff, resolvePath, statSafe, truncateMiddle } from './util'
import { fireHooks, hookPayloadBase } from '../hooks'
import type { SshTransport } from '../ssh'
import { checkpointRoot, recordPreImage } from '../checkpoints'
import { DOC_EXT, extractDocument } from '../docExtract'

/** Save the file's pre-edit state for this turn so Rewind can restore it. */
function checkpoint(inst: import('../instance').AgentInstance, file: string): void {
  const r = inst.ctx.req
  if (r.conversationId && r.checkpointKey) recordPreImage(checkpointRoot(), r.conversationId, r.checkpointKey, file)
}

export function sshOf(inst: import('../instance').AgentInstance): SshTransport | null { return inst.sshOverride || inst.ctx.ssh || null }
export function remoteDirOf(inst: import('../instance').AgentInstance): string { return inst.cwd.replace(/^ssh:\/\/[^/]+/, '') || '/' }
export function remotePathOf(inst: import('../instance').AgentInstance, p: unknown): string {
  const s = typeof p === 'string' && p ? p : '.'
  if (s.startsWith('/')) return s
  const base = remoteDirOf(inst)
  return (base.endsWith('/') ? base : base + '/') + s.replace(/^\.\//, '')
}

const MAX_READ_BYTES = 2 * 1024 * 1024
const HARD_READ_BYTES = 20 * 1024 * 1024
const MAX_LINE = 2000

// ------------------------------------------------------------------ Read
export const Read: Tool = {
  name: 'Read',
  group: 'files',
  readOnly: true,
  parallel: true,
  description: () =>
    'Read a file from the local filesystem. Returns numbered lines (`cat -n` style). Reads up to 2000 lines by default; use offset/limit (1-based line numbers) for big files. PDF, DOCX, PPTX, XLSX and EPUB are converted to text; for PDF pass pages (e.g. "1-5,8"). Always Read a file before you Write over it or Edit it. Binary files are refused; images are reported but not rendered.',
  schema: {
    type: 'object',
    properties: {
      file_path: { type: 'string', description: 'Absolute path (or relative to the working directory) of the file' },
      offset: { type: 'number', description: 'Line number to start from (1-based)' },
      limit: { type: 'number', description: 'Maximum number of lines to return' },
      pages: { type: 'string', description: 'PDF page range (not supported)' },
      allow_large: { type: 'boolean', description: 'Allow files larger than 2 MB' }
    },
    required: ['file_path']
  },
  async run(inst, input) {
    const sshT = sshOf(inst)
    if (sshT) {
      const rp = remotePathOf(inst, input.file_path)
      try {
        const text = await sshT.readFile(rp)
        inst.readSet.set(rp, Date.now())
        const lines = text.split('\n')
        const offset = Math.max(1, Math.floor(Number(input.offset) || 1))
        const limit = Math.max(1, Math.floor(Number(input.limit) || 2000))
        const slice = lines.slice(offset - 1, offset - 1 + limit)
        const width = String(offset + slice.length - 1).length
        return { output: slice.map((l, i) => String(offset + i).padStart(width, ' ') + '\t' + l).join('\n') || '(empty file)' }
      } catch (e) { return { output: 'Remote read failed: ' + errText(e), isError: true } }
    }
    const p = resolvePath(inst, input.file_path)
    const st = statSafe(p)
    if (!st) return { output: 'File not found: ' + p, isError: true }
    if (st.isDirectory()) return { output: p + ' is a directory. Use Glob or Bash ls to list it.', isError: true }
    const ext = path.extname(p).toLowerCase()
    if (DOC_EXT.has(ext)) {
      try {
        const doc = await extractDocument(p, { pages: input.pages ? String(input.pages) : undefined })
        inst.readSet.set(p, st.mtimeMs)
        try { rememberVersion(inst, p, fileVersion(p)) } catch { fileVersions.get(inst)?.delete(p) }
        const text = doc.text || '(no extractable text)'
        const lines = text.split('\n')
        const offset = Math.max(1, Math.floor(Number(input.offset) || 1))
        const limit = Math.max(1, Math.floor(Number(input.limit) || 2000))
        const slice = lines.slice(offset - 1, offset - 1 + limit)
        const width = String(offset + slice.length - 1).length
        return { output: '[Extracted ' + doc.kind.toUpperCase() + ' text: ' + lines.length + ' lines]\n' + slice.map((l, i) => String(offset + i).padStart(width, ' ') + '\t' + (l.length > MAX_LINE ? l.slice(0, MAX_LINE) + '… [line truncated]' : l)).join('\n') }
      } catch (e) { return { output: 'Document read failed: ' + errText(e), isError: true } }
    }
    if (IMAGE_EXT.has(ext)) return { output: 'Image file (' + ext.slice(1) + ', ' + st.size + ' bytes). Image contents cannot be returned as text by this tool.' }
    if (ext === '.pdf') return { output: 'PDF files are not supported by Read in this build.', isError: true }
    if (st.size > HARD_READ_BYTES) return { output: 'File is too large to read (' + st.size + ' bytes). Use Grep or Bash (head/tail) instead.', isError: true }
    if (st.size > MAX_READ_BYTES && !input.allow_large) {
      return { output: 'File is ' + st.size + ' bytes. Pass allow_large:true, or read a slice with offset/limit.', isError: true }
    }
    let buf: Buffer
    try { buf = fs.readFileSync(p) } catch (e) { return { output: 'Cannot read file: ' + errText(e), isError: true } }
    if (looksBinary(buf)) return { output: 'This looks like a binary file; refusing to print it.', isError: true }
    inst.readSet.set(p, st.mtimeMs)
    rememberVersion(inst, p, fileVersion(p, buf))
    const text = buf.toString('utf8')
    if (!text) return { output: '(the file is empty)' }
    const lines = text.split('\n')
    if (lines.length && lines[lines.length - 1] === '') lines.pop()
    const offset = Math.max(1, Math.floor(Number(input.offset) || 1))
    const limit = Math.max(1, Math.floor(Number(input.limit) || 2000))
    const slice = lines.slice(offset - 1, offset - 1 + limit)
    if (!slice.length) return { output: 'The file has only ' + lines.length + ' lines; offset ' + offset + ' is past the end.' }
    const width = String(offset + slice.length - 1).length
    const out = slice.map((l, i) => String(offset + i).padStart(width, ' ') + '\t' + (l.length > MAX_LINE ? l.slice(0, MAX_LINE) + '… [line truncated]' : l))
    let res = out.join('\n')
    if (offset - 1 + slice.length < lines.length) res += '\n… (' + (lines.length - (offset - 1 + slice.length)) + ' more lines; continue with offset=' + (offset + slice.length) + ')'
    return { output: res }
  }
}

// Capture the actual write before FileChanged hooks can modify the file again.
export const fileVersions = new WeakMap<import('../instance').AgentInstance, Map<string, string>>()

export function rememberVersion(inst: import('../instance').AgentInstance, p: string, version: string): void {
  let versions = fileVersions.get(inst)
  if (!versions) fileVersions.set(inst, versions = new Map())
  versions.set(p, version)
}

export function fileVersion(p: string, bytes?: Buffer): string {
  const st = fs.statSync(p, { bigint: true })
  if (!st.isFile() || st.size > BigInt(HARD_READ_BYTES)) throw new Error('Not a versionable file: ' + p)
  return [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs, createHash('sha256').update(bytes ?? fs.readFileSync(p)).digest('hex')].join(':')
}

function wrote(inst: import('../instance').AgentInstance, p: string, content: string): void {
  inst.readSet.set(p, statSafe(p)?.mtimeMs ?? Date.now())
  try { rememberVersion(inst, p, fileVersion(p, Buffer.from(content))) }
  catch { fileVersions.get(inst)?.delete(p) }
  inst.ctx.changedFiles.add(p)
}

function checkReadFirst(inst: import('../instance').AgentInstance, p: string, verb: string): string | null {
  const st = statSafe(p)
  if (!st) return null
  const seen = inst.readSet.get(p)
  if (seen === undefined) return 'You must Read ' + p + ' before you ' + verb + ' it.'
  if (st.mtimeMs > seen + 1) return p + ' changed on disk since you last read it. Read it again before you ' + verb + ' it.'
  return null
}

// ------------------------------------------------------------------ Write
export const Write: Tool = {
  name: 'Write',
  group: 'files',
  readOnly: false,
  parallel: false,
  description: () =>
    'Editing Nimbus\u2019s own nimbus-config.json is allowed via the normal permission flow \u2014 patch small sections, then re-read to verify. Create a new file or completely overwrite an existing one. If the file already exists you must have Read it earlier in this session. Parent folders are created. Prefer Edit for modifying existing files.',
  schema: {
    type: 'object',
    properties: {
      file_path: { type: 'string', description: 'Path of the file to write' },
      content: { type: 'string', description: 'Full file content' }
    },
    required: ['file_path', 'content']
  },
  async run(inst, input) {
    const sshT = sshOf(inst)
    if (sshT) {
      const rp = remotePathOf(inst, input.file_path)
      try { await sshT.exec('', 'mkdir -p ' + "'" + rp.slice(0, rp.lastIndexOf('/')).replace(/'/g, "'\\''") + "'"); await sshT.writeFile(rp, String(input.content ?? '')); inst.ctx.changedFiles.add(rp); return { output: 'Wrote remote file ' + rp } } catch (e) { return { output: 'Remote write failed: ' + errText(e), isError: true } }
    }
    const p = resolvePath(inst, input.file_path)
    if (typeof input.content !== 'string') return { output: 'content must be a string', isError: true }
    const existed = Boolean(statSafe(p))
    const err = checkReadFirst(inst, p, 'overwrite')
    if (err) return { output: err, isError: true }
    checkpoint(inst, p)
    try {
      fs.mkdirSync(path.dirname(p), { recursive: true })
      fs.writeFileSync(p, input.content, { encoding: 'utf8', flag: existed ? 'w' : 'wx' })
    } catch (e) {
      return { output: 'Write failed: ' + errText(e), isError: true }
    }
    wrote(inst, p, input.content)
    await fireHooks(inst.ctx.effectiveHooks || inst.ctx.deps.config().hooks, 'FileChanged', { ...hookPayloadBase(inst, inst.ctx.req.runId, inst.def?.name), file_path: p }, inst.emit, inst.ctx.hookWarned)
    const n = input.content.split('\n').length
    return { output: (existed ? 'Overwrote ' : 'Created ') + p + ' (' + n + ' lines, ' + Buffer.byteLength(input.content) + ' bytes)' }
  }
}

// ------------------------------------------------------------------ Edit
export const Edit: Tool = {
  name: 'Edit',
  group: 'files',
  readOnly: false,
  parallel: false,
  description: () =>
    'Editing Nimbus\u2019s own nimbus-config.json is allowed via the normal permission flow \u2014 patch small sections, then re-read to verify. Replace text in an existing file by exact string match. old_string must match exactly once (include enough surrounding context to make it unique) unless replace_all is true. You must Read the file first. Keep the original indentation.',
  schema: {
    type: 'object',
    properties: {
      file_path: { type: 'string' },
      old_string: { type: 'string', description: 'Exact text to replace' },
      new_string: { type: 'string', description: 'Replacement text (must differ)' },
      replace_all: { type: 'boolean', description: 'Replace every occurrence' }
    },
    required: ['file_path', 'old_string', 'new_string']
  },
  async run(inst, input) {
    const sshT = sshOf(inst)
    if (sshT) {
      const rp = remotePathOf(inst, input.file_path)
      const oldS2 = String(input.old_string ?? ''); const newS2 = String(input.new_string ?? '')
      try {
        if (!oldS2) return { output: 'old_string must not be empty', isError: true }
        const before = await sshT.readFile(rp)
        let count = 0; let first = -1
        for (let i = before.indexOf(oldS2); i >= 0; i = before.indexOf(oldS2, i + oldS2.length)) { if (first < 0) first = i; count++ }
        if (!count) return { output: 'old_string was not found in ' + rp, isError: true }
        if (count > 1 && !input.replace_all) return { output: 'old_string occurs ' + count + ' times; add context or set replace_all', isError: true }
        const after = input.replace_all ? before.split(oldS2).join(newS2) : before.slice(0, first) + newS2 + before.slice(first + oldS2.length)
        await sshT.writeFile(rp, after)
        inst.ctx.changedFiles.add(rp)
        return { output: 'Edited remote file ' + rp + '\n' + replacementDiff(before, first, oldS2, newS2) }
      } catch (e) { return { output: 'Remote edit failed: ' + errText(e), isError: true } }
    }
    const p = resolvePath(inst, input.file_path)
    const oldS = String(input.old_string ?? '')
    const newS = String(input.new_string ?? '')
    if (!statSafe(p)) return { output: 'File not found: ' + p, isError: true }
    if (oldS === newS) return { output: 'old_string and new_string are identical; nothing to change.', isError: true }
    if (!oldS) return { output: 'old_string must not be empty (use Write to create a file).', isError: true }
    const err = checkReadFirst(inst, p, 'edit')
    if (err) return { output: err, isError: true }
    let before: string
    try { before = fs.readFileSync(p, 'utf8') } catch (e) { return { output: 'Cannot read file: ' + errText(e), isError: true } }
    let count = 0
    let first = -1
    for (let i = before.indexOf(oldS); i >= 0; i = before.indexOf(oldS, i + oldS.length)) {
      if (first < 0) first = i
      count++
    }
    if (count === 0) return { output: 'old_string was not found in ' + p + '. It must match the file exactly, including whitespace.', isError: true }
    if (count > 1 && !input.replace_all) {
      return { output: 'old_string occurs ' + count + ' times in ' + p + '. Add more surrounding context to make it unique, or set replace_all to true.', isError: true }
    }
    const after = input.replace_all ? before.split(oldS).join(newS) : before.slice(0, first) + newS + before.slice(first + oldS.length)
    checkpoint(inst, p)
    try { fs.writeFileSync(p, after, 'utf8') } catch (e) { return { output: 'Write failed: ' + errText(e), isError: true } }
    wrote(inst, p, after)
    await fireHooks(inst.ctx.effectiveHooks || inst.ctx.deps.config().hooks, 'FileChanged', { ...hookPayloadBase(inst, inst.ctx.req.runId, inst.def?.name), file_path: p }, inst.emit, inst.ctx.hookWarned)
    return { output: 'Edited ' + p + (input.replace_all ? ' (' + count + ' replacements)' : '') + '\n' + replacementDiff(before, first, oldS, newS) }
  }
}

// ------------------------------------------------------------------ NotebookEdit
export const NotebookEdit: Tool = {
  name: 'NotebookEdit',
  group: 'files',
  readOnly: false,
  parallel: false,
  description: () =>
    'Read the notebook first. Edit one cell of a Jupyter notebook (.ipynb). edit_mode "replace" (default) swaps the cell source, "insert" adds a new cell after cell_id (or at the top when cell_id is omitted), "delete" removes the cell. cell_id is the cell id or a zero-based index ("0", "cell-2").',
  schema: {
    type: 'object',
    properties: {
      notebook_path: { type: 'string' },
      cell_id: { type: 'string' },
      new_source: { type: 'string' },
      cell_type: { type: 'string', enum: ['code', 'markdown'] },
      edit_mode: { type: 'string', enum: ['replace', 'insert', 'delete'] }
    },
    required: ['notebook_path', 'new_source']
  },
  async run(inst, input) {
    if (sshOf(inst)) return { output: 'NotebookEdit is not supported over SSH.', isError: true }
    const p = resolvePath(inst, input.notebook_path)
    if (!p.endsWith('.ipynb')) return { output: 'notebook_path must point to a .ipynb file', isError: true }
    if (!statSafe(p)) return { output: 'Notebook not found: ' + p, isError: true }
    const err = checkReadFirst(inst, p, 'edit')
    if (err) return { output: err, isError: true }
    let nb: { cells: Array<Record<string, any>> }
    try { nb = JSON.parse(fs.readFileSync(p, 'utf8')) } catch (e) { return { output: 'Invalid notebook JSON: ' + errText(e), isError: true } }
    if (!Array.isArray(nb.cells)) return { output: 'Notebook has no cells array', isError: true }
    const mode = input.edit_mode || 'replace'
    const find = (): number => {
      const id = input.cell_id
      if (id == null || id === '') return -1
      let i = nb.cells.findIndex((c) => c.id === id)
      if (i < 0) {
        const m = /^(?:cell-)?(\d+)$/.exec(String(id))
        if (m) i = Number(m[1])
      }
      return i >= 0 && i < nb.cells.length ? i : -2
    }
    const toSource = (s: string): string[] => s.split('\n').map((l, i, a) => (i < a.length - 1 ? l + '\n' : l))
    const idx = find()
    if (idx === -2) return { output: 'cell_id ' + input.cell_id + ' not found', isError: true }
    if (mode === 'insert') {
      const cell: Record<string, any> = { cell_type: input.cell_type || 'code', metadata: {}, source: toSource(String(input.new_source)), id: Math.random().toString(36).slice(2, 10) }
      if (cell.cell_type === 'code') { cell.outputs = []; cell.execution_count = null }
      nb.cells.splice(idx + 1, 0, cell)
    } else if (mode === 'delete') {
      if (idx < 0) return { output: 'cell_id is required for delete', isError: true }
      nb.cells.splice(idx, 1)
    } else {
      if (idx < 0) return { output: 'cell_id is required for replace', isError: true }
      nb.cells[idx].source = toSource(String(input.new_source))
      if (input.cell_type) nb.cells[idx].cell_type = input.cell_type
      if (nb.cells[idx].cell_type === 'code') { nb.cells[idx].outputs = []; nb.cells[idx].execution_count = null }
    }
    checkpoint(inst, p)
    const serialized = JSON.stringify(nb, null, 1) + '\n'
    try { fs.writeFileSync(p, serialized, 'utf8') } catch (e) { return { output: 'Write failed: ' + errText(e), isError: true } }
    wrote(inst, p, serialized)
    await fireHooks(inst.ctx.effectiveHooks || inst.ctx.deps.config().hooks, 'FileChanged', { ...hookPayloadBase(inst, inst.ctx.req.runId, inst.def?.name), file_path: p }, inst.emit, inst.ctx.hookWarned)
    return { output: 'Notebook updated (' + mode + ') — now ' + nb.cells.length + ' cells' }
  }
}

// ------------------------------------------------------------------ Glob
export function globToRegExp(glob: string): RegExp {
  let re = ''
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i++
        if (glob[i + 1] === '/') { i++; re += '(?:.*/)?' } else re += '.*'
      } else re += '[^/]*'
    } else if (c === '?') re += '[^/]'
    else if (c === '{') {
      const j = glob.indexOf('}', i)
      if (j > i) {
        re += '(?:' + glob.slice(i + 1, j).split(',').map((x) => x.replace(/[.+^$()|\\]/g, '\\$&').replace(/\*/g, '[^/]*')).join('|') + ')'
        i = j
      } else re += '\\{'
    } else if (c === '[') {
      const j = glob.indexOf(']', i)
      if (j > i) { re += glob.slice(i, j + 1); i = j } else re += '\\['
    } else if ('.+^$()|\\}]'.includes(c)) re += '\\' + c
    else re += c
  }
  return new RegExp('^' + re + '$')
}

const SKIP_DIRS = new Set(['.git', 'node_modules', '.DS_Store', '.hg', '.svn'])

export function walk(root: string, visit: (abs: string, rel: string, st: fs.Stats) => boolean | void, includeHeavy: boolean): void {
  const stack: string[] = [root]
  let count = 0
  while (stack.length) {
    const dir = stack.pop() as string
    let entries: fs.Dirent[]
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { continue }
    for (const e of entries) {
      if (!includeHeavy && SKIP_DIRS.has(e.name)) continue
      const abs = path.join(dir, e.name)
      let st: fs.Stats
      try { st = fs.statSync(abs) } catch { continue }
      if (++count > 200000) return
      const rel = path.relative(root, abs).split(path.sep).join('/')
      if (visit(abs, rel, st) === false) return
      if (e.isDirectory() && !e.isSymbolicLink()) stack.push(abs)
    }
  }
}

export const Glob: Tool = {
  name: 'Glob',
  group: 'files',
  readOnly: true,
  parallel: true,
  description: () =>
    'Find files by glob pattern (supports **, *, ?, {a,b}), e.g. "src/**/*.ts". Results are file paths sorted by most recently modified. Skips .git and node_modules unless the pattern names them.',
  schema: {
    type: 'object',
    properties: {
      pattern: { type: 'string' },
      path: { type: 'string', description: 'Directory to search (defaults to the working directory)' }
    },
    required: ['pattern']
  },
  async run(inst, input) {
    const sshT = sshOf(inst)
    if (sshT) {
      try { const files = await sshT.glob(remotePathOf(inst, input.path), String(input.pattern || '')); return { output: files.length ? files.slice(0, 250).join('\n') : 'No files matched ' + String(input.pattern) } } catch (e) { return { output: 'Remote glob failed: ' + errText(e), isError: true } }
    }
    let pattern = String(input.pattern || '')
    if (!pattern) return { output: 'pattern is required', isError: true }
    let root = resolvePath(inst, input.path)
    if (path.isAbsolute(pattern)) {
      const g = pattern.search(/[*?[{]/)
      const staticPart = g >= 0 ? pattern.slice(0, g) : pattern
      const dir = g >= 0 ? staticPart.slice(0, staticPart.lastIndexOf('/') + 1) || '/' : path.dirname(pattern)
      root = dir
      pattern = g >= 0 ? pattern.slice(dir.length) : path.basename(pattern)
    }
    const st = statSafe(root)
    if (!st || !st.isDirectory()) return { output: 'Directory not found: ' + root, isError: true }
    const re = globToRegExp(pattern.replace(/^\.\//, ''))
    const heavy = /node_modules|\.git/.test(pattern)
    const found: Array<{ p: string; m: number }> = []
    walk(root, (abs, rel, s) => {
      if (s.isFile() && (re.test(rel) || (!pattern.includes('/') && re.test(path.basename(abs))))) found.push({ p: abs, m: s.mtimeMs })
      return found.length < 20000
    }, heavy)
    found.sort((a, b) => b.m - a.m)
    if (!found.length) return { output: 'No files matched ' + input.pattern }
    const cap = 250
    const out = found.slice(0, cap).map((f) => f.p).join('\n')
    return { output: out + (found.length > cap ? '\n… ' + (found.length - cap) + ' more (narrow the pattern)' : '') }
  }
}

// ------------------------------------------------------------------ Grep
let rgPath: string | null | undefined
function findRg(): Promise<string | null> {
  if (rgPath !== undefined) return Promise.resolve(rgPath)
  return new Promise((resolve) => {
    execFile('/usr/bin/which', ['rg'], { env: childEnv() }, (err, stdout) => {
      rgPath = !err && stdout.trim() ? stdout.trim().split('\n')[0] : null
      resolve(rgPath)
    })
  })
}

function run(bin: string, args: string[], cwd: string, signal: AbortSignal): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(bin, args, { cwd, env: childEnv(), maxBuffer: 20 * 1024 * 1024, signal, timeout: 60000 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as NodeJS.ErrnoException & { code?: unknown }).code === 'number' ? ((err as unknown as { code: number }).code) : 2) : 0
      resolve({ code, stdout: String(stdout || ''), stderr: String(stderr || '') + (err && code === 2 && !stderr ? errText(err) : '') })
    })
  })
}

const RG_TYPES: Record<string, string> = { js: 'js', ts: 'ts', py: 'py', rust: 'rust', go: 'go', java: 'java', md: 'md', json: 'json', css: 'css', html: 'html' }

export const Grep: Tool = {
  name: 'Grep',
  group: 'files',
  readOnly: true,
  parallel: true,
  description: () =>
    'Search file contents with a regular expression (ripgrep syntax when rg is installed, otherwise grep -E). output_mode: "files_with_matches" (default), "content" (matching lines; supports -n, -B/-A/-C context, -o) or "count". Filter with glob or type; head_limit/offset paginate (default 250 lines).',
  schema: {
    type: 'object',
    properties: {
      pattern: { type: 'string' },
      path: { type: 'string', description: 'File or directory to search (default: working directory)' },
      glob: { type: 'string', description: 'Only search files matching this glob, e.g. "*.tsx"' },
      output_mode: { type: 'string', enum: ['content', 'files_with_matches', 'count'] },
      '-B': { type: 'number' },
      '-A': { type: 'number' },
      '-C': { type: 'number' },
      context: { type: 'number' },
      '-n': { type: 'boolean' },
      '-i': { type: 'boolean' },
      '-o': { type: 'boolean' },
      type: { type: 'string', description: 'File type, e.g. js, py, rust' },
      head_limit: { type: 'number' },
      offset: { type: 'number' },
      multiline: { type: 'boolean' }
    },
    required: ['pattern']
  },
  async run(inst, input) {
    const sshT = sshOf(inst)
    if (sshT) {
      try { const out = await sshT.grep(remoteDirOf(inst), String(input.pattern || ''), input.path ? remotePathOf(inst, input.path) : undefined, input.glob ? String(input.glob) : undefined); return { output: out.trim() ? truncateMiddle(out.trim()) : 'No matches found for ' + String(input.pattern) } } catch (e) { return { output: 'Remote grep failed: ' + errText(e), isError: true } }
    }
    const pattern = String(input.pattern || '')
    if (!pattern) return { output: 'pattern is required', isError: true }
    const target = resolvePath(inst, input.path)
    if (!statSafe(target)) return { output: 'Path not found: ' + target, isError: true }
    const mode: string = input.output_mode || 'files_with_matches'
    const ctxN = input['-C'] ?? input.context
    const rg = await findRg()
    let res: { code: number; stdout: string; stderr: string }
    if (rg) {
      const a: string[] = ['--color', 'never', '--no-heading', '--hidden', '--glob', '!.git']
      if (mode === 'files_with_matches') a.push('-l')
      else if (mode === 'count') a.push('-c')
      else {
        if (input['-n'] !== false) a.push('-n')
        if (input['-B'] != null) a.push('-B', String(Number(input['-B'])))
        if (input['-A'] != null) a.push('-A', String(Number(input['-A'])))
        if (ctxN != null) a.push('-C', String(Number(ctxN)))
        if (input['-o']) a.push('-o')
      }
      if (input['-i']) a.push('-i')
      if (input.multiline) a.push('-U', '--multiline-dotall')
      if (input.glob) a.push('--glob', String(input.glob))
      if (input.type) a.push('--type', RG_TYPES[String(input.type)] || String(input.type))
      if (mode !== 'content' || true) a.push('--with-filename')
      a.push('-e', pattern, '--', target)
      res = await run(rg, a, inst.cwd, inst.signal)
    } else {
      const a: string[] = ['-rE', '-I', '--exclude-dir=.git', '--exclude-dir=node_modules']
      if (mode === 'files_with_matches') a.push('-l')
      else if (mode === 'count') a.push('-c')
      else {
        if (input['-n'] !== false) a.push('-n')
        if (input['-B'] != null) a.push('-B', String(Number(input['-B'])))
        if (input['-A'] != null) a.push('-A', String(Number(input['-A'])))
        if (ctxN != null) a.push('-C', String(Number(ctxN)))
        if (input['-o']) a.push('-o')
      }
      if (input['-i']) a.push('-i')
      if (input.glob) a.push('--include=' + String(input.glob))
      a.push('-e', pattern, '--', target)
      res = await run('/usr/bin/grep', a, inst.cwd, inst.signal)
    }
    if (res.code === 1 && !res.stdout) return { output: 'No matches found for ' + pattern }
    if (res.code > 1) return { output: 'Search failed: ' + (res.stderr || 'exit ' + res.code).trim().slice(0, 500), isError: true }
    let lines = res.stdout.split('\n')
    if (lines[lines.length - 1] === '') lines.pop()
    if (mode === 'count') lines = lines.filter((l) => !/:0$/.test(l))
    const off = Math.max(0, Math.floor(Number(input.offset) || 0))
    const limit = input.head_limit === 0 ? Infinity : Math.max(1, Math.floor(Number(input.head_limit) || 250))
    const total = lines.length
    lines = lines.slice(off, off + limit)
    let out = lines.join('\n')
    if (off + lines.length < total) out += '\n… ' + (total - off - lines.length) + ' more lines (use offset=' + (off + lines.length) + ')'
    return { output: truncateMiddle(out, 1_000_000) }
  }
}
