import { describe, expect, it } from 'vitest'
import { dayKey, lastWorkdayAt, MAX_SPAN, meetingsBlock, recapDue, recapPrompt, recapSince, recapTitle } from '../src/main/recap/prompt'
import { validHost } from '../src/main/recap/remote'
import { COLLECT_PY } from '../src/main/recap/collect'

const at = (d: string) => new Date(d).getTime()
const HOUR = 60 * 60_000

describe('daily recap timing', () => {
  it('is due once a weekday, from the hour on', () => {
    expect(recapDue(at('2026-11-30T08:59:00'), 9, '2026-11-27')).toBe(false)
    expect(recapDue(at('2026-11-30T09:00:00'), 9, '2026-11-27')).toBe(true)
    expect(recapDue(at('2026-11-30T16:30:00'), 9, undefined)).toBe(true)
    expect(recapDue(at('2026-11-30T16:30:00'), 9, '2026-11-30')).toBe(false)
    // not on Saturday or Sunday: Monday's covers them
    expect(recapDue(at('2026-11-28T10:00:00'), 9, '2026-11-27')).toBe(false)
    expect(recapDue(at('2026-11-29T10:00:00'), 9, '2026-11-27')).toBe(false)
  })

  it('names the local day', () => {
    expect(dayKey(at('2026-03-04T23:59:00'))).toBe('2026-03-04')
  })

  it('finds the workday before', () => {
    expect(lastWorkdayAt(at('2026-11-30T09:14:00'), 9)).toBe(at('2026-11-27T09:00:00'))
    expect(lastWorkdayAt(at('2026-12-01T09:14:00'), 9)).toBe(at('2026-11-30T09:00:00'))
  })

  it('starts where the last one ended, or the workday before with none, never more than four days back', () => {
    const monday = at('2026-11-30T09:14:00'), tuesday = at('2026-12-01T09:00:00')
    // the first one on a Monday covers Friday and the weekend
    expect(recapSince(monday, undefined, 9)).toBe(at('2026-11-27T09:00:00'))
    expect(recapSince(tuesday, undefined, 9)).toBe(at('2026-11-30T09:00:00'))
    expect(recapSince(monday, at('2026-11-27T09:02:00'), 9)).toBe(at('2026-11-27T09:02:00'))
    expect(recapSince(monday, at('2026-11-01T09:00:00'), 9)).toBe(monday - MAX_SPAN)
    // one written a minute ago still looks back an hour
    expect(recapSince(monday, monday - 60_000, 9)).toBe(monday - HOUR)
  })

  it('titles the note by its day', () => {
    expect(recapTitle(at('2026-11-30T09:00:00'))).toBe('Recap · Mon, Nov 30')
  })
})

describe('daily recap prompt', () => {
  const meeting = { title: 'Pricing sync', startedAt: at('2026-11-29T14:00:00'), endedAt: at('2026-11-29T14:30:00'), attendees: ['Ana', 'Raj'], notes: '## Next steps\n- Me: send the deck' }

  it('carries the meetings and sessions, and says when there are none', () => {
    const p = recapPrompt({ now: at('2026-11-30T09:00:00'), since: at('2026-11-29T09:00:00'), name: 'Daniel', sessions: '## Fix login\n- Project: ~/app', meetings: [meeting] })
    expect(p).toContain("Daniel's morning recap")
    expect(p).toContain('## Pricing sync')
    expect(p).toContain('- With: Ana, Raj')
    expect(p).toContain('Me: send the deck')
    expect(p).toContain('## Fix login')
    expect(p).toContain('## Automated')
    expect(recapPrompt({ now: 0, since: 0, name: '', sessions: '', meetings: [] })).toContain('(no Claude Code sessions in this time)')
    expect(meetingsBlock([])).toBe('(no meetings in this time)')
  })

  it('cuts very long notes', () => {
    const block = meetingsBlock([{ ...meeting, notes: 'x'.repeat(20_000) }])
    expect(block.length).toBeLessThan(7_000)
    expect(block.endsWith('…')).toBe(true)
  })
})

describe('daily recap host', () => {
  it('takes ssh host names and aliases, nothing that could be an option or a command', () => {
    for (const h of ['ubuntu12', 'me@box.example.com', '10.0.0.4', 'work-box_2']) expect(validHost(h)).toBe(true)
    for (const h of ['', '-oProxyCommand=x', 'a b', 'box;rm', '$(x)', 'box\nx']) expect(validHost(h)).toBe(false)
  })

  it('sends a whole Python program', () => {
    expect(COLLECT_PY).toContain("glob.glob(os.path.join(home, '.claude', 'projects', '*', '*.jsonl'))")
  })
})
