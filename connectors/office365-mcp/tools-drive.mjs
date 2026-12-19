// SharePoint/OneDrive, Excel, Word/PowerPoint/OneNote document tools for the Office 365 MCP server.
import { inflateRawSync } from 'node:zlib'
import path from 'node:path'
import {
  cfg, needString, optString, optInt, optBool, encodeGraphPath, graphRequest, graphDownloadBuffer,
  graphDownloadText, truncate, htmlToText, cancelledWrite, TEXT_MAX_CHARS,
  DRIVE_TEXT_DEFAULT_CAP, DRIVE_TEXT_MAX_CAP
} from './core.mjs'

// ------------------------------------------------------------------ OneDrive / SharePoint
function mapDriveItem(i) {
  const kind = i.folder ? 'folder' : i.file ? 'file' : 'other'
  return {
    id: i.id,
    name: i.name,
    type: kind,
    mimeType: i.file && i.file.mimeType ? i.file.mimeType : null,
    size: i.size,
    childCount: i.folder && i.folder.childCount !== undefined ? i.folder.childCount : undefined,
    webUrl: i.webUrl || null,
    lastModifiedDateTime: i.lastModifiedDateTime || null
  }
}

async function listSites(a) {
  const c = cfg()
  const search = optString(a, 'search') || '*'
  const top = optInt(a, 'top', 25, 1, 100)
  const data = await graphRequest(c, 'GET', '/sites', {
    query: { search, $top: top, $select: 'id,displayName,name,webUrl,root,siteCollection' }
  })
  const list = data && Array.isArray(data.value) ? data.value : []
  return {
    search,
    count: list.length,
    sites: list.map((s) => ({
      id: s.id,
      displayName: s.displayName || null,
      name: s.name || null,
      webUrl: s.webUrl || null,
      hostname: s.siteCollection ? s.siteCollection.hostname || null : null,
      root: s.root && s.root.webUrl ? s.root.webUrl : null
    }))
  }
}

async function listDrives(a) {
  const c = cfg()
  const siteId = optString(a, 'site_id')
  const top = optInt(a, 'top', 50, 1, 100)
  const endpoint = siteId ? '/sites/' + encodeURIComponent(siteId) + '/drives' : '/me/drives'
  const data = await graphRequest(c, 'GET', endpoint, {
    query: { $top: top, $select: 'id,name,driveType,webUrl,owner,quota' }
  })
  const list = data && Array.isArray(data.value) ? data.value : []
  return {
    site_id: siteId || null,
    count: list.length,
    drives: list.map((d) => ({
      id: d.id,
      name: d.name || null,
      driveType: d.driveType || null,
      webUrl: d.webUrl || null,
      owner: d.owner && d.owner.user ? { displayName: d.owner.user.displayName || null, email: d.owner.user.email || null } : null,
      quota: d.quota ? { total: d.quota.total, used: d.quota.used, remaining: d.quota.remaining } : undefined
    }))
  }
}

async function listDriveItems(a) {
  const c = cfg()
  const folderRaw = optString(a, 'folder') || optString(a, 'path') || ''
  const top = optInt(a, 'top', 25, 1, 200)
  let endpoint
  let folderLabel = '/'
  if (!folderRaw || folderRaw === '/') {
    endpoint = '/me/drive/root/children'
  } else {
    const enc = encodeGraphPath(folderRaw)
    endpoint = '/me/drive/root:/' + enc + ':/children'
    folderLabel = '/' + folderRaw.replace(/^\/+|\/+$/g, '')
  }
  const data = await graphRequest(c, 'GET', endpoint, {
    query: { $top: top, $select: 'id,name,size,folder,file,webUrl,lastModifiedDateTime' }
  })
  const list = data && Array.isArray(data.value) ? data.value : []
  const result = { folder: folderLabel, count: list.length, items: list.map(mapDriveItem) }
  if (data && data['@odata.nextLink']) result.next_link = data['@odata.nextLink']
  return result
}

async function searchDriveItems(a) {
  const c = cfg()
  const q = needString(a, 'q')
  const top = optInt(a, 'top', 25, 1, 200)
  const endpoint = "/me/drive/root/search(q='" + encodeURIComponent(q) + "')"
  const data = await graphRequest(c, 'GET', endpoint, {
    query: { $top: top, $select: 'id,name,size,folder,file,webUrl,lastModifiedDateTime' }
  })
  const list = data && Array.isArray(data.value) ? data.value : []
  return { query: q, count: list.length, items: list.map(mapDriveItem) }
}

const TEXT_EXTENSIONS = new Set(['.txt', '.md', '.markdown', '.csv', '.tsv', '.json', '.xml', '.yaml', '.yml', '.log', '.ini', '.cfg', '.conf', '.html', '.htm', '.css', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.rb', '.go', '.rs', '.java', '.sh', '.sql'])
const TEXT_MIME_RE = /^(text\/|[^;]*(json|xml|x-csv|csv|javascript|yaml))/i

function driveItemEndpoints(a) {
  const idArg = optString(a, 'id')
  const pathArg = optString(a, 'path')
  if (!idArg && !pathArg) throw new Error('Provide either "path" (file path in OneDrive) or "id" (drive item id).')
  if (idArg && pathArg) throw new Error('Provide either "path" or "id", not both.')
  if (idArg) {
    const enc = encodeURIComponent(idArg)
    return { id: idArg, path: null, label: idArg, meta: '/me/drive/items/' + enc, content: '/me/drive/items/' + enc + '/content' }
  }
  const enc = encodeGraphPath(pathArg)
  const p = '/' + String(pathArg).replace(/^\/+|\/+$/g, '')
  return { id: null, path: pathArg, label: pathArg, meta: '/me/drive/root:/' + enc, content: '/me/drive/root:/' + enc + ':/content', p }
}

async function readDriveText(a) {
  const c = cfg()
  const target = driveItemEndpoints(a)
  const cap = optInt(a, 'maxBytes', DRIVE_TEXT_DEFAULT_CAP, 1024, DRIVE_TEXT_MAX_CAP)
  const meta = await graphRequest(c, 'GET', target.meta, { query: { $select: 'id,name,size,file,folder,webUrl,lastModifiedDateTime' } })
  if (!meta || typeof meta !== 'object') throw new Error('Unexpected metadata response for ' + target.label + '.')
  if (meta.folder) throw new Error('"' + (meta.name || target.label) + '" is a folder, not a text file. Use list_drive_items to browse it.')
  if (!meta.file) throw new Error('"' + (meta.name || target.label) + '" is not a file.')
  const name = meta.name || path.basename(target.label)
  const mime = meta.file.mimeType || ''
  const ext = path.extname(name).toLowerCase()
  if (!TEXT_EXTENSIONS.has(ext) && !TEXT_MIME_RE.test(mime)) {
    throw new Error('Unsupported file type for read_drive_text: ' + (mime || ext || 'unknown') + '. Only text, CSV, JSON, XML, Markdown and similar text files can be read.')
  }
  const size = Number(meta.size)
  if (Number.isFinite(size) && size > cap) throw new Error('File "' + name + '" is too large (' + size + ' bytes; cap is ' + cap + ' bytes).')
  const dl = await graphDownloadText(c, target.content, cap)
  return {
    id: meta.id,
    name,
    path: target.path ? '/' + target.path.replace(/^\/+|\/+$/g, '') : name,
    mimeType: mime || null,
    size: Number.isFinite(size) ? size : dl.bytes,
    webUrl: meta.webUrl || null,
    lastModifiedDateTime: meta.lastModifiedDateTime || null,
    content: dl.text,
    truncated: dl.truncated
  }
}

async function uploadDriveText(a) {
  if (a.confirm === false) return cancelledWrite({ uploaded: false })
  const c = cfg()
  const filePath = needString(a, 'path')
  if (typeof a.content !== 'string') throw new Error('Missing required string argument "content".')
  const bytes = Buffer.byteLength(a.content, 'utf8')
  if (bytes > 4 * 1024 * 1024) throw new Error('Content is too large for upload_drive_text (' + bytes + ' bytes; simple upload limit is 4 MB).')
  const enc = encodeGraphPath(filePath)
  const ext = path.extname(filePath).toLowerCase()
  const contentType = optString(a, 'contentType') || (ext === '.json' ? 'application/json' : ext === '.csv' ? 'text/csv' : ext === '.md' ? 'text/markdown' : ext === '.html' || ext === '.htm' ? 'text/html' : 'text/plain; charset=utf-8')
  const item = await graphRequest(c, 'PUT', '/me/drive/root:/' + enc + ':/content', { rawBody: a.content, contentType })
  return {
    uploaded: true,
    id: item && item.id ? item.id : null,
    name: item && item.name ? item.name : path.basename(filePath),
    path: '/' + filePath.replace(/^\/+|\/+$/g, ''),
    size: item && item.size !== undefined ? item.size : bytes,
    webUrl: item && item.webUrl ? item.webUrl : null,
    lastModifiedDateTime: item && item.lastModifiedDateTime ? item.lastModifiedDateTime : null
  }
}

// ------------------------------------------------------------------ Excel (Graph workbook API)
function workbookBase(a) {
  const target = driveItemEndpoints(a)
  if (target.id) return '/me/drive/items/' + encodeURIComponent(target.id) + '/workbook'
  return '/me/drive/root:/' + encodeGraphPath(target.path) + ':/workbook'
}

function validateRangeAddress(address) {
  const s = String(address || '').trim()
  if (!s || s.length > 100 || !/^[A-Za-z0-9$:! ]+$/.test(s)) throw new Error('Invalid Excel range address "' + address + '" (example: "A1:C10").')
  return s
}

async function listExcelWorksheets(a) {
  const c = cfg()
  const base = workbookBase(a)
  const data = await graphRequest(c, 'GET', base + '/worksheets', { query: { $select: 'id,name,position,visibility' } })
  const list = data && Array.isArray(data.value) ? data.value : []
  return {
    count: list.length,
    worksheets: list.map((w) => ({ id: w.id, name: w.name, position: w.position, visibility: w.visibility || null }))
  }
}

async function readExcelRange(a) {
  const c = cfg()
  const base = workbookBase(a)
  const sheet = needString(a, 'worksheet')
  const address = optString(a, 'address')
  const endpoint = base + '/worksheets/' + encodeURIComponent(sheet) + (address ? "/range(address='" + encodeURIComponent(validateRangeAddress(address)) + "')" : '/usedRange(valuesOnly=true)')
  const r = await graphRequest(c, 'GET', endpoint)
  const maxRows = optInt(a, 'maxRows', 500, 1, 5000)
  const values = Array.isArray(r && r.values) ? r.values.slice(0, maxRows) : []
  return {
    worksheet: sheet,
    address: r && r.address ? r.address : address || null,
    rowCount: r && r.rowCount !== undefined ? r.rowCount : values.length,
    columnCount: r && r.columnCount !== undefined ? r.columnCount : (values[0] ? values[0].length : 0),
    truncated: Array.isArray(r && r.values) && r.values.length > maxRows,
    values
  }
}

async function updateExcelRange(a) {
  if (a.confirm === false) return cancelledWrite({ updated: false })
  const c = cfg()
  const base = workbookBase(a)
  const sheet = needString(a, 'worksheet')
  const address = validateRangeAddress(needString(a, 'address'))
  if (!Array.isArray(a.values) || !a.values.length || !a.values.every((row) => Array.isArray(row))) {
    throw new Error('Argument "values" must be a non-empty 2D array (array of rows).')
  }
  const endpoint = base + '/worksheets/' + encodeURIComponent(sheet) + "/range(address='" + encodeURIComponent(address) + "')"
  const r = await graphRequest(c, 'PATCH', endpoint, { body: { values: a.values } })
  return {
    updated: true,
    worksheet: sheet,
    address: r && r.address ? r.address : address,
    rowCount: r && r.rowCount !== undefined ? r.rowCount : a.values.length,
    columnCount: r && r.columnCount !== undefined ? r.columnCount : (a.values[0] ? a.values[0].length : 0)
  }
}

async function addExcelTable(a) {
  if (a.confirm === false) return cancelledWrite({ added: false })
  const c = cfg()
  const base = workbookBase(a)
  const sheet = needString(a, 'worksheet')
  const address = validateRangeAddress(needString(a, 'address'))
  const hasHeaders = a.hasHeaders === undefined ? true : optBool(a, 'hasHeaders')
  const t = await graphRequest(c, 'POST', base + '/worksheets/' + encodeURIComponent(sheet) + '/tables/add', {
    body: { address, hasHeaders }
  })
  return {
    added: true,
    worksheet: sheet,
    id: t && t.id ? t.id : null,
    name: t && t.name ? t.name : null,
    address: t && t.address ? t.address : address,
    showHeaders: t && t.showHeaders !== undefined ? Boolean(t.showHeaders) : hasHeaders
  }
}

// ------------------------------------------------------------------ Office document / OneNote text extraction
function readZipEntries(buf) {
  let eocd = -1
  const min = Math.max(0, buf.length - 65557)
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new Error('Not a valid ZIP/Office Open XML package (no end-of-central-directory record).')
  const total = buf.readUInt16LE(eocd + 10)
  const cdOffset = buf.readUInt32LE(eocd + 16)
  const entries = new Map()
  let p = cdOffset
  for (let n = 0; n < total; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) break
    const method = buf.readUInt16LE(p + 10)
    const compSize = buf.readUInt32LE(p + 20)
    const nameLen = buf.readUInt16LE(p + 28)
    const extraLen = buf.readUInt16LE(p + 30)
    const commentLen = buf.readUInt16LE(p + 32)
    const localOff = buf.readUInt32LE(p + 42)
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8')
    entries.set(name, { method, compSize, localOff })
    p += 46 + nameLen + extraLen + commentLen
  }
  return {
    names() { return Array.from(entries.keys()) },
    read(name) {
      const e = entries.get(name)
      if (!e) return null
      const lp = e.localOff
      if (lp + 30 > buf.length || buf.readUInt32LE(lp) !== 0x04034b50) return null
      const lNameLen = buf.readUInt16LE(lp + 26)
      const lExtraLen = buf.readUInt16LE(lp + 28)
      const start = lp + 30 + lNameLen + lExtraLen
      const comp = buf.subarray(start, start + e.compSize)
      if (e.method === 0) return comp
      if (e.method === 8) {
        try { return inflateRawSync(comp) } catch { return null }
      }
      return null
    }
  }
}

function xmlToText(xml) {
  if (!xml) return ''
  return String(xml)
    .replace(/<w:tab\s*\/>/gi, '\t')
    .replace(/<w:br\s*\/>/gi, '\n')
    .replace(/<\/w:p>/gi, '\n')
    .replace(/<\/a:p>/gi, '\n')
    .replace(/<\/w:tr>/gi, '\n')
    .replace(/<\/w:tc>/gi, '\t')
    .replace(/<a:br\s*\/>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => { try { return String.fromCodePoint(parseInt(h, 16)) } catch { return '' } })
    .replace(/&#(\d+);/g, (_, d) => { try { return String.fromCodePoint(parseInt(d, 10)) } catch { return '' } })
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

async function readOfficeDocumentText(a) {
  const c = cfg()
  const target = driveItemEndpoints(a)
  const capBytes = optInt(a, 'maxBytes', 10 * 1024 * 1024, 1024, 26214400)
  const meta = await graphRequest(c, 'GET', target.meta, { query: { $select: 'id,name,size,file,folder,webUrl,lastModifiedDateTime' } })
  if (!meta || typeof meta !== 'object') throw new Error('Unexpected metadata response for ' + target.label + '.')
  if (meta.folder) throw new Error('"' + (meta.name || target.label) + '" is a folder, not a document.')
  if (!meta.file) throw new Error('"' + (meta.name || target.label) + '" is not a file.')
  const name = meta.name || path.basename(target.label)
  const ext = path.extname(name).toLowerCase()
  if (!['.docx', '.docm', '.pptx', '.pptm'].includes(ext)) {
    throw new Error('Unsupported document type "' + (ext || 'unknown') + '" for read_office_document_text. Supported: .docx, .docm, .pptx, .pptm (legacy .doc/.ppt are not supported).')
  }
  const dl = await graphDownloadBuffer(c, target.content, { capBytes })
  const size = Number(meta.size)
  if (Number.isFinite(size) && size > capBytes) throw new Error('File "' + name + '" is too large (' + size + ' bytes; cap is ' + capBytes + ' bytes).')
  const zip = readZipEntries(dl.buffer)
  if (ext === '.docx' || ext === '.docm') {
    const names = zip.names()
    const doc = 'word/document.xml'
    if (!names.includes(doc)) throw new Error('"' + name + '" does not contain word/document.xml (not a Word document?).')
    const ordered = [doc, ...names.filter((n) => /^word\/(header|footer)\d*\.xml$/i.test(n)).sort(), ...names.filter((n) => /^word\/(footnotes|endnotes)\.xml$/i.test(n)).sort()]
    const parts = []
    for (const n of ordered) {
      const buf = zip.read(n)
      if (!buf) continue
      const text = xmlToText(buf.toString('utf8'))
      if (text) parts.push(text)
    }
    const text = parts.join('\n\n')
    return { name, path: target.path ? '/' + target.path.replace(/^\/+|\/+$/g, '') : name, kind: 'word', mimeType: meta.file.mimeType || null, webUrl: meta.webUrl || null, paragraph_blocks: parts.length, text: truncate(text, 60000), truncated: text.length > 60000 }
  }
  const names = zip.names()
  const slideNames = names.filter((n) => /^ppt\/slides\/slide\d+\.xml$/i.test(n)).sort((x, y) => Number((x.match(/slide(\d+)\.xml$/i) || [])[1]) - Number((y.match(/slide(\d+)\.xml$/i) || [])[1]))
  if (!slideNames.length) throw new Error('"' + name + '" does not contain ppt/slides (not a PowerPoint presentation?).')
  const slides = []
  for (const n of slideNames) {
    const buf = zip.read(n)
    const num = Number((n.match(/slide(\d+)\.xml$/i) || [])[1])
    slides.push({ number: num, text: buf ? xmlToText(buf.toString('utf8')) : '' })
  }
  const text = slides.map((s) => '--- Slide ' + s.number + ' ---\n' + s.text).join('\n\n')
  return { name, path: target.path ? '/' + target.path.replace(/^\/+|\/+$/g, '') : name, kind: 'powerpoint', mimeType: meta.file.mimeType || null, webUrl: meta.webUrl || null, slide_count: slides.length, slides: slides.map((s) => ({ number: s.number, text: truncate(s.text, 8000) })), text: truncate(text, 60000), truncated: text.length > 60000 }
}

async function listOnenoteNotebooks(a) {
  const c = cfg()
  const top = optInt(a, 'top', 25, 1, 100)
  const data = await graphRequest(c, 'GET', '/me/onenote/notebooks', {
    query: { $top: top, $select: 'id,displayName,isDefault,isShared,createdDateTime,lastModifiedDateTime,links' }
  })
  const list = data && Array.isArray(data.value) ? data.value : []
  return {
    count: list.length,
    notebooks: list.map((n) => ({
      id: n.id,
      displayName: n.displayName || null,
      isDefault: n.isDefault === undefined ? undefined : Boolean(n.isDefault),
      isShared: n.isShared === undefined ? undefined : Boolean(n.isShared),
      createdDateTime: n.createdDateTime || null,
      lastModifiedDateTime: n.lastModifiedDateTime || null,
      webUrl: n.links && n.links.oneNoteWebUrl ? n.links.oneNoteWebUrl.href || null : null
    }))
  }
}

async function listOnenotePages(a) {
  const c = cfg()
  const top = optInt(a, 'top', 25, 1, 100)
  const sectionId = optString(a, 'section_id')
  const endpoint = sectionId ? '/me/onenote/sections/' + encodeURIComponent(sectionId) + '/pages' : '/me/onenote/pages'
  const data = await graphRequest(c, 'GET', endpoint, {
    query: { $top: top, $select: 'id,title,createdDateTime,lastModifiedDateTime,links,parentSection', $orderby: 'lastModifiedDateTime desc' }
  })
  const list = data && Array.isArray(data.value) ? data.value : []
  return {
    section_id: sectionId || null,
    count: list.length,
    pages: list.map((p) => ({
      id: p.id,
      title: p.title || null,
      createdDateTime: p.createdDateTime || null,
      lastModifiedDateTime: p.lastModifiedDateTime || null,
      webUrl: p.links && p.links.oneNoteWebUrl ? p.links.oneNoteWebUrl.href || null : (p.links && p.links.oneNoteClientUrl ? p.links.oneNoteClientUrl.href || null : null),
      section: p.parentSection ? { id: p.parentSection.id || null, displayName: p.parentSection.displayName || null } : null
    }))
  }
}

async function readOnenotePage(a) {
  const c = cfg()
  const id = needString(a, 'id')
  const cap = optInt(a, 'maxBytes', 1048576, 1024, 4194304)
  const dl = await graphDownloadText(c, '/me/onenote/pages/' + encodeURIComponent(id) + '/content', cap, { headers: { Accept: 'text/html' } })
  const text = htmlToText(dl.text)
  return {
    id,
    contentType: dl.contentType || 'text/html',
    bytes: dl.bytes,
    truncated: dl.truncated,
    text: truncate(text, TEXT_MAX_CHARS),
    text_truncated: text.length > TEXT_MAX_CHARS
  }
}

export const tools = [
  {
    name: 'list_sites',
    description: 'Search SharePoint sites visible to the signed-in user.',
    inputSchema: {
      type: 'object',
      properties: {
        search: { type: 'string', description: 'Site search text (default "*" lists sites).' },
        top: { type: 'integer', minimum: 1, maximum: 100, description: 'Maximum sites (default 25).' }
      }
    },
    run: listSites
  },
  {
    name: 'list_drives',
    description: 'List OneDrive drives for the signed-in user, or document libraries (drives) for a SharePoint site.',
    inputSchema: {
      type: 'object',
      properties: {
        site_id: { type: 'string', description: 'Optional SharePoint site id (from list_sites) to list its drives.' },
        top: { type: 'integer', minimum: 1, maximum: 100, description: 'Maximum drives (default 50).' }
      }
    },
    run: listDrives
  },
  {
    name: 'list_drive_items',
    description: 'List files and folders in OneDrive, optionally inside a folder path.',
    inputSchema: {
      type: 'object',
      properties: {
        folder: { type: 'string', description: 'Folder path relative to OneDrive root (default root).' },
        path: { type: 'string', description: 'Alias for folder.' },
        top: { type: 'integer', minimum: 1, maximum: 200, description: 'Maximum number of items to return (default 25).' }
      }
    },
    run: listDriveItems
  },
  {
    name: 'search_drive_items',
    description: 'Search files and folders in OneDrive by name.',
    inputSchema: {
      type: 'object',
      properties: {
        q: { type: 'string', description: 'Search text.' },
        top: { type: 'integer', minimum: 1, maximum: 200, description: 'Maximum results (default 25).' }
      },
      required: ['q']
    },
    run: searchDriveItems
  },
  {
    name: 'read_drive_text',
    description: 'Download and return a text-like OneDrive file (text, CSV, JSON, XML, Markdown, logs, source code) up to a size cap.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path relative to OneDrive root (e.g. "Documents/notes.txt").' },
        id: { type: 'string', description: 'Drive item id (alternative to path).' },
        maxBytes: { type: 'integer', minimum: 1024, maximum: DRIVE_TEXT_MAX_CAP, description: 'Size cap in bytes (default ' + DRIVE_TEXT_DEFAULT_CAP + ', max ' + DRIVE_TEXT_MAX_CAP + ').' }
      }
    },
    run: readDriveText
  },
  {
    name: 'upload_drive_text',
    description: 'Create or overwrite a text file in OneDrive with the given content (simple upload, max 4 MB). Side effect: writes to OneDrive.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Destination file path relative to OneDrive root (e.g. "Documents/notes.txt").' },
        content: { type: 'string', description: 'UTF-8 text content to write.' },
        contentType: { type: 'string', description: 'Optional MIME type (default inferred from extension).' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel.' }
      },
      required: ['path', 'content']
    },
    run: uploadDriveText
  },
  {
    name: 'list_excel_worksheets',
    description: 'List worksheets in an Excel workbook stored in OneDrive.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Workbook path relative to OneDrive root.' },
        id: { type: 'string', description: 'Drive item id (alternative to path).' }
      }
    },
    run: listExcelWorksheets
  },
  {
    name: 'read_excel_range',
    description: 'Read cell values from an Excel worksheet range (or the used range when address is omitted).',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Workbook path relative to OneDrive root.' },
        id: { type: 'string', description: 'Drive item id (alternative to path).' },
        worksheet: { type: 'string', description: 'Worksheet name or id.' },
        address: { type: 'string', description: 'Optional A1 range, e.g. "A1:D20". Default used range.' },
        maxRows: { type: 'integer', minimum: 1, maximum: 5000, description: 'Maximum rows returned (default 500).' }
      },
      required: ['worksheet']
    },
    run: readExcelRange
  },
  {
    name: 'update_excel_range',
    description: 'Write cell values to an Excel range. Side effect: modifies the workbook.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Workbook path relative to OneDrive root.' },
        id: { type: 'string', description: 'Drive item id (alternative to path).' },
        worksheet: { type: 'string', description: 'Worksheet name or id.' },
        address: { type: 'string', description: 'A1 range to write, e.g. "A1:C2".' },
        values: { type: 'array', items: { type: 'array', items: {} }, description: '2D array of values (rows).' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel.' }
      },
      required: ['worksheet', 'address', 'values']
    },
    run: updateExcelRange
  },
  {
    name: 'add_excel_table',
    description: 'Add an Excel table over a worksheet range. Side effect: modifies the workbook.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Workbook path relative to OneDrive root.' },
        id: { type: 'string', description: 'Drive item id (alternative to path).' },
        worksheet: { type: 'string', description: 'Worksheet name or id.' },
        address: { type: 'string', description: 'A1 range for the table, e.g. "A1:D10".' },
        hasHeaders: { type: 'boolean', description: 'Treat the first row as headers (default true).' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel.' }
      },
      required: ['worksheet', 'address']
    },
    run: addExcelTable
  },
  {
    name: 'read_office_document_text',
    description: 'Download a Word (.docx) or PowerPoint (.pptx) file from OneDrive and extract its text locally (no conversion service). Legacy .doc/.ppt not supported.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Document path relative to OneDrive root.' },
        id: { type: 'string', description: 'Drive item id (alternative to path).' },
        maxBytes: { type: 'integer', minimum: 1024, maximum: 26214400, description: 'Download size cap in bytes (default 10485760).' }
      }
    },
    run: readOfficeDocumentText
  },
  {
    name: 'list_onenote_notebooks',
    description: 'List OneNote notebooks for the signed-in user.',
    inputSchema: {
      type: 'object',
      properties: { top: { type: 'integer', minimum: 1, maximum: 100, description: 'Maximum notebooks (default 25).' } }
    },
    run: listOnenoteNotebooks
  },
  {
    name: 'list_onenote_pages',
    description: 'List OneNote pages (most recently modified first), optionally within one section.',
    inputSchema: {
      type: 'object',
      properties: {
        section_id: { type: 'string', description: 'Optional OneNote section id.' },
        top: { type: 'integer', minimum: 1, maximum: 100, description: 'Maximum pages (default 25).' }
      }
    },
    run: listOnenotePages
  },
  {
    name: 'read_onenote_page',
    description: 'Read a OneNote page as text (downloads the page HTML and converts it to text).',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'OneNote page id from list_onenote_pages.' },
        maxBytes: { type: 'integer', minimum: 1024, maximum: 4194304, description: 'Download size cap in bytes (default 1048576).' }
      },
      required: ['id']
    },
    run: readOnenotePage
  }
]
