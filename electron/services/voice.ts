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

export type VoiceEngine = 'whisper-cli' | 'mlx-whisper' | 'openai-whisper' | 'macos-speech' | 'none'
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
  const fallback = !det && process.platform === 'darwin' ? 'macos-speech' as const : null
  return {
    engine: det ? det.kind : (fallback || 'none'),
    enginePath: det ? det.cmd[0] : null,
    ggmlModel: findGgmlModel(configuredModel),
    say: !!findBin('say'),
    mic
  }
}

const NO_ENGINE_HINT =
  'No local speech engine is available. Nimbus tries macOS on-device Speech first and then Whisper. ' +
  'For higher accuracy you can also install whisper.cpp (brew install whisper-cpp plus a ggml model in ~/.cache/whisper.cpp), ' +
  'or Apple-Silicon MLX Whisper via uv tool install mlx-whisper.'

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

// --- macOS on-device Speech fallback (no external install required) ---
const SPEECH_SWIFT = String.raw`import Foundation
import Speech
import AVFoundation

let args = CommandLine.arguments
let liveEmitQueue = DispatchQueue(label: "app.nimbus.speech.emit")
func liveEmit(_ obj: [String: Any]) {
    liveEmitQueue.sync {
        if let d = try? JSONSerialization.data(withJSONObject: obj, options: []), let s = String(data: d, encoding: .utf8) {
            print(s)
            fflush(stdout)
        }
    }
}

// Live narration mode: nimbus-speech --live [lang]
// Records the microphone with AVAudioEngine and transcribes on-device with SFSpeechRecognizer,
// printing newline-delimited JSON {type:"status"|"partial"|"final"|"error", ...} on stdout.
if args.count > 1 && args[1] == "--live" {
    let lang = args.count > 2 && !args[2].isEmpty ? args[2] : Locale.current.identifier
    signal(SIGPIPE, SIG_IGN)
    let sem = DispatchSemaphore(value: 0)
    var speechAuth: SFSpeechRecognizerAuthorizationStatus = .notDetermined
    SFSpeechRecognizer.requestAuthorization { s in speechAuth = s; sem.signal() }
    _ = sem.wait(timeout: .now() + 60)
    guard speechAuth == .authorized else {
        liveEmit(["type": "error", "code": "speech-auth", "message": "Speech Recognition is not authorized. Grant Speech Recognition in System Settings → Privacy & Security."])
        exit(3)
    }
    let msem = DispatchSemaphore(value: 0)
    var micGranted = false
    AVCaptureDevice.requestAccess(for: .audio) { g in micGranted = g; msem.signal() }
    _ = msem.wait(timeout: .now() + 60)
    guard micGranted else {
        liveEmit(["type": "error", "code": "mic-auth", "message": "Microphone access was denied. Grant Microphone access in System Settings → Privacy & Security."])
        exit(3)
    }
    guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: lang)) ?? SFSpeechRecognizer() else {
        liveEmit(["type": "error", "code": "recognizer", "message": "Speech recognizer unavailable for this language."])
        exit(4)
    }
    guard recognizer.isAvailable else {
        liveEmit(["type": "error", "code": "recognizer-unavailable", "message": "On-device speech recognition is not available right now."])
        exit(4)
    }
    let engine = AVAudioEngine()
    let input = engine.inputNode
    let format = input.outputFormat(forBus: 0)
    if format.sampleRate <= 0 || format.channelCount == 0 {
        liveEmit(["type": "error", "code": "no-mic", "message": "No microphone input was found."])
        exit(5)
    }
    let lock = NSLock()
    var running = true
    var stopped = false
    var lastPartial = ""
    var currentRequest: SFSpeechAudioBufferRecognitionRequest? = nil
    var currentTask: SFSpeechRecognitionTask? = nil
    var lastErrorAt = Date(timeIntervalSince1970: 0)

    func makeRequest() -> SFSpeechAudioBufferRecognitionRequest {
        let req = SFSpeechAudioBufferRecognitionRequest()
        req.requiresOnDeviceRecognition = true
        req.shouldReportPartialResults = true
        req.taskHint = .dictation
        return req
    }

    var startTask: ((SFSpeechAudioBufferRecognitionRequest) -> Void)!

    startTask = { req in
        lock.lock()
        currentTask?.cancel()
        currentRequest = req
        lock.unlock()
        currentTask = recognizer.recognitionTask(with: req) { result, error in
            if let r = result {
                let text = r.bestTranscription.formattedString.trimmingCharacters(in: .whitespacesAndNewlines)
                if r.isFinal {
                    if !text.isEmpty { liveEmit(["type": "final", "text": text]) }
                    lastPartial = ""
                    lock.lock()
                    let still = running
                    let next = makeRequest()
                    currentRequest = next
                    lock.unlock()
                    if still {
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) {
                            lock.lock(); let go = running; lock.unlock()
                            if go { startTask(next) }
                        }
                    }
                } else if !text.isEmpty {
                    lastPartial = text
                    liveEmit(["type": "partial", "text": text])
                }
            }
            if let e = error {
                let ns = e as NSError
                if ns.domain == "kAFAssistantErrorDomain" && (ns.code == 1110 || ns.code == 216) {
                    if !lastPartial.isEmpty { liveEmit(["type": "final", "text": lastPartial]); lastPartial = "" }
                    lock.lock()
                    let still = running
                    let next = makeRequest()
                    currentRequest = next
                    lock.unlock()
                    if still {
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) {
                            lock.lock(); let go = running; lock.unlock()
                            if go { startTask(next) }
                        }
                    }
                } else if ns.code != 203 && ns.code != 301 && ns.code != 216 {
                    let now = Date()
                    if now.timeIntervalSince(lastErrorAt) > 1.0 {
                        lastErrorAt = now
                        liveEmit(["type": "error", "message": e.localizedDescription])
                    }
                    if !lastPartial.isEmpty { liveEmit(["type": "final", "text": lastPartial]); lastPartial = "" }
                    lock.lock()
                    let still = running
                    let next = makeRequest()
                    currentRequest = next
                    lock.unlock()
                    if still {
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
                            lock.lock(); let go = running; lock.unlock()
                            if go { startTask(next) }
                        }
                    }
                }
            }
        }
    }

    let first = makeRequest()
    startTask(first)
    input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in
        lock.lock()
        let req = currentRequest
        lock.unlock()
        req?.append(buffer)
    }
    engine.prepare()
    do { try engine.start() } catch {
        liveEmit(["type": "error", "code": "engine", "message": "Could not start the microphone: " + error.localizedDescription])
        exit(6)
    }
    liveEmit(["type": "status", "state": "listening"])
    signal(SIGTERM, SIG_IGN)
    signal(SIGINT, SIG_IGN)
    let sigQueue = DispatchQueue(label: "app.nimbus.speech.signal")
    let sigTerm = DispatchSource.makeSignalSource(signal: SIGTERM, queue: sigQueue)
    let sigInt = DispatchSource.makeSignalSource(signal: SIGINT, queue: sigQueue)
    sigTerm.setEventHandler { stopped = true }
    sigInt.setEventHandler { stopped = true }
    sigTerm.resume()
    sigInt.resume()
    var timer: Timer?
    timer = Timer.scheduledTimer(withTimeInterval: 0.15, repeats: true) { t in
        if stopped {
            t.invalidate()
            lock.lock()
            running = false
            let req = currentRequest
            currentRequest = nil
            lock.unlock()
            input.removeTap(onBus: 0)
            req?.endAudio()
            let tail = lastPartial.trimmingCharacters(in: .whitespacesAndNewlines)
            if !tail.isEmpty { liveEmit(["type": "final", "text": tail]); lastPartial = "" }
            engine.stop()
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { exit(0) }
        }
    }
    if let tm = timer { RunLoop.main.add(tm, forMode: .common) }
    _ = currentTask
    RunLoop.main.run()
    exit(0)
}

guard args.count > 1 else { fputs("usage: nimbus-speech <wav> [lang] | nimbus-speech --live [lang]\n", stderr); exit(2) }
let url = URL(fileURLWithPath: args[1])
let lang = args.count > 2 && !args[2].isEmpty ? args[2] : Locale.current.identifier
let sem = DispatchSemaphore(value: 0)
var authStatus: SFSpeechRecognizerAuthorizationStatus = .notDetermined
SFSpeechRecognizer.requestAuthorization { s in authStatus = s; sem.signal() }
_ = sem.wait(timeout: .now() + 60)
guard authStatus == .authorized else { fputs("speech recognition is not authorized (grant Speech Recognition in System Settings → Privacy & Security)", stderr); exit(3) }
guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: lang)) ?? SFSpeechRecognizer() else { fputs("speech recognizer unavailable", stderr); exit(4) }
let req = SFSpeechURLRecognitionRequest(url: url)
req.requiresOnDeviceRecognition = true
req.shouldReportPartialResults = false
var finished = false
let task = recognizer.recognitionTask(with: req) { result, error in
    if let r = result, r.isFinal {
        finished = true
        print(r.bestTranscription.formattedString)
        exit(0)
    }
    if let e = error {
        fputs(e.localizedDescription, stderr)
        exit(5)
    }
}
DispatchQueue.main.asyncAfter(deadline: .now() + 90) {
    if !finished { task.cancel(); fputs("speech recognition timed out", stderr); exit(6) }
}
RunLoop.main.run()
`
const SPEECH_PLIST = String.raw`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>app.nimbus.chat.speech</string>
<key>CFBundleName</key><string>Nimbus Speech</string>
<key>NSSpeechRecognitionUsageDescription</key><string>Nimbus transcribes dictation on this Mac.</string>
<key>NSMicrophoneUsageDescription</key><string>Nimbus uses the microphone for dictation.</string>
</dict></plist>`

function bundledSpeechHelper(): string | null {
  const candidates: string[] = []
  try { if (process.resourcesPath) candidates.push(path.join(process.resourcesPath, 'helpers', 'nimbus-speech')) } catch { /* ignore */ }
  candidates.push(path.join(path.dirname(path.dirname(path.dirname(path.dirname(__filename)))), 'build', 'helpers', 'nimbus-speech'))
  for (const c of candidates) { try { fs.accessSync(c, fs.constants.X_OK); return c } catch { /* next */ } }
  return null
}

async function ensureSpeechHelper(): Promise<string> {
  if (process.platform !== 'darwin') throw new Error('macOS Speech is only available on macOS.')
  const bundled = bundledSpeechHelper()
  if (bundled) return bundled
  const dir = path.join(os.tmpdir(), 'nimbus-helpers')
  fs.mkdirSync(dir, { recursive: true })
  const bin = path.join(dir, 'nimbus-speech')
  const src = path.join(dir, 'nimbus-speech.swift')
  const plist = path.join(dir, 'nimbus-speech-info.plist')
  const hash = fs.existsSync(src) || fs.existsSync(plist) ? '' : 'new'
  void hash
  const hf = path.join(dir, 'nimbus-speech.hash')
  const { createHash } = await import('crypto')
  const want = createHash('sha256').update(SPEECH_SWIFT + SPEECH_PLIST).digest('hex').slice(0, 16)
  let cached = ''
  try { cached = fs.readFileSync(hf, 'utf8').trim() } catch { /* none */ }
  if (cached !== want || !fs.existsSync(bin)) {
    fs.writeFileSync(src, SPEECH_SWIFT, 'utf8')
    fs.writeFileSync(plist, SPEECH_PLIST, 'utf8')
    await run(['swiftc'], ['-O', '-Xlinker', '-sectcreate', '-Xlinker', '__TEXT', '-Xlinker', '__info_plist', '-Xlinker', plist, '-o', bin, src], 300000)
    try { fs.writeFileSync(hf, want) } catch { /* ignore */ }
  }
  try { fs.chmodSync(bin, 0o755) } catch { /* ignore */ }
  return bin
}

export async function transcribeMacSpeech(wav: Buffer, opts: TranscribeOpts): Promise<{ text: string; engine: 'macos-speech' }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-macspeech-'))
  try {
    const wavPath = path.join(dir, 'audio.wav')
    fs.writeFileSync(wavPath, wav)
    const helper = await ensureSpeechHelper()
    const lang = (opts.language && opts.language !== 'auto') ? opts.language : ''
    const r = await run([helper], [wavPath, lang], 120000)
    return { text: r.stdout.trim(), engine: 'macos-speech' }
  } finally { try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ } }
}

export async function transcribeWav(wav: Buffer, opts: TranscribeOpts): Promise<{ text: string; engine: VoiceEngine }> {
  if (!wav || wav.length < 1000) throw new Error('That recording was too short to transcribe.')
  const det = detectEngine()
  const ggmlModel = findGgmlModel(opts.model)
  if (!det || (det.kind === 'whisper-cli' && !ggmlModel)) {
    // No usable Whisper engine: try macOS on-device Speech so dictation works out of the box.
    if (process.platform === 'darwin') {
      try { return await transcribeMacSpeech(wav, opts) } catch (speechErr) {
        const msg = speechErr instanceof Error ? speechErr.message : String(speechErr)
        throw new Error((det && det.kind === 'whisper-cli' && !ggmlModel
          ? 'whisper.cpp is installed but no ggml model was found. Put one in ~/.cache/whisper.cpp (e.g. ggml-small.bin) or pick an MLX model in Settings, Capabilities, Voice. '
          : '') + 'macOS Speech could not transcribe this recording: ' + msg)
      }
    }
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

// ---- live narration (watch-record voice timeline) ----
export interface NarrationStatus { state: 'idle' | 'listening' | 'unavailable' | 'error' | 'stopped'; error?: string }
export interface LiveNarrationOpts {
  language?: string
  onSegment?: (text: string) => void
  onStatus?: (status: NarrationStatus) => void
  onError?: (message: string) => void
}
export interface LiveNarrationHandle {
  stop(): Promise<void>
  status(): NarrationStatus
}

/**
 * Start recording the microphone with the bundled nimbus-speech helper (SFSpeechRecognizer, on-device).
 * Emits final text segments through opts.onSegment. Rejects with a clear message when speech/mic is unavailable.
 */
export async function startLiveNarration(opts: LiveNarrationOpts = {}): Promise<LiveNarrationHandle> {
  if (process.platform !== 'darwin') throw new Error('Live narration uses macOS Speech and is only available on macOS.')
  let helper: string
  try { helper = await ensureSpeechHelper() } catch (e) {
    throw new Error('Could not prepare the on-device Speech helper: ' + (e instanceof Error ? e.message : String(e)))
  }
  const lang = opts.language && opts.language !== 'auto' ? opts.language : ''
  const child = spawn(helper, ['--live', ...(lang ? [lang] : [])], { stdio: ['ignore', 'pipe', 'pipe'] })
  let status: NarrationStatus = { state: 'idle' }
  const setStatus = (s: NarrationStatus): void => {
    status = s
    try { opts.onStatus?.(s) } catch { /* listener errors are ignored */ }
  }
  let listening = false
  let stopped = false
  let didClose = false
  let outBuf = ''
  let errBuf = ''
  let firstError = ''

  const handleLine = (line: string): void => {
    const trimmed = line.trim()
    if (!trimmed) return
    let msg: Record<string, unknown>
    try { msg = JSON.parse(trimmed) as Record<string, unknown> } catch { return }
    const type = String(msg.type || '')
    if (type === 'status' && msg.state === 'listening') {
      if (!listening) { listening = true; setStatus({ state: 'listening' }) }
    } else if (type === 'final') {
      const text = typeof msg.text === 'string' ? msg.text.trim() : ''
      if (text) { try { opts.onSegment?.(text) } catch { /* ignore */ } }
    } else if (type === 'error') {
      const message = typeof msg.message === 'string' && msg.message ? msg.message : 'Speech recognition error.'
      if (!firstError) firstError = message
      if (!listening) return
      setStatus({ state: 'error', error: message })
      try { opts.onError?.(message) } catch { /* ignore */ }
    }
  }

  child.stdout.on('data', (d: Buffer) => {
    outBuf += d.toString()
    let idx = outBuf.indexOf('\n')
    while (idx >= 0) {
      handleLine(outBuf.slice(0, idx))
      outBuf = outBuf.slice(idx + 1)
      idx = outBuf.indexOf('\n')
    }
  })
  child.stderr.on('data', (d: Buffer) => { errBuf = (errBuf + d.toString()).slice(-4000) })

  const started = await new Promise<boolean>((resolve) => {
    let settled = false
    const settle = (ok: boolean): void => { if (!settled) { settled = true; resolve(ok) } }
    const timeout = setTimeout(() => {
      if (!listening) settle(false)
    }, 70000)
    const poll = setInterval(() => {
      if (listening) { clearInterval(poll); clearTimeout(timeout); settle(true) }
      else if (didClose || firstError) { clearInterval(poll); clearTimeout(timeout); settle(false) }
    }, 50)
    child.once('close', () => {
      didClose = true
      if (!listening) { clearInterval(poll); clearTimeout(timeout); settle(false) }
    })
    child.once('error', (e) => { firstError = firstError || e.message; didClose = true; if (!listening) { clearInterval(poll); clearTimeout(timeout); settle(false) } })
  })

  if (!started) {
    try { child.kill('SIGTERM') } catch { /* gone */ }
    const msg = firstError || errBuf.trim().split('\n').slice(-2).join(' ').trim() || 'Live narration could not start (Speech Recognition / Microphone permission or helper unavailable).'
    setStatus({ state: 'error', error: msg })
    throw new Error(msg)
  }

  child.on('close', (code) => {
    didClose = true
    if (!stopped) {
      const err = errBuf.trim().split('\n').slice(-2).join(' ').trim()
      const msg = firstError || err || ('Narration helper exited with code ' + code)
      setStatus({ state: 'error', error: msg })
      try { opts.onError?.(msg) } catch { /* ignore */ }
    } else setStatus({ state: 'stopped' })
  })

  return {
    status: () => ({ ...status }),
    stop: () => new Promise<void>((resolve) => {
      if (stopped || didClose) { stopped = true; if (status.state === 'listening') setStatus({ state: 'stopped' }); resolve(); return }
      stopped = true
      let done = false
      const finish = (): void => { if (done) return; done = true; resolve() }
      child.once('close', () => { setStatus({ state: 'stopped' }); finish() })
      try { child.kill('SIGTERM') } catch { finish(); return }
      setTimeout(() => { try { child.kill('SIGKILL') } catch { /* gone */ } finish() }, 2500)
    })
  }
}