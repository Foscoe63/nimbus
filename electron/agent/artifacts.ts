// Artifact store (pure logic): per-artifact dirs under a root, seed templates, CRUD helpers. No electron imports.
import fs from 'fs'
import path from 'path'
import type { ArtifactInfo, ArtifactKind } from '../../shared/types'

export const ARTIFACT_KINDS: ArtifactKind[] = ['slides', 'design', 'design-code', 'design-system', 'whiteboard', 'app', 'website', 'doc', 'sheet', 'data', 'tool']

export const DEFAULT_TITLES: Record<ArtifactKind, string> = {

  slides: 'Untitled',
  design: 'Untitled design',
  'design-code': 'Design options',
  'design-system': 'Design system',
  whiteboard: 'Untitled board',
  app: 'Untitled app',
  website: 'Untitled site',
  doc: 'Untitled document',
  sheet: 'Untitled sheet',
  data: 'Untitled dataset',
  tool: 'Untitled tool'
}

export interface ArtifactMeta { id: string; kind: ArtifactKind; title: string; createdAt: number; updatedAt: number; owner: 'you' | 'shared'; pinned?: boolean; schemaVersion?: number }

export function artifactsRoot(userDataDir: string): string { return path.join(userDataDir, 'artifacts') }

export function isInsideDir(folder: string, root: string): boolean {
  const abs = path.resolve(folder); const r = path.resolve(root)
  return abs.startsWith(r.endsWith(path.sep) ? r : r + path.sep)
}

export function readArtifact(root: string, id: string): ArtifactInfo | null {
  const dir = path.join(root, id)
  if (!isInsideDir(dir, root)) return null
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(dir, 'artifact.json'), 'utf8')) as ArtifactMeta
    return { ...meta, dir, entry: path.join(dir, 'index.html') }
  } catch { return null }
}

export function listArtifacts(root: string): ArtifactInfo[] {
  let entries: string[] = []
  try { entries = fs.readdirSync(root) } catch { return [] }
  const out: ArtifactInfo[] = []
  for (const e of entries) { const a = readArtifact(root, e); if (a) out.push(a) }
  return out.sort((x, y) => y.updatedAt - x.updatedAt)
}

export function writeMeta(root: string, meta: ArtifactMeta): ArtifactInfo {
  const dir = path.join(root, meta.id)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'artifact.json'), JSON.stringify(meta, null, 1))
  return { ...meta, dir, entry: path.join(dir, 'index.html') }
}

export function createArtifact(root: string, kind: ArtifactKind, opts: { title?: string; dark?: boolean; id?: string; templateHtml?: string }): ArtifactInfo {
  const id = opts.id || uid()
  const now = Date.now()
  const meta: ArtifactMeta = { id, kind, title: (opts.title || '').trim() || DEFAULT_TITLES[kind], createdAt: now, updatedAt: now, owner: 'you', pinned: false }
  const dir = path.join(root, id)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'index.html'), opts.templateHtml || seedHtml(kind, { dark: opts.dark ?? true }), 'utf8')
  return writeMeta(root, meta)
}

export function updateArtifactMeta(root: string, id: string, patch: Partial<ArtifactMeta>): ArtifactInfo[] {
  const current = readArtifact(root, id)
  if (!current) throw new Error('Artifact not found: ' + id)
  const meta: ArtifactMeta = { id: current.id, kind: current.kind, title: patch.title ?? current.title, createdAt: current.createdAt, updatedAt: Date.now(), owner: current.owner, pinned: patch.pinned ?? current.pinned }
  writeMeta(root, meta)
  return listArtifacts(root)
}

export function deleteArtifact(root: string, id: string): ArtifactInfo[] {
  const dir = path.join(root, id)
  if (!isInsideDir(dir, root)) throw new Error('Refusing to delete outside the artifacts directory')
  if (!fs.existsSync(path.join(dir, 'artifact.json'))) throw new Error('Artifact not found: ' + id)
  fs.rmSync(dir, { recursive: true, force: false })
  return listArtifacts(root)
}

function uid(): string { return 'art' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8) }

export function seedHtml(kind: ArtifactKind, opts?: { dark?: boolean }): string {
  switch (kind) {
    case 'slides': return SLIDES_HTML
    case 'design': return DESIGN_HTML
    case 'design-code': return DESIGN_CODE_HTML
    case 'whiteboard': return WHITEBOARD_HTML
    case 'app': return APP_HTML
    case 'website': return WEBSITE_HTML
    case 'doc': return DOC_HTML
    case 'sheet': return SHEET_HTML
    case 'data': return DATA_HTML
    case 'tool': return TOOL_HTML
    case 'design-system': return designSystemHtml(opts?.dark ?? true)
  }
}

function designSystemHtml(dark: boolean): string { return DESIGN_SYSTEM(dark) }
export const SLIDES_HTML = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>Slides</title>\n<style>*{box-sizing:border-box}html,body{margin:0;height:100%;background:#111;color:#f5f2ec;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif}.deck{position:relative;width:100vw;height:100vh;overflow:hidden}.slide{position:absolute;inset:0;display:none;flex-direction:column;justify-content:center;padding:8vh 10vw}.slide.active{display:flex}.slide h1{font-size:64px;margin:0 0 16px;line-height:1.05}.slide h2{font-size:44px;margin:0 0 20px}.slide p,.slide li{font-size:26px;line-height:1.5;color:#d8d3c8}[contenteditable]:focus{outline:2px dashed #007ecf;outline-offset:6px}.fig{flex:1;border-radius:18px;background:linear-gradient(135deg,#007ecf,#6d5bd0 55%,#e2607a);display:flex;align-items:flex-end;padding:22px;font-size:20px;color:#fff;min-height:38vh}.cap{margin-top:14px;font-size:18px;color:#a39d91}.nav{position:fixed;right:18px;bottom:16px;display:flex;gap:8px;z-index:5}button{background:#2a2a2a;color:#eee;border:1px solid #444;border-radius:999px;padding:9px 16px;font-size:15px;cursor:pointer}button:hover{background:#383838}#bar{position:fixed;left:0;bottom:0;height:5px;background:#007ecf;transition:width .25s}#count{position:fixed;left:18px;bottom:16px;color:#a39d91;font-size:14px;z-index:5}.kicker{letter-spacing:.18em;text-transform:uppercase;color:#7fb8e8;font-size:15px;margin-bottom:14px;min-height:1em}</style></head><body>\n<div class=\"deck\" id=\"deck\">\n<section class=\"slide active\"><div class=\"kicker\" contenteditable=\"true\">Nimbus presentation</div><h1 contenteditable=\"true\">Your title here</h1><p contenteditable=\"true\">One clear sentence about what this deck covers.</p></section>\n<section class=\"slide\"><h2 contenteditable=\"true\">Key points</h2><ul><li contenteditable=\"true\">First point</li><li contenteditable=\"true\">Second point</li><li contenteditable=\"true\">Third point</li></ul></section>\n<section class=\"slide\"><h2 contenteditable=\"true\">Image</h2><div class=\"fig\">Image placeholder — replace with your visual</div><div class=\"cap\" contenteditable=\"true\">Caption for the image above.</div></section>\n<section class=\"slide\"><div class=\"kicker\" contenteditable=\"true\">Notes</div><h1 contenteditable=\"true\">Blank slide</h1><p contenteditable=\"true\">Write freely, or delete this slide in the editor.</p></section>\n</div><div id=\"count\"></div><div class=\"nav\"><button id=\"prev\">&#8592; Prev</button><button id=\"next\">Next &#8594;</button></div><div id=\"bar\"></div>\n<script>var slides=[].slice.call(document.querySelectorAll('.slide')),i=0;function show(n){i=Math.max(0,Math.min(slides.length-1,n));slides.forEach(function(s,j){s.classList.toggle('active',j===i)});document.getElementById('count').textContent=(i+1)+' / '+slides.length;document.getElementById('bar').style.width=((i+1)/slides.length*100)+'%'}document.getElementById('next').onclick=function(){show(i+1)};document.getElementById('prev').onclick=function(){show(i-1)};document.addEventListener('keydown',function(e){if(e.key==='ArrowRight'||e.key===' '){show(i+1)}else if(e.key==='ArrowLeft'){show(i-1)}else if(e.key==='Home'){show(0)}else if(e.key==='End'){show(slides.length-1)}});document.getElementById('deck').addEventListener('click',function(e){if(e.target.tagName!=='BUTTON')show(i+1)});show(0);</script>\n</body></html>"
export const DESIGN_HTML = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>Design canvas</title>\n<style>*{box-sizing:border-box}html,body{margin:0;height:100%;font-family:-apple-system,'Segoe UI',sans-serif;background:#1b1b1b;background-image:radial-gradient(#3a3a3a 1px,transparent 1px);background-size:22px 22px;color:#ececec}.board{position:absolute;background:#fff;color:#181818;border-radius:12px;box-shadow:0 18px 50px rgba(0,0,0,.45);padding:34px}.b1{left:48px;top:48px;width:560px;height:360px}.b2{left:660px;top:48px;width:300px;height:520px}.lbl{position:absolute;top:-26px;left:2px;color:#9a9a9a;font-size:13px}h1{font-size:34px;margin:0 0 10px;line-height:1.12}p{color:#555;line-height:1.5}.btn{display:inline-block;margin-top:16px;background:#007ecf;color:#fff;border-radius:8px;padding:11px 20px;font-weight:600}.chip{display:inline-block;border:1px solid #ddd;border-radius:999px;padding:5px 12px;font-size:13px;color:#666;margin-bottom:14px}[contenteditable]:focus{outline:2px dashed #007ecf;outline-offset:3px}.ph{height:120px;border-radius:10px;background:linear-gradient(135deg,#cfe7fa,#ece7fd);margin:16px 0}</style></head><body>\n<div class=\"board b1\"><div class=\"lbl\">Desktop \\u2014 560px</div><span class=\"chip\" contenteditable=\"true\">Badge</span><h1 contenteditable=\"true\">Headline goes here</h1><p contenteditable=\"true\">Supporting text for the first artboard. Click any text to edit it.</p><div class=\"ph\"></div><span class=\"btn\" contenteditable=\"true\">Primary action</span></div>\n<div class=\"board b2\"><div class=\"lbl\">Mobile \\u2014 300px</div><span class=\"chip\" contenteditable=\"true\">Badge</span><h1 contenteditable=\"true\" style=\"font-size:26px\">Headline goes here</h1><p contenteditable=\"true\">Supporting text for the mobile artboard.</p><div class=\"ph\" style=\"height:180px\"></div><span class=\"btn\" contenteditable=\"true\">Primary action</span></div>\n</body></html>"
export const DESIGN_CODE_HTML = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>Design options</title>\n<style>*{box-sizing:border-box}html,body{margin:0;min-height:100%;background:#202020;color:#ececec;font-family:-apple-system,'Segoe UI',sans-serif;padding:36px}h1{margin:0 0 6px;font-size:28px}.sub{color:#9a9a9a;margin-bottom:24px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:20px}.card{border:1px solid #3c3c3c;border-radius:14px;padding:18px;background:#272727}.card h2{font-size:17px;margin:12px 0 6px}.card p{color:#b7b7b7;font-size:14px;line-height:1.5}.sw{display:flex;gap:8px;margin:10px 0}.sw i{width:26px;height:26px;border-radius:8px;display:block}.btn{display:inline-block;border-radius:8px;padding:9px 16px;font-weight:600;margin-top:8px}[contenteditable]:focus{outline:2px dashed #007ecf;outline-offset:3px}.hero{height:110px;border-radius:10px;margin-bottom:12px}.a .hero{background:linear-gradient(135deg,#007ecf,#56b4f0)}.b .hero{background:linear-gradient(135deg,#6d5bd0,#e2607a)}.c .hero{background:linear-gradient(135deg,#111,#3a3a3a);border:1px solid #555}</style></head><body>\n<h1 contenteditable=\"true\">Design options</h1><div class=\"sub\" contenteditable=\"true\">Three directions to react to \\u2014 ask Nimbus to iterate on the one you like.</div>\n<div class=\"grid\">\n<div class=\"card a\"><div class=\"hero\"></div><h2 contenteditable=\"true\">Option A \\u2014 Bright &amp; friendly</h2><div class=\"sw\"><i style=\"background:#007ecf\"></i><i style=\"background:#56b4f0\"></i><i style=\"background:#eaf5fd\"></i></div><p contenteditable=\"true\">Light surfaces, blue accent, rounded corners.</p><span class=\"btn\" style=\"background:#007ecf;color:#fff\" contenteditable=\"true\">Button</span></div>\n<div class=\"card b\"><div class=\"hero\"></div><h2 contenteditable=\"true\">Option B \\u2014 Bold gradient</h2><div class=\"sw\"><i style=\"background:#6d5bd0\"></i><i style=\"background:#e2607a\"></i><i style=\"background:#2b2438\"></i></div><p contenteditable=\"true\">Deep violet-to-rose gradient energy.</p><span class=\"btn\" style=\"background:linear-gradient(90deg,#6d5bd0,#e2607a);color:#fff\" contenteditable=\"true\">Button</span></div>\n<div class=\"card c\"><div class=\"hero\"></div><h2 contenteditable=\"true\">Option C \\u2014 Minimal dark</h2><div class=\"sw\"><i style=\"background:#ececec\"></i><i style=\"background:#8a8a8a\"></i><i style=\"background:#111\"></i></div><p contenteditable=\"true\">Monochrome, quiet, lots of whitespace.</p><span class=\"btn\" style=\"background:#ececec;color:#111\" contenteditable=\"true\">Button</span></div>\n</div></body></html>"
export const WHITEBOARD_HTML = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>Whiteboard</title>\n<style>*{box-sizing:border-box}html,body{margin:0;height:100%;background:#f7f5f2;font-family:-apple-system,'Segoe UI',sans-serif;display:flex;flex-direction:column}.bar{display:flex;gap:10px;align-items:center;padding:10px 14px;background:#fff;border-bottom:1px solid #e5e0d8;flex-wrap:wrap}.sw{width:26px;height:26px;border-radius:50%;border:2px solid transparent;cursor:pointer}.sw.on{border-color:#333}button,#size{background:#fff;border:1px solid #ccc;border-radius:8px;padding:7px 13px;cursor:pointer;font-size:14px}button:hover{background:#f0ede8}canvas{flex:1;touch-action:none;cursor:crosshair}.hint{color:#8a857a;font-size:13px;margin-left:auto}</style></head><body>\n<div class=\"bar\" id=\"bar\"><span class=\"sw on\" data-c=\"#181818\" style=\"background:#181818\"></span><span class=\"sw\" data-c=\"#007ecf\" style=\"background:#007ecf\"></span><span class=\"sw\" data-c=\"#d6455b\" style=\"background:#d6455b\"></span><span class=\"sw\" data-c=\"#2e9e5b\" style=\"background:#2e9e5b\"></span><span class=\"sw\" data-c=\"#e8a13a\" style=\"background:#e8a13a\"></span><label>Brush <input id=\"size\" type=\"range\" min=\"2\" max=\"24\" value=\"5\"></label><button id=\"undo\">Undo stroke</button><button id=\"clear\">Clear</button><button id=\"save\">Download PNG</button><span class=\"hint\">Draw with mouse or touch</span></div>\n<canvas id=\"cv\"></canvas>\n<script>var cv=document.getElementById('cv'),ctx=cv.getContext('2d'),color='#181818',size=5,drawing=false,last=null,strokes=[],current=[];function fit(){var r=cv.getBoundingClientRect();var img=null;if(cv.width){img=document.createElement('canvas');img.width=cv.width;img.height=cv.height;img.getContext('2d').drawImage(cv,0,0)}cv.width=r.width;cv.height=r.height;ctx.lineCap='round';ctx.lineJoin='round';if(img)ctx.drawImage(img,0,0)}addEventListener('resize',fit);fit();function pos(e){var r=cv.getBoundingClientRect();return{x:e.clientX-r.left,y:e.clientY-r.top}}function seg(a,b){ctx.strokeStyle=color;ctx.lineWidth=size;ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);ctx.stroke()}function redraw(){ctx.clearRect(0,0,cv.width,cv.height);strokes.forEach(function(s){ctx.strokeStyle=s.color;ctx.lineWidth=s.size;ctx.beginPath();s.pts.forEach(function(p,i){if(i===0)ctx.moveTo(p.x,p.y);else ctx.lineTo(p.x,p.y)});ctx.stroke()})}cv.addEventListener('pointerdown',function(e){drawing=true;last=pos(e);current=[{x:last.x,y:last.y}];cv.setPointerCapture(e.pointerId)});cv.addEventListener('pointermove',function(e){if(!drawing)return;var p=pos(e);seg(last,p);current.push({x:p.x,y:p.y});last=p});function end(){if(!drawing)return;drawing=false;if(current.length>1)strokes.push({color:color,size:size,pts:current});current=[]}cv.addEventListener('pointerup',end);cv.addEventListener('pointercancel',end);document.getElementById('bar').addEventListener('click',function(e){var t=e.target;if(t.classList&&t.classList.contains('sw')){color=t.dataset.c;document.querySelectorAll('.sw').forEach(function(x){x.classList.toggle('on',x===t)})}else if(t.id==='clear'){strokes=[];redraw()}else if(t.id==='undo'){strokes.pop();redraw()}else if(t.id==='save'){var a=document.createElement('a');a.href=cv.toDataURL('image/png');a.download='whiteboard.png';a.click()}});document.getElementById('size').addEventListener('input',function(e){size=+e.target.value});</script>\n</body></html>"
function DESIGN_SYSTEM(dark: boolean): string {
  const bg = dark ? '#202020' : '#f7f5f2'
  const surface = dark ? '#272727' : '#ffffff'
  const text = dark ? '#ececec' : '#1d1c1a'
  const muted = dark ? '#9a9a9a' : '#6f6a61'
  const html = DESIGN_SYSTEM_TEMPLATE
  return html.split('__BG__').join(bg).split('__SURFACE__').join(surface).split('__TEXT__').join(text).split('__MUTED__').join(muted).split('__THEME__').join(dark ? 'dark' : 'light')
}
const DESIGN_SYSTEM_TEMPLATE = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>Design system</title>\n<style>*{box-sizing:border-box}html,body{margin:0;background:__BG__;color:__TEXT__;font-family:-apple-system,'Segoe UI',sans-serif;padding:40px}h1{font-size:30px;margin:0 0 4px}.sub{color:__MUTED__;margin-bottom:28px}h2{font-size:17px;margin:30px 0 12px;text-transform:uppercase;letter-spacing:.12em;color:__MUTED__}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:14px}.sw{border-radius:12px;padding:14px;height:96px;display:flex;flex-direction:column;justify-content:flex-end;font-size:12px;border:1px solid rgba(128,128,128,.25)}.card{background:__SURFACE__;border-radius:14px;padding:20px}.t1{font-size:40px;font-weight:700}.t2{font-size:28px;font-weight:600}.t3{font-size:20px;font-weight:600}.t4{font-size:15px}.t5{font-size:13px;color:__MUTED__}.btn{background:#007ecf;color:#fff;border:0;border-radius:9px;padding:10px 18px;font-weight:600;margin-right:10px}.btn2{background:transparent;color:__TEXT__;border:1px solid __MUTED__;border-radius:9px;padding:10px 18px;font-weight:600}input{width:280px;max-width:100%;padding:10px 12px;border-radius:9px;border:1px solid __MUTED__;background:__SURFACE__;color:__TEXT__;font-size:14px}</style></head><body>\n<h1>Design system</h1><div class=\"sub\">Generated from your current Nimbus appearance (__THEME__ theme, accent #007ecf).</div>\n<h2>Colors</h2><div class=\"grid\">\n<div class=\"sw\" style=\"background:#007ecf;color:#fff\">Accent<br>#007ecf</div>\n<div class=\"sw\" style=\"background:__BG__\">Background<br>__BG__</div>\n<div class=\"sw\" style=\"background:__SURFACE__\">Surface<br>__SURFACE__</div>\n<div class=\"sw\" style=\"background:#1e1d1b;color:#fff\">Sidebar dark<br>#1e1d1b</div>\n<div class=\"sw\" style=\"background:__MUTED__;color:#111\">Muted<br>__MUTED__</div>\n<div class=\"sw\" style=\"background:#2e9e5b;color:#fff\">Success<br>#2e9e5b</div>\n</div><h2>Typography</h2><div class=\"card\"><div class=\"t1\">Heading 1 \\u2014 40px</div><div class=\"t2\">Heading 2 \\u2014 28px</div><div class=\"t3\">Heading 3 \\u2014 20px</div><div class=\"t4\">Body text \\u2014 15px. The quick brown fox jumps over the lazy dog.</div><div class=\"t5\">Caption / muted \\u2014 13px</div></div>\n<h2>Controls</h2><div class=\"card\"><button class=\"btn\">Primary</button><button class=\"btn2\">Secondary</button><div style=\"height:14px\"></div><input placeholder=\"Text input\"></div>\n</body></html>"

export const APP_HTML = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>Mini app</title>\n<style>*{box-sizing:border-box}html,body{margin:0;background:#f7f5f2;color:#1d1c1a;font-family:-apple-system,'Segoe UI',sans-serif;display:flex;justify-content:center;padding:40px 16px}.app{width:min(560px,100%)}h1{margin:0 0 4px}.sub{color:#6f6a61;margin-bottom:22px}.card{background:#fff;border:1px solid #e5e0d8;border-radius:14px;padding:20px;margin-bottom:18px}.count{font-size:52px;font-weight:700}.row{display:flex;gap:10px;margin-top:12px}button{background:#007ecf;color:#fff;border:0;border-radius:9px;padding:10px 18px;font-weight:600;cursor:pointer}button.alt{background:#fff;color:#1d1c1a;border:1px solid #ccc}input{flex:1;padding:10px 12px;border:1px solid #ccc;border-radius:9px;font-size:15px}ul{list-style:none;margin:12px 0 0;padding:0}li{display:flex;align-items:center;gap:10px;padding:9px 4px;border-bottom:1px solid #f0ece5}li.done span{text-decoration:line-through;color:#9a958a}li button.del{margin-left:auto;background:none;color:#c0392b;border:1px solid #e5c4c0;padding:4px 10px}</style></head><body>\n<main class=\"app\"><h1 contenteditable=\"true\">My mini app</h1><div class=\"sub\" contenteditable=\"true\">A starter web app \\u2014 edit the code in index.html to make it yours.</div>\n<section class=\"card\"><div contenteditable=\"true\">Counter</div><div class=\"count\" id=\"count\">0</div><div class=\"row\"><button id=\"inc\">+1</button><button id=\"dec\" class=\"alt\">\\u22121</button><button id=\"reset\" class=\"alt\">Reset</button></div></section>\n<section class=\"card\"><div contenteditable=\"true\">Todo list</div><div class=\"row\"><input id=\"new\" placeholder=\"New task\\u2026\"><button id=\"add\">Add</button></div><ul id=\"list\"></ul></section>\n</main>\n<script>var n=0;function render(){document.getElementById('count').textContent=n}document.getElementById('inc').onclick=function(){n++;render()};document.getElementById('dec').onclick=function(){n--;render()};document.getElementById('reset').onclick=function(){n=0;render()};var input=document.getElementById('new'),list=document.getElementById('list');function add(){var v=input.value.trim();if(!v)return;var li=document.createElement('li');var cb=document.createElement('input');cb.type='checkbox';cb.onchange=function(){li.classList.toggle('done',cb.checked)};var s=document.createElement('span');s.textContent=v;var del=document.createElement('button');del.className='del';del.textContent='\\u00d7';del.onclick=function(){li.remove()};li.appendChild(cb);li.appendChild(s);li.appendChild(del);list.appendChild(li);input.value='';input.focus()}document.getElementById('add').onclick=add;input.addEventListener('keydown',function(e){if(e.key==='Enter')add()});</script>\n</body></html>"
export const WEBSITE_HTML = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>Landing page</title>\n<style>*{box-sizing:border-box}html,body{margin:0;background:#fff;color:#141414;font-family:-apple-system,'Segoe UI',sans-serif}a{color:inherit}.nav{display:flex;justify-content:space-between;align-items:center;padding:18px 6vw;border-bottom:1px solid #eee}.logo{font-weight:800;font-size:19px}.nav .links a{margin-left:22px;text-decoration:none;color:#555;font-size:15px}.hero{text-align:center;padding:88px 6vw 64px;background:linear-gradient(180deg,#eef6fd,#fff)}.hero h1{font-size:54px;margin:0 0 16px;letter-spacing:-.02em}.hero p{font-size:20px;color:#555;max-width:640px;margin:0 auto 26px;line-height:1.5}.cta{background:#007ecf;color:#fff;border-radius:10px;padding:14px 28px;font-weight:700;text-decoration:none;display:inline-block}.cta2{border:1px solid #ccc;color:#141414;border-radius:10px;padding:14px 28px;font-weight:600;text-decoration:none;display:inline-block;margin-left:10px}.feat{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:18px;padding:56px 6vw}.f{border:1px solid #eee;border-radius:14px;padding:24px}.f h3{margin:10px 0 6px}.f p{color:#666;line-height:1.5}.ic{font-size:28px}.price{background:#141414;color:#fff;padding:64px 6vw;text-align:center}.tiers{display:flex;gap:18px;justify-content:center;flex-wrap:wrap;margin-top:28px}.tier{background:#232323;border:1px solid #3a3a3a;border-radius:14px;padding:26px;width:250px;text-align:left}.amt{font-size:34px;font-weight:800}footer{padding:28px 6vw;color:#888;border-top:1px solid #eee;display:flex;justify-content:space-between}[contenteditable]:focus{outline:2px dashed #007ecf;outline-offset:4px}</style></head><body>\n<header class=\"nav\"><div class=\"logo\" contenteditable=\"true\">Acme</div><nav class=\"links\"><a href=\"#features\">Features</a><a href=\"#pricing\">Pricing</a><a href=\"#\">Docs</a></nav></header>\n<section class=\"hero\"><h1 contenteditable=\"true\">Build something people love</h1><p contenteditable=\"true\">A short, honest pitch for your product goes here. Click any text to edit it.</p><a class=\"cta\" href=\"#pricing\" contenteditable=\"true\">Get started</a><a class=\"cta2\" href=\"#features\" contenteditable=\"true\">See features</a></section>\n<section class=\"feat\" id=\"features\"><div class=\"f\"><div class=\"ic\">\\ud83d\\ude80</div><h3 contenteditable=\"true\">Fast by default</h3><p contenteditable=\"true\">Ship quickly with sensible defaults and zero config.</p></div><div class=\"f\"><div class=\"ic\">\\ud83d\\udd12</div><h3 contenteditable=\"true\">Private by design</h3><p contenteditable=\"true\">Your data stays on your own machine.</p></div><div class=\"f\"><div class=\"ic\">\\u2728</div><h3 contenteditable=\"true\">Delightful details</h3><p contenteditable=\"true\">Small polish everywhere, from empty states to errors.</p></div></section>\n<section class=\"price\" id=\"pricing\"><h2 contenteditable=\"true\" style=\"margin:0\">Simple pricing</h2><div class=\"tiers\"><div class=\"tier\"><div>Starter</div><div class=\"amt\">$0</div><p style=\"color:#aaa\">For trying things out.</p></div><div class=\"tier\" style=\"border-color:#007ecf\"><div>Pro</div><div class=\"amt\">$12</div><p style=\"color:#aaa\">For professionals.</p></div><div class=\"tier\"><div>Team</div><div class=\"amt\">$29</div><p style=\"color:#aaa\">For teams that ship together.</p></div></div></section>\n<footer><span contenteditable=\"true\">\\u00a9 2026 Acme</span><span contenteditable=\"true\">Made with Nimbus</span></footer>\n</body></html>"
export const DOC_HTML = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>Document</title>\n<style>*{box-sizing:border-box}html,body{margin:0;background:#f7f5f2;font-family:Georgia,'Times New Roman',serif;color:#222}.page{max-width:760px;margin:44px auto;background:#fff;padding:64px 68px;border:1px solid #e7e2d9;border-radius:6px;box-shadow:0 10px 34px rgba(0,0,0,.06)}h1{font-size:36px;margin:0 0 8px;line-height:1.2}.byline{color:#8a857a;font-size:14px;border-bottom:1px solid #eee;padding-bottom:16px;margin-bottom:22px;font-family:-apple-system,sans-serif}h2{font-size:22px;margin:28px 0 8px}p{line-height:1.75;font-size:17px;color:#333}[contenteditable]:focus{outline:2px dashed #007ecf;outline-offset:4px}blockquote{border-left:3px solid #007ecf;margin:20px 0;padding:4px 18px;color:#555;font-style:italic}</style></head><body>\n<article class=\"page\"><h1 contenteditable=\"true\">Document title</h1><div class=\"byline\" contenteditable=\"true\">By Your Name \\u00b7 <span id=\"date\"></span></div>\n<h2 contenteditable=\"true\">Introduction</h2><p contenteditable=\"true\">Write the opening here. This starter document is fully editable \\u2014 click any paragraph and start typing. Ask Nimbus to draft, rewrite, or summarize sections for you.</p>\n<h2 contenteditable=\"true\">Body</h2><p contenteditable=\"true\">Add your main content. Keep paragraphs short, lead with the point, and use headings to make the document scannable.</p>\n<blockquote contenteditable=\"true\">A pull quote or key takeaway goes here.</blockquote>\n<h2 contenteditable=\"true\">Conclusion</h2><p contenteditable=\"true\">Wrap up with next steps or the decision you are asking for.</p></article>\n<script>document.getElementById('date').textContent=new Date().toLocaleDateString();</script>\n</body></html>"
export const SHEET_HTML = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>Sheet</title>\n<style>*{box-sizing:border-box}html,body{margin:0;background:#f7f5f2;color:#1d1c1a;font-family:-apple-system,'Segoe UI',sans-serif;padding:28px}h1{margin:0 0 4px;font-size:24px}.sub{color:#6f6a61;margin-bottom:18px}.bar{display:flex;gap:8px;margin-bottom:14px;flex-wrap:wrap}button{background:#fff;border:1px solid #ccc;border-radius:8px;padding:8px 14px;cursor:pointer;font-size:14px}button.primary{background:#007ecf;color:#fff;border-color:#007ecf;font-weight:600}table{border-collapse:collapse;background:#fff;box-shadow:0 6px 24px rgba(0,0,0,.06)}th,td{border:1px solid #e2ddd3;padding:9px 14px;min-width:130px;font-size:14px}th{background:#efece5;text-align:left}[contenteditable]:focus{outline:2px solid #007ecf;outline-offset:-1px}</style></head><body>\n<h1 contenteditable=\"true\">Untitled sheet</h1><div class=\"sub\">Click cells to edit. Add rows/columns, then download as CSV.</div>\n<div class=\"bar\"><button id=\"addRow\">+ Row</button><button id=\"addCol\">+ Column</button><button id=\"delRow\">\\u2212 Row</button><button id=\"delCol\">\\u2212 Column</button><button id=\"csv\" class=\"primary\">Download CSV</button></div>\n<table id=\"grid\"><thead><tr><th contenteditable=\"true\">Name</th><th contenteditable=\"true\">Value</th><th contenteditable=\"true\">Notes</th></tr></thead><tbody><tr><td contenteditable=\"true\">Alpha</td><td contenteditable=\"true\">10</td><td contenteditable=\"true\">first</td></tr><tr><td contenteditable=\"true\">Beta</td><td contenteditable=\"true\">20</td><td contenteditable=\"true\">second</td></tr></tbody></table>\n<script>var t=document.getElementById('grid');function rows(){return t.querySelectorAll('tr')}function colCount(){return rows()[0].children.length}document.getElementById('addRow').onclick=function(){var tr=document.createElement('tr');for(var i=0;i<colCount();i++){var td=document.createElement('td');td.contentEditable='true';tr.appendChild(td)}t.querySelector('tbody').appendChild(tr)};document.getElementById('delRow').onclick=function(){var b=t.querySelectorAll('tbody tr');if(b.length>1)b[b.length-1].remove()};document.getElementById('addCol').onclick=function(){rows().forEach(function(tr){var c=document.createElement(tr.tagName==='TR'&&tr.parentElement.tagName==='THEAD'?'th':'td');c.contentEditable='true';tr.appendChild(c)})};document.getElementById('delCol').onclick=function(){if(colCount()<=1)return;rows().forEach(function(tr){tr.lastElementChild.remove()})};document.getElementById('csv').onclick=function(){var lines=[].map.call(rows(),function(tr){return [].map.call(tr.children,function(c){var v=c.innerText.replace(/\"/g,'\"\"');return '\"'+v+'\"'}).join(',')});var blob=new Blob([lines.join('\\n')],{type:'text/csv'});var a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='sheet.csv';a.click();setTimeout(function(){URL.revokeObjectURL(a.href)},2000)};</script>\n</body></html>"
export const DATA_HTML = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>Data</title>\n<style>*{box-sizing:border-box}html,body{margin:0;background:#fff;color:#1d1c1a;font-family:-apple-system,'Segoe UI',sans-serif;padding:32px}h1{margin:0 0 4px}.sub{color:#6f6a61;margin-bottom:20px}table{border-collapse:collapse;margin-bottom:26px}th,td{border:1px solid #e2ddd3;padding:8px 16px;font-size:14px;text-align:right}th{background:#efece5;text-align:left}td:first-child{text-align:left}[contenteditable]:focus{outline:2px solid #007ecf;outline-offset:-1px}canvas{max-width:100%}</style></head><body>\n<h1 contenteditable=\"true\">Dataset</h1><div class=\"sub\">Edit the table (or ask Nimbus to change the data in the script) and the chart redraws.</div>\n<table id=\"tbl\"><thead><tr><th>Label</th><th>Value</th></tr></thead><tbody></tbody></table>\n<canvas id=\"chart\" width=\"640\" height=\"300\"></canvas>\n<script>var DATA=[{label:'Jan',value:42},{label:'Feb',value:68},{label:'Mar',value:35},{label:'Apr',value:91},{label:'May',value:57},{label:'Jun',value:74}];\nvar tb=document.querySelector('#tbl tbody');DATA.forEach(function(d){var tr=document.createElement('tr');var a=document.createElement('td');a.contentEditable='true';a.textContent=d.label;var b=document.createElement('td');b.contentEditable='true';b.textContent=d.value;tr.appendChild(a);tr.appendChild(b);tb.appendChild(tr)});\nfunction draw(){var cv=document.getElementById('chart'),ctx=cv.getContext('2d');var rows=[].slice.call(tb.querySelectorAll('tr'));var vals=rows.map(function(tr){return parseFloat(tr.children[1].innerText)||0});var labs=rows.map(function(tr){return tr.children[0].innerText});ctx.clearRect(0,0,cv.width,cv.height);var max=Math.max.apply(null,vals.concat([1]));var bw=Math.min(64,(cv.width-80)/vals.length-12);vals.forEach(function(v,i){var x=50+i*((cv.width-80)/vals.length);var h=(v/max)*220;ctx.fillStyle='#007ecf';ctx.fillRect(x,250-h,bw,h);ctx.fillStyle='#333';ctx.font='13px sans-serif';ctx.textAlign='center';ctx.fillText(labs[i],x+bw/2,272);ctx.fillText(String(v),x+bw/2,240-h)})}\ntb.addEventListener('input',draw);draw();</script>\n</body></html>"
export const TOOL_HTML = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>Text tool</title>\n<style>*{box-sizing:border-box}html,body{margin:0;background:#f7f5f2;color:#1d1c1a;font-family:-apple-system,'Segoe UI',sans-serif;padding:32px}h1{margin:0 0 4px}.sub{color:#6f6a61;margin-bottom:18px;max-width:720px;line-height:1.5}textarea{width:min(760px,100%);height:170px;padding:14px;border:1px solid #ccc;border-radius:12px;font-size:15px;font-family:ui-monospace,Menlo,monospace}button{background:#007ecf;color:#fff;border:0;border-radius:9px;padding:10px 16px;font-weight:600;cursor:pointer;margin:12px 8px 0 0}button.alt{background:#fff;color:#1d1c1a;border:1px solid #ccc}.stats{margin-top:16px;color:#555}#out{white-space:pre-wrap;background:#fff;border:1px solid #e5e0d8;border-radius:12px;padding:14px;width:min(760px,100%);min-height:60px;margin-top:14px}</style></head><body>\n<h1 contenteditable=\"true\">Text transformer</h1><div class=\"sub\">A small utility artifact. To extend this tool, ask Nimbus to add files under the <b>tools/</b> subfolder of this artifact\\u2019s directory (each tool as its own HTML/JS module) and wire them into this page.</div>\n<textarea id=\"in\" placeholder=\"Paste or type text here\\u2026\"></textarea><div><button id=\"wc\">Word count</button><button id=\"upper\" class=\"alt\">UPPERCASE</button><button id=\"lower\" class=\"alt\">lowercase</button><button id=\"title\" class=\"alt\">Title Case</button><button id=\"json\" class=\"alt\">Format JSON</button></div>\n<div class=\"stats\" id=\"stats\"></div><div id=\"out\">Output appears here.</div>\n<script>var inp=document.getElementById('in'),out=document.getElementById('out'),stats=document.getElementById('stats');function upd(){var v=inp.value;var w=v.trim()?v.trim().split(/\\s+/).length:0;stats.textContent=w+' words \\u00b7 '+v.length+' characters \\u00b7 '+v.split('\\n').length+' lines'}inp.addEventListener('input',upd);upd();document.getElementById('wc').onclick=function(){upd()};document.getElementById('upper').onclick=function(){out.textContent=inp.value.toUpperCase()};document.getElementById('lower').onclick=function(){out.textContent=inp.value.toLowerCase()};document.getElementById('title').onclick=function(){out.textContent=inp.value.toLowerCase().replace(/\\b\\w/g,function(c){return c.toUpperCase()})};document.getElementById('json').onclick=function(){try{out.textContent=JSON.stringify(JSON.parse(inp.value),null,2)}catch(e){out.textContent='Invalid JSON: '+e.message}};</script>\n</body></html>"
// ---- templates store: <root>/templates/<kind>/<templateId>/{template.json,index.html} ----
export function templatesRoot(userDataDir: string): string { return path.join(userDataDir, 'templates') }

export interface TemplateMeta { id: string; kind: ArtifactKind; name: string; updatedAt: number }

export function listTemplates(userDataDir: string): Array<TemplateMeta & { builtin: boolean }> {
  const out: Array<TemplateMeta & { builtin: boolean }> = ARTIFACT_KINDS.map((kind) => ({ id: 'builtin:' + kind, kind, name: DEFAULT_TITLES[kind] + ' template', updatedAt: 0, builtin: true }))
  const root = templatesRoot(userDataDir)
  for (const kind of ARTIFACT_KINDS) {
    const kindDir = path.join(root, kind)
    let entries: string[] = []
    try { entries = fs.readdirSync(kindDir) } catch { continue }
    for (const e of entries) {
      try {
        const dir = path.join(kindDir, e)
        const meta = JSON.parse(fs.readFileSync(path.join(dir, 'template.json'), 'utf8')) as TemplateMeta
        if (!fs.existsSync(path.join(dir, 'index.html'))) continue
        out.push({ id: meta.id, kind, name: meta.name || e, updatedAt: meta.updatedAt || 0, builtin: false })
      } catch { /* skip broken template */ }
    }
  }
  return out
}

export function readTemplateHtml(userDataDir: string, templateId: string): string | null {
  if (templateId.startsWith('builtin:')) {
    const kind = templateId.slice('builtin:'.length) as ArtifactKind
    return ARTIFACT_KINDS.includes(kind) ? seedHtml(kind) : null
  }
  const root = templatesRoot(userDataDir)
  for (const kind of ARTIFACT_KINDS) {
    const file = path.join(root, kind, templateId, 'index.html')
    if (isInsideDir(file, root) && fs.existsSync(file)) { try { return fs.readFileSync(file, 'utf8') } catch { return null } }
  }
  return null
}

export function templateCreateFromArtifact(userDataDir: string, artifactId: string, name: string): Array<TemplateMeta & { builtin: boolean }> {
  const art = readArtifact(path.join(userDataDir, 'artifacts'), artifactId)
  if (!art) throw new Error('Artifact not found: ' + artifactId)
  const id = 'tmpl' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
  const dir = path.join(templatesRoot(userDataDir), art.kind, id)
  fs.mkdirSync(dir, { recursive: true })
  fs.copyFileSync(art.entry, path.join(dir, 'index.html'))
  const meta: TemplateMeta = { id, kind: art.kind, name: String(name || '').trim() || art.title, updatedAt: Date.now() }
  fs.writeFileSync(path.join(dir, 'template.json'), JSON.stringify(meta, null, 1))
  return listTemplates(userDataDir)
}

export function templateDelete(userDataDir: string, templateId: string): Array<TemplateMeta & { builtin: boolean }> {
  if (templateId.startsWith('builtin:')) throw new Error('Built-in templates cannot be deleted')
  const root = templatesRoot(userDataDir)
  for (const kind of ARTIFACT_KINDS) {
    const dir = path.join(root, kind, templateId)
    if (fs.existsSync(path.join(dir, 'template.json'))) {
      if (!isInsideDir(dir, root)) throw new Error('Refusing to delete outside the templates directory')
      fs.rmSync(dir, { recursive: true, force: false })
      return listTemplates(userDataDir)
    }
  }
  throw new Error('Template not found: ' + templateId)
}

// --- Per-artifact KV store (the artifact bridge backing store) ---
// One JSON file inside the artifact's own folder (.artifact-store.json), so
// state travels with the folder. Folder resolution mirrors saveChatArtifact:
// tool-created artifacts use their id; chat artifacts live in chat-<id>.

export const KV_MAX_VALUE_CHARS = 1_000_000

export function kvResolveFolder(root: string, idRaw: string): string {
  const slug = String(idRaw || '').replace(/[^a-zA-Z0-9-_]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'artifact'
  const candidates = [slug, slug.startsWith('chat-') ? slug.slice(5) : 'chat-' + slug]
  for (const c of candidates) {
    const dir = path.join(root, c)
    if (fs.existsSync(path.join(dir, 'artifact.json')) || fs.existsSync(path.join(dir, '.artifact-store.json'))) return dir
  }
  return path.join(root, candidates[0])
}

function kvFile(root: string, id: string): string {
  return path.join(kvResolveFolder(root, id), '.artifact-store.json')
}

function kvRead(root: string, id: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(fs.readFileSync(kvFile(root, id), 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  } catch { return {} }
}

function kvWrite(root: string, id: string, store: Record<string, unknown>): void {
  const file = kvFile(root, id)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(store), 'utf8')
  fs.renameSync(tmp, file)
}

export function kvGet(root: string, id: string, key: string): unknown {
  const store = kvRead(root, id)
  return Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null
}

export function kvSet(root: string, id: string, key: string, value: unknown): void {
  const serialized = JSON.stringify(value === undefined ? null : value)
  if (serialized.length > KV_MAX_VALUE_CHARS) throw new Error('Value too large (max ' + KV_MAX_VALUE_CHARS + ' chars)')
  const store = kvRead(root, id)
  store[key] = JSON.parse(serialized)
  kvWrite(root, id, store)
}

export function kvDelete(root: string, id: string, key: string): boolean {
  const store = kvRead(root, id)
  if (!Object.prototype.hasOwnProperty.call(store, key)) return false
  delete store[key]
  kvWrite(root, id, store)
  return true
}

/** External resource references (CDN scripts/styles/fonts/images) that would break offline rendering. Plain <a href> links are fine. */
export function findExternalResources(html: string): string[] {
  const out: string[] = []
  const patterns = [
    /<(script|link|img|iframe|source|video|audio)\b[^>]*?(?:src|href)\s*=\s*["']https?:\/\/[^"']*/gi,
    /@import\s+(?:url\()?\s*["']https?:\/\/[^"')\s]*/gi,
    /url\(\s*["']?https?:\/\/[^"')\s]*/gi
  ]
  for (const re of patterns) {
    let m: RegExpExecArray | null
    while ((m = re.exec(html))) out.push(m[0].slice(0, 120))
  }
  return out
}

export function kvKeys(root: string, id: string): string[] {
  return Object.keys(kvRead(root, id))
}
