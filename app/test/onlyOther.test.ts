import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hookOtherSide, onlyOtherNames, onlyOtherPerson, renameOtherSide } from '../src/main/callNames/onlyOther'

const person = (name: string, email: string | null = null) => ({ name, email })

describe('onlyOtherPerson', () => {
  it('is the one person who is not you', () => {
    expect(onlyOtherPerson({ attendees: [person('Adam Gareau')] }, ['Dan Oh'])).toBe('Adam Gareau')
    expect(onlyOtherPerson({ attendees: [person('Dan Oh'), person('Adam Gareau')] }, ['dan oh'])).toBe('Adam Gareau')
    expect(onlyOtherPerson({ attendees: [person('Dan  Oh'), person('Adam Gareau')] }, ['Dan Oh'])).toBe('Adam Gareau')
    expect(onlyOtherPerson({ attendees: [person('Daniel', 'me@x.com'), person('Adam Gareau')], ownEmail: 'ME@x.com' }, [])).toBe('Adam Gareau')
  })
  it('is nobody with no one else, or with more than one', () => {
    expect(onlyOtherPerson({ attendees: [] }, ['Dan Oh'])).toBeNull()
    expect(onlyOtherPerson({ attendees: [person('Dan Oh')] }, ['Dan Oh'])).toBeNull()
    expect(onlyOtherPerson({ attendees: [person('Adam'), person('Shannon')] }, ['Dan Oh'])).toBeNull()
  })
})

describe('onlyOtherNames', () => {
  const lines = [
    { id: 1, track: 'me' as const, speaker: 'me' },
    { id: 2, track: 'them' as const, speaker: null },
    { id: 3, track: 'them' as const, speaker: 'Adam Gareau' },
  ]
  it('names the other side after the one other person, leaving your lines and lines already named alone', () => {
    expect(onlyOtherNames({ attendees: [person('Adam Gareau')] }, lines, [])).toEqual([{ id: 2, speaker: 'Adam Gareau' }])
  })
  it('puts them back to Them when there is no longer just one other person', () => {
    expect(onlyOtherNames({ attendees: [person('Adam Gareau'), person('Shannon')] }, lines, [])).toEqual([{ id: 3, speaker: null }])
  })
})

it('renameOtherSide saves only what changed', () => {
  const saved: Array<{ id: number; speaker: string | null }>[] = []
  const store = {
    segments: () => [{ id: 7, meetingId: 'm', track: 'them' as const, startMs: 0, endMs: 1, text: 'hi', speaker: null }],
    setSegmentSpeakers: (l: Array<{ id: number; speaker: string | null }>) => { saved.push(l) },
  }
  const m = { id: 'm', attendees: [person('Shannon Galea')] }
  expect(renameOtherSide(store, m, [])).toBe(true)
  expect(saved).toEqual([[{ id: 7, speaker: 'Shannon Galea' }]])
  store.segments = () => [{ id: 7, meetingId: 'm', track: 'them' as const, startMs: 0, endMs: 1, text: 'hi', speaker: 'Shannon Galea' as unknown as null }]
  expect(renameOtherSide(store, m, [])).toBe(false)
  expect(saved).toHaveLength(1)
})

describe('hookOtherSide', () => {
  const dirs: string[] = []
  afterEach(() => { vi.useRealTimers(); dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })) })
  const setup = () => {
    const dir = mkdtempSync(join(tmpdir(), 'yogurt-other-')); dirs.push(dir)
    const settingsFile = join(dir, 'settings.json')
    let speaker: string | null = null
    const reads = { n: 0 }, changed: string[] = []
    const meeting = { id: 'm', app: 'Slack', state: 'done', attendees: [person('Adam Gareau')], title: 'Huddle' } as never as import('../src/main/store').Meeting
    let onChange: (m: typeof meeting) => void = () => {}
    const store = {
      meetings: () => [meeting],
      segments: () => { reads.n++; return [{ id: 1, meetingId: 'm', track: 'them' as const, startMs: 0, endMs: 1, text: 'hi', speaker }] },
      setSegmentSpeakers: (l: Array<{ id: number; speaker: string | null }>) => { speaker = l[0].speaker },
    }
    hookOtherSide({ store, readable: (app) => app === 'Zoom', myNames: () => ['Dan Oh'], onChange: (fn) => { onChange = fn }, changed: (id) => changed.push(id), settingsFile })
    return { meeting, reads, changed, settingsFile, change: (m: typeof meeting) => onChange(m), speaker: () => speaker }
  }
  it('names a call again when its people change, and reads nothing for other changes', () => {
    const s = setup()
    s.change(s.meeting)
    expect(s.speaker()).toBe('Adam Gareau')
    expect(s.changed).toEqual(['m'])
    s.change({ ...s.meeting, title: 'Renamed' })
    expect(s.reads.n).toBe(1)
    s.change({ ...s.meeting, attendees: [person('Adam Gareau'), person('Shannon')] })
    expect(s.speaker()).toBeNull()
    s.change({ ...s.meeting, app: 'Zoom', attendees: [person('Shannon')] })
    expect(s.reads.n).toBe(2)
  })
  it('names calls from before once, after launch', () => {
    vi.useFakeTimers()
    const s = setup()
    vi.advanceTimersByTime(5000)
    expect(s.speaker()).toBe('Adam Gareau')
    expect(JSON.parse(readFileSync(s.settingsFile, 'utf8')).forkOtherSideNamed).toBe(true)
  })
})
