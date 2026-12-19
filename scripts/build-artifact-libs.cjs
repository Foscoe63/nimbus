#!/usr/bin/env node
// Build offline artifact libraries (Chart.js, Grid.js, Mermaid, bundled fonts) into
// build/artifact-libs. Idempotent: wipes the output folder, copies production
// minified assets, writes fonts.css + manifest.json, and fails loudly when an
// upstream dist file is missing.
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const root = path.resolve(__dirname, '..')
const outDir = path.join(root, 'build', 'artifact-libs')
const libsDir = path.join(outDir, 'libs')
const fontsDir = path.join(outDir, 'fonts')

function die(msg) {
  console.error('[build-artifact-libs] ERROR: ' + msg)
  process.exit(1)
}

function pkgDir(name) {
  return path.join(root, 'node_modules', ...name.split('/'))
}

function pkgVersion(name) {
  const p = path.join(pkgDir(name), 'package.json')
  if (!fs.existsSync(p)) die('Missing package: ' + name + ' (run npm install)')
  try { return JSON.parse(fs.readFileSync(p, 'utf8')).version || 'unknown' } catch (e) { die('Unreadable package.json for ' + name + ': ' + e.message) }
}

function sourceFile(rel) {
  const p = path.isAbsolute(rel) ? rel : path.join(root, rel)
  if (!fs.existsSync(p) || !fs.statSync(p).isFile()) die('Missing upstream dist file: ' + path.relative(root, p))
  return p
}

function copyInto(srcRel, destRel, assets, meta) {
  const src = sourceFile(srcRel)
  const dest = path.join(outDir, destRel)
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  const buf = fs.readFileSync(src)
  fs.writeFileSync(dest, buf)
  assets[destRel] = Object.assign({
    bytes: buf.length,
    sha256: crypto.createHash('sha256').update(buf).digest('hex')
  }, meta || {})
  return buf.length
}

function writeGenerated(destRel, text, assets, meta) {
  const dest = path.join(outDir, destRel)
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  const buf = Buffer.from(text, 'utf8')
  fs.writeFileSync(dest, buf)
  assets[destRel] = Object.assign({
    bytes: buf.length,
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
    generated: true
  }, meta || {})
  return buf.length
}

const UNICODE_RANGES = {
  latin: 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD',
  'latin-ext': 'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C4,U+2113,U+2C60-2C7F,U+A720-A7FF'
}

const FONT_FAMILIES = [
  {
    pkg: '@fontsource-variable/inter', base: 'inter', family: 'Inter', alias: 'Inter Variable', weight: '100 900',
    subsets: ['latin', 'latin-ext'], styles: ['normal', 'italic']
  },
  {
    pkg: '@fontsource-variable/jetbrains-mono', base: 'jetbrains-mono', family: 'JetBrains Mono', alias: 'JetBrains Mono Variable', weight: '100 800',
    subsets: ['latin', 'latin-ext'], styles: ['normal', 'italic']
  },
  {
    pkg: '@fontsource-variable/source-serif-4', base: 'source-serif-4', family: 'Source Serif 4', alias: 'Source Serif 4 Variable', weight: '200 900',
    subsets: ['latin', 'latin-ext'], styles: ['normal', 'italic']
  }
]

function buildFonts(assets, versions) {
  fs.mkdirSync(fontsDir, { recursive: true })
  const css = ['/* Nimbus offline artifact fonts — bundled locally, no network requests. */']
  const families = []
  for (const fam of FONT_FAMILIES) {
    versions[fam.pkg] = pkgVersion(fam.pkg)
    const pkgFiles = path.join(pkgDir(fam.pkg), 'files')
    if (!fs.existsSync(pkgFiles)) die('Missing font dist folder: ' + pkgFiles)
    families.push(fam.family)
    for (const subset of fam.subsets) {
      for (const style of fam.styles) {
        const file = fam.base + '-' + subset + '-wght-' + style + '.woff2'
        const src = path.join(pkgFiles, file)
        const srcRel = path.relative(root, src)
        if (!fs.existsSync(src)) die('Missing font file: ' + srcRel)
        const buf = fs.readFileSync(src)
        const destRel = 'fonts/' + file
        const dest = path.join(outDir, destRel)
        fs.writeFileSync(dest, buf)
        assets[destRel] = {
          bytes: buf.length,
          sha256: crypto.createHash('sha256').update(buf).digest('hex'),
          kind: 'font',
          package: fam.pkg,
          family: fam.family,
          subset,
          style,
          weight: fam.weight
        }
        for (const name of [fam.family, fam.alias]) {
          css.push(
            '/* ' + name + ' ' + subset + ' ' + style + ' */\n' +
            '@font-face {\n' +
            "  font-family: '" + name + "';\n" +
            '  font-style: ' + style + ';\n' +
            '  font-display: swap;\n' +
            '  font-weight: ' + fam.weight + ';\n' +
            "  src: url('./" + file + "') format('woff2-variations');\n" +
            '  unicode-range: ' + UNICODE_RANGES[subset] + ';\n' +
            '}'
          )
        }
      }
    }
  }
  const cssText = css.join('\n\n') + '\n'
  writeGenerated('fonts/fonts.css', cssText, assets, { kind: 'style', package: '@fontsource-variable' })
  return families
}

function main() {
  if (!fs.existsSync(path.join(root, 'node_modules'))) die('node_modules not found — run npm install first.')
  fs.rmSync(outDir, { recursive: true, force: true })
  fs.mkdirSync(libsDir, { recursive: true })
  fs.mkdirSync(fontsDir, { recursive: true })

  const assets = {}
  const versions = {}

  versions['chart.js'] = pkgVersion('chart.js')
  versions.gridjs = pkgVersion('gridjs')
  versions.mermaid = pkgVersion('mermaid')

  // --- Chart.js UMD (defines window.Chart) ---
  copyInto('node_modules/chart.js/dist/chart.umd.min.js', 'libs/chart.umd.min.js', assets, { kind: 'script', library: 'chart.js' })

  // --- Grid.js UMD + theme CSS ---
  copyInto('node_modules/gridjs/dist/gridjs.production.min.js', 'libs/gridjs.umd.min.js', assets, { kind: 'script', library: 'gridjs' })
  copyInto('node_modules/gridjs/dist/theme/mermaid.min.css', 'libs/gridjs.css', assets, { kind: 'style', library: 'gridjs' })
  copyInto('node_modules/gridjs/dist/theme/mermaid.min.css', 'libs/gridjs-theme-mermaid.css', assets, { kind: 'style', library: 'gridjs' })

  // Grid.js UMD exports window.gridjs.Grid; expose the documented window.Grid alias too.
  writeGenerated(
    'libs/nimbus-compat.js',
    '/* Nimbus compat: expose window.Grid aliases + loader version info. */\n' +
    '(function(){try{if(typeof window.Grid==="undefined"&&window.gridjs&&window.gridjs.Grid)window.Grid=window.gridjs.Grid;}catch(e){}})();\n',
    assets,
    { kind: 'script', library: 'nimbus' }
  )

  // --- Mermaid classic-script build (self-contained IIFE, defines window.mermaid) ---
  copyInto('node_modules/mermaid/dist/mermaid.min.js', 'libs/mermaid.min.js', assets, { kind: 'script', library: 'mermaid' })

  // --- Fonts + fonts.css ---
  const fontFamilies = buildFonts(assets, versions)

  // Complete the manifest with entrypoints and totals.
  assets['libs/bridge.js'] = { bytes: 0, virtual: true, kind: 'script', library: 'nimbus', note: 'Served by the nimbus-artifact://lib protocol from the app bundle.' }
  const totalBytes = Object.values(assets).reduce((n, a) => n + (a.bytes || 0), 0)
  const manifest = {
    name: 'nimbus-artifact-libs',
    schemaVersion: 1,
    version: 1,
    generatedBy: 'scripts/build-artifact-libs.cjs',
    versions,
    totalBytes,
    assets,
    entrypoints: {
      chart: 'libs/chart.umd.min.js',
      gridjs: 'libs/gridjs.umd.min.js',
      gridjsCss: 'libs/gridjs.css',
      gridjsThemeMermaidCss: 'libs/gridjs-theme-mermaid.css',
      compat: 'libs/nimbus-compat.js',
      mermaid: 'libs/mermaid.min.js',
      fontsCss: 'fonts/fonts.css',
      bridge: 'libs/bridge.js'
    },
    globals: { chart: 'Chart', gridjs: 'Grid', mermaid: 'mermaid' },
    fonts: fontFamilies,
    fontFiles: Object.keys(assets).filter((k) => k.startsWith('fonts/') && k.endsWith('.woff2'))
  }
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8')

  const summary = Object.entries(assets)
    .filter(([, a]) => !a.virtual)
    .map(([rel, a]) => '  ' + rel.padEnd(44) + String(a.bytes).padStart(9) + ' bytes')
  console.log('[build-artifact-libs] wrote ' + outDir)
  console.log(summary.join('\n'))
  console.log('[build-artifact-libs] versions ' + JSON.stringify(versions))
  console.log('[build-artifact-libs] total ' + totalBytes + ' bytes (' + Object.keys(assets).filter((k) => !assets[k].virtual).length + ' files)')
}

try { main() } catch (e) { die(e && e.stack ? e.stack : String(e)) }
