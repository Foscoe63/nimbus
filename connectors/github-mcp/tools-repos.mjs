// Core/auth, repositories, users and issues tools for the GitHub MCP server.
import {
  SERVER_NAME, SERVER_VERSION, activeToolsets, isReadOnly, lockdown, apiBase, lockedFullNameAllowed,
  enforceLockedQuery, checkLockedSearchRepositories, envToken, getToken, tokenSource, tokenCachePath,
  oauthDeviceStart, oauthDeviceComplete, oauthSignOut, MISSING_TOKEN_MSG,
  needString, optString, optInt, needInt, optBool, optEnum, optList, ownerRepo, validateRef, encodePath,
  pageParams, gh, truncate, userOf, labelNames, repoFromUrl, mapRepo, mapIssue, mapComment, cancelledWrite,
  ownerProp, repoProp, pagingSchema, refProp
} from './common.mjs'

// ------------------------------------------------------------------ core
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

async function authStatus() {
  const lock = (() => { try { return lockdown() } catch (e) { return { error: e.message } } })()
  const token = await getToken()
  const base = {
    server: SERVER_NAME + ' ' + SERVER_VERSION,
    authenticated: Boolean(token),
    token_source: tokenSource(),
    token_cache_path: tokenCachePath(),
    api_base: apiBase(),
    toolsets: Array.from(activeToolsets()),
    read_only: isReadOnly(),
    lockdown: lock ? (lock.error ? { invalid: lock.error } : { owner: lock.owner, repo: lock.repo }) : null
  }
  if (!token) return { ...base, hint: MISSING_TOKEN_MSG }
  try {
    const u = await gh('/user')
    return { ...base, user: { login: u.login, name: u.name || null, html_url: u.html_url || null }, hint: 'Authenticated. Use get_authenticated_user for full profile details.' }
  } catch (e) {
    return { ...base, authenticated: false, error: (e && e.message) || String(e), hint: 'Token check failed — update GITHUB_TOKEN, run "gh auth login", or reconnect the server.' }
  }
}

// ------------------------------------------------------------------ repositories
async function searchRepositories(a) {
  const q = needString(a, 'q')
  checkLockedSearchRepositories(q)
  const data = await gh('/search/repositories', {
    query: {
      q,
      sort: optEnum(a, 'sort', ['stars', 'forks', 'help-wanted-issues', 'updated']),
      order: optEnum(a, 'order', ['asc', 'desc']),
      ...pageParams(a, 10)
    }
  })
  let items = (data.items || []).map((r) => ({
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
  let total = data.total_count
  const lock = lockdown()
  if (lock) {
    items = items.filter((i) => lockedFullNameAllowed(i.full_name))
    total = items.length
  }
  return { total_count: total, incomplete_results: Boolean(data.incomplete_results), items }
}

async function searchCode(a) {
  const q = enforceLockedQuery(needString(a, 'q'))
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

async function getCommit(a) {
  const { owner, repo } = ownerRepo(a)
  const ref = validateRef(needString(a, 'ref'))
  const c = await gh('/repos/' + owner + '/' + repo + '/commits/' + encodeURIComponent(ref))
  const info = c.commit || {}
  return {
    repository: owner + '/' + repo,
    sha: c.sha,
    html_url: c.html_url || null,
    message: truncate(typeof info.message === 'string' ? info.message : '', 8000),
    author: info.author ? { name: info.author.name, email: info.author.email, date: info.author.date } : null,
    committer: info.committer ? { name: info.committer.name, email: info.committer.email, date: info.committer.date } : null,
    stats: info.stats || c.stats || undefined,
    parents: Array.isArray(c.parents) ? c.parents.map((p) => ({ sha: p.sha, html_url: p.html_url })) : [],
    files: Array.isArray(c.files) ? c.files.slice(0, 100).map((f) => ({
      filename: f.filename,
      status: f.status,
      additions: f.additions,
      deletions: f.deletions,
      changes: f.changes,
      patch: f.patch ? truncate(f.patch, 2000) : undefined
    })) : []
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

async function createOrUpdateFile(a) {
  if (a.confirm === false) return cancelledWrite()
  const { owner, repo } = ownerRepo(a)
  const filePath = needString(a, 'path')
  const message = needString(a, 'message')
  if (typeof a.content !== 'string') throw new Error('Missing required string argument "content".')
  const body = { message, content: Buffer.from(a.content, 'utf8').toString('base64') }
  const branch = optString(a, 'branch')
  if (branch) { validateRef(branch); body.branch = branch }
  const sha = optString(a, 'sha')
  if (sha) body.sha = sha
  const data = await gh('/repos/' + owner + '/' + repo + '/contents/' + encodePath(filePath), { method: 'PUT', body })
  return {
    repository: owner + '/' + repo,
    path: filePath,
    content: data && data.content ? { path: data.content.path, sha: data.content.sha, html_url: data.content.html_url || null } : null,
    commit: data && data.commit ? { sha: data.commit.sha, html_url: data.commit.html_url || null, message: data.commit.message || null } : null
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

async function getBranch(a) {
  const { owner, repo } = ownerRepo(a)
  const branch = validateRef(needString(a, 'branch'))
  const b = await gh('/repos/' + owner + '/' + repo + '/branches/' + encodeURIComponent(branch))
  const c = b.commit || {}
  return {
    repository: owner + '/' + repo,
    name: b.name,
    protected: Boolean(b.protected),
    commit_sha: c.sha || null,
    commit_message: c.commit && typeof c.commit.message === 'string' ? truncate(c.commit.message.split('\n')[0], 300) : null,
    commit_author: c.commit && c.commit.author ? { name: c.commit.author.name, email: c.commit.author.email, date: c.commit.author.date } : null,
    html_url: c.html_url || null
  }
}

async function createBranch(a) {
  if (a.confirm === false) return cancelledWrite()
  const { owner, repo } = ownerRepo(a)
  const branch = validateRef(needString(a, 'branch'))
  const sha = validateRef(needString(a, 'sha'))
  const data = await gh('/repos/' + owner + '/' + repo + '/git/refs', {
    method: 'POST',
    body: { ref: 'refs/heads/' + branch, sha }
  })
  return {
    repository: owner + '/' + repo,
    created: true,
    ref: data && data.ref ? data.ref : 'refs/heads/' + branch,
    branch,
    sha: data && data.object ? data.object.sha : sha,
    url: data && data.url ? data.url : null
  }
}

async function listTags(a) {
  const { owner, repo } = ownerRepo(a)
  const data = await gh('/repos/' + owner + '/' + repo + '/tags', { query: pageParams(a, 30) })
  return {
    repository: owner + '/' + repo,
    count: Array.isArray(data) ? data.length : 0,
    tags: (Array.isArray(data) ? data : []).map((t) => ({ name: t.name, commit_sha: t.commit && t.commit.sha }))
  }
}

async function getRepository(a) {
  const { owner, repo } = ownerRepo(a)
  const r = await gh('/repos/' + owner + '/' + repo)
  return mapRepo(r)
}

async function listRepositories(a) {
  const owner = optString(a, 'owner')
  const query = {
    type: optEnum(a, 'type', ['all', 'owner', 'public', 'private', 'member', 'sources', 'forks']),
    sort: optEnum(a, 'sort', ['created', 'updated', 'pushed', 'full_name']),
    direction: optEnum(a, 'direction', ['asc', 'desc']),
    ...pageParams(a, 30)
  }
  let endpoint
  if (owner) {
    if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner)) throw new Error('Invalid GitHub owner "' + owner + '".')
    const lock = lockdown()
    if (lock && owner.toLowerCase() !== lock.owner.toLowerCase()) throw new Error('GitHub connector is locked down to ' + lock.owner + '/' + lock.repo + ' (GITHUB_LOCKDOWN); listing repositories for ' + owner + ' is refused.')
    endpoint = '/users/' + owner + '/repos'
  } else {
    query.affiliation = 'owner,collaborator,organization_member'
    endpoint = '/user/repos'
  }
  const data = await gh(endpoint, { query })
  let list = Array.isArray(data) ? data : []
  const lock = lockdown()
  if (lock) list = list.filter((r) => lockedFullNameAllowed(r.full_name))
  return {
    count: list.length,
    repositories: list.map((r) => ({
      full_name: r.full_name,
      description: r.description || null,
      html_url: r.html_url,
      private: Boolean(r.private),
      fork: Boolean(r.fork),
      archived: Boolean(r.archived),
      default_branch: r.default_branch || null,
      stars: r.stargazers_count,
      language: r.language || null,
      updated_at: r.updated_at
    }))
  }
}

async function createRepository(a) {
  if (a.confirm === false) return cancelledWrite()
  if (lockdown()) throw new Error('GitHub connector is locked down to ' + lockdown().owner + '/' + lockdown().repo + ' (GITHUB_LOCKDOWN); creating repositories is refused.')
  const name = needString(a, 'name')
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(name) || name === '.' || name === '..') throw new Error('Invalid GitHub repository name "' + name + '".')
  const body = {
    name,
    description: optString(a, 'description'),
    private: optBool(a, 'private') === true,
    auto_init: optBool(a, 'auto_init') === true
  }
  const gitignore = optString(a, 'gitignore_template')
  if (gitignore) body.gitignore_template = gitignore
  const license = optString(a, 'license_template')
  if (license) body.license_template = license
  const org = optString(a, 'organization')
  let endpoint = '/user/repos'
  if (org) {
    if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(org)) throw new Error('Invalid GitHub organization "' + org + '".')
    endpoint = '/orgs/' + org + '/repos'
  }
  const r = await gh(endpoint, { method: 'POST', body })
  return mapRepo(r)
}

async function forkRepository(a) {
  if (a.confirm === false) return cancelledWrite()
  if (lockdown()) throw new Error('GitHub connector is locked down to ' + lockdown().owner + '/' + lockdown().repo + ' (GITHUB_LOCKDOWN); forking is refused.')
  const { owner, repo } = ownerRepo(a)
  const body = {}
  const org = optString(a, 'organization')
  if (org) body.organization = org
  const forkName = optString(a, 'name')
  if (forkName) body.name = forkName
  const dbo = optBool(a, 'default_branch_only')
  if (dbo !== undefined) body.default_branch_only = dbo
  const r = await gh('/repos/' + owner + '/' + repo + '/forks', { method: 'POST', body })
  return mapRepo(r)
}

async function searchCommits(a) {
  const q = enforceLockedQuery(needString(a, 'q'))
  const data = await gh('/search/commits', {
    query: {
      q,
      sort: optEnum(a, 'sort', ['author-date', 'committer-date']),
      order: optEnum(a, 'order', ['asc', 'desc']),
      ...pageParams(a, 10)
    },
    accept: 'application/vnd.github+json'
  })
  return {
    total_count: data.total_count,
    incomplete_results: Boolean(data.incomplete_results),
    items: (data.items || []).map((i) => {
      const info = i.commit || {}
      const msg = typeof info.message === 'string' ? info.message : ''
      return {
        repository: i.repository ? i.repository.full_name : null,
        sha: i.sha,
        message: truncate(msg.split('\n')[0], 300),
        author: info.author ? { name: info.author.name, email: info.author.email, date: info.author.date } : null,
        committer: info.committer ? { name: info.committer.name, email: info.committer.email, date: info.committer.date } : null,
        html_url: i.html_url || null
      }
    })
  }
}

async function searchUsers(a) {
  const q = needString(a, 'q')
  const data = await gh('/search/users', {
    query: {
      q,
      sort: optEnum(a, 'sort', ['followers', 'repositories', 'joined']),
      order: optEnum(a, 'order', ['asc', 'desc']),
      ...pageParams(a, 10)
    }
  })
  return {
    total_count: data.total_count,
    incomplete_results: Boolean(data.incomplete_results),
    items: (data.items || []).map((u) => ({
      login: u.login,
      id: u.id,
      type: u.type || null,
      html_url: u.html_url,
      avatar_url: u.avatar_url || null,
      score: u.score
    }))
  }
}

// ------------------------------------------------------------------ issues
async function searchIssues(a) {
  const q = enforceLockedQuery(needString(a, 'q'))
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
      repository: repoFromUrl(i.repository_url) || (i.repository && i.repository.full_name) || null,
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
  if (a.confirm === false) return cancelledWrite()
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

async function updateIssue(a) {
  if (a.confirm === false) return cancelledWrite()
  const { owner, repo } = ownerRepo(a)
  const n = needInt(a, 'issue_number', 1)
  const body = {}
  const title = optString(a, 'title')
  if (title !== undefined) body.title = title
  if (typeof a.body === 'string') body.body = a.body
  const state = optEnum(a, 'state', ['open', 'closed'])
  if (state) body.state = state
  const stateReason = optEnum(a, 'state_reason', ['completed', 'not_planned', 'reopened'])
  if (stateReason) body.state_reason = stateReason
  const labels = optList(a, 'labels')
  if (labels) body.labels = labels
  const assignees = optList(a, 'assignees')
  if (assignees) body.assignees = assignees
  const milestone = optInt(a, 'milestone', undefined, 0, 2147483647)
  if (milestone !== undefined) body.milestone = milestone === 0 ? null : milestone
  if (!Object.keys(body).length) throw new Error('Provide at least one field to update (title, body, state, labels, assignees or milestone).')
  const i = await gh('/repos/' + owner + '/' + repo + '/issues/' + n, { method: 'PATCH', body })
  return mapIssue(i)
}

async function commentIssue(a) {
  if (a.confirm === false) return cancelledWrite()
  const { owner, repo } = ownerRepo(a)
  const n = needInt(a, 'issue_number', 1)
  const body = needString(a, 'body')
  const c = await gh('/repos/' + owner + '/' + repo + '/issues/' + n + '/comments', { method: 'POST', body: { body } })
  return { id: c.id, html_url: c.html_url, created_at: c.created_at, user: userOf(c.user), body: truncate(c.body || '', 8000) }
}

async function listIssueComments(a) {
  const { owner, repo } = ownerRepo(a)
  const n = needInt(a, 'issue_number', 1)
  const data = await gh('/repos/' + owner + '/' + repo + '/issues/' + n + '/comments', { query: pageParams(a, 30) })
  const list = Array.isArray(data) ? data : []
  return { repository: owner + '/' + repo, issue_number: n, count: list.length, comments: list.map(mapComment) }
}

async function listIssueFields(a) {
  const { owner, repo } = ownerRepo(a)
  const data = await gh('/repos/' + owner + '/' + repo + '/issue-fields', { query: pageParams(a, 50) })
  const list = Array.isArray(data) ? data : []
  return {
    repository: owner + '/' + repo,
    count: list.length,
    fields: list.map((f) => ({ id: f.id, name: f.name, data_type: f.data_type || f.type || null, description: f.description || null, required: f.required === undefined ? undefined : Boolean(f.required), options: f.options || undefined }))
  }
}

async function listSubIssues(a) {
  const { owner, repo } = ownerRepo(a)
  const n = needInt(a, 'issue_number', 1)
  const data = await gh('/repos/' + owner + '/' + repo + '/issues/' + n + '/sub_issues', { query: pageParams(a, 30) })
  const list = Array.isArray(data) ? data : []
  return {
    repository: owner + '/' + repo,
    issue_number: n,
    count: list.length,
    sub_issues: list.map((i) => ({ id: i.id, number: i.number, title: i.title, state: i.state, html_url: i.html_url, labels: labelNames(i.labels), is_pull_request: Boolean(i.pull_request) }))
  }
}

async function addSubIssue(a) {
  if (a.confirm === false) return cancelledWrite()
  const { owner, repo } = ownerRepo(a)
  const n = needInt(a, 'issue_number', 1)
  const subIssueId = needInt(a, 'sub_issue_id', 1)
  const body = { sub_issue_id: subIssueId }
  const replaceParent = optBool(a, 'replace_parent')
  if (replaceParent !== undefined) body.replace_parent = replaceParent
  const data = await gh('/repos/' + owner + '/' + repo + '/issues/' + n + '/sub_issues', { method: 'POST', body })
  return { repository: owner + '/' + repo, issue_number: n, added: true, sub_issue: data && data.number ? { id: data.id, number: data.number, title: data.title, state: data.state, html_url: data.html_url } : data }
}

async function listLabels(a) {
  const { owner, repo } = ownerRepo(a)
  const data = await gh('/repos/' + owner + '/' + repo + '/labels', { query: pageParams(a, 50) })
  const list = Array.isArray(data) ? data : []
  return { repository: owner + '/' + repo, count: list.length, labels: list.map((l) => ({ name: l.name, color: l.color, description: l.description || null, default: l.default === undefined ? undefined : Boolean(l.default) })) }
}

async function createLabel(a) {
  if (a.confirm === false) return cancelledWrite()
  const { owner, repo } = ownerRepo(a)
  const name = needString(a, 'name')
  let color = needString(a, 'color').replace(/^#/, '')
  if (!/^[0-9a-fA-F]{6}$/.test(color)) throw new Error('Argument "color" must be a 6-digit hex color (e.g. "d73a4a").')
  const body = { name, color }
  const description = optString(a, 'description')
  if (description !== undefined) body.description = description
  const l = await gh('/repos/' + owner + '/' + repo + '/labels', { method: 'POST', body })
  return { repository: owner + '/' + repo, name: l.name, color: l.color, description: l.description || null }
}

function mapMilestone(m) {
  return {
    id: m.id,
    number: m.number,
    title: m.title,
    state: m.state,
    description: m.description || null,
    open_issues: m.open_issues,
    closed_issues: m.closed_issues,
    due_on: m.due_on || null,
    created_at: m.created_at || null,
    updated_at: m.updated_at || null,
    html_url: m.html_url || null
  }
}

async function listMilestones(a) {
  const { owner, repo } = ownerRepo(a)
  const data = await gh('/repos/' + owner + '/' + repo + '/milestones', {
    query: {
      state: optEnum(a, 'state', ['open', 'closed', 'all']) || 'open',
      sort: optEnum(a, 'sort', ['due_on', 'completeness']),
      direction: optEnum(a, 'direction', ['asc', 'desc']),
      ...pageParams(a, 30)
    }
  })
  const list = Array.isArray(data) ? data : []
  return { repository: owner + '/' + repo, count: list.length, milestones: list.map(mapMilestone) }
}

async function createMilestone(a) {
  if (a.confirm === false) return cancelledWrite()
  const { owner, repo } = ownerRepo(a)
  const title = needString(a, 'title')
  const body = { title }
  const description = optString(a, 'description')
  if (description !== undefined) body.description = description
  const dueOn = optString(a, 'due_on')
  if (dueOn) {
    const d = new Date(dueOn)
    if (Number.isNaN(d.getTime())) throw new Error('Invalid ISO 8601 date for "due_on": ' + dueOn)
    body.due_on = d.toISOString()
  }
  const state = optEnum(a, 'state', ['open', 'closed'])
  if (state) body.state = state
  const m = await gh('/repos/' + owner + '/' + repo + '/milestones', { method: 'POST', body })
  return mapMilestone(m)
}

export const tools = [
  // ---- core / auth (always listed)
  {
    name: 'get_authenticated_user', toolset: 'core', write: false,
    description: 'Get the GitHub user the configured token belongs to (use to verify the token).',
    inputSchema: { type: 'object', properties: {} },
    run: getAuthenticatedUser
  },
  {
    name: 'auth_status', toolset: 'core', write: false,
    description: 'Health check: report whether a GitHub token is available (env, OAuth cache or gh CLI), which toolsets/read-only/lockdown settings are active, and verify the token against /user.',
    inputSchema: { type: 'object', properties: {} },
    run: authStatus
  },
  {
    name: 'oauth_sign_in_start', toolset: 'core', write: false,
    description: 'Optional OAuth device flow: start GitHub sign-in (requires GITHUB_OAUTH_CLIENT_ID). Returns a verification URL and user code; approve in a browser then call oauth_sign_in_complete.',
    inputSchema: { type: 'object', properties: {} },
    run: () => oauthDeviceStart()
  },
  {
    name: 'oauth_sign_in_complete', toolset: 'core', write: false,
    description: 'Optional OAuth device flow: poll once for approval. Saves the token to the 0600 token cache on success; returns pending_sign_in while waiting.',
    inputSchema: { type: 'object', properties: {} },
    run: () => oauthDeviceComplete()
  },
  {
    name: 'oauth_sign_out', toolset: 'core', write: false,
    description: 'Remove the cached OAuth token file on this Mac (does not affect GITHUB_TOKEN or gh CLI tokens).',
    inputSchema: { type: 'object', properties: {} },
    run: () => oauthSignOut()
  },

  // ---- repos
  {
    name: 'search_repositories', toolset: 'repos', write: false,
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
    },
    run: searchRepositories
  },
  {
    name: 'search_code', toolset: 'repos', write: false,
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
    },
    run: searchCode
  },
  {
    name: 'search_commits', toolset: 'repos', write: false,
    description: 'Search commits across GitHub repositories using the commits search syntax.',
    inputSchema: {
      type: 'object',
      properties: {
        q: { type: 'string', description: 'Commit search query (e.g. "repo:owner/name fix bug").' },
        sort: { type: 'string', enum: ['author-date', 'committer-date'], description: 'Sort field.' },
        order: { type: 'string', enum: ['asc', 'desc'], description: 'Sort order.' },
        ...pagingSchema
      },
      required: ['q']
    },
    run: searchCommits
  },
  {
    name: 'get_file_contents', toolset: 'repos', write: false,
    description: 'Read a file (decoded text) or list a directory at a path in a repository.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: ownerProp,
        repo: repoProp,
        path: { type: 'string', description: 'File or directory path in the repository.' },
        ref: { type: 'string', description: 'Optional branch, tag or commit SHA.' }
      },
      required: ['owner', 'repo', 'path']
    },
    run: getFileContents
  },
  {
    name: 'create_or_update_file', toolset: 'repos', write: true,
    description: 'Create or update a file in a repository (commits via the contents API). Side effect: writes to GitHub. Provide sha when updating an existing file.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: ownerProp,
        repo: repoProp,
        path: { type: 'string', description: 'File path in the repository.' },
        message: { type: 'string', description: 'Commit message.' },
        content: { type: 'string', description: 'New file content (UTF-8 text; base64-encoded automatically).' },
        branch: { type: 'string', description: 'Branch to commit to (default repository default branch).' },
        sha: { type: 'string', description: 'Blob sha of the existing file when updating.' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel without writing.' }
      },
      required: ['owner', 'repo', 'path', 'message', 'content']
    },
    run: createOrUpdateFile
  },
  {
    name: 'get_repository', toolset: 'repos', write: false,
    description: 'Get details for a single repository.',
    inputSchema: { type: 'object', properties: { owner: ownerProp, repo: repoProp }, required: ['owner', 'repo'] },
    run: getRepository
  },
  {
    name: 'list_repositories', toolset: 'repos', write: false,
    description: 'List repositories for the authenticated user, or for a given user/organization.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Optional user or organization login; omit for the authenticated user\'s repositories.' },
        type: { type: 'string', enum: ['all', 'owner', 'public', 'private', 'member', 'sources', 'forks'], description: 'Repository type filter.' },
        sort: { type: 'string', enum: ['created', 'updated', 'pushed', 'full_name'], description: 'Sort field.' },
        direction: { type: 'string', enum: ['asc', 'desc'], description: 'Sort direction.' },
        ...pagingSchema
      }
    },
    run: listRepositories
  },
  {
    name: 'create_repository', toolset: 'repos', write: true,
    description: 'Create a new repository for the authenticated user or an organization. Side effect: creates a repository.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Repository name.' },
        description: { type: 'string', description: 'Repository description.' },
        private: { type: 'boolean', description: 'Make the repository private.' },
        auto_init: { type: 'boolean', description: 'Initialize with a README.' },
        gitignore_template: { type: 'string', description: 'Optional .gitignore template name.' },
        license_template: { type: 'string', description: 'Optional license template key.' },
        organization: { type: 'string', description: 'Optional organization login (omit for personal repo).' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel.' }
      },
      required: ['name']
    },
    run: createRepository
  },
  {
    name: 'fork_repository', toolset: 'repos', write: true,
    description: 'Fork a repository. Side effect: creates a fork.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: ownerProp,
        repo: repoProp,
        organization: { type: 'string', description: 'Optional organization login to fork into.' },
        name: { type: 'string', description: 'Optional name for the fork.' },
        default_branch_only: { type: 'boolean', description: 'Only fork the default branch.' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel.' }
      },
      required: ['owner', 'repo']
    },
    run: forkRepository
  },
  {
    name: 'list_commits', toolset: 'repos', write: false,
    description: 'List commits in a repository, optionally filtered by branch/tag, path, author or date range.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: ownerProp,
        repo: repoProp,
        sha: { type: 'string', description: 'Branch name, tag or commit SHA to start from.' },
        path: { type: 'string', description: 'Only commits affecting this file path.' },
        author: { type: 'string', description: 'GitHub login or email of the author.' },
        committer: { type: 'string', description: 'GitHub login or email of the committer.' },
        since: { type: 'string', description: 'Only commits after this ISO 8601 timestamp.' },
        until: { type: 'string', description: 'Only commits before this ISO 8601 timestamp.' },
        ...pagingSchema
      },
      required: ['owner', 'repo']
    },
    run: listCommits
  },
  {
    name: 'get_commit', toolset: 'repos', write: false,
    description: 'Get a single commit with stats and changed files.',
    inputSchema: {
      type: 'object',
      properties: { owner: ownerProp, repo: repoProp, ref: { type: 'string', description: 'Commit SHA or branch/tag name.' } },
      required: ['owner', 'repo', 'ref']
    },
    run: getCommit
  },
  {
    name: 'list_branches', toolset: 'repos', write: false,
    description: 'List branches in a repository.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: ownerProp,
        repo: repoProp,
        protected: { type: 'boolean', description: 'Only protected branches when true.' },
        ...pagingSchema
      },
      required: ['owner', 'repo']
    },
    run: listBranches
  },
  {
    name: 'get_branch', toolset: 'repos', write: false,
    description: 'Get a single branch including its latest commit.',
    inputSchema: {
      type: 'object',
      properties: { owner: ownerProp, repo: repoProp, branch: { type: 'string', description: 'Branch name.' } },
      required: ['owner', 'repo', 'branch']
    },
    run: getBranch
  },
  {
    name: 'create_branch', toolset: 'repos', write: true,
    description: 'Create a new branch pointing at an existing commit SHA. Side effect: writes a git ref.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: ownerProp,
        repo: repoProp,
        branch: { type: 'string', description: 'New branch name.' },
        sha: { type: 'string', description: 'Commit SHA the new branch should point to.' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel.' }
      },
      required: ['owner', 'repo', 'branch', 'sha']
    },
    run: createBranch
  },
  {
    name: 'list_tags', toolset: 'releases', write: false,
    description: 'List tags in a repository.',
    inputSchema: { type: 'object', properties: { owner: ownerProp, repo: repoProp, ...pagingSchema }, required: ['owner', 'repo'] },
    run: listTags
  },
  {
    name: 'search_users', toolset: 'users', write: false,
    description: 'Search GitHub users and organizations.',
    inputSchema: {
      type: 'object',
      properties: {
        q: { type: 'string', description: 'User search query (e.g. "location:berlin language:typescript").' },
        sort: { type: 'string', enum: ['followers', 'repositories', 'joined'], description: 'Sort field.' },
        order: { type: 'string', enum: ['asc', 'desc'], description: 'Sort order.' },
        ...pagingSchema
      },
      required: ['q']
    },
    run: searchUsers
  },

  // ---- issues
  {
    name: 'search_issues', toolset: 'issues', write: false,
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
    },
    run: searchIssues
  },
  {
    name: 'get_issue', toolset: 'issues', write: false,
    description: 'Get a single issue by owner, repository and issue number.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: ownerProp,
        repo: repoProp,
        issue_number: { type: 'integer', minimum: 1, description: 'Issue or pull request number.' }
      },
      required: ['owner', 'repo', 'issue_number']
    },
    run: getIssue
  },
  {
    name: 'list_issues', toolset: 'issues', write: false,
    description: 'List issues in a repository (GitHub also returns pull requests; they are flagged is_pull_request).',
    inputSchema: {
      type: 'object',
      properties: {
        owner: ownerProp,
        repo: repoProp,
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
    },
    run: listIssues
  },
  {
    name: 'create_issue', toolset: 'issues', write: true,
    description: 'Create a new issue in a repository. Side effect: writes to GitHub.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: ownerProp,
        repo: repoProp,
        title: { type: 'string', description: 'Issue title.' },
        body: { type: 'string', description: 'Issue body (Markdown).' },
        labels: { type: 'array', items: { type: 'string' }, description: 'Labels to apply.' },
        assignees: { type: 'array', items: { type: 'string' }, description: 'Logins to assign.' },
        milestone: { type: 'integer', minimum: 1, description: 'Milestone number.' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel.' }
      },
      required: ['owner', 'repo', 'title']
    },
    run: createIssue
  },
  {
    name: 'update_issue', toolset: 'issues', write: true,
    description: 'Update an issue (title, body, state, labels, assignees, milestone). Side effect: writes to GitHub.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: ownerProp,
        repo: repoProp,
        issue_number: { type: 'integer', minimum: 1, description: 'Issue or pull request number.' },
        title: { type: 'string', description: 'New title.' },
        body: { type: 'string', description: 'New body (Markdown).' },
        state: { type: 'string', enum: ['open', 'closed'], description: 'New state.' },
        state_reason: { type: 'string', enum: ['completed', 'not_planned', 'reopened'], description: 'Reason when closing/reopening.' },
        labels: { type: 'array', items: { type: 'string' }, description: 'Replacement label list.' },
        assignees: { type: 'array', items: { type: 'string' }, description: 'Replacement assignee list.' },
        milestone: { type: 'integer', minimum: 0, description: 'Milestone number (0 clears).' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel.' }
      },
      required: ['owner', 'repo', 'issue_number']
    },
    run: updateIssue
  },
  {
    name: 'comment_issue', toolset: 'issues', write: true,
    description: 'Add a comment to an issue or pull request. Side effect: posts a comment on GitHub.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: ownerProp,
        repo: repoProp,
        issue_number: { type: 'integer', minimum: 1, description: 'Issue or pull request number.' },
        body: { type: 'string', description: 'Comment body (Markdown).' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel.' }
      },
      required: ['owner', 'repo', 'issue_number', 'body']
    },
    run: commentIssue
  },
  {
    name: 'list_issue_comments', toolset: 'issues', write: false,
    description: 'List comments on an issue or pull request.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: ownerProp,
        repo: repoProp,
        issue_number: { type: 'integer', minimum: 1, description: 'Issue or pull request number.' },
        ...pagingSchema
      },
      required: ['owner', 'repo', 'issue_number']
    },
    run: listIssueComments
  },
  {
    name: 'list_issue_fields', toolset: 'issues', write: false,
    description: 'List repository issue fields (custom fields configuration). Read-only.',
    inputSchema: {
      type: 'object',
      properties: { owner: ownerProp, repo: repoProp, ...pagingSchema },
      required: ['owner', 'repo']
    },
    run: listIssueFields
  },
  {
    name: 'list_sub_issues', toolset: 'issues', write: false,
    description: 'List sub-issues of an issue (GitHub sub-issues API).',
    inputSchema: {
      type: 'object',
      properties: {
        owner: ownerProp,
        repo: repoProp,
        issue_number: { type: 'integer', minimum: 1, description: 'Parent issue number.' },
        ...pagingSchema
      },
      required: ['owner', 'repo', 'issue_number']
    },
    run: listSubIssues
  },
  {
    name: 'add_sub_issue', toolset: 'issues', write: true,
    description: 'Add an existing issue as a sub-issue of a parent issue. Side effect: updates issue hierarchy.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: ownerProp,
        repo: repoProp,
        issue_number: { type: 'integer', minimum: 1, description: 'Parent issue number.' },
        sub_issue_id: { type: 'integer', minimum: 1, description: 'Database id of the issue to add as a sub-issue (from get_issue id field).' },
        replace_parent: { type: 'boolean', description: 'Replace the sub-issue\'s current parent when true.' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel.' }
      },
      required: ['owner', 'repo', 'issue_number', 'sub_issue_id']
    },
    run: addSubIssue
  },
  {
    name: 'list_labels', toolset: 'issues', write: false,
    description: 'List labels in a repository.',
    inputSchema: { type: 'object', properties: { owner: ownerProp, repo: repoProp, ...pagingSchema }, required: ['owner', 'repo'] },
    run: listLabels
  },
  {
    name: 'create_label', toolset: 'issues', write: true,
    description: 'Create a label in a repository. Side effect: writes to GitHub.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: ownerProp,
        repo: repoProp,
        name: { type: 'string', description: 'Label name.' },
        color: { type: 'string', description: '6-digit hex color (e.g. "d73a4a").' },
        description: { type: 'string', description: 'Optional label description.' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel.' }
      },
      required: ['owner', 'repo', 'name', 'color']
    },
    run: createLabel
  },
  {
    name: 'list_milestones', toolset: 'issues', write: false,
    description: 'List milestones in a repository.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: ownerProp,
        repo: repoProp,
        state: { type: 'string', enum: ['open', 'closed', 'all'], description: 'Milestone state (default open).' },
        sort: { type: 'string', enum: ['due_on', 'completeness'], description: 'Sort field.' },
        direction: { type: 'string', enum: ['asc', 'desc'], description: 'Sort direction.' },
        ...pagingSchema
      },
      required: ['owner', 'repo']
    },
    run: listMilestones
  },
  {
    name: 'create_milestone', toolset: 'issues', write: true,
    description: 'Create a milestone in a repository. Side effect: writes to GitHub.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: ownerProp,
        repo: repoProp,
        title: { type: 'string', description: 'Milestone title.' },
        description: { type: 'string', description: 'Optional description.' },
        due_on: { type: 'string', description: 'Optional due date (ISO 8601).' },
        state: { type: 'string', enum: ['open', 'closed'], description: 'Milestone state.' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel.' }
      },
      required: ['owner', 'repo', 'title']
    },
    run: createMilestone
  }
]
