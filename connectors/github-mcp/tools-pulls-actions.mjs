// Pull request and GitHub Actions tools.
import {
  needString, optString, optInt, needInt, optBool, optEnum, optList, ownerRepo, validateRef,
  pageParams, gh, truncate, userOf, mapPull, mapComment, cancelledWrite,
  ownerProp, repoProp, pagingSchema, refProp
} from './common.mjs'

// ------------------------------------------------------------------ pull requests
function mapReview(r) {
  return {
    id: r.id,
    user: userOf(r.user),
    state: r.state,
    body: truncate(r.body || '', 4000),
    submitted_at: r.submitted_at || null,
    commit_id: r.commit_id || null,
    html_url: r.html_url || null
  }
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

function validateHeadRef(head) {
  if (!head || /\s/.test(head) || head.includes('..') || /[~^:?*\[\\]/.test(head)) throw new Error('Invalid head ref "' + head + '": use "branch" or "owner:branch".')
  return head
}

async function createPullRequest(a) {
  if (a.confirm === false) return cancelledWrite()
  const { owner, repo } = ownerRepo(a)
  const title = needString(a, 'title')
  const head = validateHeadRef(needString(a, 'head'))
  const base = validateRef(needString(a, 'base'))
  const body = { title, head, base }
  if (typeof a.body === 'string') body.body = a.body
  const draft = optBool(a, 'draft')
  if (draft !== undefined) body.draft = draft
  const maintainer = optBool(a, 'maintainer_can_modify')
  if (maintainer !== undefined) body.maintainer_can_modify = maintainer
  const p = await gh('/repos/' + owner + '/' + repo + '/pulls', { method: 'POST', body })
  return mapPull(p)
}

async function updatePullRequest(a) {
  if (a.confirm === false) return cancelledWrite()
  const { owner, repo } = ownerRepo(a)
  const n = needInt(a, 'pull_number', 1)
  const body = {}
  const title = optString(a, 'title')
  if (title !== undefined) body.title = title
  if (typeof a.body === 'string') body.body = a.body
  const state = optEnum(a, 'state', ['open', 'closed'])
  if (state) body.state = state
  const base = optString(a, 'base')
  if (base) { validateRef(base); body.base = base }
  if (!Object.keys(body).length) throw new Error('Provide at least one field to update (title, body, state or base).')
  const p = await gh('/repos/' + owner + '/' + repo + '/pulls/' + n, { method: 'PATCH', body })
  return mapPull(p)
}

async function listPullRequestFiles(a) {
  const { owner, repo } = ownerRepo(a)
  const n = needInt(a, 'pull_number', 1)
  const data = await gh('/repos/' + owner + '/' + repo + '/pulls/' + n + '/files', { query: pageParams(a, 30) })
  const list = Array.isArray(data) ? data : []
  return {
    repository: owner + '/' + repo,
    pull_number: n,
    count: list.length,
    files: list.map((f) => ({
      filename: f.filename,
      status: f.status,
      additions: f.additions,
      deletions: f.deletions,
      changes: f.changes,
      sha: f.sha || null,
      blob_url: f.blob_url || null,
      raw_url: f.raw_url || null,
      patch: f.patch ? truncate(f.patch, 3000) : undefined
    }))
  }
}

async function listPullRequestCommits(a) {
  const { owner, repo } = ownerRepo(a)
  const n = needInt(a, 'pull_number', 1)
  const data = await gh('/repos/' + owner + '/' + repo + '/pulls/' + n + '/commits', { query: pageParams(a, 30) })
  const list = Array.isArray(data) ? data : []
  return {
    repository: owner + '/' + repo,
    pull_number: n,
    count: list.length,
    commits: list.map((c) => {
      const info = c.commit || {}
      const msg = typeof info.message === 'string' ? info.message : ''
      return {
        sha: c.sha,
        message: truncate(msg.split('\n')[0], 300),
        author: info.author ? { name: info.author.name, email: info.author.email, date: info.author.date } : null,
        committer: info.committer ? { name: info.committer.name, email: info.committer.email, date: info.committer.date } : null,
        html_url: c.html_url || null
      }
    })
  }
}

async function listPullRequestReviews(a) {
  const { owner, repo } = ownerRepo(a)
  const n = needInt(a, 'pull_number', 1)
  const data = await gh('/repos/' + owner + '/' + repo + '/pulls/' + n + '/reviews', { query: pageParams(a, 30) })
  const list = Array.isArray(data) ? data : []
  return { repository: owner + '/' + repo, pull_number: n, count: list.length, reviews: list.map(mapReview) }
}

async function listPullRequestReviewComments(a) {
  const { owner, repo } = ownerRepo(a)
  const n = needInt(a, 'pull_number', 1)
  const data = await gh('/repos/' + owner + '/' + repo + '/pulls/' + n + '/comments', { query: pageParams(a, 30) })
  const list = Array.isArray(data) ? data : []
  return {
    repository: owner + '/' + repo,
    pull_number: n,
    count: list.length,
    comments: list.map((c) => ({
      ...mapComment(c),
      path: c.path || null,
      line: c.line === undefined ? null : c.line,
      original_line: c.original_line === undefined ? null : c.original_line,
      commit_id: c.commit_id || null,
      in_reply_to_id: c.in_reply_to_id === undefined ? null : c.in_reply_to_id,
      diff_hunk: c.diff_hunk ? truncate(c.diff_hunk, 2000) : undefined
    }))
  }
}

async function createPullRequestReview(a) {
  if (a.confirm === false) return cancelledWrite()
  const { owner, repo } = ownerRepo(a)
  const n = needInt(a, 'pull_number', 1)
  const event = optString(a, 'event') ? needString(a, 'event').toUpperCase() : 'COMMENT'
  if (!['APPROVE', 'REQUEST_CHANGES', 'COMMENT', 'PENDING'].includes(event)) throw new Error('Argument "event" must be one of: APPROVE, REQUEST_CHANGES, COMMENT, PENDING.')
  const body = { event }
  const text = optString(a, 'body')
  if (text !== undefined) body.body = text
  const commitId = optString(a, 'commit_id')
  if (commitId) body.commit_id = commitId
  if (Array.isArray(a.comments)) {
    body.comments = a.comments.map((c, idx) => {
      if (!c || typeof c !== 'object') throw new Error('comments[' + idx + '] must be an object with path and body.')
      const path = typeof c.path === 'string' && c.path.trim() ? c.path.trim() : null
      const cbody = typeof c.body === 'string' && c.body.trim() ? c.body : null
      if (!path || !cbody) throw new Error('comments[' + idx + '] needs non-empty "path" and "body".')
      const out = { path, body: cbody }
      if (c.line !== undefined) out.line = optInt(c, 'line', undefined, 1, 2147483647)
      if (c.side === 'LEFT' || c.side === 'RIGHT') out.side = c.side
      if (c.start_line !== undefined) out.start_line = optInt(c, 'start_line', undefined, 1, 2147483647)
      return out
    })
  }
  if (event === 'REQUEST_CHANGES' && !body.body && !body.comments) throw new Error('REQUEST_CHANGES reviews require a body or comments.')
  const r = await gh('/repos/' + owner + '/' + repo + '/pulls/' + n + '/reviews', { method: 'POST', body })
  return mapReview(r)
}

async function mergePullRequest(a) {
  if (a.confirm === false) return cancelledWrite()
  const { owner, repo } = ownerRepo(a)
  const n = needInt(a, 'pull_number', 1)
  const body = {}
  const commitTitle = optString(a, 'commit_title')
  if (commitTitle) body.commit_title = commitTitle
  const commitMessage = optString(a, 'commit_message')
  if (commitMessage) body.commit_message = commitMessage
  const sha = optString(a, 'sha')
  if (sha) body.sha = sha
  const method = optEnum(a, 'merge_method', ['merge', 'squash', 'rebase'])
  if (method) body.merge_method = method
  const d = await gh('/repos/' + owner + '/' + repo + '/pulls/' + n + '/merge', { method: 'PUT', body })
  return { repository: owner + '/' + repo, pull_number: n, merged: Boolean(d && d.merged), sha: d && d.sha ? d.sha : null, message: d && d.message ? d.message : null }
}

async function requestReviewers(a) {
  if (a.confirm === false) return cancelledWrite()
  const { owner, repo } = ownerRepo(a)
  const n = needInt(a, 'pull_number', 1)
  const reviewers = optList(a, 'reviewers') || []
  const teamReviewers = optList(a, 'team_reviewers') || []
  if (!reviewers.length && !teamReviewers.length) throw new Error('Provide at least one of "reviewers" (logins) or "team_reviewers" (team slugs).')
  const body = {}
  if (reviewers.length) body.reviewers = reviewers
  if (teamReviewers.length) body.team_reviewers = teamReviewers
  const p = await gh('/repos/' + owner + '/' + repo + '/pulls/' + n + '/requested_reviewers', { method: 'POST', body })
  return {
    repository: owner + '/' + repo,
    pull_number: n,
    requested_reviewers: Array.isArray(p && p.requested_reviewers) ? p.requested_reviewers.map((r) => r.login).filter(Boolean) : reviewers,
    requested_teams: Array.isArray(p && p.requested_teams) ? p.requested_teams.map((t) => t.slug).filter(Boolean) : teamReviewers
  }
}

async function listCheckRuns(a) {
  const { owner, repo } = ownerRepo(a)
  const ref = validateRef(needString(a, 'ref'))
  const data = await gh('/repos/' + owner + '/' + repo + '/commits/' + encodeURIComponent(ref) + '/check-runs', {
    query: {
      check_name: optString(a, 'check_name'),
      status: optEnum(a, 'status', ['queued', 'in_progress', 'completed']),
      filter: optEnum(a, 'filter', ['latest', 'all']),
      ...pageParams(a, 20)
    }
  })
  const list = data && Array.isArray(data.check_runs) ? data.check_runs : []
  return {
    repository: owner + '/' + repo,
    ref,
    total_count: data && data.total_count !== undefined ? data.total_count : list.length,
    check_runs: list.map((c) => ({
      id: c.id,
      name: c.name,
      status: c.status,
      conclusion: c.conclusion || null,
      head_sha: c.head_sha || null,
      html_url: c.html_url || null,
      started_at: c.started_at || null,
      completed_at: c.completed_at || null,
      app: c.app ? c.app.slug || c.app.name || null : null,
      output: c.output ? { title: c.output.title || null, summary: c.output.summary ? truncate(c.output.summary, 2000) : null, annotations_count: c.output.annotations_count } : undefined
    }))
  }
}

async function getCommitStatus(a) {
  const { owner, repo } = ownerRepo(a)
  const ref = validateRef(needString(a, 'ref'))
  const d = await gh('/repos/' + owner + '/' + repo + '/commits/' + encodeURIComponent(ref) + '/status')
  return {
    repository: owner + '/' + repo,
    ref,
    state: d.state,
    total_count: d.total_count,
    statuses: (Array.isArray(d.statuses) ? d.statuses : []).map((s) => ({
      id: s.id,
      context: s.context,
      state: s.state,
      description: s.description || null,
      target_url: s.target_url || null,
      created_at: s.created_at || null,
      updated_at: s.updated_at || null
    }))
  }
}

// ------------------------------------------------------------------ actions
function mapWorkflowRun(r) {
  return {
    id: r.id,
    name: r.name || null,
    display_title: r.display_title || null,
    workflow_id: r.workflow_id,
    run_number: r.run_number,
    run_attempt: r.run_attempt,
    event: r.event || null,
    status: r.status || null,
    conclusion: r.conclusion || null,
    head_branch: r.head_branch || null,
    head_sha: r.head_sha || null,
    html_url: r.html_url || null,
    created_at: r.created_at || null,
    updated_at: r.updated_at || null,
    run_started_at: r.run_started_at || null,
    actor: r.actor ? r.actor.login || null : null,
    triggering_actor: r.triggering_actor ? r.triggering_actor.login || null : null
  }
}

function needWorkflowId(a) {
  const v = a ? a.workflow_id : undefined
  if (typeof v === 'number' && Number.isInteger(v) && v > 0) return String(v)
  if (typeof v === 'string' && v.trim()) {
    const t = v.trim()
    if (/^\d+$/.test(t) || /^[A-Za-z0-9._/-]+\.ya?ml$/.test(t) || /^[A-Za-z0-9._-]+\.ya?ml$/.test(t) || /^[A-Za-z0-9._-]+$/.test(t)) return t
    throw new Error('Invalid workflow_id "' + v + '": use a numeric workflow id or workflow file name (e.g. "ci.yml").')
  }
  throw new Error('Missing required workflow_id argument (numeric id or workflow file name).')
}

async function listWorkflows(a) {
  const { owner, repo } = ownerRepo(a)
  const data = await gh('/repos/' + owner + '/' + repo + '/actions/workflows', { query: pageParams(a, 30) })
  const list = data && Array.isArray(data.workflows) ? data.workflows : []
  return {
    repository: owner + '/' + repo,
    total_count: data && data.total_count !== undefined ? data.total_count : list.length,
    workflows: list.map((w) => ({ id: w.id, name: w.name, path: w.path, state: w.state, html_url: w.html_url || null, created_at: w.created_at || null, updated_at: w.updated_at || null }))
  }
}

const RUN_STATUSES = ['queued', 'in_progress', 'completed', 'waiting', 'requested', 'pending', 'action_required', 'neutral', 'skipped', 'stale', 'success', 'failure', 'timed_out', 'cancelled']

async function listWorkflowRuns(a) {
  const { owner, repo } = ownerRepo(a)
  const workflowId = a.workflow_id !== undefined && a.workflow_id !== null && a.workflow_id !== ''
    ? needWorkflowId(a)
    : undefined
  const endpoint = workflowId
    ? '/repos/' + owner + '/' + repo + '/actions/workflows/' + encodeURIComponent(workflowId) + '/runs'
    : '/repos/' + owner + '/' + repo + '/actions/runs'
  const data = await gh(endpoint, {
    query: {
      actor: optString(a, 'actor'),
      branch: optString(a, 'branch'),
      event: optString(a, 'event'),
      status: optEnum(a, 'status', RUN_STATUSES),
      created: optString(a, 'created'),
      ...pageParams(a, 20)
    }
  })
  const list = data && Array.isArray(data.workflow_runs) ? data.workflow_runs : []
  return {
    repository: owner + '/' + repo,
    total_count: data && data.total_count !== undefined ? data.total_count : list.length,
    workflow_runs: list.map(mapWorkflowRun)
  }
}

async function getWorkflowRun(a) {
  const { owner, repo } = ownerRepo(a)
  const runId = needInt(a, 'run_id', 1)
  const r = await gh('/repos/' + owner + '/' + repo + '/actions/runs/' + runId)
  return mapWorkflowRun(r)
}

async function listWorkflowRunJobs(a) {
  const { owner, repo } = ownerRepo(a)
  const runId = needInt(a, 'run_id', 1)
  const data = await gh('/repos/' + owner + '/' + repo + '/actions/runs/' + runId + '/jobs', {
    query: { filter: optEnum(a, 'filter', ['latest', 'all']), ...pageParams(a, 20) }
  })
  const list = data && Array.isArray(data.jobs) ? data.jobs : []
  return {
    repository: owner + '/' + repo,
    run_id: runId,
    total_count: data && data.total_count !== undefined ? data.total_count : list.length,
    jobs: list.map((j) => ({
      id: j.id,
      name: j.name,
      status: j.status,
      conclusion: j.conclusion || null,
      started_at: j.started_at || null,
      completed_at: j.completed_at || null,
      html_url: j.html_url || null,
      runner_name: j.runner_name || null,
      steps: Array.isArray(j.steps) ? j.steps.map((s) => ({ number: s.number, name: s.name, status: s.status, conclusion: s.conclusion || null })) : []
    }))
  }
}

async function listWorkflowRunArtifacts(a) {
  const { owner, repo } = ownerRepo(a)
  const runId = needInt(a, 'run_id', 1)
  const data = await gh('/repos/' + owner + '/' + repo + '/actions/runs/' + runId + '/artifacts', { query: pageParams(a, 30) })
  const list = data && Array.isArray(data.artifacts) ? data.artifacts : []
  return {
    repository: owner + '/' + repo,
    run_id: runId,
    total_count: data && data.total_count !== undefined ? data.total_count : list.length,
    artifacts: list.map((x) => ({ id: x.id, name: x.name, size_in_bytes: x.size_in_bytes, expired: Boolean(x.expired), created_at: x.created_at || null, expires_at: x.expires_at || null }))
  }
}

async function dispatchWorkflow(a) {
  if (a.confirm === false) return cancelledWrite()
  const { owner, repo } = ownerRepo(a)
  const workflowId = needWorkflowId(a)
  const ref = validateRef(needString(a, 'ref'))
  const body = { ref }
  if (a.inputs !== undefined && a.inputs !== null) {
    if (typeof a.inputs !== 'object' || Array.isArray(a.inputs)) throw new Error('Argument "inputs" must be an object mapping input names to string values.')
    const inputs = {}
    for (const [k, v] of Object.entries(a.inputs)) inputs[k] = typeof v === 'string' ? v : JSON.stringify(v)
    body.inputs = inputs
  }
  await gh('/repos/' + owner + '/' + repo + '/actions/workflows/' + encodeURIComponent(workflowId) + '/dispatches', { method: 'POST', body })
  return { repository: owner + '/' + repo, workflow_id: workflowId, ref, dispatched: true, inputs: body.inputs || {} }
}

async function rerunWorkflow(a) {
  if (a.confirm === false) return cancelledWrite()
  const { owner, repo } = ownerRepo(a)
  const runId = needInt(a, 'run_id', 1)
  const body = {}
  const debug = optBool(a, 'enable_debug_logging')
  if (debug !== undefined) body.enable_debug_logging = debug
  await gh('/repos/' + owner + '/' + repo + '/actions/runs/' + runId + '/rerun', { method: 'POST', body })
  return { repository: owner + '/' + repo, run_id: runId, rerun_requested: true }
}

async function cancelWorkflowRun(a) {
  if (a.confirm === false) return cancelledWrite()
  const { owner, repo } = ownerRepo(a)
  const runId = needInt(a, 'run_id', 1)
  await gh('/repos/' + owner + '/' + repo + '/actions/runs/' + runId + '/cancel', { method: 'POST' })
  return { repository: owner + '/' + repo, run_id: runId, cancel_requested: true }
}

export const tools = [
  // ---- pull requests
  {
    name: 'list_pull_requests', toolset: 'pull_requests', write: false,
    description: 'List pull requests in a repository.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: ownerProp, repo: repoProp,
        state: { type: 'string', enum: ['open', 'closed', 'all'], description: 'Pull request state (default open).' },
        head: { type: 'string', description: 'Filter by head branch ("user:branch" or "org:branch").' },
        base: { type: 'string', description: 'Filter by base branch.' },
        sort: { type: 'string', enum: ['created', 'updated', 'popularity', 'long-running'], description: 'Sort field.' },
        direction: { type: 'string', enum: ['asc', 'desc'], description: 'Sort direction.' },
        ...pagingSchema
      },
      required: ['owner', 'repo']
    },
    run: listPullRequests
  },
  {
    name: 'get_pull_request', toolset: 'pull_requests', write: false,
    description: 'Get details for a single pull request.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: ownerProp, repo: repoProp,
        pull_number: { type: 'integer', minimum: 1, description: 'Pull request number.' }
      },
      required: ['owner', 'repo', 'pull_number']
    },
    run: getPullRequest
  },
  {
    name: 'create_pull_request', toolset: 'pull_requests', write: true,
    description: 'Open a new pull request. Side effect: creates a pull request on GitHub.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: ownerProp, repo: repoProp,
        title: { type: 'string', description: 'Pull request title.' },
        head: { type: 'string', description: 'Branch with changes ("branch" or "owner:branch").' },
        base: { type: 'string', description: 'Branch to merge into (e.g. "main").' },
        body: { type: 'string', description: 'Pull request description (Markdown).' },
        draft: { type: 'boolean', description: 'Open as draft.' },
        maintainer_can_modify: { type: 'boolean', description: 'Allow maintainers to push to the branch.' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel.' }
      },
      required: ['owner', 'repo', 'title', 'head', 'base']
    },
    run: createPullRequest
  },
  {
    name: 'update_pull_request', toolset: 'pull_requests', write: true,
    description: 'Update a pull request (title, body, state, base). Side effect: writes to GitHub.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: ownerProp, repo: repoProp,
        pull_number: { type: 'integer', minimum: 1, description: 'Pull request number.' },
        title: { type: 'string', description: 'New title.' },
        body: { type: 'string', description: 'New body.' },
        state: { type: 'string', enum: ['open', 'closed'], description: 'New state.' },
        base: { type: 'string', description: 'New base branch.' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel.' }
      },
      required: ['owner', 'repo', 'pull_number']
    },
    run: updatePullRequest
  },
  {
    name: 'list_pull_request_files', toolset: 'pull_requests', write: false,
    description: 'List files changed in a pull request with per-file stats and patches.',
    inputSchema: {
      type: 'object',
      properties: { owner: ownerProp, repo: repoProp, pull_number: { type: 'integer', minimum: 1, description: 'Pull request number.' }, ...pagingSchema },
      required: ['owner', 'repo', 'pull_number']
    },
    run: listPullRequestFiles
  },
  {
    name: 'list_pull_request_commits', toolset: 'pull_requests', write: false,
    description: 'List commits included in a pull request.',
    inputSchema: {
      type: 'object',
      properties: { owner: ownerProp, repo: repoProp, pull_number: { type: 'integer', minimum: 1, description: 'Pull request number.' }, ...pagingSchema },
      required: ['owner', 'repo', 'pull_number']
    },
    run: listPullRequestCommits
  },
  {
    name: 'list_pull_request_reviews', toolset: 'pull_requests', write: false,
    description: 'List reviews submitted on a pull request.',
    inputSchema: {
      type: 'object',
      properties: { owner: ownerProp, repo: repoProp, pull_number: { type: 'integer', minimum: 1, description: 'Pull request number.' }, ...pagingSchema },
      required: ['owner', 'repo', 'pull_number']
    },
    run: listPullRequestReviews
  },
  {
    name: 'list_pull_request_review_comments', toolset: 'pull_requests', write: false,
    description: 'List inline review comments on a pull request.',
    inputSchema: {
      type: 'object',
      properties: { owner: ownerProp, repo: repoProp, pull_number: { type: 'integer', minimum: 1, description: 'Pull request number.' }, ...pagingSchema },
      required: ['owner', 'repo', 'pull_number']
    },
    run: listPullRequestReviewComments
  },
  {
    name: 'create_pull_request_review', toolset: 'pull_requests', write: true,
    description: 'Submit a review on a pull request (APPROVE, REQUEST_CHANGES, COMMENT or PENDING) with optional inline comments. Side effect: posts the review.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: ownerProp, repo: repoProp,
        pull_number: { type: 'integer', minimum: 1, description: 'Pull request number.' },
        event: { type: 'string', enum: ['APPROVE', 'REQUEST_CHANGES', 'COMMENT', 'PENDING'], description: 'Review action (default COMMENT).' },
        body: { type: 'string', description: 'Review summary body.' },
        commit_id: { type: 'string', description: 'Optional commit SHA to review.' },
        comments: { type: 'array', items: { type: 'object' }, description: 'Optional inline comments: [{path, line, side?, start_line?, body}].' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel.' }
      },
      required: ['owner', 'repo', 'pull_number']
    },
    run: createPullRequestReview
  },
  {
    name: 'merge_pull_request', toolset: 'pull_requests', write: true,
    description: 'Merge a pull request (merge, squash or rebase). Side effect: merges the pull request.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: ownerProp, repo: repoProp,
        pull_number: { type: 'integer', minimum: 1, description: 'Pull request number.' },
        commit_title: { type: 'string', description: 'Optional merge commit title.' },
        commit_message: { type: 'string', description: 'Optional merge commit message.' },
        sha: { type: 'string', description: 'Head SHA that must match to merge.' },
        merge_method: { type: 'string', enum: ['merge', 'squash', 'rebase'], description: 'Merge method.' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel.' }
      },
      required: ['owner', 'repo', 'pull_number']
    },
    run: mergePullRequest
  },
  {
    name: 'request_reviewers', toolset: 'pull_requests', write: true,
    description: 'Request reviews from users and/or teams on a pull request. Side effect: updates review requests.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: ownerProp, repo: repoProp,
        pull_number: { type: 'integer', minimum: 1, description: 'Pull request number.' },
        reviewers: { type: 'array', items: { type: 'string' }, description: 'User logins to request.' },
        team_reviewers: { type: 'array', items: { type: 'string' }, description: 'Team slugs to request.' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel.' }
      },
      required: ['owner', 'repo', 'pull_number']
    },
    run: requestReviewers
  },
  {
    name: 'list_check_runs', toolset: 'pull_requests', write: false,
    description: 'List check runs (CI checks) for a commit ref.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: ownerProp, repo: repoProp, ref: refProp,
        check_name: { type: 'string', description: 'Filter by check name.' },
        status: { type: 'string', enum: ['queued', 'in_progress', 'completed'], description: 'Filter by status.' },
        filter: { type: 'string', enum: ['latest', 'all'], description: 'Filter latest or all check runs.' },
        ...pagingSchema
      },
      required: ['owner', 'repo', 'ref']
    },
    run: listCheckRuns
  },
  {
    name: 'get_commit_status', toolset: 'pull_requests', write: false,
    description: 'Get the combined commit status (legacy statuses) for a ref.',
    inputSchema: {
      type: 'object',
      properties: { owner: ownerProp, repo: repoProp, ref: refProp },
      required: ['owner', 'repo', 'ref']
    },
    run: getCommitStatus
  },

  // ---- actions
  {
    name: 'list_workflows', toolset: 'actions', write: false,
    description: 'List GitHub Actions workflows in a repository.',
    inputSchema: { type: 'object', properties: { owner: ownerProp, repo: repoProp, ...pagingSchema }, required: ['owner', 'repo'] },
    run: listWorkflows
  },
  {
    name: 'list_workflow_runs', toolset: 'actions', write: false,
    description: 'List workflow runs in a repository, optionally for one workflow and filtered by branch/actor/event/status.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: ownerProp, repo: repoProp,
        workflow_id: { oneOf: [{ type: 'string' }, { type: 'integer' }], description: 'Optional workflow id or file name (e.g. "ci.yml").' },
        actor: { type: 'string', description: 'Filter by actor login.' },
        branch: { type: 'string', description: 'Filter by branch.' },
        event: { type: 'string', description: 'Filter by event (e.g. push, pull_request).' },
        status: { type: 'string', enum: RUN_STATUSES, description: 'Filter by status/conclusion.' },
        created: { type: 'string', description: 'Filter by creation date range (e.g. ">=2026-01-01").' },
        ...pagingSchema
      },
      required: ['owner', 'repo']
    },
    run: listWorkflowRuns
  },
  {
    name: 'get_workflow_run', toolset: 'actions', write: false,
    description: 'Get a single workflow run by id.',
    inputSchema: {
      type: 'object',
      properties: { owner: ownerProp, repo: repoProp, run_id: { type: 'integer', minimum: 1, description: 'Workflow run id.' } },
      required: ['owner', 'repo', 'run_id']
    },
    run: getWorkflowRun
  },
  {
    name: 'list_workflow_run_jobs', toolset: 'actions', write: false,
    description: 'List jobs (and their steps) for a workflow run.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: ownerProp, repo: repoProp,
        run_id: { type: 'integer', minimum: 1, description: 'Workflow run id.' },
        filter: { type: 'string', enum: ['latest', 'all'], description: 'Latest attempt or all attempts.' },
        ...pagingSchema
      },
      required: ['owner', 'repo', 'run_id']
    },
    run: listWorkflowRunJobs
  },
  {
    name: 'list_workflow_run_artifacts', toolset: 'actions', write: false,
    description: 'List artifacts attached to a workflow run.',
    inputSchema: {
      type: 'object',
      properties: { owner: ownerProp, repo: repoProp, run_id: { type: 'integer', minimum: 1, description: 'Workflow run id.' }, ...pagingSchema },
      required: ['owner', 'repo', 'run_id']
    },
    run: listWorkflowRunArtifacts
  },
  {
    name: 'dispatch_workflow', toolset: 'actions', write: true,
    description: 'Trigger a workflow_dispatch run. Side effect: starts a workflow run on GitHub.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: ownerProp, repo: repoProp,
        workflow_id: { oneOf: [{ type: 'string' }, { type: 'integer' }], description: 'Workflow id or file name (e.g. "deploy.yml").' },
        ref: { type: 'string', description: 'Branch or tag to run the workflow on.' },
        inputs: { type: 'object', description: 'Optional workflow_dispatch inputs (string values).' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel.' }
      },
      required: ['owner', 'repo', 'workflow_id', 'ref']
    },
    run: dispatchWorkflow
  },
  {
    name: 'rerun_workflow', toolset: 'actions', write: true,
    description: 'Re-run a workflow run. Side effect: triggers jobs again.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: ownerProp, repo: repoProp,
        run_id: { type: 'integer', minimum: 1, description: 'Workflow run id.' },
        enable_debug_logging: { type: 'boolean', description: 'Enable debug logging for the rerun.' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel.' }
      },
      required: ['owner', 'repo', 'run_id']
    },
    run: rerunWorkflow
  },
  {
    name: 'cancel_workflow_run', toolset: 'actions', write: true,
    description: 'Cancel an in-progress workflow run. Side effect: stops the run.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: ownerProp, repo: repoProp,
        run_id: { type: 'integer', minimum: 1, description: 'Workflow run id.' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel.' }
      },
      required: ['owner', 'repo', 'run_id']
    },
    run: cancelWorkflowRun
  }
]
