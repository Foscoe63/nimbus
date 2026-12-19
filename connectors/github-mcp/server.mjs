#!/usr/bin/env node
// Nimbus bundled GitHub MCP server.
// Dependency-free Node stdio MCP server: newline-delimited JSON-RPC 2.0 on stdin/stdout.
// Logs go to stderr only. Token comes from GITHUB_TOKEN / GITHUB_PERSONAL_ACCESS_TOKEN / GH_TOKEN.
import { createInterface } from 'node:readline'

const SERVER_NAME = 'nimbus-github'
const SERVER_VERSION = '1.0.0'
const PROTOCOL_VERSION = '2024-11-05'
const API_VERSION = '2022-11-28'
const DEFAULT_API_BASE = 'https://api.github.com'
const REQUEST_TIMEOUT_MS = 30000

function log(...parts) {
  try { process.stderr.write('[github-mcp] ' + parts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p))).join(' ') + '\n') } catch { /* ignore */ }
}

function apiBase() {
  const raw = (process.env.GITHUB_API_BASE || '').trim() || DEFAULT_API_BASE
  return raw.replace(/\/+$/, '')
}

function getToken() {
  for (const key of ['GITHUB_TOKEN', 'GITHUB_PERSONAL_ACCESS_TOKEN', 'GH_TOKEN']) {
    const v = (process.env[key] || '').trim()
    if (v && v !== 'YOUR_GITHUB_TOKEN') return v
  }
  return ''
}

const MISSING_TOKEN_MSG =
  'GitHub token is missing. Open Settings → Plugins → Connectors, edit the GitHub server, and set GITHUB_TOKEN (or GITHUB_PERSONAL_ACCESS_TOKEN / GH_TOKEN) in Environment variables. ' +
  'Create a fine-grained personal access token at https://github.com/settings/personal-access-tokens/new (repository contents/issues/pull requests as needed), then reconnect the server.'

function redact(text, token) {
  let s = String(text ?? '')
  if (token) s = s.split(token).join('[redacted]')
  s = s.replace(/Bearer\s+[A-Za-z0-9._~+/-]{8,}=*/gi, 'Bearer [redacted]')
  return s
}

// ------------------------------------------------------------------ validation helpers
function needString(args, key) {
  const v = args ? args[key] : undefined
  if (typeof v !== 'string' || !v.trim()) throw new Error('Missing required string argument "' + key + '".')
  return v.trim()
}

function optString(args, key) {
  const v = args ? args[key] : undefined
  if (v === undefined || v === null) return undefined
  if (typeof v !== 'string') throw new Error('Argument "' + key + '" must be a string.')
  const t = v.trim()
  return t || undefined
}

function optInt(args, key, def, min, max) {
  const v = args ? args[key] : undefined
  if (v === undefined || v === null || v === '') return def
  let n = NaN
  if (typeof v === 'number') n = v
  else if (typeof v === 'string' && /^-?\d+$/.test(v.trim())) n = Number(v.trim())
  if (!Number.isInteger(n)) throw new Error('Argument "' + key + '" must be an integer.')
  if (n < min || n > max) throw new Error('Argument "' + key + '" must be between ' + min + ' and ' + max + '.')
  return n
}

function needInt(args, key, min) {
  const v = args ? args[key] : undefined
  if (v === undefined || v === null || v === '') throw new Error('Missing required integer argument "' + key + '".')
  const n = optInt(args, key, undefined, min, 2147483647)
  return n
}

function optBool(args, key) {
  const v = args ? args[key] : undefined
  if (v === undefined || v === null || v === '') return undefined
  if (typeof v === 'boolean') return v
  if (v === 'true') return true
  if (v === 'false') return false
  throw new Error('Argument "' + key + '" must be a boolean.')
}

function optEnum(args, key, values) {
  const v = optString(args, key)
  if (v === undefined) return undefined
  const low = v.toLowerCase()
  if (!values.includes(low)) throw new Error('Argument "' + key + '" must be one of: ' + values.join(', ') + '.')
  return low
}

function optList(args, key) {
  const v = args ? args[key] : undefined
  if (v === undefined || v === null || v === '') return undefined
  if (typeof v === 'string') return v.split(',').map((s) => s.trim()).filter(Boolean)
  if (Array.isArray(v) && v.every((x) => typeof x === 'string')) return v.map((s) => s.trim()).filter(Boolean)
  throw new Error('Argument "' + key + '" must be an array of strings.')
}

const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/
const REPO_RE = /^[A-Za-z0-9._-]{1,100}$/

function ownerRepo(args) {
  const owner = needString(args, 'owner')
  const repo = needString(args, 'repo')
  if (!OWNER_RE.test(owner)) throw new Error('Invalid GitHub owner "' + owner + '": use letters, digits or hyphens, at most 39 characters, no leading/trailing hyphen.')
  if (!REPO_RE.test(repo) || repo === '.' || repo === '..') throw new Error('Invalid GitHub repository name "' + repo + '": use letters, digits, ".", "_" or "-".')
  return { owner, repo }
}

function validateRef(ref) {
  if (!ref) return ref
  if (!/^[^\s\u0000-\u001f~^:?*\[\\]+$/.test(ref) || ref.includes('..')) throw new Error('Invalid git ref "' + ref + '".')
  return ref
}

function encodePath(p) {
  const clean = String(p).replace(/^\/+|\/+$/g, '')
  if (!clean) throw new Error('Path must not be empty.')
  const segs = clean.split('/')
  for (const s of segs) {
    if (!s || s === '.' || s === '..') throw new Error('Invalid path "' + p + '": path segments cannot be empty, "." or "..".')
  }
  return segs.map((s) => encodeURIComponent(s)).join('/')
}

function pageParams(args, defaultSize) {
  return {
    per_page: optInt(args, 'per_page', defaultSize || 10, 1, 100),
    page: optInt(args, 'page', 1, 1, 1000000)
  }
}

function buildQuery(query) {
  if (!query) return ''
  const usp = new URLSearchParams()
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null || v === '') continue
    usp.set(k, String(v))
  }
  const s = usp.toString()
  return s ? '?' + s : ''
}

// ------------------------------------------------------------------ HTTP
async function gh(pathname, opts) {
  const options = opts || {}
  const token = getToken()
  if (!token) throw new Error(MISSING_TOKEN_MSG)
  const url = apiBase() + pathname + buildQuery(options.query)
  const headers = {
    Authorization: 'Bearer ' + token,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': API_VERSION,
    'User-Agent': 'nimbus-github-mcp/' + SERVER_VERSION
  }
  let body
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(options.body)
  }
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), REQUEST_TIMEOUT_MS)
  if (timer.unref) timer.unref()
  let res
  try {
    res = await fetch(url, { method: options.method || 'GET', headers, body, signal: ac.signal })
  } catch (e) {
    const msg = e && e.name === 'AbortError' ? 'request timed out after ' + REQUEST_TIMEOUT_MS + 'ms' : (e && e.message) || String(e)
    throw new Error(redact('GitHub request failed (' + (options.method || 'GET') + ' ' + pathname + '): ' + msg, token))
  } finally {
    clearTimeout(timer)
  }
  const text = await res.text().catch(() => '')
  if (!res.ok) {
    let detail = text
    try {
      const j = JSON.parse(text)
      if (j && typeof j === 'object') {
        detail = j.message || text
        if (Array.isArray(j.errors) && j.errors.length) {
          const extra = j.errors.map((x) => (typeof x === 'string' ? x : x && (x.message || x.code || x.field) ? [x.field, x.code, x.message].filter(Boolean).join(': ') : '')).filter(Boolean).join('; ')
          if (extra) detail += ' (' + extra + ')'
        }
        if (j.documentation_url) detail += ' — ' + j.documentation_url
      }
    } catch { /* keep raw text */ }
    if (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0') {
      const reset = Number(res.headers.get('x-ratelimit-reset'))
      if (Number.isFinite(reset) && reset > 0) detail += ' (rate limit exceeded; resets at ' + new Date(reset * 1000).toISOString() + ')'
    }
    detail = String(detail || res.statusText || 'request failed').slice(0, 800)
    throw new Error(redact('GitHub API ' + res.status + ' ' + res.statusText + ': ' + detail, token))
  }
  if (res.status === 204 || !text.trim()) return null
  const ct = res.headers.get('content-type') || ''
  if (ct.includes('json') || /^[\s]*[\[{]/.test(text)) {
    try { return JSON.parse(text) } catch { return text }
  }
  return text
}

// ------------------------------------------------------------------ formatting helpers
function truncate(s, max) {
  if (typeof s !== 'string') return s === undefined || s === null ? null : s
  if (s.length <= max) return s
  return s.slice(0, max) + '\n… [truncated ' + (s.length - max) + ' chars]'
}

function userOf(u) {
  return u && typeof u === 'object' ? { login: u.login || null, html_url: u.html_url || null } : null
}

function labelNames(ls) {
  if (!Array.isArray(ls)) return []
  return ls.map((l) => (typeof l === 'string' ? l : l && l.name)).filter(Boolean)
}

function repoFromUrl(u) {
  if (typeof u !== 'string') return null
  const m = /repos\/([^/]+\/[^/]+)$/.exec(u)
  return m ? m[1] : null
}

function mapIssue(i) {
  return {
    number: i.number,
    title: i.title,
    state: i.state,
    html_url: i.html_url,
    user: userOf(i.user),
    labels: labelNames(i.labels),
    comments: i.comments,
    created_at: i.created_at,
    updated_at: i.updated_at,
    closed_at: i.closed_at || null,
    is_pull_request: Boolean(i.pull_request),
    ...(i.body !== undefined ? { body: truncate(i.body || '', 8000) } : {})
  }
}

function mapPull(p) {
  return {
    number: p.number,
    title: p.title,
    state: p.state,
    draft: Boolean(p.draft),
    merged: p.merged === undefined ? undefined : Boolean(p.merged),
    user: userOf(p.user),
    labels: labelNames(p.labels),
    head: p.head ? { ref: p.head.ref, sha: p.head.sha, label: p.head.label } : null,
    base: p.base ? { ref: p.base.ref, sha: p.base.sha, label: p.base.label } : null,
    html_url: p.html_url,
    created_at: p.created_at,
    updated_at: p.updated_at,
    closed_at: p.closed_at || null,
    merged_at: p.merged_at || null,
    comments: p.comments,
    commits: p.commits,
    additions: p.additions,
    deletions: p.deletions,
    changed_files: p.changed_files
  }
}

// ------------------------------------------------------------------ tools
async function searchRepositories(a) {
  const q = needString(a, 'q')
  const data = await gh('/search/repositories', {
    query: {
      q,
      sort: optEnum(a, 'sort', ['stars', 'forks', 'help-wanted-issues', 'updated']),
      order: optEnum(a, 'order', ['asc', 'desc']),
      ...pageParams(a, 10)
    }
  })
  return {
    total_count: data.total_count,
    incomplete_results: Boolean(data.incomplete_results),
    items: (data.items || []).map((r) => ({
      full_name: r.full_name,
      description: r.description,
      html_url: r.html_url,
      stars: r.stargazers_count,
      forks: r.forks_count,
      open_issues: r.open_issues_count,
      language: r.language,
      private: r.private,
      archived: r.archived,
      updated_at: r.updated_at
    }))
  }
}

async function searchCode(a) {
  const q = needString(a, 'q')
  const data = await gh('/search/code', {
    query: {
      q,
      sort: optEnum(a, 'sort', ['indexed']),
      order: optEnum(a, 'order', ['asc', 'desc']),
      ...pageParams(a, 10)
    }
  })
  return {
    total_count: data.total_count,
    incomplete_results: Boolean(data.incomplete_results),
    items: (data.items || []).map((i) => ({
      repository: i.repository && i.repository.full_name ? i.repository.full_name : null,
      path: i.path,
      sha: i.sha,
      html_url: i.html_url,
      ...(Array.isArray(i.text_matches) ? { text_matches: i.text_matches.map((m) => m && m.fragment).filter(Boolean).slice(0, 5) } : {})
    }))
  }
}

async function searchIssues(a) {
  const q = needString(a, 'q')
  const data = await gh('/search/issues', {
    query: {
      q,
      sort: optEnum(a, 'sort', ['comments', 'reactions', 'created', 'updated']),
      order: optEnum(a, 'order', ['asc', 'desc']),
      ...pageParams(a, 10)
    }
  })
  return {
    total_count: data.total_count,
    incomplete_results: Boolean(data.incomplete_results),
    items: (data.items || []).map((i) => ({
      number: i.number,
      title: i.title,
      state: i.state,
      html_url: i.html_url,
      repository: repoFromUrl(i.repository_url),
      user: userOf(i.user),
      labels: labelNames(i.labels),
      comments: i.comments,
      created_at: i.created_at,
      updated_at: i.updated_at,
      is_pull_request: Boolean(i.pull_request)
    }))
  }
}

async function getIssue(a) {
  const { owner, repo } = ownerRepo(a)
  const n = needInt(a, 'issue_number', 1)
  const i = await gh('/repos/' + owner + '/' + repo + '/issues/' + n)
  return mapIssue(i)
}

async function listIssues(a) {
  const { owner, repo } = ownerRepo(a)
  const data = await gh('/repos/' + owner + '/' + repo + '/issues', {
    query: {
      state: optEnum(a, 'state', ['open', 'closed', 'all']) || 'open',
      labels: optList(a, 'labels') ? optList(a, 'labels').join(',') : undefined,
      assignee: optString(a, 'assignee'),
      creator: optString(a, 'creator'),
      sort: optEnum(a, 'sort', ['created', 'updated', 'comments']),
      direction: optEnum(a, 'direction', ['asc', 'desc']),
      since: optString(a, 'since'),
      ...pageParams(a, 20)
    }
  })
  return { repository: owner + '/' + repo, count: Array.isArray(data) ? data.length : 0, issues: (Array.isArray(data) ? data : []).map(mapIssue) }
}

async function createIssue(a) {
  const { owner, repo } = ownerRepo(a)
  const title = needString(a, 'title')
  const body = { title }
  const text = optString(a, 'body')
  if (text !== undefined) body.body = text
  const labels = optList(a, 'labels')
  if (labels && labels.length) body.labels = labels
  const assignees = optList(a, 'assignees')
  if (assignees && assignees.length) body.assignees = assignees
  const milestone = optInt(a, 'milestone', undefined, 1, 2147483647)
  if (milestone !== undefined) body.milestone = milestone
  const i = await gh('/repos/' + owner + '/' + repo + '/issues', { method: 'POST', body })
  return mapIssue(i)
}

async function commentIssue(a) {
  const { owner, repo } = ownerRepo(a)
  const n = needInt(a, 'issue_number', 1)
  const body = needString(a, 'body')
  const c = await gh('/repos/' + owner + '/' + repo + '/issues/' + n + '/comments', { method: 'POST', body: { body } })
  return { id: c.id, html_url: c.html_url, created_at: c.created_at, user: userOf(c.user), body: truncate(c.body || '', 8000) }
}

async function listPullRequests(a) {
  const { owner, repo } = ownerRepo(a)
  const data = await gh('/repos/' + owner + '/' + repo + '/pulls', {
    query: {
      state: optEnum(a, 'state', ['open', 'closed', 'all']) || 'open',
      head: optString(a, 'head'),
      base: optString(a, 'base'),
      sort: optEnum(a, 'sort', ['created', 'updated', 'popularity', 'long-running']),
      direction: optEnum(a, 'direction', ['asc', 'desc']),
      ...pageParams(a, 20)
    }
  })
  return { repository: owner + '/' + repo, count: Array.isArray(data) ? data.length : 0, pull_requests: (Array.isArray(data) ? data : []).map(mapPull) }
}

async function getPullRequest(a) {
  const { owner, repo } = ownerRepo(a)
  const n = needInt(a, 'pull_number', 1)
  const p = await gh('/repos/' + owner + '/' + repo + '/pulls/' + n)
  const out = mapPull(p)
  out.body = truncate(p.body || '', 12000)
  out.mergeable = p.mergeable
  out.mergeable_state = p.mergeable_state
  out.requested_reviewers = Array.isArray(p.requested_reviewers) ? p.requested_reviewers.map((r) => r.login).filter(Boolean) : []
  out.review_comments = p.review_comments
  return out
}

async function listCommits(a) {
  const { owner, repo } = ownerRepo(a)
  const sha = optString(a, 'sha')
  if (sha) validateRef(sha)
  const filePath = optString(a, 'path')
  const data = await gh('/repos/' + owner + '/' + repo + '/commits', {
    query: {
      sha,
      path: filePath,
      author: optString(a, 'author'),
      committer: optString(a, 'committer'),
      since: optString(a, 'since'),
      until: optString(a, 'until'),
      ...pageParams(a, 20)
    }
  })
  const list = Array.isArray(data) ? data : []
  return {
    repository: owner + '/' + repo,
    count: list.length,
    commits: list.map((c) => {
      const info = c.commit || {}
      const msg = typeof info.message === 'string' ? info.message : ''
      return {
        sha: c.sha,
        message: truncate(msg.split('\n')[0], 300),
        author: info.author ? { name: info.author.name, email: info.author.email, date: info.author.date } : null,
        committer: info.committer ? { name: info.committer.name, email: info.committer.email, date: info.committer.date } : null,
        github_author: c.author ? c.author.login : null,
        html_url: c.html_url
      }
    })
  }
}

async function getFileContents(a) {
  const { owner, repo } = ownerRepo(a)
  const rawPath = needString(a, 'path')
  const ref = optString(a, 'ref')
  if (ref) validateRef(ref)
  const pathEnc = encodePath(rawPath)
  const data = await gh('/repos/' + owner + '/' + repo + '/contents/' + pathEnc, { query: { ref } })
  if (Array.isArray(data)) {
    return {
      type: 'dir',
      path: rawPath,
      count: data.length,
      entries: data.map((e) => ({ name: e.name, path: e.path, type: e.type, size: e.size, sha: e.sha }))
    }
  }
  if (!data || typeof data !== 'object') throw new Error('Unexpected response from GitHub contents API.')
  if (data.type && data.type !== 'file') {
    return { type: data.type, name: data.name, path: data.path, sha: data.sha, size: data.size, target: data.target, submodule_git_url: data.submodule_git_url }
  }
  const raw = typeof data.content === 'string' ? data.content : ''
  let decoded = ''
  let binary = false
  let truncated = false
  if (raw) {
    const buf = Buffer.from(raw.replace(/\s+/g, ''), 'base64')
    if (buf.includes(0)) binary = true
    else {
      decoded = buf.toString('utf8')
      if (decoded.length > 100000) { decoded = decoded.slice(0, 100000); truncated = true }
    }
  }
  return {
    type: 'file',
    name: data.name,
    path: data.path,
    sha: data.sha,
    size: data.size,
    html_url: data.html_url,
    download_url: data.download_url || null,
    ...(binary ? { binary: true } : { content: decoded, truncated })
  }
}

async function listBranches(a) {
  const { owner, repo } = ownerRepo(a)
  const prot = optBool(a, 'protected')
  const data = await gh('/repos/' + owner + '/' + repo + '/branches', {
    query: { protected: prot === undefined ? undefined : String(prot), ...pageParams(a, 30) }
  })
  return {
    repository: owner + '/' + repo,
    count: Array.isArray(data) ? data.length : 0,
    branches: (Array.isArray(data) ? data : []).map((b) => ({ name: b.name, protected: Boolean(b.protected), commit_sha: b.commit && b.commit.sha }))
  }
}

async function getAuthenticatedUser() {
  const u = await gh('/user')
  return {
    login: u.login,
    id: u.id,
    name: u.name || null,
    email: u.email || null,
    html_url: u.html_url,
    avatar_url: u.avatar_url,
    company: u.company || null,
    blog: u.blog || null,
    location: u.location || null,
    bio: u.bio || null,
    public_repos: u.public_repos,
    followers: u.followers,
    following: u.following,
    created_at: u.created_at,
    plan: u.plan && u.plan.name ? u.plan.name : null
  }
}

// ------------------------------------------------------------------ schemas
const pagingSchema = {
  per_page: { type: 'integer', minimum: 1, maximum: 100, description: 'Results per page (1-100, default depends on the tool).' },
  page: { type: 'integer', minimum: 1, description: 'Page number (1-based).' }
}

const TOOLS = [
  {
    name: 'search_repositories',
    description: 'Search GitHub repositories by query (GitHub search syntax, e.g. "language:typescript stars:>500").',
    inputSchema: {
      type: 'object',
      properties: {
        q: { type: 'string', description: 'GitHub repository search query.' },
        sort: { type: 'string', enum: ['stars', 'forks', 'help-wanted-issues', 'updated'], description: 'Sort field.' },
        order: { type: 'string', enum: ['asc', 'desc'], description: 'Sort order.' },
        ...pagingSchema
      },
      required: ['q']
    }
  },
  {
    name: 'search_code',
    description: 'Search code across GitHub repositories (requires a token with code search access).',
    inputSchema: {
      type: 'object',
      properties: {
        q: { type: 'string', description: 'GitHub code search query (e.g. "repo:owner/name filename:foo.ts term").' },
        sort: { type: 'string', enum: ['indexed'], description: 'Sort field.' },
        order: { type: 'string', enum: ['asc', 'desc'], description: 'Sort order.' },
        ...pagingSchema
      },
      required: ['q']
    }
  },
  {
    name: 'search_issues',
    description: 'Search issues and pull requests on GitHub using the issues search syntax.',
    inputSchema: {
      type: 'object',
      properties: {
        q: { type: 'string', description: 'GitHub issues search query (e.g. "repo:owner/name is:open bug").' },
        sort: { type: 'string', enum: ['comments', 'reactions', 'created', 'updated'], description: 'Sort field.' },
        order: { type: 'string', enum: ['asc', 'desc'], description: 'Sort order.' },
        ...pagingSchema
      },
      required: ['q']
    }
  },
  {
    name: 'get_issue',
    description: 'Get a single issue by owner, repository and issue number.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Repository owner (user or organization).' },
        repo: { type: 'string', description: 'Repository name.' },
        issue_number: { type: 'integer', minimum: 1, description: 'Issue or pull request number.' }
      },
      required: ['owner', 'repo', 'issue_number']
    }
  },
  {
    name: 'list_issues',
    description: 'List issues in a repository (GitHub also returns pull requests; they are flagged is_pull_request).',
    inputSchema: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Repository owner.' },
        repo: { type: 'string', description: 'Repository name.' },
        state: { type: 'string', enum: ['open', 'closed', 'all'], description: 'Issue state (default open).' },
        labels: { type: 'array', items: { type: 'string' }, description: 'Only issues with all of these labels.' },
        assignee: { type: 'string', description: 'Filter by assignee login.' },
        creator: { type: 'string', description: 'Filter by creator login.' },
        sort: { type: 'string', enum: ['created', 'updated', 'comments'], description: 'Sort field.' },
        direction: { type: 'string', enum: ['asc', 'desc'], description: 'Sort direction.' },
        since: { type: 'string', description: 'Only issues updated after this ISO 8601 timestamp.' },
        ...pagingSchema
      },
      required: ['owner', 'repo']
    }
  },
  {
    name: 'create_issue',
    description: 'Create a new issue in a repository. Side effect: writes to GitHub.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Repository owner.' },
        repo: { type: 'string', description: 'Repository name.' },
        title: { type: 'string', description: 'Issue title.' },
        body: { type: 'string', description: 'Issue body (Markdown).' },
        labels: { type: 'array', items: { type: 'string' }, description: 'Labels to apply.' },
        assignees: { type: 'array', items: { type: 'string' }, description: 'Logins to assign.' },
        milestone: { type: 'integer', minimum: 1, description: 'Milestone number.' }
      },
      required: ['owner', 'repo', 'title']
    }
  },
  {
    name: 'comment_issue',
    description: 'Add a comment to an issue or pull request. Side effect: posts a comment on GitHub.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Repository owner.' },
        repo: { type: 'string', description: 'Repository name.' },
        issue_number: { type: 'integer', minimum: 1, description: 'Issue or pull request number.' },
        body: { type: 'string', description: 'Comment body (Markdown).' }
      },
      required: ['owner', 'repo', 'issue_number', 'body']
    }
  },
  {
    name: 'list_pull_requests',
    description: 'List pull requests in a repository.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Repository owner.' },
        repo: { type: 'string', description: 'Repository name.' },
        state: { type: 'string', enum: ['open', 'closed', 'all'], description: 'Pull request state (default open).' },
        head: { type: 'string', description: 'Filter by head branch ("user:branch" or "org:branch").' },
        base: { type: 'string', description: 'Filter by base branch.' },
        sort: { type: 'string', enum: ['created', 'updated', 'popularity', 'long-running'], description: 'Sort field.' },
        direction: { type: 'string', enum: ['asc', 'desc'], description: 'Sort direction.' },
        ...pagingSchema
      },
      required: ['owner', 'repo']
    }
  },
  {
    name: 'get_pull_request',
    description: 'Get details for a single pull request.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Repository owner.' },
        repo: { type: 'string', description: 'Repository name.' },
        pull_number: { type: 'integer', minimum: 1, description: 'Pull request number.' }
      },
      required: ['owner', 'repo', 'pull_number']
    }
  },
  {
    name: 'list_commits',
    description: 'List commits in a repository, optionally filtered by branch/tag, path, author or date range.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Repository owner.' },
        repo: { type: 'string', description: 'Repository name.' },
        sha: { type: 'string', description: 'Branch name, tag or commit SHA to start from.' },
        path: { type: 'string', description: 'Only commits affecting this file path.' },
        author: { type: 'string', description: 'GitHub login or email of the author.' },
        committer: { type: 'string', description: 'GitHub login or email of the committer.' },
        since: { type: 'string', description: 'Only commits after this ISO 8601 timestamp.' },
        until: { type: 'string', description: 'Only commits before this ISO 8601 timestamp.' },
        ...pagingSchema
      },
      required: ['owner', 'repo']
    }
  },
  {
    name: 'get_file_contents',
    description: 'Read a file (decoded text) or list a directory at a path in a repository.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Repository owner.' },
        repo: { type: 'string', description: 'Repository name.' },
        path: { type: 'string', description: 'File or directory path in the repository.' },
        ref: { type: 'string', description: 'Optional branch, tag or commit SHA.' }
      },
      required: ['owner', 'repo', 'path']
    }
  },
  {
    name: 'list_branches',
    description: 'List branches in a repository.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Repository owner.' },
        repo: { type: 'string', description: 'Repository name.' },
        protected: { type: 'boolean', description: 'Only protected branches when true.' },
        ...pagingSchema
      },
      required: ['owner', 'repo']
    }
  },
  {
    name: 'get_authenticated_user',
    description: 'Get the GitHub user the configured token belongs to (use to verify the token).',
    inputSchema: { type: 'object', properties: {} }
  }
]

const HANDLERS = {
  search_repositories: searchRepositories,
  search_code: searchCode,
  search_issues: searchIssues,
  get_issue: getIssue,
  list_issues: listIssues,
  create_issue: createIssue,
  comment_issue: commentIssue,
  list_pull_requests: listPullRequests,
  get_pull_request: getPullRequest,
  list_commits: listCommits,
  get_file_contents: getFileContents,
  list_branches: listBranches,
  get_authenticated_user: getAuthenticatedUser
}

// ------------------------------------------------------------------ JSON-RPC
function ok(id, result) { return { jsonrpc: '2.0', id, result } }
function err(id, code, message) { return { jsonrpc: '2.0', id: id === undefined ? null : id, error: { code, message } } }
function send(obj) {
  try { process.stdout.write(JSON.stringify(obj) + '\n') } catch (e) { log('stdout write failed:', (e && e.message) || String(e)) }
}

async function handleMessage(msg) {
  if (msg === null || typeof msg !== 'object' || Array.isArray(msg)) return err(null, -32600, 'Invalid Request')
  const hasId = Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== undefined
  const id = hasId ? msg.id : null
  const method = msg.method
  if (typeof method !== 'string') return err(hasId ? id : null, -32600, 'Invalid Request: method must be a string')
  if (!hasId) return null // notifications (initialized, cancelled, …) get no response
  const params = msg.params && typeof msg.params === 'object' ? msg.params : {}
  try {
    if (method === 'initialize') {
      const requested = typeof params.protocolVersion === 'string' && params.protocolVersion ? params.protocolVersion : PROTOCOL_VERSION
      return ok(id, {
        protocolVersion: requested,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        instructions: 'GitHub connector tools. Provide a repository token via GITHUB_TOKEN (or GITHUB_PERSONAL_ACCESS_TOKEN / GH_TOKEN). Use get_authenticated_user to verify the token.'
      })
    }
    if (method === 'ping') return ok(id, {})
    if (method === 'tools/list') return ok(id, { tools: TOOLS })
    if (method === 'tools/call') {
      const name = params.name
      if (typeof name !== 'string' || !name) return err(id, -32602, 'Invalid params: tool name is required')
      const handler = Object.prototype.hasOwnProperty.call(HANDLERS, name) ? HANDLERS[name] : null
      if (!handler) return err(id, -32602, 'Unknown tool: ' + name)
      const args = params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments) ? params.arguments : {}
      try {
        const result = await handler(args)
        return ok(id, { content: [{ type: 'text', text: redact(JSON.stringify(result), getToken()) }] })
      } catch (e) {
        const msgText = redact((e && e.message) || String(e), getToken())
        return ok(id, { content: [{ type: 'text', text: msgText }], isError: true })
      }
    }
    return err(id, -32601, 'Method not found: ' + method)
  } catch (e) {
    return err(id, -32603, 'Internal error: ' + redact((e && e.message) || String(e), getToken()))
  }
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', (line) => {
  const t = line.trim()
  if (!t) return
  let msg
  try {
    msg = JSON.parse(t)
  } catch {
    send(err(null, -32700, 'Parse error: invalid JSON'))
    return
  }
  handleMessage(msg).then(
    (res) => { if (res) send(res) },
    (e) => { send(err(msg && msg.id !== undefined ? msg.id : null, -32603, 'Internal error: ' + redact((e && e.message) || String(e), getToken()))) }
  )
})
rl.on('close', () => { /* in-flight responses still flush before the event loop empties */ })
process.on('uncaughtException', (e) => { log('uncaught exception:', (e && e.stack) || String(e)) })
process.on('unhandledRejection', (e) => { log('unhandled rejection:', (e && e.stack) || String(e)) })
process.on('SIGTERM', () => process.exit(0))
process.on('SIGINT', () => process.exit(0))
