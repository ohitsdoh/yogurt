import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore } from '../src/main/store'
import { Library } from '../src/main/library/store'
import { hookBrain } from '../src/main/brain'
import { brainRequest, askBrain } from '../src/main/brain/ask'
import { parseLearned, recallText } from '../src/main/brain/prompts'

describe('parseLearned', () => {
  it('reads facts and updates, and leaves out what it cannot read', () => {
    expect(parseLearned([
      '- person | Adam Gareau | Adam Gareau runs onboarding at Pulse.',
      'commitment | me | You will send the pricing deck by Friday Dec 5.',
      'UPDATE F3 | The beta ships Friday Dec 12.',
      'UPDATE F99 | not a fact it knows',
      'just a sentence',
      'NONE',
    ].join('\n'), new Set([3]))).toEqual([
      { op: 'add', kind: 'person', subject: 'Adam Gareau', text: 'Adam Gareau runs onboarding at Pulse.' },
      { op: 'add', kind: 'commitment', subject: '', text: 'You will send the pricing deck by Friday Dec 5.' },
      { op: 'update', id: 3, text: 'The beta ships Friday Dec 12.' },
    ])
  })
  it('an unknown kind is other', () => {
    expect(parseLearned('gossip | Bob | Bob likes tea.', new Set())).toEqual([{ op: 'add', kind: 'other', subject: 'Bob', text: 'Bob likes tea.' }])
  })
})

it('recallText says where each fact came from', () => {
  const text = recallText([{ id: 1, kind: 'person', subject: 'Adam', text: 'Runs onboarding.', sources: [{ type: 'meeting', id: 'm', title: 'Slack call', at: 0 }], createdAt: 0, updatedAt: 0, edited: false }], () => 'Jan 1, 1970')
  expect(text).toContain('- Adam: Runs onboarding. (from "Slack call", Jan 1, 1970)')
})

describe('hookBrain', () => {
  const dirs: string[] = []
  afterEach(() => { vi.useRealTimers(); dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })) })
  /** a store with one summarized meeting; a model that answers with `answer`; an embedder by word overlap */
  const setup = (answer: string) => {
    vi.useFakeTimers()
    const dir = mkdtempSync(join(tmpdir(), 'yogurt-brain-')); dirs.push(dir)
    const store = openStore(join(dir, 'yogurt.db'))
    const library = new Library(store.db)
    const m = store.createMeeting({ title: 'Slack call w Adam', startedAt: Date.UTC(2026, 10, 27), endedAt: Date.UTC(2026, 10, 27, 1), eventId: null, app: 'Slack', attendees: [{ name: 'Adam Gareau', email: null }], state: 'done' })
    store.setNotes(m.id, { enhanced: '- Adam runs onboarding\n- Beta ships Friday' })
    const prompts: string[] = []
    const llm = { contextSize: 16000, count: async (t: string[]) => t.map(() => 1), chat: async (p: string) => { prompts.push(p); return answer } }
    // a toy embedding: one dimension per word, so the same words are the same fact
    const words = ['adam', 'onboarding', 'beta', 'friday', 'tea', 'pricing', 'deck']
    const vec = (t: string) => { const v = Float32Array.from(words, (w) => t.toLowerCase().includes(w) ? 1 : 0); const n = Math.hypot(...v) || 1; return v.map((x) => x / n) }
    const embedder = { ready: () => true, model: () => 'toy@7', query: async (q: string) => vec(q), docs: async (items: Array<{ title: string; text: string }>) => items.map((i) => vec(`${i.title} ${i.text}`)) }
    const queue = { enqueue: async (job: (s: AbortSignal) => Promise<void>) => job(new AbortController().signal) }
    const changed = vi.fn()
    const brain = hookBrain({ store, library, queue, model: { llm: async () => llm as never }, embedder, me: () => 'Dan Oh', changed })
    return { store, library, brain, prompts, m, changed }
  }

  it('learns from a finished meeting once it settled, and again only when its notes change', async () => {
    const s = setup('person | Adam Gareau | Adam Gareau runs onboarding.\nproject | Beta | The beta ships Friday.')
    // first seen: it waits a sweep in case it is still being edited
    await s.brain.sweep()
    expect(s.prompts).toHaveLength(0)
    expect(s.brain.pending()).toBe(1)
    await s.brain.sweep()
    expect(s.brain.facts().map((f) => f.text).sort()).toEqual(['Adam Gareau runs onboarding.', 'The beta ships Friday.'])
    expect(s.brain.facts()[0].sources[0]).toMatchObject({ type: 'meeting', id: s.m.id, title: 'Slack call w Adam' })
    expect(s.prompts[0]).toContain('Adam runs onboarding')
    expect(s.brain.pending()).toBe(0)
    await s.brain.sweep()
    expect(s.prompts).toHaveLength(1)
    s.store.setNotes(s.m.id, { mine: 'Adam prefers Slack' })
    await s.brain.sweep()
    expect(s.brain.pending()).toBe(1)
    await s.brain.sweep()
    expect(s.prompts).toHaveLength(2)
  })

  it('a fact it already knows gets one more source instead of a copy, and an edit is never written over', async () => {
    const s = setup('person | Adam Gareau | Adam Gareau runs onboarding.')
    const id = s.brain.add({ kind: 'person', subject: 'Adam Gareau', text: 'Adam runs onboarding for new customers.' })
    await s.brain.sweep(true)
    expect(s.brain.facts()).toHaveLength(1)
    expect(s.brain.facts()[0].sources.map((x) => x.type)).toEqual(['you', 'meeting'])
    // the model is shown what is known, with its number, and asked to update it: the person's edit stands
    expect(s.prompts[0]).toContain(`F${id} [person] Adam Gareau: Adam runs onboarding for new customers.`)
  })

  it('learns what the person said in an Ask thread', async () => {
    const s = setup('me | me | Dan is preparing the pricing deck.')
    s.store.setNotes(s.m.id, { enhanced: '' })
    const cid = s.library.current([], true)
    const turn = s.library.addTurn(cid, "/claude I'm preparing the pricing deck, what should be in it?", Date.now(), false)
    s.library.setTurn(turn, 'A price per seat, and the onboarding plan.', false, [])
    await s.brain.sweep(true)
    expect(s.prompts[0]).toContain("I'm preparing the pricing deck")
    expect(s.prompts[0]).not.toContain('/claude')
    expect(s.brain.facts()[0]).toMatchObject({ kind: 'me', text: 'Dan is preparing the pricing deck.' })
  })

  it('recalls what bears on a question, and the person themself always', async () => {
    const s = setup('NONE')
    s.brain.add({ kind: 'person', subject: 'Adam Gareau', text: 'Adam runs onboarding.' })
    s.brain.add({ kind: 'other', subject: '', text: 'The office serves tea.' })
    s.brain.add({ kind: 'me', subject: '', text: 'Dan leads sales.' })
    const text = await s.brain.recall('who handles onboarding?')
    expect(text).toContain('Adam Gareau: Adam runs onboarding.')
    expect(text).toContain('About the person: Dan leads sales.')
    expect(text).not.toContain('tea')
  })

  it('"remember" and "forget" in Ask', async () => {
    const s = setup('NONE')
    expect(brainRequest('remember that Adam prefers tea')).toBe('remember')
    expect(brainRequest('forget about the tea')).toBe('forget')
    expect(brainRequest('do you remember what Adam said?')).toBeNull()
    const run = async (q: string) => { let out = ''; for await (const t of askBrain(null as never, '', q, [])) out += t; return out }
    expect(await run('remember that Adam prefers tea')).toContain("I'll remember that")
    expect(s.brain.facts()[0]).toMatchObject({ text: 'Adam prefers tea.', sources: [{ type: 'you' }] })
    expect(await run('forget that Adam likes tea')).toContain('Forgot: Adam prefers tea.')
    expect(s.brain.facts()).toHaveLength(0)
  })
})
