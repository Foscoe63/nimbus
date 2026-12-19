// Pure regression tests for appifact project files (shared/artifactStudio.ts). No Electron, no network.
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { createRequire } from 'module'
import { fileURLToPath } from 'url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-studio-project-'))
const tsc = path.join(root, 'node_modules', '.bin', 'tsc')
const files = ['shared/artifactStudio.ts']
execFileSync(tsc, [...files, '--ignoreConfig', '--module', 'commonjs', '--target', 'es2022', '--esModuleInterop', '--skipLibCheck', '--types', 'node', '--rootDir', root, '--outDir', tmp + '/out'], { cwd: root, stdio: 'inherit' })
const req = createRequire(import.meta.url)
const studio = req(path.join(tmp, 'out/shared/artifactStudio.js'))

let fails = 0
let passes = 0
const t = (name, cond) => { console.log((cond ? 'PASS' : 'FAIL') + ' ' + name); if (cond) passes++; else fails++ }

// ---- safe ids / allowlist ----
t('sanitizeProjectId strips traversal and separators', studio.sanitizeProjectId('../evil/x', 'slide') === 'evil-x' && !studio.sanitizeProjectId('../../', 'slide').includes('/'))
t('sanitizeProjectId falls back to prefix', studio.sanitizeProjectId('...', 'slide') === 'slide')
t('normalizeProjectFilePath accepts known project files', studio.normalizeProjectFilePath('project/deck.json') === 'project/deck.json' && studio.normalizeProjectFilePath('project/slides/s1.html') === 'project/slides/s1.html' && studio.normalizeProjectFilePath('project/boards/b1.dc.html') === 'project/boards/b1.dc.html')
t('normalizeProjectFilePath rejects traversal / unknown files', studio.normalizeProjectFilePath('../project/deck.json') === null && studio.normalizeProjectFilePath('project/../secret') === null && studio.normalizeProjectFilePath('project/slides/../deck.json') === null && studio.normalizeProjectFilePath('/etc/passwd') === null && studio.normalizeProjectFilePath('project/evil.txt') === null && studio.normalizeProjectFilePath('index.html') === null)
t('isAllowedProjectFile mirrors allowlist', studio.isAllowedProjectFile('project/canvas.css') && !studio.isAllowedProjectFile('project/slides/a/b.html'))

// ---- slides ----
const base = studio.defaultSlidesDoc('Deck')
const rich = {
  version: 1,
  title: 'Quarterly Review',
  theme: { bg: '#0b1736', fg: '#f1f4ff', accent: '#7aa2ff', muted: '#94a0c4', fontHead: 'grotesk', fontBody: 'serif' },
  designSystems: ['acme-brand'],
  faces: [
    { id: 'head', role: 'head', family: 'grotesk', stack: studio.SLIDES_FONTS.grotesk.stack, href: 'https://fonts.example/acme.css' },
    { id: 'body', role: 'body', family: 'serif', stack: studio.SLIDES_FONTS.serif.stack, designSystem: 'acme/fonts/body.woff2' }
  ],
  sections: [
    { id: 'overview', title: 'Overview', description: 'Where we are', start: 0 },
    { id: 'details', description: 'The numbers', start: 2 }
  ],
  slides: [
    { id: 's-title', layout: 'title', kicker: 'Q4', title: 'Quarterly Review', body: 'Line one\nLine two', bullets: [], notes: 'Welcome everyone\nRemember to breathe', section: 'overview' },
    { id: 's-bullets', layout: 'bullets', kicker: '', title: 'Highlights', body: 'Intro text', bullets: ['One', 'Two', 'Three'], notes: 'Talk slowly', section: 'overview' },
    { id: 's-image', layout: 'image', kicker: '', title: 'Chart', body: '', bullets: [], notes: 'Point at the spike', image: 'data:image/png;base64,AAAA', caption: 'Revenue by quarter', section: 'details' },
    { id: 's-quote', layout: 'quote', kicker: '', title: 'Ship it', body: 'Someone', bullets: [], notes: '' },
    { id: 's-two', layout: 'two-column', kicker: 'Split', title: 'Before / After', body: 'Left text', bullets: ['Right one', 'Right two'], notes: 'Compare' },
    { id: 's-section', layout: 'section', kicker: '', title: 'Next', body: 'Subtitle', bullets: [], notes: '' }
  ]
}
const slideFiles = studio.slidesToProjectFiles(rich, 'Quarterly Review')
const slidePaths = Object.keys(slideFiles)
t('slides project writes deck.json v5 + deck.css + slide files', slidePaths.includes('project/deck.json') && slidePaths.includes('project/deck.css') && slidePaths.filter((p) => p.startsWith('project/slides/')).length === 6)
t('slides project file allowlist', slidePaths.every((p) => studio.isAllowedProjectFile(p)))
const deckJson = JSON.parse(slideFiles['project/deck.json'])
t('deck.json shape (v5, format.shared, order, sections, faces, designSystems)', deckJson.v === 5 && deckJson.format.v === 5 && deckJson.format.shared.includes('project/deck.css') && Array.isArray(deckJson.order) && deckJson.order.length === 6 && deckJson.order[0] === 's-title' && deckJson.sections.overview.description === 'Where we are' && deckJson.sections.overview.start === 0 && deckJson.sections.details.start === 2 && deckJson.faces.length === 2 && deckJson.faces[0].family === 'grotesk' && deckJson.faces[0].href === 'https://fonts.example/acme.css' && deckJson.faces[1].designSystem === 'acme/fonts/body.woff2' && deckJson.designSystems[0] === 'acme-brand')
t('deck.css has root theme vars and font stacks', slideFiles['project/deck.css'].includes(':root{--bg:#0b1736') && slideFiles['project/deck.css'].includes('--font-head:') && slideFiles['project/deck.css'].includes('Avenir Next'))
const titleFragment = slideFiles['project/slides/s-title.html']
t('slide file is standalone section fragment with aside speaker notes', titleFragment.startsWith('<section id="s-title"') && titleFragment.includes('class="slide layout-title"') && titleFragment.includes('<aside class="speaker-notes" hidden>') && titleFragment.includes('Remember to breathe') && titleFragment.includes('data-section="overview"'))
t('image slide keeps image/caption', slideFiles['project/slides/s-image.html'].includes('data:image/png;base64,AAAA') && slideFiles['project/slides/s-image.html'].includes('Revenue by quarter'))
const backSlides = studio.slidesFromProjectFiles(slideFiles)
t('slides roundtrip theme + title', backSlides.theme.bg === '#0b1736' && backSlides.theme.fontHead === 'grotesk' && backSlides.theme.fontBody === 'serif' && backSlides.title === 'Quarterly Review')
t('slides roundtrip slides fields', backSlides.slides.length === 6 && backSlides.slides.every((s, i) => s.id === rich.slides[i].id && s.layout === rich.slides[i].layout && s.title === rich.slides[i].title && s.kicker === rich.slides[i].kicker && s.body === rich.slides[i].body && s.bullets.join('|') === rich.slides[i].bullets.join('|') && s.notes === rich.slides[i].notes && s.image === rich.slides[i].image && s.caption === rich.slides[i].caption && s.section === rich.slides[i].section))
t('slides roundtrip sections', Array.isArray(backSlides.sections) && backSlides.sections.length === 2 && backSlides.sections[0].id === 'overview' && backSlides.sections[0].title === 'Overview' && backSlides.sections[1].description === 'The numbers' && backSlides.sections[1].start === 2)
t('slides roundtrip design systems + faces', backSlides.designSystems && backSlides.designSystems[0] === 'acme-brand' && backSlides.faces && backSlides.faces.length === 2 && backSlides.faces[1].designSystem === 'acme/fonts/body.woff2')
t('default slides project roundtrip', (() => { const f = studio.slidesToProjectFiles(base, 'Deck'); const d = studio.slidesFromProjectFiles(f); return d.slides.length === 4 && d.slides[1].bullets.length === 3 && d.slides[0].layout === 'title' })())
t('parseSlidesHtml still parses rendered deck with sections', (() => { const html = studio.renderSlidesHtml(rich, 'Quarterly Review'); const p = studio.parseSlidesHtml(html); return p && p.slides.length === 6 && p.slides[0].notes.includes('Remember to breathe') && p.slides[0].section === 'overview' && p.slides[0].id === 's-title' })())

// unsafe / duplicate ids
const unsafeDoc = {
  version: 1,
  theme: studio.DEFAULT_SLIDES_THEME,
  slides: [
    { id: '../escape/one', layout: 'title', kicker: '', title: 'A', body: '', bullets: [], notes: '' },
    { id: 'dup', layout: 'blank', kicker: '', title: 'B', body: '', bullets: [], notes: '' },
    { id: 'dup', layout: 'blank', kicker: '', title: 'C', body: '', bullets: [], notes: '' },
    { id: 's/../../x', layout: 'blank', kicker: '', title: 'D', body: '', bullets: [], notes: '' }
  ]
}
const unsafeFiles = studio.slidesToProjectFiles(unsafeDoc, 'Unsafe')
const unsafePaths = Object.keys(unsafeFiles)
t('unsafe slide ids get sanitized paths', unsafePaths.every((p) => studio.isAllowedProjectFile(p) && !p.includes('..') && !p.includes('//')) && unsafePaths.filter((p) => p.startsWith('project/slides/')).length === 4)
const unsafeBack = studio.slidesFromProjectFiles(unsafeFiles)
t('unsafe slide ids roundtrip titles and count', unsafeBack.slides.length === 4 && unsafeBack.slides.map((s) => s.title).join('') === 'ABCD')
t('duplicate slide ids get unique names', new Set(unsafeBack.slides.map((s) => s.id)).size === 4)
t('slidesFromProjectFiles ignores non-allowlisted files', (() => { const dirty = { ...unsafeFiles, '../evil.html': '<x>', 'project/notes.txt': 'no' }; const d = studio.slidesFromProjectFiles(dirty); return d.slides.length === 4 })())

// ---- design ----
const design = studio.defaultDesignDoc()
const designFiles = studio.designToProjectFiles(design, 'Landing')
const designPaths = Object.keys(designFiles)
t('design project writes canvas.json v3 + canvas.css + boards/*.dc.html', designPaths.includes('project/canvas.json') && designPaths.includes('project/canvas.css') && designPaths.filter((p) => /^project\/boards\/[^/]+\.dc\.html$/.test(p)).length === 2 && designPaths.every((p) => studio.isAllowedProjectFile(p)))
const canvasJson = JSON.parse(designFiles['project/canvas.json'])
const firstBoardId = canvasJson.order[0]
const firstMeta = canvasJson.boards[firstBoardId]
t('canvas.json shape (v3, pages, board metadata, order)', canvasJson.v === 3 && canvasJson.format.v === 3 && canvasJson.format.shared.includes('project/canvas.css') && canvasJson.title === 'Landing' && Array.isArray(canvasJson.pages) && canvasJson.pages[0].name === 'Page 1' && canvasJson.order.length === 2 && firstMeta.file === 'project/boards/' + firstBoardId + '.dc.html' && firstMeta.w === design.artboards[0].width && firstMeta.h === design.artboards[0].height && firstMeta.title === design.artboards[0].name && firstMeta.page === canvasJson.pages[0].id && typeof firstMeta.x === 'number' && typeof firstMeta.y === 'number')
const boardFragment = designFiles[firstMeta.file]
t('board fragment embeds HTML elements and data-board', boardFragment.includes('class="board') && boardFragment.includes('data-board="' + firstBoardId + '"') && boardFragment.includes('data-el="' + design.artboards[0].elements[0].id + '"') && boardFragment.includes('Headline goes here'))
const designBack = studio.designFromProjectFiles(designFiles)
t('design roundtrip boards/elements', designBack.artboards.length === 2 && designBack.artboards.every((b, i) => b.id === design.artboards[i].id && b.name === design.artboards[i].name && b.width === design.artboards[i].width && b.height === design.artboards[i].height && b.background === design.artboards[i].background && b.elements.length === design.artboards[i].elements.length) && designBack.artboards[0].elements[0].type === 'button' && designBack.artboards[0].elements[1].text === 'Headline goes here' && designBack.artboards[1].elements[1].fontSize === 26)
t('design roundtrip preserves element ids + alignment', designBack.artboards[0].elements[0].id === design.artboards[0].elements[0].id && designBack.artboards[0].elements[0].align === 'center' && designBack.artboards[0].elements[0].borderRadius === 13)

const richDesign = {
  version: 1,
  title: 'App flow',
  notes: 'Canvas notes here',
  designSystems: ['tokens'],
  pages: [{ id: 'p-main', name: 'Main' }, { id: 'p-empty', name: 'Empty state' }],
  artboards: [
    {
      id: 'b-home', name: 'Home', width: 400, height: 300, background: '#ffffff', page: 'p-main',
      notes: 'Board note home', expand: true, paper: 'grid', is_interactive: true,
      elements: [
        { id: 'e-cta', type: 'button', x: 20, y: 200, w: 140, h: 40, text: 'Next', fill: '#007ecf', color: '#ffffff', fontSize: 15, borderRadius: 8, weight: 600, align: 'center' },
        { id: 'e-title', type: 'text', x: 20, y: 20, w: 300, h: 48, text: 'Home', fontSize: 28, color: '#111111', weight: 700, align: 'left' }
      ],
      links: [
        { id: 'l-1', source: 'e-cta', targetBoard: 'b-detail', action: 'navigate', label: 'Open detail' },
        { id: 'l-2', source: 'e-title', targetBoard: '', action: 'url', url: 'https://example.com', label: 'Docs' }
      ]
    },
    {
      id: 'b-detail', name: 'Detail', width: 420, height: 320, background: '#fafafa', page: 'p-empty',
      notes: 'Detail notes',
      elements: [{ id: 'e-detail', type: 'arrow', x: 10, y: 10, w: 120, h: 20, stroke: '#222222', strokeWidth: 3, color: '#222222' }],
      links: [{ id: 'l-3', source: 'e-detail', targetBoard: 'b-home', action: 'back' }]
    }
  ]
}
const richFiles = studio.designToProjectFiles(richDesign, 'App flow')
const richCanvas = JSON.parse(richFiles['project/canvas.json'])
t('design canvas encodes pages/notes/expand/paper/is_interactive/links', richCanvas.notes === 'Canvas notes here' && richCanvas.pages.length === 2 && richCanvas.pages[1].name === 'Empty state' && richCanvas.boards['b-home'].notes === 'Board note home' && richCanvas.boards['b-home'].expand === true && richCanvas.boards['b-home'].paper === 'grid' && richCanvas.boards['b-home'].is_interactive === true && richCanvas.boards['b-home'].page === 'p-main' && richCanvas.boards['b-home'].links.length === 2 && richCanvas.boards['b-home'].links[0].targetBoard === 'b-detail' && richCanvas.boards['b-home'].links[1].action === 'url')
const richBack = studio.designFromProjectFiles(richFiles)
t('design roundtrip pages + doc notes + design systems', richBack.pages.length === 2 && richBack.pages[0].id === 'p-main' && richBack.pages[1].name === 'Empty state' && richBack.notes === 'Canvas notes here' && richBack.designSystems[0] === 'tokens')
t('design roundtrip board notes/page/link fields', richBack.artboards[0].notes === 'Board note home' && richBack.artboards[0].page === 'p-main' && richBack.artboards[0].expand === true && richBack.artboards[0].paper === 'grid' && richBack.artboards[0].is_interactive === true && richBack.artboards[1].page === 'p-empty' && richBack.artboards[0].links.length === 2 && richBack.artboards[0].links[0].targetBoard === 'b-detail' && richBack.artboards[0].links[0].label === 'Open detail' && richBack.artboards[0].links[1].action === 'url' && richBack.artboards[0].links[1].url === 'https://example.com' && richBack.artboards[1].links[0].action === 'back')
const designHtml = studio.renderDesignHtml(studio.normalizeDesignDoc(richDesign), 'App flow')
t('design preview renders pages and hotspots', designHtml.includes('class="hotspot"') && designHtml.includes('data-target="b-detail"') && designHtml.includes('data-action="url"') && designHtml.includes('data-page="p-main"') && designHtml.includes('data-page-btn="p-empty"') && designHtml.includes('class="pages"'))
t('parseDesignHtml still parses preview with hotspots/pages', (() => { const p = studio.parseDesignHtml(designHtml); return p && p.artboards.length === 2 && p.artboards[0].id === 'b-home' && p.artboards[0].page === 'p-main' && p.artboards[0].elements.some((e) => e.text === 'Next') })())

// unsafe design ids
const unsafeDesign = {
  version: 1,
  pages: [{ id: '../p', name: 'Main' }],
  artboards: [{ id: '../board/one', name: 'X', width: 300, height: 200, background: '#fff', page: '../p', elements: [{ id: 'e1', type: 'rect', x: 0, y: 0, w: 20, h: 20, fill: '#eeeeee' }], links: [{ id: 'l', source: 'e1', targetBoard: '../board/one', action: 'navigate' }] }]
}
const unsafeDesignFiles = studio.designToProjectFiles(unsafeDesign, 'Unsafe design')
t('unsafe design ids sanitized in paths', Object.keys(unsafeDesignFiles).every((p) => studio.isAllowedProjectFile(p) && !p.includes('..')) && Object.keys(unsafeDesignFiles).some((p) => p === 'project/boards/board-one.dc.html'))
t('unsafe design roundtrip keeps board + link target', (() => { const d = studio.designFromProjectFiles(unsafeDesignFiles); return d.artboards.length === 1 && d.artboards[0].id === 'board-one' && d.artboards[0].links && d.artboards[0].links[0].targetBoard === 'board-one' && d.pages[0].id === 'p' })())

// ---- bundle + manifest + renderProjectFiles/parseProjectFiles ----
const slidesBundle = JSON.parse(studio.exportProjectBundle('slides', rich, 'Quarterly Review'))
t('bundle shape', slidesBundle.format === 'nimbus-appifact-project' && slidesBundle.kind === 'slides' && slidesBundle.manifest.entry === 'project/deck.json' && slidesBundle.manifest.files.includes('project/deck.json') && Object.keys(slidesBundle.files).length === 8)
const importedSlides = studio.importProjectBundle(JSON.stringify(slidesBundle))
t('importProjectBundle slides restores doc', importedSlides && importedSlides.kind === 'slides' && importedSlides.doc.slides.length === 6 && importedSlides.doc.title === 'Quarterly Review' && importedSlides.manifest.kind === 'slides')
const designBundle = JSON.parse(studio.exportProjectBundle('design', richDesign, 'App flow'))
const importedDesign = studio.importProjectBundle(designBundle)
t('importProjectBundle design restores doc', importedDesign && importedDesign.kind === 'design' && importedDesign.doc.artboards.length === 2 && importedDesign.doc.pages.length === 2 && importedDesign.doc.artboards[0].links.length === 2)
t('importProjectBundle rejects bad format/missing files', studio.importProjectBundle('{nope') === null && studio.importProjectBundle(JSON.stringify({ format: 'other', kind: 'slides', files: {} })) === null && studio.importProjectBundle(JSON.stringify({ format: 'nimbus-appifact-project', kind: 'slides', files: {} })) === null)
const parsedSlides = studio.parseProjectFiles(renderProjectFilesSafe('slides', rich))
function renderProjectFilesSafe(kind, doc) { return studio.renderProjectFiles(kind, doc, 'T') }
t('parseProjectFiles auto-detects slides', parsedSlides && parsedSlides.kind === 'slides' && parsedSlides.doc.slides.length === 6)
const parsedDesign = studio.parseProjectFiles(studio.renderProjectFiles('design', richDesign, 'App flow'))
t('parseProjectFiles auto-detects design', parsedDesign && parsedDesign.kind === 'design' && parsedDesign.doc.artboards.length === 2)
t('parseProjectFiles returns null for unknown files', studio.parseProjectFiles({ 'project/deck.json': '{bad', 'project/notes.txt': 'x' }) === null && studio.parseProjectFiles({}) === null)
t('projectManifest lists sorted allowlisted files', (() => { const m = studio.projectManifest('slides', 'T', { 'project/slides/b.html': 'x', 'project/deck.json': '{}', '../bad': 'x' }); return m.format === 'nimbus-appifact-project' && m.files.join(',') === 'project/deck.json,project/slides/b.html' && m.entry === 'project/deck.json' })())

console.log('\n' + passes + ' passed, ' + fails + ' failed')
try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* ignore */ }
if (fails) process.exit(1)
