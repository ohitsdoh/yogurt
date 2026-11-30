import type { RecapStatus } from '../../shared/recap'
import { loadSettings, updateSettings } from '../settings'
import type { Meeting, Notes, Store } from '../store'
import { dayKey, recapDue, recapPrompt, recapSince, recapTitle, type RecapMeeting } from './prompt'
import { remoteSessions, remoteWrite, validHost } from './remote'

/**
 * Fork addition: the daily recap. Each weekday morning at the hour set (9 by default), once a day, Yogurt reads what the
 * person did since the last one (Monday's covers Friday and the weekend): their meetings here, and their Claude Code sessions on their work machine (over ssh). The
 * claude on that machine writes it up, and it becomes a note of its own in the Daily recap folder, with a notification
 * that opens it. A Mac asleep or with Yogurt closed at the hour gets it as soon as Yogurt is running again. A failed one
 * (the machine unreachable, say) is tried again every half hour, with one notice a day.
 * Off until a host is set in Settings.
 */

export const RECAP_FOLDER = 'Daily recap'
export const DEFAULT_HOUR = 9
const TICK_MS = 60_000
const RETRY_MS = 30 * 60_000


export function hookRecap(d: {
  file: string
  store: Pick<Store, 'meetings' | 'notes' | 'folders' | 'createFolder' | 'folderMeetingIds'>
  /** what the person is called */
  me: () => string
  createNote: (o: { title: string; mine: string; folderId?: string }) => Pick<Meeting, 'id'>
  /** the windows hear of a new note */
  published: (id: string) => void
  foldersChanged: () => void
  notify: (title: string, body: string, id?: string) => void
  /** the Settings page hears the status changed */
  changed: () => void
  now?: () => number
}) {
  const now = d.now ?? Date.now
  let running: Promise<{ id: string } | { error: string }> | undefined
  let failed: { at: number; error: string; noticed: string } | undefined

  const config = () => {
    const s = loadSettings(d.file)
    return { host: s.recap?.host?.trim() ?? '', hour: s.recap?.hour ?? DEFAULT_HOUR, last: s.recapLast }
  }

  function folderId(): string {
    const found = d.store.folders().find((f) => f.name === RECAP_FOLDER)
    if (found) return found.id
    const f = d.store.createFolder(RECAP_FOLDER, { icon: 'coffee', color: 'amber' })
    d.foldersChanged()
    return f.id
  }

  /** meetings (and typed notes) since then, with something in them; not earlier recaps */
  function meetingsSince(since: number, at: number): RecapMeeting[] {
    const recaps = new Set(d.store.folders().filter((f) => f.name === RECAP_FOLDER).flatMap((f) => d.store.folderMeetingIds(f.id)))
    const out: RecapMeeting[] = []
    for (const m of d.store.meetings({ before: at, limit: 300 })) {
      if (m.startedAt < since) break
      if (recaps.has(m.id) || m.state === 'recording') continue
      const n: Notes = d.store.notes(m.id)
      const notes = (n.enhanced?.trim() || n.mine.trim())
      if (!notes && m.state === 'prepared') continue
      out.push({ title: m.title, startedAt: m.startedAt, endedAt: m.endedAt, attendees: m.attendees.map((p) => p.name || p.email || '').filter(Boolean), notes })
    }
    return out.reverse()
  }

  async function write(): Promise<{ id: string }> {
    const { host, hour, last } = config()
    if (!host) throw new Error('No work machine is set')
    const at = now(), since = recapSince(at, last?.at, hour)
    console.info('RECAP', `writing from ${new Date(since).toISOString()} on ${host}`)
    const sessions = await remoteSessions(host, since)
    const meetings = meetingsSince(since, at)
    const text = await remoteWrite(host, recapPrompt({ now: at, since, name: d.me(), sessions, meetings }))
    const note = d.createNote({ title: recapTitle(at), mine: text, folderId: folderId() })
    updateSettings(d.file, { recapLast: { day: dayKey(at), at, id: note.id } })
    d.published(note.id)
    console.info('RECAP', `written (${meetings.length} meetings, ${text.length} chars)`)
    return note
  }

  /** writes one now (whatever the time), unless one is being written; the note's id, or what went wrong */
  function run(): Promise<{ id: string } | { error: string }> {
    running ??= write().then((note) => {
      failed = undefined
      d.notify('Your daily recap is ready', 'What you did since the last one, from your meetings and Claude Code sessions.', note.id)
      return note
    }, (e: unknown) => {
      const error = e instanceof Error ? e.message : String(e)
      console.error('RECAP', 'failed', error)
      const day = dayKey(now())
      if (failed?.noticed !== day) d.notify('The daily recap could not be written', `${error}. Yogurt tries again every half hour.`)
      failed = { at: now(), error, noticed: day }
      return { error }
    }).finally(() => { running = undefined; d.changed() })
    d.changed()
    return running
  }

  function tick() {
    const { host, hour, last } = config()
    if (!host || running || (failed && now() - failed.at < RETRY_MS)) return
    if (recapDue(now(), hour, last?.day)) void run()
  }

  return {
    run,
    status: (): RecapStatus => {
      const { host, hour, last } = config()
      return { host, hour, running: !!running, ...(last ? { last } : {}), ...(failed ? { error: failed.error } : {}) }
    },
    /** host '' turns it off; hour 0 to 23, local time */
    set(host: string, hour: number): boolean {
      host = host.trim()
      if ((host && !validHost(host)) || !Number.isInteger(hour) || hour < 0 || hour > 23) return false
      updateSettings(d.file, { recap: host ? { host, hour } : undefined })
      failed = undefined
      d.changed()
      return true
    },
    tick,
    start() {
      // a while after launch, so the first one doesn't compete with opening; then every minute (which also catches a wake)
      setTimeout(tick, 30_000).unref?.()
      setInterval(tick, TICK_MS).unref?.()
    },
  }
}
