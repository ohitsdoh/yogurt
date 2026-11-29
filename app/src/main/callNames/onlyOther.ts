import type { Meeting, Segment, Store } from '../store'
import { personEmail } from '../../shared/people'
import { loadSettings, updateSettings, type Settings } from '../settings'
import { norm } from './attribute'

/**
 * Fork addition: names for a call in an app Yogurt can't read (a Slack huddle). With nothing read from the call, the
 * meeting's people stand in for it: when exactly one of them is someone other than you, every line of the other side
 * is theirs (the same rule attribute.ts follows for a read call with one other person). Otherwise those lines are Them.
 */

type People = Pick<Meeting, 'attendees' | 'ownEmail'>

/** the one person at the meeting who isn't you, or null (nobody, or more than one) */
export function onlyOtherPerson(m: People, myNames: string[]): string | null {
  const me = new Set(myNames.map(norm).filter(Boolean))
  const own = m.ownEmail ? personEmail(m.ownEmail) : null
  const others = m.attendees.filter((a) => norm(a.name) && !me.has(norm(a.name)) && !(own && a.email && personEmail(a.email) === own))
  return others.length === 1 ? others[0].name.trim() : null
}

/** the lines of the other side whose name changes: all of them named after the one other person, or back to Them */
export function onlyOtherNames(m: People, lines: Pick<Segment, 'id' | 'track' | 'speaker'>[], myNames: string[]): Array<{ id: number; speaker: string | null }> {
  const speaker = onlyOtherPerson(m, myNames)
  return lines.filter((l) => l.track === 'them' && l.speaker !== speaker).map((l) => ({ id: l.id, speaker }))
}

/** names a finished call's lines again; true when any line changed */
export function renameOtherSide(store: Pick<Store, 'segments' | 'setSegmentSpeakers'>, m: People & Pick<Meeting, 'id'>, myNames: string[]): boolean {
  const moved = onlyOtherNames(m, store.segments(m.id, { hidden: true }), myNames)
  if (moved.length) store.setSegmentSpeakers(moved)
  return moved.length > 0
}

/** settings key: calls recorded before this fork named their lines once */
const BACKFILLED = 'forkOtherSideNamed'

/**
 * Keeps those names right: a finished call in an app that can't be read is named again whenever its people change
 * (every attendee edit publishes a meeting change), and calls recorded before this, once, after launch. The call's
 * end is named by callNames/index.ts, with its last lines.
 */
export function hookOtherSide(p: {
  store: Pick<Store, 'segments' | 'setSegmentSpeakers' | 'meetings'>
  /** the call apps whose window is read (callNames' watchIds): an app with none can't be */
  readable: (app: string) => boolean
  myNames: () => string[]
  onChange: (fn: (m: Meeting) => void) => unknown
  changed: (id: string) => void
  settingsFile: string
}) {
  /** who each meeting's lines were last named after: other changes (a title, the calendar) read nothing */
  const named = new Map<string, string | null>()
  const name = (m: Meeting, names = p.myNames()) => {
    if (!m.app || p.readable(m.app) || m.state === 'recording') return
    const who = onlyOtherPerson(m, names)
    if (named.has(m.id) && named.get(m.id) === who) return
    named.set(m.id, who)
    if (renameOtherSide(p.store, m, names)) p.changed(m.id)
  }
  p.onChange((m) => name(m))
  if ((loadSettings(p.settingsFile) as Record<string, unknown>)[BACKFILLED]) return
  // after launch, not before the window
  setTimeout(() => {
    const names = p.myNames()
    for (const m of p.store.meetings({ limit: 500 })) name(m, names)
    updateSettings(p.settingsFile, { [BACKFILLED]: true } as Partial<Settings>)
  }, 5000).unref?.()
}
