// Mail, calendar and contacts tools for the Office 365 MCP server (Microsoft Graph).
import {
  cfg, authTools, needString, optString, optInt, needInt, optBool, optEnum, optList,
  encodeGraphPath, parseAddresses, toRecipients, emailsOf, emailOf, htmlToText, truncate,
  graphRequest, graphDownloadText, cancelledWrite, TEXT_MAX_CHARS
} from './core.mjs'

const MESSAGE_SELECT = 'id,subject,from,toRecipients,ccRecipients,receivedDateTime,isRead,hasAttachments,bodyPreview,webLink'

function mapMessageSummary(m) {
  return {
    id: m.id,
    subject: m.subject || '(no subject)',
    from: emailOf(m.from),
    to: emailsOf(m.toRecipients),
    receivedDateTime: m.receivedDateTime || null,
    isRead: m.isRead === undefined ? null : Boolean(m.isRead),
    hasAttachments: m.hasAttachments === undefined ? null : Boolean(m.hasAttachments),
    bodyPreview: typeof m.bodyPreview === 'string' ? truncate(m.bodyPreview, 300) : null,
    webLink: m.webLink || null
  }
}

// ------------------------------------------------------------------ mail
async function listMailFolders(a) {
  const c = cfg()
  const top = optInt(a, 'top', 50, 1, 100)
  const data = await graphRequest(c, 'GET', '/me/mailFolders', {
    query: { $top: top, $select: 'id,displayName,parentFolderId,childFolderCount,totalItemCount,unreadItemCount,isHidden' }
  })
  const list = data && Array.isArray(data.value) ? data.value : []
  return {
    count: list.length,
    folders: list.map((f) => ({
      id: f.id,
      displayName: f.displayName || null,
      parentFolderId: f.parentFolderId || null,
      childFolderCount: f.childFolderCount === undefined ? undefined : f.childFolderCount,
      totalItemCount: f.totalItemCount === undefined ? undefined : f.totalItemCount,
      unreadItemCount: f.unreadItemCount === undefined ? undefined : f.unreadItemCount,
      isHidden: f.isHidden === undefined ? undefined : Boolean(f.isHidden)
    }))
  }
}

async function listMail(a) {
  const c = cfg()
  const folder = optString(a, 'folder') || 'inbox'
  const top = optInt(a, 'top', 10, 1, 100)
  const search = optString(a, 'search')
  const filter = optString(a, 'filter')
  if (search && filter) throw new Error('Use either "search" or "filter", not both (Microsoft Graph does not combine $search and $filter).')
  const data = await graphRequest(c, 'GET', '/me/mailFolders/' + encodeURIComponent(folder) + '/messages', {
    query: {
      $top: top,
      $select: MESSAGE_SELECT,
      $search: search,
      $filter: filter,
      $orderby: search ? undefined : 'receivedDateTime desc'
    }
  })
  const list = data && Array.isArray(data.value) ? data.value : []
  const result = { folder, count: list.length, messages: list.map(mapMessageSummary) }
  if (data && data['@odata.nextLink']) result.next_link = data['@odata.nextLink']
  return result
}

async function searchMail(a) {
  const c = cfg()
  const search = needString(a, 'search')
  const top = optInt(a, 'top', 10, 1, 100)
  const folder = optString(a, 'folder')
  if (a.filter !== undefined && a.filter !== null && a.filter !== '') throw new Error('search_mail uses $search only; do not pass "filter" (Microsoft Graph does not combine $search and $filter).')
  const endpoint = folder
    ? '/me/mailFolders/' + encodeURIComponent(folder) + '/messages'
    : '/me/messages'
  const data = await graphRequest(c, 'GET', endpoint, {
    query: { $top: top, $select: MESSAGE_SELECT, $search: search }
  })
  const list = data && Array.isArray(data.value) ? data.value : []
  const result = { search, folder: folder || 'all', count: list.length, messages: list.map(mapMessageSummary) }
  if (data && data['@odata.nextLink']) result.next_link = data['@odata.nextLink']
  return result
}

async function readMail(a) {
  const c = cfg()
  const id = needString(a, 'id')
  const m = await graphRequest(c, 'GET', '/me/messages/' + encodeURIComponent(id), {
    query: {
      $select: 'id,subject,from,toRecipients,ccRecipients,receivedDateTime,sentDateTime,isRead,hasAttachments,body,bodyPreview,webLink',
      $expand: 'attachments($select=id,name,contentType,size,isInline)'
    }
  })
  const raw = m && m.body && typeof m.body.content === 'string' ? m.body.content : ''
  const contentType = (m && m.body && m.body.contentType) || 'text'
  const text = contentType.toLowerCase() === 'html' ? htmlToText(raw) : raw
  const preview = m && typeof m.bodyPreview === 'string' ? m.bodyPreview : text.slice(0, 300)
  const attachments = Array.isArray(m && m.attachments)
    ? m.attachments.map((at) => ({ id: at.id, name: at.name || null, contentType: at.contentType || null, size: at.size === undefined ? null : at.size, isInline: at.isInline === undefined ? undefined : Boolean(at.isInline) }))
    : []
  return {
    id: m.id,
    subject: m.subject || '(no subject)',
    from: emailOf(m.from),
    to: emailsOf(m.toRecipients),
    cc: emailsOf(m.ccRecipients),
    date: m.receivedDateTime || m.sentDateTime || null,
    receivedDateTime: m.receivedDateTime || null,
    sentDateTime: m.sentDateTime || null,
    isRead: m.isRead === undefined ? null : Boolean(m.isRead),
    hasAttachments: m.hasAttachments === undefined ? null : Boolean(m.hasAttachments),
    attachments,
    preview,
    contentType,
    content: truncate(text, TEXT_MAX_CHARS),
    bodyHtml: contentType.toLowerCase() === 'html' ? truncate(raw, TEXT_MAX_CHARS) : null,
    truncated: text.length > TEXT_MAX_CHARS,
    webLink: m.webLink || null
  }
}

async function listAttachments(a) {
  const c = cfg()
  const id = needString(a, 'id')
  const data = await graphRequest(c, 'GET', '/me/messages/' + encodeURIComponent(id) + '/attachments', {
    query: { $select: 'id,name,contentType,size,isInline,lastModifiedDateTime' }
  })
  const list = data && Array.isArray(data.value) ? data.value : []
  return {
    message_id: id,
    count: list.length,
    attachments: list.map((x) => ({
      id: x.id,
      name: x.name || null,
      contentType: x.contentType || null,
      size: x.size === undefined ? null : x.size,
      isInline: x.isInline === undefined ? undefined : Boolean(x.isInline),
      lastModifiedDateTime: x.lastModifiedDateTime || null
    }))
  }
}

const ATTACH_TEXT_EXT = new Set(['.txt', '.md', '.csv', '.tsv', '.json', '.xml', '.yaml', '.yml', '.log', '.html', '.htm', '.css', '.js', '.mjs', '.ts', '.tsx', '.py', '.sh', '.sql', '.ini'])

async function downloadAttachment(a) {
  const c = cfg()
  const messageId = needString(a, 'message_id')
  const attachmentId = needString(a, 'attachment_id')
  const maxBytes = optInt(a, 'maxBytes', 200000, 1024, 1048576)
  const at = await graphRequest(c, 'GET', '/me/messages/' + encodeURIComponent(messageId) + '/attachments/' + encodeURIComponent(attachmentId))
  if (!at || typeof at !== 'object') throw new Error('Unexpected attachment response from Microsoft Graph.')
  const kind = at['@odata.type'] || 'attachment'
  const base = { message_id: messageId, id: at.id || attachmentId, name: at.name || null, contentType: at.contentType || null, size: at.size === undefined ? null : at.size, kind }
  if (typeof at.contentBytes !== 'string') {
    return { ...base, available: false, note: 'This attachment has no file contentBytes (it may be an embedded item or cloud reference).' }
  }
  const buf = Buffer.from(at.contentBytes, 'base64')
  const name = String(at.name || '')
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.')).toLowerCase() : ''
  const ct = String(at.contentType || '').toLowerCase()
  const textLike = ct.startsWith('text/') || /(json|xml|csv|javascript|yaml)/.test(ct) || ATTACH_TEXT_EXT.has(ext)
  const truncated = buf.length > maxBytes
  const slice = buf.subarray(0, Math.min(buf.length, maxBytes))
  return {
    ...base,
    size: at.size === undefined ? buf.length : at.size,
    bytes: buf.length,
    truncated,
    encoding: textLike ? 'utf8' : 'base64',
    ...(textLike ? { content: slice.toString('utf8') } : { binary: true, content_base64: slice.toString('base64') })
  }
}

function buildMessagePayload(a, requireRecipient) {
  const to = parseAddresses(a.to, 'to')
  const cc = parseAddresses(a.cc, 'cc')
  const bcc = parseAddresses(a.bcc, 'bcc')
  if (requireRecipient && !to.length && !cc.length && !bcc.length) throw new Error('At least one recipient is required (to, cc or bcc).')
  const subject = optString(a, 'subject') || ''
  const bodyText = typeof a.body === 'string' ? a.body : ''
  if (!subject && !bodyText) throw new Error('Provide a "subject" and/or "body".')
  const contentType = a.bodyContentType === undefined ? 'Text' : (optEnum(a, 'bodyContentType', ['text', 'html']) === 'html' ? 'HTML' : 'Text')
  const message = { subject, body: { contentType, content: bodyText } }
  if (to.length) message.toRecipients = toRecipients(to)
  if (cc.length) message.ccRecipients = toRecipients(cc)
  if (bcc.length) message.bccRecipients = toRecipients(bcc)
  return { message, to, cc, bcc, subject, contentType }
}

async function createDraft(a) {
  if (a.confirm === false) return cancelledWrite({ created: false })
  const c = cfg()
  const payload = buildMessagePayload(a, false)
  const created = await graphRequest(c, 'POST', '/me/messages', { body: payload.message })
  return {
    created: true,
    id: created && created.id ? created.id : null,
    subject: created && created.subject ? created.subject : payload.subject,
    to: payload.to,
    cc: payload.cc,
    bcc: payload.bcc,
    contentType: payload.contentType,
    webLink: created && created.webLink ? created.webLink : null
  }
}

async function sendMail(a) {
  const c = cfg()
  if (a.confirm === false) return { sent: false, cancelled: true, reason: 'confirm was false; nothing was sent.' }
  const to = parseAddresses(a.to, 'to')
  const cc = parseAddresses(a.cc, 'cc')
  const bcc = parseAddresses(a.bcc, 'bcc')
  if (!to.length && !cc.length && !bcc.length) throw new Error('At least one recipient is required (to, cc or bcc).')
  const subject = needString(a, 'subject')
  const bodyText = typeof a.body === 'string' ? a.body : undefined
  if (bodyText === undefined || !bodyText.trim()) throw new Error('Missing required string argument "body".')
  const contentType = a.bodyContentType === undefined ? 'Text' : (optEnum(a, 'bodyContentType', ['text', 'html']) === 'html' ? 'HTML' : 'Text')
  const message = {
    subject,
    body: { contentType, content: bodyText },
    toRecipients: toRecipients(to)
  }
  if (cc.length) message.ccRecipients = toRecipients(cc)
  if (bcc.length) message.bccRecipients = toRecipients(bcc)
  await graphRequest(c, 'POST', '/me/sendMail', { body: { message, saveToSentItems: true } })
  return { sent: true, to, cc, bcc, subject, contentType }
}

async function replyMail(a) {
  if (a.confirm === false) return { sent: false, cancelled: true, reason: 'confirm was false; nothing was sent.' }
  const c = cfg()
  const id = needString(a, 'id')
  const comment = typeof a.body === 'string' ? a.body : (typeof a.comment === 'string' ? a.comment : '')
  await graphRequest(c, 'POST', '/me/messages/' + encodeURIComponent(id) + '/reply', { body: { comment } })
  return { sent: true, action: 'reply', message_id: id, comment }
}

async function replyAllMail(a) {
  if (a.confirm === false) return { sent: false, cancelled: true, reason: 'confirm was false; nothing was sent.' }
  const c = cfg()
  const id = needString(a, 'id')
  const comment = typeof a.body === 'string' ? a.body : (typeof a.comment === 'string' ? a.comment : '')
  await graphRequest(c, 'POST', '/me/messages/' + encodeURIComponent(id) + '/replyAll', { body: { comment } })
  return { sent: true, action: 'replyAll', message_id: id, comment }
}

async function forwardMail(a) {
  if (a.confirm === false) return { sent: false, cancelled: true, reason: 'confirm was false; nothing was sent.' }
  const c = cfg()
  const id = needString(a, 'id')
  const to = parseAddresses(a.to, 'to')
  if (!to.length) throw new Error('Missing required recipient argument "to" for forward_mail.')
  const comment = typeof a.body === 'string' ? a.body : (typeof a.comment === 'string' ? a.comment : '')
  await graphRequest(c, 'POST', '/me/messages/' + encodeURIComponent(id) + '/forward', { body: { comment, toRecipients: toRecipients(to) } })
  return { sent: true, action: 'forward', message_id: id, to, comment }
}

async function moveMail(a) {
  if (a.confirm === false) return cancelledWrite({ moved: false })
  const c = cfg()
  const id = needString(a, 'id')
  const destination = needString(a, 'destination')
  const moved = await graphRequest(c, 'POST', '/me/messages/' + encodeURIComponent(id) + '/move', { body: { destinationId: destination } })
  const summary = moved ? mapMessageSummary(moved) : null
  return { moved: true, from_id: id, destination, message: summary }
}

async function deleteMail(a) {
  if (a.confirm === false) return cancelledWrite({ deleted: false })
  const c = cfg()
  const id = needString(a, 'id')
  await graphRequest(c, 'DELETE', '/me/messages/' + encodeURIComponent(id))
  return { deleted: true, id }
}

async function markMailRead(a) {
  if (a.confirm === false) return cancelledWrite({ updated: false })
  const c = cfg()
  const id = needString(a, 'id')
  const isRead = a.isRead === undefined ? true : optBool(a, 'isRead')
  const updated = await graphRequest(c, 'PATCH', '/me/messages/' + encodeURIComponent(id), {
    body: { isRead },
    headers: { Prefer: 'return=representation' }
  })
  return { id, updated: true, isRead: updated && updated.isRead !== undefined ? Boolean(updated.isRead) : isRead }
}

// ------------------------------------------------------------------ calendar
function mapEvent(e) {
  return {
    id: e.id,
    subject: e.subject || '(no subject)',
    start: e.start ? { dateTime: e.start.dateTime || null, timeZone: e.start.timeZone || null } : null,
    end: e.end ? { dateTime: e.end.dateTime || null, timeZone: e.end.timeZone || null } : null,
    isAllDay: Boolean(e.isAllDay),
    location: e.location && e.location.displayName ? e.location.displayName : null,
    organizer: emailOf(e.organizer),
    attendees: Array.isArray(e.attendees) ? e.attendees.length : 0,
    bodyPreview: typeof e.bodyPreview === 'string' ? truncate(e.bodyPreview, 300) : null,
    webLink: e.webLink || null
  }
}

function parseTimeArg(v, key) {
  if (typeof v === 'string' && v.trim()) {
    const d = new Date(v.trim())
    if (Number.isNaN(d.getTime())) throw new Error('Invalid ISO 8601 date/time for "' + key + '": ' + v)
    return d
  }
  if (v && typeof v === 'object' && typeof v.dateTime === 'string') {
    const d = new Date(v.dateTime)
    if (Number.isNaN(d.getTime())) throw new Error('Invalid ISO 8601 date/time for "' + key + '": ' + v.dateTime)
    return d
  }
  throw new Error('Missing required date/time argument "' + key + '" (use ISO 8601, e.g. 2026-01-15T09:00:00Z).')
}

function eventTime(v, tzDefault) {
  if (v && typeof v === 'object' && typeof v.dateTime === 'string' && v.dateTime.trim()) {
    return { dateTime: v.dateTime.trim(), timeZone: (typeof v.timeZone === 'string' && v.timeZone) || tzDefault || 'UTC' }
  }
  if (typeof v !== 'string' || !v.trim()) throw new Error('Missing required date/time (ISO 8601).')
  const s = v.trim()
  const d = new Date(s)
  if (Number.isNaN(d.getTime())) throw new Error('Invalid ISO 8601 date/time "' + s + '".')
  if (/[zZ]$|[+-]\d\d:?\d\d$/.test(s)) return { dateTime: d.toISOString(), timeZone: 'UTC' }
  return { dateTime: s.replace(/\s+/, 'T'), timeZone: tzDefault || 'UTC' }
}

async function listCalendars(a) {
  const c = cfg()
  const top = optInt(a, 'top', 50, 1, 100)
  const data = await graphRequest(c, 'GET', '/me/calendars', {
    query: { $top: top, $select: 'id,name,color,hexColor,isDefaultCalendar,canEdit,canShare,owner' }
  })
  const list = data && Array.isArray(data.value) ? data.value : []
  return {
    count: list.length,
    calendars: list.map((cal) => ({
      id: cal.id,
      name: cal.name || null,
      color: cal.color || null,
      hexColor: cal.hexColor || null,
      isDefaultCalendar: cal.isDefaultCalendar === undefined ? undefined : Boolean(cal.isDefaultCalendar),
      canEdit: cal.canEdit === undefined ? undefined : Boolean(cal.canEdit),
      canShare: cal.canShare === undefined ? undefined : Boolean(cal.canShare),
      owner: emailOf(cal.owner)
    }))
  }
}

async function listEvents(a) {
  const c = cfg()
  const startRaw = a.start !== undefined ? a.start : (a.startDateTime !== undefined ? a.startDateTime : a.from)
  const endRaw = a.end !== undefined ? a.end : (a.endDateTime !== undefined ? a.endDateTime : a.to)
  const now = new Date()
  const start = startRaw === undefined ? now : parseTimeArg(startRaw, 'start')
  const end = endRaw === undefined ? new Date(start.getTime() + 7 * 24 * 3600 * 1000) : parseTimeArg(endRaw, 'end')
  if (end.getTime() <= start.getTime()) throw new Error('"end" must be after "start".')
  const top = optInt(a, 'top', 20, 1, 100)
  const data = await graphRequest(c, 'GET', '/me/calendarView', {
    query: {
      startDateTime: start.toISOString(),
      endDateTime: end.toISOString(),
      $top: top,
      $select: 'id,subject,start,end,isAllDay,location,organizer,attendees,bodyPreview,webLink',
      $orderby: 'start/dateTime asc'
    }
  })
  const list = data && Array.isArray(data.value) ? data.value : []
  const result = { start: start.toISOString(), end: end.toISOString(), count: list.length, events: list.map(mapEvent) }
  if (data && data['@odata.nextLink']) result.next_link = data['@odata.nextLink']
  return result
}

async function getEvent(a) {
  const c = cfg()
  const id = needString(a, 'id')
  const e = await graphRequest(c, 'GET', '/me/events/' + encodeURIComponent(id), {
    query: { $select: 'id,subject,start,end,isAllDay,location,organizer,attendees,bodyPreview,body,webLink,isOnlineMeeting,onlineMeetingUrl,recurrence' }
  })
  const out = mapEvent(e)
  const raw = e && e.body && typeof e.body.content === 'string' ? e.body.content : ''
  const ct = (e && e.body && e.body.contentType) || 'text'
  out.bodyContentType = ct
  out.body = truncate(ct.toLowerCase() === 'html' ? htmlToText(raw) : raw, TEXT_MAX_CHARS)
  out.attendee_list = Array.isArray(e.attendees) ? e.attendees.map((at) => ({
    ...(emailOf(at) || {}),
    type: at.type || null,
    response: at.status ? at.status.response || null : null
  })) : []
  out.isOnlineMeeting = e.isOnlineMeeting === undefined ? undefined : Boolean(e.isOnlineMeeting)
  out.onlineMeetingUrl = e.onlineMeetingUrl || null
  out.recurrence = e.recurrence || null
  return out
}

async function findMeetingTimes(a) {
  const c = cfg()
  const attendees = parseAddresses(a.attendees, 'attendees')
  if (!attendees.length) throw new Error('Missing required attendee list argument "attendees".')
  const tz = optString(a, 'timeZone') || 'UTC'
  const now = new Date()
  const startRaw = a.start !== undefined ? a.start : new Date(now.getTime() + 24 * 3600 * 1000).toISOString()
  const start = parseTimeArg(startRaw, 'start')
  const endRaw = a.end !== undefined ? a.end : new Date(start.getTime() + 5 * 24 * 3600 * 1000).toISOString()
  const end = parseTimeArg(endRaw, 'end')
  if (end.getTime() <= start.getTime()) throw new Error('"end" must be after "start".')
  const minutes = optInt(a, 'durationMinutes', 30, 5, 1440)
  const maxCandidates = optInt(a, 'maxCandidates', 10, 1, 50)
  const body = {
    attendees: attendees.map((address) => ({ emailAddress: { address }, type: 'required' })),
    timeConstraint: {
      timeslots: [{
        start: eventTime(start.toISOString(), tz),
        end: eventTime(end.toISOString(), tz)
      }]
    },
    meetingDuration: 'PT' + minutes + 'M',
    maxCandidates
  }
  if (optBool(a, 'isOrganizerOptional') !== undefined) body.isOrganizerOptional = optBool(a, 'isOrganizerOptional')
  const data = await graphRequest(c, 'POST', '/me/findMeetingTimes', { body })
  const list = data && Array.isArray(data.meetingTimeSuggestions) ? data.meetingTimeSuggestions : []
  return {
    attendees,
    durationMinutes: minutes,
    count: list.length,
    emptySuggestionsReason: data && data.emptySuggestionsReason ? data.emptySuggestionsReason : null,
    suggestions: list.map((s) => ({
      confidence: s.confidence,
      meetingTimeSlot: s.meetingTimeSlot || null,
      locations: Array.isArray(s.locations) ? s.locations.map((l) => l.displayName).filter(Boolean) : [],
      organizerAvailability: s.organizerAvailability || null,
      attendeeAvailability: Array.isArray(s.attendeeAvailability) ? s.attendeeAvailability.map((x) => ({
        address: x.attendee && x.attendee.emailAddress ? x.attendee.emailAddress.address || null : null,
        availability: x.availability || null
      })) : []
    }))
  }
}

async function createEvent(a) {
  if (a.confirm === false) return cancelledWrite({ created: false })
  const c = cfg()
  const subject = needString(a, 'subject')
  const tzDefault = optString(a, 'timeZone')
  const start = eventTime(a.start, tzDefault)
  const end = eventTime(a.end, tzDefault)
  const message = { subject, start, end }
  const location = optString(a, 'location')
  if (location) message.location = { displayName: location }
  const bodyText = optString(a, 'body')
  if (bodyText !== undefined) message.body = { contentType: 'Text', content: bodyText }
  const attendees = parseAddresses(a.attendees, 'attendees')
  if (attendees.length) message.attendees = attendees.map((address) => ({ emailAddress: { address }, type: 'required' }))
  const online = optBool(a, 'isOnlineMeeting')
  if (online !== undefined) message.isOnlineMeeting = online
  const created = await graphRequest(c, 'POST', '/me/events', { body: message })
  const out = mapEvent(created)
  if (created && created.onlineMeetingUrl) out.onlineMeetingUrl = created.onlineMeetingUrl
  return out
}

async function updateEvent(a) {
  if (a.confirm === false) return cancelledWrite({ updated: false })
  const c = cfg()
  const id = needString(a, 'id')
  const patch = {}
  const subject = optString(a, 'subject')
  if (subject !== undefined) patch.subject = subject
  const tzDefault = optString(a, 'timeZone')
  if (a.start !== undefined) patch.start = eventTime(a.start, tzDefault)
  if (a.end !== undefined) patch.end = eventTime(a.end, tzDefault)
  if (a.location !== undefined) patch.location = { displayName: optString(a, 'location') || '' }
  if (typeof a.body === 'string') patch.body = { contentType: 'Text', content: a.body }
  if (a.attendees !== undefined) {
    const attendees = parseAddresses(a.attendees, 'attendees')
    patch.attendees = attendees.map((address) => ({ emailAddress: { address }, type: 'required' }))
  }
  const online = optBool(a, 'isOnlineMeeting')
  if (online !== undefined) patch.isOnlineMeeting = online
  if (!Object.keys(patch).length) throw new Error('Provide at least one field to update (subject, start, end, location, body, attendees or isOnlineMeeting).')
  const updated = await graphRequest(c, 'PATCH', '/me/events/' + encodeURIComponent(id), { body: patch })
  const out = mapEvent(updated)
  if (updated && updated.onlineMeetingUrl) out.onlineMeetingUrl = updated.onlineMeetingUrl
  return out
}

async function deleteEvent(a) {
  if (a.confirm === false) return cancelledWrite({ deleted: false })
  const c = cfg()
  const id = needString(a, 'id')
  await graphRequest(c, 'DELETE', '/me/events/' + encodeURIComponent(id))
  return { deleted: true, id }
}

// ------------------------------------------------------------------ contacts
function mapContact(p) {
  return {
    id: p.id,
    displayName: p.displayName || null,
    givenName: p.givenName || null,
    surname: p.surname || null,
    companyName: p.companyName || null,
    department: p.department || null,
    jobTitle: p.jobTitle || null,
    emailAddresses: Array.isArray(p.emailAddresses) ? p.emailAddresses.map((e) => ({ name: e.name || null, address: e.address || null })).filter((e) => e.address) : [],
    mobilePhone: p.mobilePhone || null,
    businessPhones: Array.isArray(p.businessPhones) ? p.businessPhones : [],
    officeLocation: p.officeLocation || null,
    userPrincipalName: p.userPrincipalName || null
  }
}

const CONTACT_SELECT = 'id,displayName,givenName,surname,companyName,department,jobTitle,emailAddresses,mobilePhone,businessPhones,officeLocation,userPrincipalName'

async function listContacts(a) {
  const c = cfg()
  const top = optInt(a, 'top', 25, 1, 200)
  const data = await graphRequest(c, 'GET', '/me/contacts', {
    query: { $top: top, $select: CONTACT_SELECT, $orderby: 'displayName asc' }
  })
  const list = data && Array.isArray(data.value) ? data.value : []
  return { count: list.length, contacts: list.map(mapContact) }
}

async function searchContacts(a) {
  const c = cfg()
  const query = optString(a, 'query') || optString(a, 'q') || needString(a, 'query')
  const top = optInt(a, 'top', 25, 1, 200)
  const escaped = query.replace(/"/g, '')
  const data = await graphRequest(c, 'GET', '/me/people', {
    query: { $search: '"' + escaped + '"', $top: top, $select: CONTACT_SELECT }
  })
  const list = data && Array.isArray(data.value) ? data.value : []
  return { query, count: list.length, contacts: list.map(mapContact) }
}

// ------------------------------------------------------------------ tool definitions
export const tools = [
  ...authTools(),
  {
    name: 'list_mail_folders',
    description: 'List mail folders in the signed-in user\'s mailbox with unread/total counts.',
    inputSchema: {
      type: 'object',
      properties: { top: { type: 'integer', minimum: 1, maximum: 100, description: 'Maximum folders to return (default 50).' } }
    },
    run: listMailFolders
  },
  {
    name: 'list_mail',
    description: 'List recent messages in a mail folder (newest first). Supports OData search or filter.',
    inputSchema: {
      type: 'object',
      properties: {
        folder: { type: 'string', description: 'Well-known folder name (inbox, drafts, sentitems, deleteditems, archive) or folder id. Default inbox.' },
        top: { type: 'integer', minimum: 1, maximum: 100, description: 'Maximum number of messages to return (default 10).' },
        search: { type: 'string', description: 'OData $search query (e.g. "from:alice@example.com invoice"). Cannot be combined with filter.' },
        filter: { type: 'string', description: 'OData $filter expression (e.g. "isRead eq false"). Cannot be combined with search.' }
      }
    },
    run: listMail
  },
  {
    name: 'search_mail',
    description: 'Search messages across the mailbox (or one folder) with a Graph $search query.',
    inputSchema: {
      type: 'object',
      properties: {
        search: { type: 'string', description: 'Search query (e.g. "from:alice invoice" or "subject:report").' },
        folder: { type: 'string', description: 'Optional folder name or id to limit the search.' },
        top: { type: 'integer', minimum: 1, maximum: 100, description: 'Maximum messages to return (default 10).' }
      },
      required: ['search']
    },
    run: searchMail
  },
  {
    name: 'read_mail',
    description: 'Read a single mail message by id. Returns subject, sender, recipients, date, body text, raw bodyHtml and attachment metadata.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'Message id from list_mail or search_mail.' } },
      required: ['id']
    },
    run: readMail
  },
  {
    name: 'list_attachments',
    description: 'List attachments on a mail message (metadata only).',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'Message id.' } },
      required: ['id']
    },
    run: listAttachments
  },
  {
    name: 'download_attachment',
    description: 'Download an attachment from a mail message. Text-like attachments are decoded as UTF-8; binary files are returned as base64 up to the size cap.',
    inputSchema: {
      type: 'object',
      properties: {
        message_id: { type: 'string', description: 'Message id.' },
        attachment_id: { type: 'string', description: 'Attachment id from list_attachments.' },
        maxBytes: { type: 'integer', minimum: 1024, maximum: 1048576, description: 'Size cap in bytes (default 200000, max 1048576).' }
      },
      required: ['message_id', 'attachment_id']
    },
    run: downloadAttachment
  },
  {
    name: 'create_draft',
    description: 'Create a draft email in the mailbox (does not send). Side effect: saves a draft.',
    inputSchema: {
      type: 'object',
      properties: {
        to: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }], description: 'Optional To recipient(s).' },
        cc: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }], description: 'Optional CC recipient(s).' },
        bcc: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }], description: 'Optional BCC recipient(s).' },
        subject: { type: 'string', description: 'Subject line.' },
        body: { type: 'string', description: 'Draft body.' },
        bodyContentType: { type: 'string', enum: ['Text', 'HTML'], description: 'Body content type (default Text).' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel.' }
      }
    },
    run: createDraft
  },
  {
    name: 'send_mail',
    description: 'Send an email as the signed-in user. SIDE EFFECT: this actually sends mail and saves a copy to Sent Items. Convert HTML bodyContentType only when you intend to send HTML.',
    inputSchema: {
      type: 'object',
      properties: {
        to: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }], description: 'Recipient email address(es). Comma-separated string or array.' },
        cc: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }], description: 'Optional CC email address(es).' },
        bcc: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }], description: 'Optional BCC email address(es).' },
        subject: { type: 'string', description: 'Subject line.' },
        body: { type: 'string', description: 'Message body.' },
        bodyContentType: { type: 'string', enum: ['Text', 'HTML'], description: 'Body content type (default Text).' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel without sending.' }
      },
      required: ['to', 'subject', 'body']
    },
    run: sendMail
  },
  {
    name: 'reply_mail',
    description: 'Reply to a mail message. SIDE EFFECT: sends the reply to the original sender.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Message id to reply to.' },
        body: { type: 'string', description: 'Reply comment/body.' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel without sending.' }
      },
      required: ['id']
    },
    run: replyMail
  },
  {
    name: 'reply_all_mail',
    description: 'Reply to all recipients of a mail message. SIDE EFFECT: sends the reply to all recipients.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Message id to reply to.' },
        body: { type: 'string', description: 'Reply comment/body.' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel without sending.' }
      },
      required: ['id']
    },
    run: replyAllMail
  },
  {
    name: 'forward_mail',
    description: 'Forward a mail message to new recipients. SIDE EFFECT: sends the forwarded mail.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Message id to forward.' },
        to: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }], description: 'Recipient email address(es).' },
        body: { type: 'string', description: 'Optional comment.' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel without sending.' }
      },
      required: ['id', 'to']
    },
    run: forwardMail
  },
  {
    name: 'move_mail',
    description: 'Move a mail message to another folder. Side effect: changes folder.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Message id.' },
        destination: { type: 'string', description: 'Destination folder id or well-known name (archive, deleteditems, inbox, …).' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel.' }
      },
      required: ['id', 'destination']
    },
    run: moveMail
  },
  {
    name: 'delete_mail',
    description: 'Delete (move to Deleted Items) a mail message. Side effect: deletes the message.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Message id.' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel.' }
      },
      required: ['id']
    },
    run: deleteMail
  },
  {
    name: 'mark_mail_read',
    description: 'Mark a mail message as read or unread. Side effect: updates the message.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Message id.' },
        isRead: { type: 'boolean', description: 'True to mark read (default), false to mark unread.' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel.' }
      },
      required: ['id']
    },
    run: markMailRead
  },
  {
    name: 'list_calendars',
    description: 'List calendars visible to the signed-in user.',
    inputSchema: {
      type: 'object',
      properties: { top: { type: 'integer', minimum: 1, maximum: 100, description: 'Maximum calendars to return (default 50).' } }
    },
    run: listCalendars
  },
  {
    name: 'list_events',
    description: 'List calendar events in a time range from the signed-in user\'s calendar.',
    inputSchema: {
      type: 'object',
      properties: {
        start: { type: 'string', description: 'Start of the range (ISO 8601, e.g. 2026-01-15T00:00:00Z). Default now.' },
        end: { type: 'string', description: 'End of the range (ISO 8601). Default start + 7 days.' },
        top: { type: 'integer', minimum: 1, maximum: 100, description: 'Maximum number of events to return (default 20).' }
      }
    },
    run: listEvents
  },
  {
    name: 'get_event',
    description: 'Get a single calendar event with body text, attendee responses and online meeting link.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'Event id from list_events.' } },
      required: ['id']
    },
    run: getEvent
  },
  {
    name: 'find_meeting_times',
    description: 'Find available meeting time suggestions for attendees in a time window (Graph findMeetingTimes).',
    inputSchema: {
      type: 'object',
      properties: {
        attendees: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }], description: 'Attendee email address(es).' },
        start: { type: 'string', description: 'Start of the window (ISO 8601). Default tomorrow.' },
        end: { type: 'string', description: 'End of the window (ISO 8601). Default start + 5 days.' },
        timeZone: { type: 'string', description: 'Time zone (default UTC).' },
        durationMinutes: { type: 'integer', minimum: 5, maximum: 1440, description: 'Meeting length in minutes (default 30).' },
        maxCandidates: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum suggestions (default 10).' },
        isOrganizerOptional: { type: 'boolean', description: 'Allow times when organizer is optional.' }
      },
      required: ['attendees']
    },
    run: findMeetingTimes
  },
  {
    name: 'create_event',
    description: 'Create a calendar event on the signed-in user\'s calendar. Side effect: adds an event to the calendar.',
    inputSchema: {
      type: 'object',
      properties: {
        subject: { type: 'string', description: 'Event title.' },
        start: { type: 'string', description: 'Start time (ISO 8601).' },
        end: { type: 'string', description: 'End time (ISO 8601).' },
        timeZone: { type: 'string', description: 'Time zone for naive start/end values (default UTC).' },
        location: { type: 'string', description: 'Optional location name.' },
        body: { type: 'string', description: 'Optional event description (plain text).' },
        attendees: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }], description: 'Optional attendee email addresses.' },
        isOnlineMeeting: { type: 'boolean', description: 'Create as a Teams online meeting.' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel.' }
      },
      required: ['subject', 'start', 'end']
    },
    run: createEvent
  },
  {
    name: 'update_event',
    description: 'Update an existing calendar event. Side effect: modifies the event.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Event id.' },
        subject: { type: 'string', description: 'New title.' },
        start: { type: 'string', description: 'New start time (ISO 8601).' },
        end: { type: 'string', description: 'New end time (ISO 8601).' },
        timeZone: { type: 'string', description: 'Time zone for naive start/end values.' },
        location: { type: 'string', description: 'New location name.' },
        body: { type: 'string', description: 'New description (plain text).' },
        attendees: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }], description: 'Replacement attendee list.' },
        isOnlineMeeting: { type: 'boolean', description: 'Make online meeting or not.' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel.' }
      },
      required: ['id']
    },
    run: updateEvent
  },
  {
    name: 'delete_event',
    description: 'Delete a calendar event. Side effect: removes the event.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Event id.' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel.' }
      },
      required: ['id']
    },
    run: deleteEvent
  },
  {
    name: 'list_contacts',
    description: 'List personal contacts for the signed-in user (names, emails, phones, company).',
    inputSchema: {
      type: 'object',
      properties: { top: { type: 'integer', minimum: 1, maximum: 200, description: 'Maximum contacts to return (default 25).' } }
    },
    run: listContacts
  },
  {
    name: 'search_contacts',
    description: 'Search people/contacts by name or email using Microsoft Graph people search.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Name or email fragment to search for.' },
        q: { type: 'string', description: 'Alias for query.' },
        top: { type: 'integer', minimum: 1, maximum: 200, description: 'Maximum results (default 25).' }
      }
    },
    run: searchContacts
  }
]
