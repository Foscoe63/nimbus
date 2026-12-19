// Releases/tags, gists, notifications, discussions, projects and security tools.
import {
  needString, optString, optInt, needInt, optBool, optEnum, optList, ownerRepo, validateRef, encodePath,
  pageParams, gh, ghGraphQL, truncate, userOf, cancelledWrite,
  ownerProp, repoProp, pagingSchema
} from './common.mjs'

// ------------------------------------------------------------------ releases / tags
function mapRelease(r) {
  return {
    id: r.id,
    tag_name: r.tag_name,
    name: r.name || null,
    draft: Boolean(r.draft),
    prerelease: Boolean(r.prerelease),
    html_url: r.html_url || null,
    target_commitish: r.target_commitish || null,
    created_at: r.created_at || null,
    published_at: r.published_at || null,
    author: r.author ? userOf(r.author) : null,
    body: truncate(r.body || '', 4000),
    assets: Array.isArray(r.assets) ? r.assets.map((x) => ({ id: x.id, name: x.name, size: x.size, download_count: x.download_count, content_type: x.content_type })) : []
  }
}

async function listReleases(a) {
  const { owner, repo } = ownerRepo(a)
  const data = await gh('/repos/' + owner + '/' + repo + '/releases', { query: pageParams(a, 20) })
  const list = Array.isArray(data) ? data : []
  return { repository: owner + '/' + repo, count: list.length, releases: list.map(mapRelease) }
}

async function getRelease(a) {
  const { owner, repo } = ownerRepo(a)
  const id = optInt(a, 'release_id', undefined, 1, 2147483647)
  const tag = optString(a, 'tag')
  if (id === undefined && !tag) throw new Error('Provide either "release_id" or "tag".')
  if (id !== undefined && tag) throw new Error('Provide either "release_id" or "tag", not both.')
  const endpoint = id !== undefined
    ? '/repos/' + owner + '/' + repo + '/releases/' + id
    : '/repos/' + owner + '/' + repo + '/releases/tags/' + encodeURIComponent(tag)
  return mapRelease(await gh(endpoint))
}

async function createRelease(a) {
  if (a.confirm === false) return cancelledWrite()
  const { owner, repo } = ownerRepo(a)
  const tagName = validateRef(needString(a, 'tag_name'))
  const body = { tag_name: tagName }
  const target = optString(a, 'target_commitish')
  if (target) { validateRef(target); body.target_commitish = target }
  const name = optString(a, 'name')
  if (name !== undefined) body.name = name
  if (typeof a.body === 'string') body.body = a.body
  const draft = optBool(a, 'draft')
  if (draft !== undefined) body.draft = draft
  const prerelease = optBool(a, 'prerelease')
  if (prerelease !== undefined) body.prerelease = prerelease
  const genNotes = optBool(a, 'generate_release_notes')
  if (genNotes !== undefined) body.generate_release_notes = genNotes
  const r = await gh('/repos/' + owner + '/' + repo + '/releases', { method: 'POST', body })
  return mapRelease(r)
}

async function createTag(a) {
  if (a.confirm === false) return cancelledWrite()
  const { owner, repo } = ownerRepo(a)
  const tag = validateRef(needString(a, 'tag'))
  const sha = validateRef(needString(a, 'sha'))
  const message = optString(a, 'message')
  let targetSha = sha
  if (message) {
    const obj = await gh('/repos/' + owner + '/' + repo + '/git/tags', {
      method: 'POST',
      body: { tag, message, object: sha, type: 'commit' }
    })
    targetSha = obj && obj.sha ? obj.sha : sha
  }
  const ref = await gh('/repos/' + owner + '/' + repo + '/git/refs', {
    method: 'POST',
    body: { ref: 'refs/tags/' + tag, sha: targetSha }
  })
  return {
    repository: owner + '/' + repo,
    tag,
    annotated: Boolean(message),
    sha: targetSha,
    ref: ref && ref.ref ? ref.ref : 'refs/tags/' + tag,
    html_url: 'https://github.com/' + owner + '/' + repo + '/releases/tag/' + encodeURIComponent(tag)
  }
}

// ------------------------------------------------------------------ gists
function mapGist(g, full) {
  const files = g.files && typeof g.files === 'object' ? g.files : {}
  const out = {
    id: g.id,
    description: g.description || null,
    public: Boolean(g.public),
    html_url: g.html_url || null,
    created_at: g.created_at || null,
    updated_at: g.updated_at || null,
    owner: g.owner ? g.owner.login || null : null,
    files: Object.keys(files)
  }
  if (full) {
    out.file_contents = {}
    for (const [name, f] of Object.entries(files)) {
      out.file_contents[name] = {
        filename: f && f.filename ? f.filename : name,
        language: f && f.language ? f.language : null,
        size: f && f.size !== undefined ? f.size : null,
        truncated: f && f.truncated !== undefined ? Boolean(f.truncated) : undefined,
        content: f && typeof f.content === 'string' ? truncate(f.content, 20000) : ''
      }
    }
  }
  return out
}

async function listGists(a) {
  const username = optString(a, 'username')
  const endpoint = username ? '/users/' + encodeURIComponent(username) + '/gists' : '/gists'
  const data = await gh(endpoint, {
    query: {
      since: optString(a, 'since'),
      ...pageParams(a, 30)
    }
  })
  const list = Array.isArray(data) ? data : []
  return { count: list.length, gists: list.map((g) => mapGist(g, false)) }
}

async function getGist(a) {
  const id = needString(a, 'id')
  const g = await gh('/gists/' + encodeURIComponent(id))
  return mapGist(g, true)
}

async function createGist(a) {
  if (a.confirm === false) return cancelledWrite()
  const files = a.files
  if (!files || typeof files !== 'object' || Array.isArray(files) || !Object.keys(files).length) throw new Error('Argument "files" must be an object mapping file names to {content} (or a string).')
  const normalized = {}
  for (const [name, val] of Object.entries(files)) {
    const content = typeof val === 'string' ? val : (val && typeof val === 'object' && typeof val.content === 'string' ? val.content : null)
    if (content === null) throw new Error('files["' + name + '"] must be a string or object with a string "content".')
    normalized[name] = { content }
  }
  const body = { files: normalized, public: optBool(a, 'public') === true }
  const desc = optString(a, 'description')
  if (desc !== undefined) body.description = desc
  const g = await gh('/gists', { method: 'POST', body })
  return mapGist(g, true)
}

async function updateGist(a) {
  if (a.confirm === false) return cancelledWrite()
  const id = needString(a, 'id')
  const body = {}
  if (typeof a.description === 'string') body.description = a.description
  if (a.files !== undefined) {
    if (!a.files || typeof a.files !== 'object' || Array.isArray(a.files)) throw new Error('Argument "files" must be an object.')
    const files = {}
    for (const [name, val] of Object.entries(a.files)) {
      if (val === null) { files[name] = null; continue }
      const content = typeof val === 'string' ? val : (val && typeof val === 'object' && typeof val.content === 'string' ? val.content : null)
      if (content === null) throw new Error('files["' + name + '"] must be a string, {content} or null to delete.')
      files[name] = typeof val === 'string' ? { content: val } : { content, ...(typeof val.filename === 'string' ? { filename: val.filename } : {}) }
    }
    body.files = files
  }
  if (!Object.keys(body).length) throw new Error('Provide "description" and/or "files" to update.')
  const g = await gh('/gists/' + encodeURIComponent(id), { method: 'PATCH', body })
  return mapGist(g, true)
}

// ------------------------------------------------------------------ notifications
async function listNotifications(a) {
  const data = await gh('/notifications', {
    query: {
      all: optBool(a, 'all') === true ? 'true' : undefined,
      participating: optBool(a, 'participating') === true ? 'true' : undefined,
      since: optString(a, 'since'),
      before: optString(a, 'before'),
      ...pageParams(a, 20)
    }
  })
  const list = Array.isArray(data) ? data : []
  return {
    count: list.length,
    notifications: list.map((n) => ({
      id: n.id,
      unread: n.unread === undefined ? null : Boolean(n.unread),
      reason: n.reason || null,
      updated_at: n.updated_at || null,
      last_read_at: n.last_read_at || null,
      repository: n.repository ? n.repository.full_name || null : null,
      subject: n.subject ? { title: n.subject.title || null, type: n.subject.type || null, url: n.subject.url || null, latest_comment_url: n.subject.latest_comment_url || null } : null
    }))
  }
}

async function markNotificationRead(a) {
  if (a.confirm === false) return cancelledWrite()
  const threadId = a.id !== undefined && a.id !== null ? String(a.id).trim() : ''
  if (!threadId) throw new Error('Missing required argument "id" (notification thread id from list_notifications).')
  if (!/^[A-Za-z0-9_:-]{1,200}$/.test(threadId)) throw new Error('Invalid notification thread id.')
  await gh('/notifications/threads/' + encodeURIComponent(threadId), { method: 'PUT' })
  return { id: threadId, marked_read: true }
}

async function markAllNotificationsRead(a) {
  if (a.confirm === false) return cancelledWrite()
  const body = {}
  const lastReadAt = optString(a, 'last_read_at')
  if (lastReadAt) {
    const d = new Date(lastReadAt)
    if (Number.isNaN(d.getTime())) throw new Error('Invalid ISO 8601 timestamp for "last_read_at".')
    body.last_read_at = d.toISOString()
  }
  await gh('/notifications', { method: 'PUT', body })
  return { marked_all_read: true, last_read_at: body.last_read_at || new Date().toISOString() }
}

// ------------------------------------------------------------------ discussions (GraphQL)
function mapDiscussionNode(d) {
  return {
    id: d.id || null,
    number: d.number,
    title: d.title,
    url: d.url || null,
    body: truncate(d.bodyText || d.body || '', 4000),
    is_answered: d.isAnswered === undefined ? undefined : Boolean(d.isAnswered),
    answer_chosen_at: d.answerChosenAt || null,
    author: d.author ? d.author.login || null : null,
    category: d.category ? d.category.name || null : null,
    comments: d.comments && d.comments.totalCount !== undefined ? d.comments.totalCount : undefined,
    created_at: d.createdAt || null,
    updated_at: d.updatedAt || null
  }
}

async function listDiscussions(a) {
  const { owner, repo } = ownerRepo(a)
  const first = optInt(a, 'first', optInt(a, 'per_page', 20, 1, 100), 1, 100)
  const after = optString(a, 'after')
  const categoryId = optString(a, 'category_id')
  const data = await ghGraphQL(
    'query($owner:String!,$repo:String!,$first:Int!,$after:String,$categoryId:ID){' +
    'repository(owner:$owner,name:$repo){discussions(first:$first,after:$after,categoryId:$categoryId,orderBy:{field:UPDATED_AT,direction:DESC}){' +
    'totalCount pageInfo{hasNextPage endCursor} nodes{id number title url bodyText isAnswered answerChosenAt createdAt updatedAt author{login} category{name} comments{totalCount}}}}}',
    { owner, repo, first, after: after || null, categoryId: categoryId || null }
  )
  const conn = data && data.repository && data.repository.discussions
  const nodes = conn && Array.isArray(conn.nodes) ? conn.nodes : []
  return {
    repository: owner + '/' + repo,
    total_count: conn && conn.totalCount !== undefined ? conn.totalCount : nodes.length,
    has_next_page: Boolean(conn && conn.pageInfo && conn.pageInfo.hasNextPage),
    end_cursor: conn && conn.pageInfo ? conn.pageInfo.endCursor || null : null,
    discussions: nodes.map(mapDiscussionNode)
  }
}

async function getDiscussion(a) {
  const { owner, repo } = ownerRepo(a)
  const number = needInt(a, 'discussion_number', 1)
  const data = await ghGraphQL(
    'query($owner:String!,$repo:String!,$number:Int!){' +
    'repository(owner:$owner,name:$repo){discussion(number:$number){' +
    'id number title url body bodyText isAnswered answerChosenAt createdAt updatedAt author{login} category{name} answer{author{login} bodyText} ' +
    'comments(first:50){totalCount nodes{id author{login} createdAt body bodyText replies(first:20){totalCount nodes{author{login} createdAt body}}}}}}}',
    { owner, repo, number }
  )
  const d = data && data.repository && data.repository.discussion
  if (!d) throw new Error('Discussion #' + number + ' was not found in ' + owner + '/' + repo + '.')
  const out = mapDiscussionNode(d)
  out.body = truncate(d.body || d.bodyText || '', 8000)
  out.answer = d.answer ? { author: d.answer.author ? d.answer.author.login || null : null, body: truncate(d.answer.bodyText || '', 4000) } : null
  const conn = d.comments || {}
  out.comment_list = Array.isArray(conn.nodes) ? conn.nodes.map((c) => ({
    id: c.id || null,
    author: c.author ? c.author.login || null : null,
    created_at: c.createdAt || null,
    body: truncate(c.body || c.bodyText || '', 4000),
    replies: c.replies && Array.isArray(c.replies.nodes) ? c.replies.nodes.map((r) => ({ author: r.author ? r.author.login || null : null, created_at: r.createdAt || null, body: truncate(r.body || '', 2000) })) : []
  })) : []
  return out
}

async function createDiscussion(a) {
  if (a.confirm === false) return cancelledWrite()
  const { owner, repo } = ownerRepo(a)
  const title = needString(a, 'title')
  const body = needString(a, 'body')
  const category = needString(a, 'category')
  const repoData = await ghGraphQL(
    'query($owner:String!,$repo:String!){repository(owner:$owner,name:$repo){id discussionCategories(first:100){nodes{id name}}}}',
    { owner, repo }
  )
  const r = repoData && repoData.repository
  if (!r || !r.id) throw new Error('Repository ' + owner + '/' + repo + ' was not found.')
  const cats = r.discussionCategories && Array.isArray(r.discussionCategories.nodes) ? r.discussionCategories.nodes : []
  const cat = cats.find((c) => String(c.name || '').toLowerCase() === category.toLowerCase()) || cats.find((c) => c.id === category)
  if (!cat) throw new Error('Discussion category "' + category + '" was not found. Available categories: ' + cats.map((c) => c.name).join(', '))
  const data = await ghGraphQL(
    'mutation($repoId:ID!,$catId:ID!,$title:String!,$body:String!){createDiscussion(input:{repositoryId:$repoId,categoryId:$catId,title:$title,body:$body}){discussion{id number title url}}}',
    { repoId: r.id, catId: cat.id, title, body }
  )
  const d = data && data.createDiscussion && data.createDiscussion.discussion
  return { repository: owner + '/' + repo, id: d && d.id, number: d && d.number, title: d && d.title, url: d && d.url, category: cat.name }
}

async function commentDiscussion(a) {
  if (a.confirm === false) return cancelledWrite()
  const { owner, repo } = ownerRepo(a)
  const number = needInt(a, 'discussion_number', 1)
  const body = needString(a, 'body')
  const replyToId = optString(a, 'reply_to_id')
  const data0 = await ghGraphQL(
    'query($owner:String!,$repo:String!,$number:Int!){repository(owner:$owner,name:$repo){discussion(number:$number){id}}}',
    { owner, repo, number }
  )
  const discussionId = data0 && data0.repository && data0.repository.discussion ? data0.repository.discussion.id : null
  if (!discussionId) throw new Error('Discussion #' + number + ' was not found in ' + owner + '/' + repo + '.')
  const input = replyToId ? { discussionId, body, replyToId } : { discussionId, body }
  const data = await ghGraphQL(
    'mutation($input:AddDiscussionCommentInput!){addDiscussionComment(input:$input){comment{id url createdAt}}}',
    { input }
  )
  const c = data && data.addDiscussionComment && data.addDiscussionComment.comment
  return { repository: owner + '/' + repo, discussion_number: number, commented: true, comment: c ? { id: c.id, url: c.url, created_at: c.createdAt } : null }
}

// ------------------------------------------------------------------ projects (read-only, GraphQL)
function mapProjectNode(p) {
  return {
    id: p.id,
    number: p.number,
    title: p.title,
    url: p.url || null,
    short_description: p.shortDescription || null,
    public: p.public === undefined ? undefined : Boolean(p.public),
    closed: Boolean(p.closed),
    updated_at: p.updatedAt || null,
    creator: p.creator ? p.creator.login || null : null,
    items_count: p.items && p.items.totalCount !== undefined ? p.items.totalCount : undefined
  }
}

async function listProjects(a) {
  const owner = a && a.owner ? needString(a, 'owner') : ''
  const repo = optString(a, 'repo')
  if (repo) {
    if (!owner) throw new Error('Missing required string argument "owner" when "repo" is provided.')
    const { owner: o, repo: r } = ownerRepo({ owner, repo })
    const first = optInt(a, 'first', 20, 1, 100)
    const data = await ghGraphQL(
      'query($owner:String!,$repo:String!,$first:Int!){repository(owner:$owner,name:$repo){projectsV2(first:$first){totalCount nodes{id number title url shortDescription public closed updatedAt creator{login} items{totalCount}}}}}',
      { owner: o, repo: r, first }
    )
    const conn = data && data.repository && data.repository.projectsV2
    const nodes = conn && Array.isArray(conn.nodes) ? conn.nodes : []
    return { scope: 'repo', owner: o, repo: r, count: nodes.length, total_count: conn && conn.totalCount !== undefined ? conn.totalCount : nodes.length, projects: nodes.map(mapProjectNode) }
  }
  if (!owner) throw new Error('Provide "owner" (organization login) or both "owner" and "repo".')
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner)) throw new Error('Invalid owner "' + owner + '".')
  const first = optInt(a, 'first', 20, 1, 100)
  const data = await ghGraphQL(
    'query($owner:String!,$first:Int!){organization(login:$owner){projectsV2(first:$first){totalCount nodes{id number title url shortDescription public closed updatedAt creator{login} items{totalCount}}}}}',
    { owner, first }
  )
  const conn = data && data.organization && data.organization.projectsV2
  const nodes = conn && Array.isArray(conn.nodes) ? conn.nodes : []
  return { scope: 'org', owner, count: nodes.length, total_count: conn && conn.totalCount !== undefined ? conn.totalCount : nodes.length, projects: nodes.map(mapProjectNode) }
}

// ------------------------------------------------------------------ security (read-only)
async function listCodeScanningAlerts(a) {
  const { owner, repo } = ownerRepo(a)
  const data = await gh('/repos/' + owner + '/' + repo + '/code-scanning/alerts', {
    query: {
      state: optEnum(a, 'state', ['open', 'dismissed', 'fixed']),
      severity: optEnum(a, 'severity', ['critical', 'high', 'medium', 'low', 'warning', 'note', 'error']),
      tool_name: optString(a, 'tool_name'),
      ref: optString(a, 'ref'),
      ...pageParams(a, 20)
    }
  })
  const list = Array.isArray(data) ? data : []
  return {
    repository: owner + '/' + repo,
    count: list.length,
    alerts: list.map((x) => ({
      number: x.number,
      state: x.state,
      severity: x.rule && x.rule.severity ? x.rule.severity : null,
      security_severity: x.rule && x.rule.security_severity_level ? x.rule.security_severity_level : null,
      rule_id: x.rule ? x.rule.id || null : null,
      rule_description: x.rule ? truncate(x.rule.description || '', 500) : null,
      tool: x.tool ? x.tool.name || null : null,
      html_url: x.html_url || null,
      created_at: x.created_at || null,
      updated_at: x.updated_at || null,
      dismissed_at: x.dismissed_at || null,
      dismissal_reason: x.dismissed_reason || null,
      most_recent_instance: x.most_recent_instance ? {
        ref: x.most_recent_instance.ref || null,
        state: x.most_recent_instance.state || null,
        path: x.most_recent_instance.location ? x.most_recent_instance.location.path || null : null,
        start_line: x.most_recent_instance.location ? x.most_recent_instance.location.start_line || null : null
      } : null
    }))
  }
}

async function listSecretScanningAlerts(a) {
  const { owner, repo } = ownerRepo(a)
  const data = await gh('/repos/' + owner + '/' + repo + '/secret-scanning/alerts', {
    query: {
      state: optEnum(a, 'state', ['open', 'resolved']),
      secret_type: optString(a, 'secret_type'),
      resolution: optEnum(a, 'resolution', ['false_positive', 'wont_fix', 'revoked', 'used_in_tests']),
      ...pageParams(a, 20)
    }
  })
  const list = Array.isArray(data) ? data : []
  return {
    repository: owner + '/' + repo,
    count: list.length,
    alerts: list.map((x) => ({
      number: x.number,
      state: x.state,
      secret_type: x.secret_type || null,
      secret_type_display_name: x.secret_type_display_name || null,
      resolution: x.resolution || null,
      validity: x.validity || null,
      html_url: x.html_url || null,
      created_at: x.created_at || null,
      updated_at: x.updated_at || null,
      resolved_at: x.resolved_at || null,
      resolution_comment: x.resolution_comment ? truncate(x.resolution_comment, 500) : null
    }))
  }
}

async function listDependabotAlerts(a) {
  const { owner, repo } = ownerRepo(a)
  const data = await gh('/repos/' + owner + '/' + repo + '/dependabot/alerts', {
    query: {
      state: optEnum(a, 'state', ['open', 'dismissed', 'fixed', 'auto_dismissed']),
      severity: optEnum(a, 'severity', ['low', 'medium', 'high', 'critical']),
      ecosystem: optString(a, 'ecosystem'),
      package: optString(a, 'package'),
      ...pageParams(a, 20)
    }
  })
  const list = Array.isArray(data) ? data : []
  return {
    repository: owner + '/' + repo,
    count: list.length,
    alerts: list.map((x) => {
      const adv = x.security_advisory || {}
      const dep = x.dependency || {}
      const vuln = x.security_vulnerability || {}
      return {
        number: x.number,
        state: x.state,
        severity: adv.severity || vuln.severity || null,
        ghsa_id: adv.ghsa_id || null,
        cve_id: adv.cve_id || null,
        summary: adv.summary || null,
        package: dep.package ? dep.package.name || null : (vuln.package ? vuln.package.name || null : null),
        ecosystem: dep.package ? dep.package.ecosystem || null : (vuln.package ? vuln.package.ecosystem || null : null),
        manifest_path: dep.manifest_path || null,
        scope: dep.scope || null,
        vulnerable_version_range: vuln.vulnerable_version_range || null,
        first_patched_version: vuln.first_patched_version ? vuln.first_patched_version.identifier || null : null,
        html_url: x.html_url || null,
        created_at: x.created_at || null,
        updated_at: x.updated_at || null,
        dismissed_at: x.dismissed_at || null,
        dismissed_reason: x.dismissed_reason || null
      }
    })
  }
}

export const tools = [
  // ---- releases / tags
  {
    name: 'list_releases', toolset: 'releases', write: false,
    description: 'List releases in a repository.',
    inputSchema: { type: 'object', properties: { owner: ownerProp, repo: repoProp, ...pagingSchema }, required: ['owner', 'repo'] },
    run: listReleases
  },
  {
    name: 'get_release', toolset: 'releases', write: false,
    description: 'Get a release by release id or tag name.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: ownerProp, repo: repoProp,
        release_id: { type: 'integer', minimum: 1, description: 'Release id from list_releases.' },
        tag: { type: 'string', description: 'Release tag name (alternative to release_id).' }
      },
      required: ['owner', 'repo']
    },
    run: getRelease
  },
  {
    name: 'create_release', toolset: 'releases', write: true,
    description: 'Create a GitHub release. Side effect: publishes a release (unless draft=true).',
    inputSchema: {
      type: 'object',
      properties: {
        owner: ownerProp, repo: repoProp,
        tag_name: { type: 'string', description: 'Tag name for the release.' },
        target_commitish: { type: 'string', description: 'Branch or commit SHA to create the tag from.' },
        name: { type: 'string', description: 'Release title.' },
        body: { type: 'string', description: 'Release notes (Markdown).' },
        draft: { type: 'boolean', description: 'Create as draft.' },
        prerelease: { type: 'boolean', description: 'Mark as prerelease.' },
        generate_release_notes: { type: 'boolean', description: 'Auto-generate release notes.' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel.' }
      },
      required: ['owner', 'repo', 'tag_name']
    },
    run: createRelease
  },
  {
    name: 'create_tag', toolset: 'releases', write: true,
    description: 'Create a lightweight or annotated tag pointing at a commit SHA. Side effect: creates a git ref.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: ownerProp, repo: repoProp,
        tag: { type: 'string', description: 'New tag name.' },
        sha: { type: 'string', description: 'Commit SHA to tag.' },
        message: { type: 'string', description: 'Optional tag message (creates an annotated tag).' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel.' }
      },
      required: ['owner', 'repo', 'tag', 'sha']
    },
    run: createTag
  },

  // ---- gists
  {
    name: 'list_gists', toolset: 'gists', write: false,
    description: 'List gists for the authenticated user or a given username.',
    inputSchema: {
      type: 'object',
      properties: {
        username: { type: 'string', description: 'Optional GitHub username; omit for the authenticated user.' },
        since: { type: 'string', description: 'Only gists updated after this ISO 8601 timestamp.' },
        ...pagingSchema
      }
    },
    run: listGists
  },
  {
    name: 'get_gist', toolset: 'gists', write: false,
    description: 'Get a gist with file contents.',
    inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'Gist id.' } }, required: ['id'] },
    run: getGist
  },
  {
    name: 'create_gist', toolset: 'gists', write: true,
    description: 'Create a gist. Side effect: publishes a gist (public unless public=false).',
    inputSchema: {
      type: 'object',
      properties: {
        description: { type: 'string', description: 'Gist description.' },
        public: { type: 'boolean', description: 'True for a public gist, false for secret (default false).' },
        files: { type: 'object', description: 'Object mapping file name to {content} (or a content string).' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel.' }
      },
      required: ['files']
    },
    run: createGist
  },
  {
    name: 'update_gist', toolset: 'gists', write: true,
    description: 'Update a gist description and/or files. Side effect: modifies the gist.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Gist id.' },
        description: { type: 'string', description: 'New description.' },
        files: { type: 'object', description: 'Object mapping file name to {content}, a string, or null to delete.' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel.' }
      },
      required: ['id']
    },
    run: updateGist
  },

  // ---- notifications
  {
    name: 'list_notifications', toolset: 'notifications', write: false,
    description: 'List GitHub notification threads for the authenticated user.',
    inputSchema: {
      type: 'object',
      properties: {
        all: { type: 'boolean', description: 'Include already-read notifications.' },
        participating: { type: 'boolean', description: 'Only notifications the user is participating in.' },
        since: { type: 'string', description: 'Only notifications updated after this ISO 8601 timestamp.' },
        before: { type: 'string', description: 'Only notifications updated before this ISO 8601 timestamp.' },
        ...pagingSchema
      }
    },
    run: listNotifications
  },
  {
    name: 'mark_notification_read', toolset: 'notifications', write: true,
    description: 'Mark a notification thread as read. Side effect: updates notification state on GitHub.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Notification thread id from list_notifications.' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel.' }
      },
      required: ['id']
    },
    run: markNotificationRead
  },
  {
    name: 'mark_all_notifications_read', toolset: 'notifications', write: true,
    description: 'Mark all notifications as read. Side effect: updates all notification threads.',
    inputSchema: {
      type: 'object',
      properties: {
        last_read_at: { type: 'string', description: 'Optional ISO 8601 timestamp to mark notifications read up to.' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel.' }
      }
    },
    run: markAllNotificationsRead
  },

  // ---- discussions
  {
    name: 'list_discussions', toolset: 'discussions', write: false,
    description: 'List GitHub Discussions in a repository (GraphQL).',
    inputSchema: {
      type: 'object',
      properties: {
        owner: ownerProp, repo: repoProp,
        first: { type: 'integer', minimum: 1, maximum: 100, description: 'Maximum discussions to return (default 20).' },
        after: { type: 'string', description: 'Pagination cursor from a previous call (end_cursor).' },
        category_id: { type: 'string', description: 'Optional discussion category id filter.' }
      },
      required: ['owner', 'repo']
    },
    run: listDiscussions
  },
  {
    name: 'get_discussion', toolset: 'discussions', write: false,
    description: 'Get a discussion with comments and answer (GraphQL).',
    inputSchema: {
      type: 'object',
      properties: { owner: ownerProp, repo: repoProp, discussion_number: { type: 'integer', minimum: 1, description: 'Discussion number.' } },
      required: ['owner', 'repo', 'discussion_number']
    },
    run: getDiscussion
  },
  {
    name: 'create_discussion', toolset: 'discussions', write: true,
    description: 'Create a discussion in a repository (GraphQL). Side effect: posts a discussion.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: ownerProp, repo: repoProp,
        title: { type: 'string', description: 'Discussion title.' },
        body: { type: 'string', description: 'Discussion body (Markdown).' },
        category: { type: 'string', description: 'Discussion category name (e.g. "General", "Q&A") or category id.' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel.' }
      },
      required: ['owner', 'repo', 'title', 'body', 'category']
    },
    run: createDiscussion
  },
  {
    name: 'comment_discussion', toolset: 'discussions', write: true,
    description: 'Add a comment (or reply) to a discussion (GraphQL). Side effect: posts a comment.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: ownerProp, repo: repoProp,
        discussion_number: { type: 'integer', minimum: 1, description: 'Discussion number.' },
        body: { type: 'string', description: 'Comment body (Markdown).' },
        reply_to_id: { type: 'string', description: 'Optional comment id to reply to.' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel.' }
      },
      required: ['owner', 'repo', 'discussion_number', 'body']
    },
    run: commentDiscussion
  },

  // ---- projects (read-only)
  {
    name: 'list_projects', toolset: 'projects', write: false,
    description: 'List GitHub Projects (v2) for a repository or organization. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Organization login (or repository owner when repo is given).' },
        repo: { type: 'string', description: 'Optional repository name; omit to list organization projects.' },
        first: { type: 'integer', minimum: 1, maximum: 100, description: 'Maximum projects to return (default 20).' }
      },
      required: ['owner']
    },
    run: listProjects
  },

  // ---- security (read-only)
  {
    name: 'list_code_scanning_alerts', toolset: 'security', write: false,
    description: 'List code scanning alerts for a repository. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: ownerProp, repo: repoProp,
        state: { type: 'string', enum: ['open', 'dismissed', 'fixed'], description: 'Alert state filter.' },
        severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low', 'warning', 'note', 'error'], description: 'Severity filter.' },
        tool_name: { type: 'string', description: 'Filter by tool name.' },
        ref: { type: 'string', description: 'Filter by git ref.' },
        ...pagingSchema
      },
      required: ['owner', 'repo']
    },
    run: listCodeScanningAlerts
  },
  {
    name: 'list_secret_scanning_alerts', toolset: 'security', write: false,
    description: 'List secret scanning alerts for a repository. Read-only (secret values are never returned).',
    inputSchema: {
      type: 'object',
      properties: {
        owner: ownerProp, repo: repoProp,
        state: { type: 'string', enum: ['open', 'resolved'], description: 'Alert state filter.' },
        secret_type: { type: 'string', description: 'Filter by secret type.' },
        resolution: { type: 'string', enum: ['false_positive', 'wont_fix', 'revoked', 'used_in_tests'], description: 'Resolution filter.' },
        ...pagingSchema
      },
      required: ['owner', 'repo']
    },
    run: listSecretScanningAlerts
  },
  {
    name: 'list_dependabot_alerts', toolset: 'security', write: false,
    description: 'List Dependabot vulnerability alerts for a repository. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: ownerProp, repo: repoProp,
        state: { type: 'string', enum: ['open', 'dismissed', 'fixed', 'auto_dismissed'], description: 'Alert state filter.' },
        severity: { type: 'string', enum: ['low', 'medium', 'high', 'critical'], description: 'Severity filter.' },
        ecosystem: { type: 'string', description: 'Ecosystem filter (e.g. npm, pip).' },
        package: { type: 'string', description: 'Package name filter.' },
        ...pagingSchema
      },
      required: ['owner', 'repo']
    },
    run: listDependabotAlerts
  }
]
