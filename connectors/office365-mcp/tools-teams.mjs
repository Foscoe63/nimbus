// Microsoft Teams tools for the Office 365 MCP server.
import {
  cfg, needString, optString, optInt, optEnum, truncate, htmlToText, graphRequest, cancelledWrite, TEXT_MAX_CHARS
} from './core.mjs'

function mapChat(ch) {
  return {
    id: ch.id,
    topic: ch.topic || null,
    chatType: ch.chatType || null,
    lastUpdatedDateTime: ch.lastUpdatedDateTime || null,
    webUrl: ch.webUrl || null
  }
}

async function listChats(a) {
  const c = cfg()
  const top = optInt(a, 'top', 50, 1, 50)
  const data = await graphRequest(c, 'GET', '/me/chats', {
    query: { $top: top, $select: 'id,topic,chatType,lastUpdatedDateTime,webUrl' }
  })
  const list = data && Array.isArray(data.value) ? data.value : []
  return { count: list.length, chats: list.map(mapChat) }
}

async function listTeams(a) {
  const c = cfg()
  const top = optInt(a, 'top', 50, 1, 100)
  const data = await graphRequest(c, 'GET', '/me/joinedTeams', {
    query: { $top: top, $select: 'id,displayName,description,visibility' }
  })
  const list = data && Array.isArray(data.value) ? data.value : []
  return {
    count: list.length,
    teams: list.map((t) => ({ id: t.id, displayName: t.displayName || null, description: t.description || null, visibility: t.visibility || null }))
  }
}

async function listChannels(a) {
  const c = cfg()
  const teamId = needString(a, 'team_id')
  const top = optInt(a, 'top', 50, 1, 100)
  const data = await graphRequest(c, 'GET', '/teams/' + encodeURIComponent(teamId) + '/channels', {
    query: { $top: top, $select: 'id,displayName,description,membershipType,webUrl' }
  })
  const list = data && Array.isArray(data.value) ? data.value : []
  return {
    team_id: teamId,
    count: list.length,
    channels: list.map((ch) => ({ id: ch.id, displayName: ch.displayName || null, description: ch.description || null, membershipType: ch.membershipType || null, webUrl: ch.webUrl || null }))
  }
}

function authorOf(from) {
  if (!from || typeof from !== 'object') return null
  if (from.user) return { type: 'user', name: from.user.displayName || null, id: from.user.id || null, email: from.user.email || null }
  if (from.application) return { type: 'application', name: from.application.displayName || null, id: from.application.id || null }
  return null
}

function mapChatMessage(m) {
  const raw = m && m.body && typeof m.body.content === 'string' ? m.body.content : ''
  const ct = (m && m.body && m.body.contentType) || 'text'
  const text = String(ct).toLowerCase() === 'html' ? htmlToText(raw) : raw
  return {
    id: m.id,
    replyToId: m.replyToId || null,
    messageType: m.messageType || null,
    subject: m.subject || null,
    from: authorOf(m.from),
    createdDateTime: m.createdDateTime || null,
    lastModifiedDateTime: m.lastModifiedDateTime || null,
    importance: m.importance || null,
    contentType: ct,
    body: truncate(text, TEXT_MAX_CHARS),
    webUrl: m.webUrl || null
  }
}

async function listChannelMessages(a) {
  const c = cfg()
  const teamId = needString(a, 'team_id')
  const channelId = needString(a, 'channel_id')
  const top = optInt(a, 'top', 20, 1, 50)
  const data = await graphRequest(c, 'GET', '/teams/' + encodeURIComponent(teamId) + '/channels/' + encodeURIComponent(channelId) + '/messages', {
    query: { $top: top }
  })
  const list = data && Array.isArray(data.value) ? data.value : []
  return { team_id: teamId, channel_id: channelId, count: list.length, messages: list.map(mapChatMessage) }
}

async function listChatMessages(a) {
  const c = cfg()
  const chatId = needString(a, 'chat_id')
  const top = optInt(a, 'top', 20, 1, 50)
  const data = await graphRequest(c, 'GET', '/chats/' + encodeURIComponent(chatId) + '/messages', {
    query: { $top: top }
  })
  const list = data && Array.isArray(data.value) ? data.value : []
  return { chat_id: chatId, count: list.length, messages: list.map(mapChatMessage) }
}

function messageBody(a) {
  const text = typeof a.body === 'string' ? a.body : ''
  if (!text.trim()) throw new Error('Missing required string argument "body".')
  const contentType = optEnum(a, 'contentType', ['text', 'html']) || 'text'
  return { contentType, content: text }
}

async function sendChannelMessage(a) {
  if (a.confirm === false) return { sent: false, cancelled: true, reason: 'confirm was false; nothing was sent.' }
  const c = cfg()
  const teamId = needString(a, 'team_id')
  const channelId = needString(a, 'channel_id')
  const body = messageBody(a)
  const created = await graphRequest(c, 'POST', '/teams/' + encodeURIComponent(teamId) + '/channels/' + encodeURIComponent(channelId) + '/messages', {
    body: { body }
  })
  return {
    sent: true,
    team_id: teamId,
    channel_id: channelId,
    message_id: created && created.id ? created.id : null,
    createdDateTime: created && created.createdDateTime ? created.createdDateTime : null,
    contentType: body.contentType
  }
}

async function sendChatMessage(a) {
  if (a.confirm === false) return { sent: false, cancelled: true, reason: 'confirm was false; nothing was sent.' }
  const c = cfg()
  const chatId = needString(a, 'chat_id')
  const body = messageBody(a)
  const created = await graphRequest(c, 'POST', '/chats/' + encodeURIComponent(chatId) + '/messages', { body: { body } })
  return {
    sent: true,
    chat_id: chatId,
    message_id: created && created.id ? created.id : null,
    createdDateTime: created && created.createdDateTime ? created.createdDateTime : null,
    contentType: body.contentType
  }
}

export const tools = [
  {
    name: 'list_chats',
    description: 'List chats the signed-in user participates in (1:1, group and meeting chats).',
    inputSchema: {
      type: 'object',
      properties: { top: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum chats (default 50).' } }
    },
    run: listChats
  },
  {
    name: 'list_teams',
    description: 'List Microsoft Teams the signed-in user has joined.',
    inputSchema: {
      type: 'object',
      properties: { top: { type: 'integer', minimum: 1, maximum: 100, description: 'Maximum teams (default 50).' } }
    },
    run: listTeams
  },
  {
    name: 'list_channels',
    description: 'List channels in a Microsoft Team.',
    inputSchema: {
      type: 'object',
      properties: {
        team_id: { type: 'string', description: 'Team id from list_teams.' },
        top: { type: 'integer', minimum: 1, maximum: 100, description: 'Maximum channels (default 50).' }
      },
      required: ['team_id']
    },
    run: listChannels
  },
  {
    name: 'list_channel_messages',
    description: 'List recent messages in a Teams channel.',
    inputSchema: {
      type: 'object',
      properties: {
        team_id: { type: 'string', description: 'Team id from list_teams.' },
        channel_id: { type: 'string', description: 'Channel id from list_channels.' },
        top: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum messages (default 20).' }
      },
      required: ['team_id', 'channel_id']
    },
    run: listChannelMessages
  },
  {
    name: 'send_channel_message',
    description: 'Post a message to a Teams channel. SIDE EFFECT: posts to the channel.',
    inputSchema: {
      type: 'object',
      properties: {
        team_id: { type: 'string', description: 'Team id.' },
        channel_id: { type: 'string', description: 'Channel id.' },
        body: { type: 'string', description: 'Message content.' },
        contentType: { type: 'string', enum: ['text', 'html'], description: 'Body content type (default text).' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel without sending.' }
      },
      required: ['team_id', 'channel_id', 'body']
    },
    run: sendChannelMessage
  },
  {
    name: 'list_chat_messages',
    description: 'List recent messages in a chat.',
    inputSchema: {
      type: 'object',
      properties: {
        chat_id: { type: 'string', description: 'Chat id from list_chats.' },
        top: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum messages (default 20).' }
      },
      required: ['chat_id']
    },
    run: listChatMessages
  },
  {
    name: 'send_chat_message',
    description: 'Send a message in a chat. SIDE EFFECT: posts to the chat.',
    inputSchema: {
      type: 'object',
      properties: {
        chat_id: { type: 'string', description: 'Chat id from list_chats.' },
        body: { type: 'string', description: 'Message content.' },
        contentType: { type: 'string', enum: ['text', 'html'], description: 'Body content type (default text).' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel without sending.' }
      },
      required: ['chat_id', 'body']
    },
    run: sendChatMessage
  }
]
