// Microsoft Planner tools for the Office 365 MCP server.
import {
  cfg, needString, optString, optInt, needInt, optEnum, graphRequest, cancelledWrite
} from './core.mjs'

function mapPlan(p) {
  return {
    id: p.id,
    title: p.title || null,
    owner: p.owner || null,
    createdDateTime: p.createdDateTime || null
  }
}

function mapBucket(b) {
  return { id: b.id, name: b.name || null, planId: b.planId || null }
}

function mapTask(t) {
  return {
    id: t.id,
    title: t.title || null,
    planId: t.planId || null,
    bucketId: t.bucketId || null,
    percentComplete: t.percentComplete === undefined ? null : t.percentComplete,
    priority: t.priority === undefined ? null : t.priority,
    dueDateTime: t.dueDateTime || null,
    startDateTime: t.startDateTime || null,
    completedDateTime: t.completedDateTime || null,
    createdDateTime: t.createdDateTime || null,
    hasDescription: t.hasDescription === undefined ? undefined : Boolean(t.hasDescription),
    assignee_count: t.assignments && typeof t.assignments === 'object' ? Object.keys(t.assignments).length : 0,
    etag: t['@odata.etag'] || undefined
  }
}

function parseDue(v, key) {
  if (v === null) return null
  if (typeof v !== 'string' || !v.trim()) throw new Error('Invalid ISO 8601 date/time for "' + key + '".')
  const d = new Date(v.trim())
  if (Number.isNaN(d.getTime())) throw new Error('Invalid ISO 8601 date/time for "' + key + '": ' + v)
  return d.toISOString()
}

async function listPlannerPlans(a) {
  const c = cfg()
  const top = optInt(a, 'top', 50, 1, 400)
  const data = await graphRequest(c, 'GET', '/me/planner/plans', { query: { $top: top } })
  const list = data && Array.isArray(data.value) ? data.value : []
  return { count: list.length, plans: list.map(mapPlan) }
}

async function listPlannerBuckets(a) {
  const c = cfg()
  const planId = needString(a, 'plan_id')
  const data = await graphRequest(c, 'GET', '/planner/plans/' + encodeURIComponent(planId) + '/buckets')
  const list = data && Array.isArray(data.value) ? data.value : []
  return { plan_id: planId, count: list.length, buckets: list.map(mapBucket) }
}

async function listPlannerTasks(a) {
  const c = cfg()
  const planId = optString(a, 'plan_id')
  const top = optInt(a, 'top', 50, 1, 400)
  const endpoint = planId ? '/planner/plans/' + encodeURIComponent(planId) + '/tasks' : '/me/planner/tasks'
  const data = await graphRequest(c, 'GET', endpoint, { query: { $top: top } })
  const list = data && Array.isArray(data.value) ? data.value : []
  return { plan_id: planId || null, count: list.length, tasks: list.map(mapTask) }
}

async function createPlannerTask(a) {
  if (a.confirm === false) return cancelledWrite({ created: false })
  const c = cfg()
  const planId = needString(a, 'plan_id')
  const title = needString(a, 'title')
  const body = { planId, title }
  const bucketId = optString(a, 'bucket_id')
  if (bucketId) body.bucketId = bucketId
  if (a.dueDateTime !== undefined && a.dueDateTime !== null) body.dueDateTime = parseDue(a.dueDateTime, 'dueDateTime')
  const priority = optInt(a, 'priority', undefined, 0, 10)
  if (priority !== undefined) body.priority = priority
  const created = await graphRequest(c, 'POST', '/planner/tasks', { body })
  return { created: true, task: mapTask(created) }
}

async function updatePlannerTask(a) {
  if (a.confirm === false) return cancelledWrite({ updated: false })
  const c = cfg()
  const taskId = needString(a, 'task_id')
  const patch = {}
  const title = optString(a, 'title')
  if (title !== undefined) patch.title = title
  const bucketId = optString(a, 'bucket_id')
  if (bucketId !== undefined) patch.bucketId = bucketId
  const percent = optInt(a, 'percentComplete', undefined, 0, 100)
  if (percent !== undefined) patch.percentComplete = percent
  if (a.priority !== undefined) patch.priority = optInt(a, 'priority', undefined, 0, 10)
  if (a.dueDateTime !== undefined) patch.dueDateTime = parseDue(a.dueDateTime, 'dueDateTime')
  if (!Object.keys(patch).length) throw new Error('Provide at least one field to update (title, bucket_id, percentComplete, priority or dueDateTime).')
  const current = await graphRequest(c, 'GET', '/planner/tasks/' + encodeURIComponent(taskId))
  const etag = current && current['@odata.etag']
  if (!etag) throw new Error('Could not read the current ETag for Planner task ' + taskId + '.')
  const updated = await graphRequest(c, 'PATCH', '/planner/tasks/' + encodeURIComponent(taskId), {
    body: patch,
    headers: { 'If-Match': etag, Prefer: 'return=representation' }
  })
  return { updated: true, task: mapTask(updated && updated.id ? updated : { ...current, ...patch }) }
}

export const tools = [
  {
    name: 'list_planner_plans',
    description: 'List Microsoft Planner plans the signed-in user is a member of.',
    inputSchema: {
      type: 'object',
      properties: { top: { type: 'integer', minimum: 1, maximum: 400, description: 'Maximum plans (default 50).' } }
    },
    run: listPlannerPlans
  },
  {
    name: 'list_planner_buckets',
    description: 'List buckets in a Planner plan.',
    inputSchema: {
      type: 'object',
      properties: { plan_id: { type: 'string', description: 'Planner plan id from list_planner_plans.' } },
      required: ['plan_id']
    },
    run: listPlannerBuckets
  },
  {
    name: 'list_planner_tasks',
    description: 'List Planner tasks in a plan, or tasks assigned to the signed-in user when plan_id is omitted.',
    inputSchema: {
      type: 'object',
      properties: {
        plan_id: { type: 'string', description: 'Optional plan id.' },
        top: { type: 'integer', minimum: 1, maximum: 400, description: 'Maximum tasks (default 50).' }
      }
    },
    run: listPlannerTasks
  },
  {
    name: 'create_planner_task',
    description: 'Create a Planner task in a plan. Side effect: adds a task to the plan.',
    inputSchema: {
      type: 'object',
      properties: {
        plan_id: { type: 'string', description: 'Plan id.' },
        title: { type: 'string', description: 'Task title.' },
        bucket_id: { type: 'string', description: 'Optional bucket id.' },
        dueDateTime: { type: 'string', description: 'Optional due date/time (ISO 8601).' },
        priority: { type: 'integer', minimum: 0, maximum: 10, description: 'Optional priority (0 urgent .. 10 low).' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel.' }
      },
      required: ['plan_id', 'title']
    },
    run: createPlannerTask
  },
  {
    name: 'update_planner_task',
    description: 'Update a Planner task (title, bucket, percentComplete, priority, due date). Side effect: modifies the task.',
    inputSchema: {
      type: 'object',
      properties: {
        task_id: { type: 'string', description: 'Task id from list_planner_tasks.' },
        title: { type: 'string', description: 'New title.' },
        bucket_id: { type: 'string', description: 'New bucket id.' },
        percentComplete: { type: 'integer', minimum: 0, maximum: 100, description: 'Completion percentage (0-100).' },
        priority: { type: 'integer', minimum: 0, maximum: 10, description: 'Priority (0 urgent .. 10 low).' },
        dueDateTime: { oneOf: [{ type: 'string' }, { type: 'null' }], description: 'New due date/time (ISO 8601) or null to clear.' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel.' }
      },
      required: ['task_id']
    },
    run: updatePlannerTask
  }
]
