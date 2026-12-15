// Voice: local speech-to-text + text-to-speech in the main process.
//
// Transcription runs fully on this Mac with whichever Whisper engine is
// installed, in this order:
//   1. whisper-cli (whisper.cpp, e.g. brew install whisper-cpp) with a ggml model
//   2. mlx_whisper (Apple Silicon; found via PATH or uvx --from mlx-whisper)
//   3. whisper (openai-whisper pip package)
// The renderer records the microphone and sends 16 kHz mono WAV, so no
// ffmpeg is needed. Speech reads through the macOS say command.
import { spawn } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { systemPreferences } from 'electron'

export type VoiceEngine = 'whisper-cli' | 'mlx-whisper' | 'openai-whisper' | 'none'
export type VoiceSpeed = 'slow' | 'normal' | 'fast'

export interface VoiceStatus {
  engine: VoiceEngine
  enginePath: string | null
  ggmlModel: string | null
  say: boolean
  mic: string
}

export interface TranscribeOpts { language?: string; model?: string }
export interface SpeakOpts { voiceName?: string; speed?: VoiceSpeed }

const EXTRA_BIN_DIRS = ['/opt/homebrew/bin', '/usr/local/bin', path.join(os.homedir(), '.local/bin'), path.join(os.homedir(), '.bun/bin'), path.join(os.homedir(), '.cargo/bin'), '/usr/bin']

function findBin(name: string): string | null {
  const dirs = [...new Set([...(process.env.PATH || '').split(':'), ...EXTRA_BIN_DIRS])].filter(Boolean)
  for (const d of dirs) {
    const p = path.join(d, name)
    try { if (fs.existsSync(p)) return p } catch { /* skip */ }
  }
  return null
}

const GGML_DIRS = [
  path.join(os.homedir(), '.cache/whisper.cpp'),
  path.join(os.homedir(), 'whisper.cpp/models'),
  path.join(os.homedir(), '.local/share/whisper.cpp/models'),
  path.join(os.homedir(), 'Library/Caches/whisper.cpp')
]
const GGML_PREF = ['large-v3-turbo', 'large-v3-q5', 'large-v3', 'medium.en', 'medium', 'small.en', 'small', 'base.en', 'base', 'tiny.en', 'tiny']

function findGgmlModel(explicit?: string): string | null {
  if (explicit) {
    if (explicit.endsWith('.bin') && fs.existsSync(explicit)) return explicit
    for (const d of GGML_DIRS) {
      const cand = path.join(d, explicit.endsWith('.bin') ? explicit : 'ggml-' + explicit + '.bin')
      if (fs.existsSync(cand)) return cand
    }
  }
  for (const pref of GGML_PREF) {
    for (const d of GGML_DIRS) {
      try {
        const hit = fs.readdirSync(d).find((f) => f.includes(pref) && f.endsWith('.bin'))
        if (hit) return path.join(d, hit)
      } catch { /* try next */ }
    }
  }
  return null
}

interface DetectedEngine { kind: Exclude<VoiceEngine, 'none'>; cmd: string[] }

function detectEngine(): DetectedEngine | null {
  const cli = findBin('whisper-cli')
  if (cli && findGgmlModel()) return { kind: 'whisper-cli', cmd: [cli] }
  const mlx = findBin('mlx_whisper')
  if (mlx) return { kind: 'mlx-whisper', cmd: [mlx] }
  const uvx = findBin('uvx')
  if (uvx) return { kind: 'mlx-whisper', cmd: [uvx, '--from', 'mlx-whisper', 'mlx_whisper'] }
  const py = findBin('whisper')
  if (py) return { kind: 'openai-whisper', cmd: [py] }
  if (cli) return { kind: 'whisper-cli', cmd: [cli] }
  return null
}

export function voiceStatus(configuredModel?: string): VoiceStatus {
  const det = detectEngine()
  let mic = 'unknown'
  try { mic = systemPreferences.getMediaAccessStatus('microphone') } catch { /* non-macOS */ }
  return {
    engine: det ? det.kind : 'none',
    enginePath: det ? det.cmd[0] : null,
    ggmlModel: findGgmlModel(configuredModel),
    say: !!findBin('say'),
    mic
  }
}

const NO_ENGINE_HINT =
  'No local Whisper engine found. Install one: brew install whisper-cpp (plus a ggml model in ~/.cache/whisper.cpp), ' +
  'or Apple-Silicon MLX Whisper via uv tool install mlx-whisper (uvx --from mlx-whisper is used automatically when uv is present).'

function whisperLang(language?: string): string | null {
  if (!language || language === 'auto') return null
  const code = language.split('-')[0].toLowerCase()
  return code || null
}

function mlxModelId(model?: string): string {
  const m = (model || '').trim()
  if (m && !m.endsWith('.bin')) return m
  return 'mlx-community/whisper-small-mlx'
}

function pyModelName(model?: string): string {
  const m = (model || '').toLowerCase()
  if (m.includes('turbo')) return 'turbo'
  if (m.includes('large')) return 'large-v3'
  if (m.includes('medium')) return 'medium'
  if (m.includes('base')) return 'base'
  if (m.includes('tiny')) return 'tiny'
  return 'small'
}

function run(cmd: string[], args: string[], timeoutMs: number): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    // Finder-launched apps inherit a minimal PATH; uvx/python subprocesses need
    // the usual tool dirs to resolve their own helpers.
    const env = { ...process.env, PATH: [...EXTRA_BIN_DIRS, ...(process.env.PATH || '').split(':')].filter(Boolean).join(':') }
    const child = spawn(cmd[0], [...cmd.slice(1), ...args], { stdio: ['ignore', 'pipe', 'pipe'], env })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch { /* already gone */ } reject(new Error('Timed out')) }, timeoutMs)
    child.stdout.on('data', (d) => { stdout += d.toString() })
    child.stderr.on('data', (d) => { stderr += d.toString() })
    child.on('error', (e) => { clearTimeout(timer); reject(e) })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve({ stdout, stderr })
      else reject(new Error((stderr || stdout).trim().split('\n').slice(-3).join(' ') || ('exited with code ' + code)))
    })
  })
}

const MLX_DRIVER = `
import sys, wave, json
import numpy as np
import mlx_whisper
wav_path, model = sys.argv[1], sys.argv[2]
lang = sys.argv[3] if len(sys.argv) > 3 else ''
with wave.open(wav_path, 'rb') as w:
    n = w.getnframes(); raw = w.readframes(n); ch = w.getnchannels(); sw = w.getsampwidth()
    assert sw == 2, 'expected 16-bit WAV'
audio = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
if ch > 1:
    audio = audio.reshape(-1, ch).mean(axis=1)
kwargs = {}
if lang:
    kwargs['language'] = lang
result = mlx_whisper.transcribe(audio, path_or_hf_repo=model, **kwargs)
print(json.dumps({'text': result.get('text', '')}))
`

function mlxDriverCmd(det: DetectedEngine): string[] | null {
  // The uvx driver is preferred whenever uv is around: it decodes WAV via the
  // stdlib, so it works without ffmpeg (the mlx_whisper CLI needs ffmpeg).
  const uvx = findBin('uvx')
  if (uvx) return [uvx, '--from', 'mlx-whisper', 'python']
  const bin = det.cmd[0]
  const candidates = [
    path.join(path.dirname(bin), 'python'),
    path.join(os.homedir(), '.local/share/uv/tools/mlx-whisper/bin/python')
  ]
  const found = candidates.find((p) => fs.existsSync(p))
  return found ? [found] : null
}

function readJsonText(jsonPath: string): string | null {
  try {
    const j = JSON.parse(fs.readFileSync(jsonPath, 'utf8'))
    if (typeof j.text === 'string') return j.text
    if (Array.isArray(j.transcription)) return j.transcription.map((s: any) => s.text || '').join(' ')
    return null
  } catch { return null }
}

export async function transcribeWav(wav: Buffer, opts: TranscribeOpts): Promise<{ text: string; engine: VoiceEngine }> {
  if (!wav || wav.length < 1000) throw new Error('That recording was too short to transcribe.')
  const det = detectEngine()
  const ggmlModel = findGgmlModel(opts.model)
  if (!det || (det.kind === 'whisper-cli' && !ggmlModel)) {
    throw new Error(det && det.kind === 'whisper-cli' && !ggmlModel
      ? 'whisper.cpp is installed but no ggml model was found. Put one in ~/.cache/whisper.cpp (e.g. ggml-small.bin) or pick an MLX model in Settings, Capabilities, Voice.'
      : NO_ENGINE_HINT)
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-voice-'))
  try {
    const wavPath = path.join(dir, 'audio.wav')
    fs.writeFileSync(wavPath, wav)
    const lang = whisperLang(opts.language)
    if (det.kind === 'whisper-cli') {
      const outBase = path.join(dir, 'out')
      await run(det.cmd, ['-m', ggmlModel as string, '-f', wavPath, '-oj', '-of', outBase, ...(lang ? ['-l', lang] : []), '-np'], 300000)
      const text = readJsonText(outBase + '.json')
      if (text == null) throw new Error('Whisper produced no transcript.')
      return { text: text.trim(), engine: det.kind }
    }
    if (det.kind === 'mlx-whisper') {
      // Prefer a small Python driver that decodes the WAV with the stdlib, so
      // MLX Whisper also works without ffmpeg (its CLI shells out to ffmpeg).
      const driverCmd = mlxDriverCmd(det)
      let driverErr = ''
      if (driverCmd) {
        try {
          const driverPath = path.join(dir, 'mlx_driver.py')
          fs.writeFileSync(driverPath, MLX_DRIVER, 'utf8')
          const res = await run(driverCmd, [driverPath, wavPath, mlxModelId(opts.model), lang || ''], 600000)
          const lines = res.stdout.trim().split('\n')
          const parsed = JSON.parse(lines[lines.length - 1]) as { text?: string }
          if (typeof parsed.text === 'string') return { text: parsed.text.trim(), engine: det.kind }
          driverErr = 'driver returned no text'
        } catch (e) { driverErr = e instanceof Error ? e.message : String(e) }
      }
      const res = await run(det.cmd, [wavPath, '--model', mlxModelId(opts.model), '--output-format', 'json', '--output-dir', dir, ...(lang ? ['--language', lang] : [])], 600000)
      let text = readJsonText(path.join(dir, 'audio.json'))
      if (text == null) {
        const anyJson = fs.readdirSync(dir).find((f) => f.endsWith('.json'))
        if (anyJson) text = readJsonText(path.join(dir, anyJson))
      }
      if (text == null) throw new Error('MLX Whisper produced no transcript.' + (driverErr ? ' Driver: ' + driverErr + '.' : '') + ' CLI: ' + (res.stderr || '').trim().split('\n').slice(-2).join(' '))
      return { text: text.trim(), engine: det.kind }
    }
    await run(det.cmd, [wavPath, '--model', pyModelName(opts.model), '--output_format', 'json', '--output_dir', dir, ...(lang ? ['--language', lang] : [])], 600000)
    const text = readJsonText(path.join(dir, 'audio.json'))
    if (text == null) throw new Error('Whisper produced no transcript.')
    return { text: text.trim(), engine: det.kind }
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
}

let voicesCache: { name: string; lang: string }[] | null = null
export async function listVoices(): Promise<{ name: string; lang: string }[]> {
  if (voicesCache) return voicesCache
  const sayBin = findBin('say')
  if (!sayBin) return []
  try {
    const { stdout } = await run([sayBin], ['-v', '?'], 15000)
    voicesCache = stdout.split('\n').map((line) => {
      const m = /^(.+?)\s{2,}(\S+)\s+#/.exec(line)
      return m ? { name: m[1].trim(), lang: m[2] } : null
    }).filter((v): v is { name: string; lang: string } => !!v)
  } catch { voicesCache = [] }
  return voicesCache
}

export function cleanSpeakText(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' code omitted. ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[(.+?)\]\(.+?\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'link')
    .replace(/[#>*_~|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function chunkText(text: string, max = 350): string[] {
  const chunks: string[] = []
  let cur = ''
  for (const part of text.split(/(?<=[.!?…])\s+/)) {
    if (!part) continue
    if ((cur + ' ' + part).trim().length > max && cur) { chunks.push(cur.trim()); cur = part }
    else cur = (cur + ' ' + part).trim()
  }
  if (cur) chunks.push(cur)
  return chunks.filter(Boolean)
}

let speakingChild: ReturnType<typeof spawn> | null = null

export function stopSpeaking(): void {
  if (speakingChild) { try { speakingChild.kill('SIGTERM') } catch { /* ignore */ } speakingChild = null }
}

const RATES: Record<VoiceSpeed, number> = { slow: 150, normal: 180, fast: 225 }

function sayOnce(sayBin: string, args: string[], text: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(sayBin, args, { stdio: ['pipe', 'ignore', 'pipe'] })
    speakingChild = child
    let settled = false
    const done = (e?: Error): void => {
      if (settled) return
      settled = true
      if (speakingChild === child) speakingChild = null
      if (e) reject(e); else resolve()
    }
    child.on('error', done)
    child.on('close', (code) => done(code === 0 || code === null ? undefined : new Error('say exited with code ' + code)))
    child.stdin.on('error', () => { /* downstream may close on stop */ })
    child.stdin.end(text)
  })
}

export async function speak(text: string, opts: SpeakOpts): Promise<{ engine: 'say'; chunks: number }> {
  const sayBin = findBin('say')
  if (!sayBin) throw new Error('macOS say was not found on this Mac.')
  stopSpeaking()
  const clean = cleanSpeakText(text)
  if (!clean) return { engine: 'say', chunks: 0 }
  const args: string[] = []
  if (opts.voiceName) args.push('-v', opts.voiceName)
  args.push('-r', String(RATES[opts.speed || 'normal'] || RATES.normal))
  const chunks = chunkText(clean)
  for (const c of chunks) await sayOnce(sayBin, args, c)
  return { engine: 'say', chunks: chunks.length }
}