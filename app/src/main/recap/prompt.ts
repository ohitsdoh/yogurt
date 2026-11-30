/**
 * Fork addition: the daily recap's words. Pure, so tests can check them: when one is due, what time it covers, which
 * meetings it reads, the prompt Claude gets, and the note's title.
 */

export type RecapMeeting = { title: string; startedAt: number; endedAt: number | null; attendees: string[]; notes: string }

const DAY = 24 * 60 * 60_000
/** a recap never reaches back further than this, however long since the last one (a trip): a long weekend fits */
export const MAX_SPAN = 4 * DAY
/** each meeting's notes are cut to this, so a day of long meetings still fits beside the sessions */
const NOTES_CHARS = 6_000

/** a local day, like 2026-11-30: one recap per day */
export const dayKey = (at: number): string => {
  const d = new Date(at)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** today at the hour, local time */
const todayAt = (now: number, hour: number) => { const d = new Date(now); d.setHours(hour, 0, 0, 0); return d.getTime() }

const weekend = (at: number) => { const d = new Date(at).getDay(); return d === 0 || d === 6 }

/** whether today's recap should be written now: a weekday, past the hour, and today's isn't written yet */
export const recapDue = (now: number, hour: number, lastDay: string | undefined): boolean =>
  !weekend(now) && now >= todayAt(now, hour) && lastDay !== dayKey(now)

/** the workday before today, at the hour: Friday's for a Monday */
export const lastWorkdayAt = (now: number, hour: number): number => {
  const d = new Date(todayAt(now, hour))
  do d.setDate(d.getDate() - 1); while (d.getDay() === 0 || d.getDay() === 6)
  return d.getTime()
}

/**
 * where this recap starts: where the last one ended, or with none, the last workday at the hour (so a Monday's covers
 * Friday and the weekend); at most MAX_SPAN back, at least an hour
 */
export const recapSince = (now: number, lastAt: number | undefined, hour: number): number =>
  Math.max(now - MAX_SPAN, Math.min(lastAt ?? lastWorkdayAt(now, hour), now - 60 * 60_000))

/** "Recap · Mon, Nov 30" */
export const recapTitle = (now: number): string =>
  `Recap · ${new Date(now).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}`

const time = (at: number) => new Date(at).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })

export function meetingsBlock(meetings: RecapMeeting[]): string {
  if (!meetings.length) return '(no meetings in this time)'
  return meetings.map((m) => {
    const notes = m.notes.trim()
    return [`## ${m.title || 'Untitled meeting'}`,
      `- When: ${time(m.startedAt)}${m.endedAt ? ` to ${new Date(m.endedAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}` : ''}`,
      ...(m.attendees.length ? [`- With: ${m.attendees.join(', ')}`] : []),
      notes ? (notes.length > NOTES_CHARS ? `${notes.slice(0, NOTES_CHARS)}…` : notes) : '(no notes)'].join('\n')
  }).join('\n\n')
}

/** what Claude on the work machine is asked: everything it needs is in the message, so it runs with no tools */
export function recapPrompt(o: { now: number; since: number; name: string; sessions: string; meetings: RecapMeeting[] }): string {
  return [
    `Write ${o.name ? `${o.name}'s` : 'my'} morning recap of what ${o.name ? 'they' : 'I'} did from ${time(o.since)} to ${time(o.now)}. It is read first thing in the morning, inside a notes app that shows Markdown.`,
    '',
    'Below are two sources: the meetings recorded in the notes app (with their notes or summaries), and the Claude Code sessions on the work machine (each with its project, what was asked, the files changed and Claude\'s last words).',
    '',
    'Write it like this:',
    '- Start with two or three sentences: the shape of the day, the most important thing that got done, and anything left hanging.',
    '- "## Shipped": what got finished (merged or opened pull requests, finished features, fixes), one bullet each, grouped by project. Name the pull request or branch.',
    '- "## In progress": work started but not finished, and where it was left (the last thing Claude said or asked). Say what the next step is.',
    '- "## Meetings": one bullet per meeting: who, what was decided, what the person owes. Skip this section with no meetings.',
    '- "## Today": a short list of what to pick up first, from loose ends, open questions Claude was waiting on, and commitments from meetings. Most important first.',
    '- Sessions started by a bot or relay (a message saying it was relayed, or on behalf of someone else) go in their own short "## Automated" section, not mixed in with the person\'s own work.',
    '- Merge sessions about the same thing. Skip trivial ones (a single "yes", a quick lookup) unless they finished something.',
    '- Be concrete and brief: names, numbers, branches, pull requests. No filler, no preamble, no closing line. Never make anything up: if a source doesn\'t say whether something finished, say it was left in progress.',
    '',
    '<meetings>',
    meetingsBlock(o.meetings),
    '</meetings>',
    '',
    '<claude_code_sessions>',
    o.sessions.trim() || '(no Claude Code sessions in this time)',
    '</claude_code_sessions>',
  ].join('\n')
}
