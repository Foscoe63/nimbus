// Global dictation HUD: small floating window records -> local Whisper -> inserts into the frontmost app.
import { BrowserWindow, clipboard, globalShortcut, screen } from 'electron'
import { execFile } from 'child_process'
import type { AppConfig } from '../../shared/types'
import { getConfigSync } from '../store'
import { preloadPath, markTrustedUi } from './windows'
import { log } from './log'

const ACC = 'CommandOrControl+Shift+Space'
let win: BrowserWindow | null = null
let registered = false

const HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
*{box-sizing:border-box}html,body{margin:0;height:100%;background:transparent;font-family:-apple-system,BlinkMacSystemFont,sans-serif}
.hud{height:100%;display:flex;align-items:center;gap:12px;padding:0 18px;border-radius:18px;background:rgba(26,23,20,.94);color:#f5f0e7;box-shadow:0 12px 40px rgba(0,0,0,.45);border:1px solid rgba(255,255,255,.12);-webkit-app-region:drag}
.dot{width:11px;height:11px;border-radius:50%;background:#e05a4a;box-shadow:0 0 0 5px rgba(224,90,74,.2);animation:p 1.2s infinite}
@keyframes p{50%{opacity:.45}} .txt{flex:1;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
button{-webkit-app-region:no-drag;border:0;border-radius:10px;padding:8px 12px;font-size:13px;font-weight:600;cursor:pointer;background:#f5f0e7;color:#1a1714}
button.ghost{background:rgba(255,255,255,.12);color:#f5f0e7}
</style></head><body><div class="hud"><span class="dot" id="dot"></span><span class="txt" id="txt">Starting dictation…</span><button id="stop">Stop</button><button id="cancel" class="ghost">Cancel</button></div><script>
const txt=document.getElementById('txt'); let stream,rec,chunks=[],stopped=false;
function wav(samples,rate){const b=new ArrayBuffer(44+samples.length*2),v=new DataView(b);const w=(o,s)=>{for(let i=0;i<s.length;i++)v.setUint8(o+i,s.charCodeAt(i))};w(0,'RIFF');v.setUint32(4,36+samples.length*2,true);w(8,'WAVE');w(12,'fmt ');v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,rate,true);v.setUint32(28,rate*2,true);v.setUint16(32,2,true);v.setUint16(34,16,true);w(36,'data');v.setUint32(40,samples.length*2,true);for(let i=0;i<samples.length;i++){const s=Math.max(-1,Math.min(1,samples[i]));v.setInt16(44+i*2,s<0?s*0x8000:s*0x7fff,true)}return b}
async function encode(blob){const raw=await blob.arrayBuffer();const ctx=new AudioContext();const dec=await ctx.decodeAudioData(raw);await ctx.close();const rate=16000;const off=new OfflineAudioContext(1,Math.max(1,Math.ceil(dec.duration*rate)),rate);const src=off.createBufferSource();src.buffer=dec;src.connect(off.destination);src.start();const out=await off.startRendering();return wav(out.getChannelData(0),rate)}
async function start(){try{stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true}});rec=new MediaRecorder(stream);rec.ondataavailable=e=>{if(e.data.size)chunks.push(e.data)};rec.start(250);txt.textContent='Listening… click Stop when done'}catch(e){txt.textContent='Microphone unavailable: '+e.message}}
async function finish(){if(stopped||!rec)return;stopped=true;txt.textContent='Transcribing…';const blob=await new Promise(r=>{rec.onstop=()=>r(new Blob(chunks,{type:rec.mimeType||'audio/webm'}));try{rec.stop()}catch{r(new Blob())}});stream.getTracks().forEach(t=>t.stop());try{const cfg=await window.nimbus.getConfig();const raw=await encode(blob);const res=await window.nimbus.voiceTranscribe(raw,{language:cfg.capabilities?.voice?.language||'auto',model:cfg.capabilities?.voice?.whisperModel||undefined});if(res&&res.text){await window.nimbus.dictationInsert(res.text)}else{txt.textContent='No speech heard'}}catch(e){txt.textContent='Dictation failed: '+(e&&e.message||e)}} 
document.getElementById('stop').onclick=finish;document.getElementById('cancel').onclick=()=>window.nimbus.dictationClose();window.addEventListener('keydown',e=>{if(e.key==='Escape')window.nimbus.dictationClose();if(e.key==='Enter')finish()});start();
</script></body></html>`

function place(w: BrowserWindow): void {
  const d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const { x, y, width, height } = d.workArea
  w.setPosition(Math.round(x + (width - 480) / 2), Math.round(y + height - 170))
}

function ensure(): BrowserWindow {
  if (win && !win.isDestroyed()) return win
  win = new BrowserWindow({
    width: 480, height: 72, frame: false, resizable: false, movable: false, minimizable: false, maximizable: false,
    fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, show: false, transparent: true, hasShadow: false,
    backgroundColor: '#00000000', webPreferences: { preload: preloadPath(), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true }
  })
  markTrustedUi(win)
  win.setAlwaysOnTop(true, 'floating')
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  win.on('closed', () => { win = null })
  win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(HTML)).catch((e) => log.warn('dictation HUD load failed', e))
  return win
}

export function toggleDictationHud(): void {
  const cfg = getConfigSync()
  if (!cfg.capabilities?.voice?.dictation) return
  const w = ensure()
  if (w.isVisible()) { w.hide(); return }
  place(w); w.show(); w.focus(); w.webContents.focus()
}

export function closeDictationHud(): void {
  if (win && !win.isDestroyed()) win.hide()
}

export async function insertDictatedText(text: string): Promise<void> {
  const clean = String(text || '').trim()
  closeDictationHud()
  if (!clean) return
  let prev = ''
  try { prev = await clipboard.readText() } catch { /* ignore */ }
  try { await clipboard.writeText(clean) } catch { /* ignore */ }
  setTimeout(() => {
    execFile('/usr/bin/osascript', ['-e', 'tell application "System Events" to keystroke "v" using command down'], { timeout: 5000 }, (err) => {
      if (err) log.warn('dictation paste failed (Accessibility permission?)', err.message)
      setTimeout(() => { void (async () => { try { if ((await clipboard.readText()) === clean) await clipboard.writeText(prev) } catch { /* ignore */ } })() }, 700)
    })
  }, 180)
}

export function syncDictationHud(cfg: AppConfig): void {
  const want = Boolean(cfg.capabilities?.voice?.dictation)
  if (want && !registered) {
    try { registered = globalShortcut.register(ACC, () => toggleDictationHud()); if (!registered) log.warn('dictation shortcut unavailable', ACC) } catch { registered = false }
  } else if (!want && registered) {
    try { globalShortcut.unregister(ACC) } catch { /* ignore */ }
    registered = false
    closeDictationHud()
  }
}

export function disposeDictationHud(): void {
  try { if (registered) globalShortcut.unregister(ACC) } catch { /* ignore */ }
  registered = false
  if (win && !win.isDestroyed()) win.destroy()
  win = null
}
