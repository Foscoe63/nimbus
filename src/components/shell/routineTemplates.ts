import type { RoutineSchedule } from '../../lib/types'

export const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
export const WEEKDAY_FULL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/** "9:00" (24h as stored) → "9:00 AM". */
export function formatRoutineTime(hhmm: string): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm || '')
  if (!m) return hhmm || ''
  let h = parseInt(m[1], 10)
  const min = m[2]
  const ap = h >= 12 ? 'PM' : 'AM'
  h = h % 12
  if (h === 0) h = 12
  return h + ':' + min + ' ' + ap
}

export function humanizeSchedule(s: RoutineSchedule): string {
  if (s.type === 'cron') return s.expr
  if (s.type === 'interval') return s.minutes === 1 ? 'Every 1 minute' : 'Every ' + s.minutes + ' minutes'
  const time = formatRoutineTime(s.time)
  if (s.type === 'weekly') return 'Every ' + WEEKDAY_FULL[s.weekday] + ' at ' + time
  const days = (s.days || []).slice().sort((a, b) => a - b)
  if (days.length === 7) return 'Daily at ' + time
  const isWeekdays = days.length === 5 && [1, 2, 3, 4, 5].every((d) => days.includes(d))
  if (isWeekdays) return 'Weekdays at ' + time
  if (!days.length) return 'Daily at ' + time
  if (days.length === 1) return 'Every ' + WEEKDAY_FULL[days[0]] + ' at ' + time
  return days.map((d) => WEEKDAY_SHORT[d]).join(', ') + ' at ' + time
}

export interface RoutineTemplate {
  id: string
  group: 'Chat' | 'Code'
  name: string
  blurb: string
  instructions: string
  schedule: RoutineSchedule
}

const WEEKDAYS = [1, 2, 3, 4, 5]

/** Built-in routine templates shown in the Scheduled tab gallery. */
export const ROUTINE_TEMPLATES: RoutineTemplate[] = [
  {
    id: 'tpl-daily-briefing', group: 'Chat', name: 'Daily briefing', blurb: 'What needs your attention today.',
    instructions: 'Prepare my daily briefing. Cover, in priority order: anything time-sensitive today, unread messages that look urgent, meetings to prepare for, and my top three priorities for the day. Keep it short and scannable, with the most important item first.',
    schedule: { type: 'daily', time: '08:00', days: WEEKDAYS }
  },
  {
    id: 'tpl-inbox-triage', group: 'Chat', name: 'Inbox triage', blurb: 'Sort your inbox by what matters.',
    instructions: 'Triage my inbox. Group messages into: reply today, reply this week, and FYI / no action needed. For each “reply today” item, give a one-line summary and a suggested next step.',
    schedule: { type: 'daily', time: '08:00', days: WEEKDAYS }
  },
  {
    id: 'tpl-meeting-prep', group: 'Chat', name: 'Meeting prep', blurb: 'Walk in ready.',
    instructions: 'Prepare me for today’s meetings. For each meeting: what it is about, who is attending, the decisions or open questions likely to come up, and anything I should read or bring. Flag any conflicts or back-to-back meetings.',
    schedule: { type: 'daily', time: '08:00', days: WEEKDAYS }
  },
  {
    id: 'tpl-weekly-review', group: 'Chat', name: 'Weekly review', blurb: 'Close the week well.',
    instructions: 'Write my weekly review. Summarize what got done this week, what is still open, and anything that slipped. End with: three wins, three lessons, and the three most important things for next week.',
    schedule: { type: 'weekly', weekday: 5, time: '16:00' }
  },
  {
    id: 'tpl-content-ideas', group: 'Chat', name: 'Content ideas', blurb: 'Fresh angles for your next post.',
    instructions: 'Brainstorm content ideas for this week: ten concrete angles, grouped by theme (evergreen, timely, personal). For each idea give a working title and one sentence on why it could land now.',
    schedule: { type: 'weekly', weekday: 1, time: '09:00' }
  },
  {
    id: 'tpl-monitor-topic', group: 'Chat', name: 'Monitor a topic', blurb: 'Track a topic over time.',
    instructions: 'Check what is new on the topic I care about: notable news, releases, discussions, or changes since yesterday. Summarize only what is genuinely new, with links, and say plainly if nothing moved.',
    schedule: { type: 'daily', time: '09:00', days: [0, 1, 2, 3, 4, 5, 6] }
  },
  {
    id: 'tpl-code-briefing', group: 'Code', name: 'Briefing', blurb: 'Start the day knowing the state of the code.',
    instructions: 'Brief me on the state of this repository: recent commits on the current branch, open pull requests needing my review, failing checks, and anything that looks stale or risky. Keep it to a short list of action items.',
    schedule: { type: 'daily', time: '07:18', days: WEEKDAYS }
  },
  {
    id: 'tpl-email-triage', group: 'Code', name: 'Email triage', blurb: 'Code-adjacent mail, sorted.',
    instructions: 'Triage mail related to my projects: group into needs reply today, FYI, and can wait. For each “reply today” item, summarize and draft the reply I should send.',
    schedule: { type: 'daily', time: '07:52', days: WEEKDAYS }
  },
  {
    id: 'tpl-system-health', group: 'Code', name: 'System health check', blurb: 'A quick health check, every day.',
    instructions: 'Run a quick health check on this system: disk space, any failed services or recent errors in logs, and anything that needs attention. Report only problems and how to fix them; say “all healthy” if nothing is wrong.',
    schedule: { type: 'daily', time: '07:47', days: [0, 1, 2, 3, 4, 5, 6] }
  },
  {
    id: 'tpl-issue-triage', group: 'Code', name: 'Issue triage', blurb: 'New issues, sorted and labelled.',
    instructions: 'Triage open issues on this repository: list new or unlabelled issues, suggest labels and priority for each, flag anything likely a bug versus a feature request, and note duplicates.',
    schedule: { type: 'daily', time: '07:23', days: WEEKDAYS }
  },
  {
    id: 'tpl-pr-digest', group: 'Code', name: 'PR review digest', blurb: 'Pull requests waiting on you.',
    instructions: 'Digest the pull requests waiting on me: for each, the title, author, size, whether CI passes, and a one-paragraph summary of what changes. Put the ones needing a decision first.',
    schedule: { type: 'daily', time: '09:00', days: WEEKDAYS }
  },
  {
    id: 'tpl-dependency-check', group: 'Code', name: 'Dependency update check', blurb: 'What is out of date, and what breaks.',
    instructions: 'Check this project’s dependencies for available updates. List outdated packages with current and latest versions, flag major-version bumps, and note anything likely to need code changes.',
    schedule: { type: 'weekly', weekday: 1, time: '09:00' }
  }
]