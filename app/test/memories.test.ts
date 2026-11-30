import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore } from '../src/main/store'
import { Library } from '../src/main/library/store'
import { hookMemories } from '../src/main/memories'
import { memoryRequest, askMemories } from '../src/main/memories/ask'
import { memoryCommand, parseLearned, recallText } from '../src/main/memories/prompts'
import { DatabaseSync } from 'node:sqlite'
import { MemoryStore } from '../src/main/memories/store'

describe('parseLearned', () => {
  it('reads a decision that replaces a known one, and drops one about a fact it was not shown', () => {
    expect(parseLearned('SUPERSEDES F3 | The price is $36k.\nSUPERSEDE 4 | x\nSUPERSEDES F9 | unknown', new Set([3, 4])))
      .toEqual([{ op: 'supersede', id: 3, text: 'The price is $36k.' }, { op: 'supersede', id: 4, text: 'x' }])
  })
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

describe('hookMemories', () => {
  const dirs: string[] = []
  afterEach(() => { vi.useRealTimers(); dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })) })
  /** a store with one summarized meeting; a model that answers with `answer`; an embedder by word overlap */
  const setup = (answer: string) => {
    vi.useFakeTimers()
    const dir = mkdtempSync(join(tmpdir(), 'yogurt-memories-')); dirs.push(dir)
    const store = openStore(join(dir, 'yogurt.db'))
    const library = new Library(store.db)
    const m = store.createMeeting({ title: 'Slack call w Adam', startedAt: Date.UTC(2026, 10, 27), endedAt: Date.UTC(2026, 10, 27, 1), eventId: null, app: 'Slack', attendees: [{ name: 'Adam Gareau', email: null }], state: 'done' })
    store.setNotes(m.id, { enhanced: '- Adam runs onboarding\n- Beta ships Friday' })
    const prompts: string[] = []
    let reply = answer
    const llm = { contextSize: 16000, count: async (t: string[]) => t.map(() => 1), chat: async (p: string) => { prompts.push(p); return reply } }
    // a toy embedding: one dimension per word, so the same words are the same fact
    const words = ['adam', 'onboarding', 'beta', 'friday', 'tea', 'pricing', 'deck']
    const vec = (t: string) => { const v = Float32Array.from(words, (w) => t.toLowerCase().includes(w) ? 1 : 0); const n = Math.hypot(...v) || 1; return v.map((x) => x / n) }
    const embedder = { ready: () => true, model: () => 'toy@7', query: async (q: string) => vec(q), docs: async (items: Array<{ title: string; text: string }>) => items.map((i) => vec(`${i.title} ${i.text}`)) }
    const queue = { enqueue: async (job: (s: AbortSignal) => Promise<void>) => job(new AbortController().signal) }
    const changed = vi.fn()
    const memories = hookMemories({ store, library, queue, model: { llm: async () => llm as never }, embedder, me: () => 'Dan Oh', changed })
    return { store, library, memories, prompts, m, changed, say: (a: string) => { reply = a } }
  }

  it("writes a folder's overview from what it learned there, and again only when its facts change", async () => {
    const s = setup('decision | Beta | The beta ships Friday.')
    const folder = s.store.createFolder('Beta launch')
    s.store.addToFolder(folder.id, s.m.id)
    expect(s.memories.overview(folder.id)).toMatchObject({ facts: 0, summary: null })
    await s.memories.sweep(); await s.memories.sweep()
    expect(s.memories.overview(folder.id)).toMatchObject({ facts: 1, summary: null, decisions: [{ text: 'The beta ships Friday.' }] })
    expect(s.memories.overview(folder.id)!.timeline.map((t) => t.type).sort()).toEqual(['decision', 'meeting'])
    // its facts stayed the same for a sweep: the summary is written (the model answers with its one line)
    await s.memories.sweep()
    expect(s.prompts.at(-1)).toContain('where "Beta launch" stands')
    expect(s.memories.overview(folder.id)!.summary?.text).toBe('decision | Beta | The beta ships Friday.')
    const asked = s.prompts.length
    await s.memories.sweep(); await s.memories.sweep()
    expect(s.prompts).toHaveLength(asked)
    // taken out of the folder: no facts, no summary
    s.store.removeFromFolder(folder.id, s.m.id)
    await s.memories.sweep()
    expect(s.memories.overview(folder.id)).toMatchObject({ facts: 0, summary: null })
    expect(s.memories.overview('missing')).toBeUndefined()
  })

  it('keeps a replaced decision as history: Ask and the model see the new one, the overview shows both', async () => {
    const s = setup('decision | Beta | The beta ships Friday.')
    const folder = s.store.createFolder('Beta launch')
    s.store.addToFolder(folder.id, s.m.id)
    await s.memories.sweep(); await s.memories.sweep()
    const old = s.memories.facts()[0]
    // the meeting's notes change; the model answers that the decision moved
    const later = s.store.createMeeting({ title: 'Beta check-in', startedAt: Date.UTC(2026, 10, 28), endedAt: Date.UTC(2026, 10, 28, 1), eventId: null, app: null, attendees: [], state: 'done' })
    s.store.addToFolder(folder.id, later.id)
    s.store.setNotes(later.id, { enhanced: '- Beta moves to Monday' })
    s.say(`SUPERSEDES F${old.id} | The beta ships Monday.`)
    await s.memories.sweep(); await s.memories.sweep()
    const facts = s.memories.facts()
    const fresh = facts.find((f) => f.text === 'The beta ships Monday.')!
    expect(facts.find((f) => f.id === old.id)!.supersededBy).toBe(fresh.id)
    expect(fresh).toMatchObject({ kind: 'decision', subject: 'Beta', sources: [{ type: 'meeting', id: later.id }] })
    expect(await s.memories.recall('when does the beta ship friday monday')).not.toContain('ships Friday')
    const o = s.memories.overview(folder.id)!
    expect(o.decisions.map((f) => f.text)).toEqual(['The beta ships Monday.'])
    expect(o.replaced[fresh.id].map((f) => f.text)).toEqual(['The beta ships Friday.'])
    // removing the new one brings the old one back
    s.memories.remove(fresh.id)
    expect(s.memories.facts().find((f) => f.id === old.id)!.supersededBy).toBeUndefined()
  })

  it("counts what is new in a folder since the person last looked, and suggests folders for projects that keep coming up", async () => {
    const s = setup('project | Acme renewal | The Acme renewal is in legal review.')
    const folder = s.store.createFolder('Beta launch')
    s.store.addToFolder(folder.id, s.m.id)
    expect(s.memories.fresh()).toEqual({})
    s.memories.seen(folder.id)
    vi.advanceTimersByTime(1000)
    await s.memories.sweep(); await s.memories.sweep()
    // the learned fact mentions neither folder name but its meeting is filed only there
    expect(s.memories.overview(folder.id)).toMatchObject({ fresh: 1 })
    expect(s.memories.fresh()).toEqual({ [folder.id]: 1 })
    vi.advanceTimersByTime(1000)
    s.memories.seen(folder.id)
    expect(s.memories.fresh()).toEqual({})
    // two more meetings about Acme: three in all, no folder for it yet
    for (const n of [1, 2]) {
      const m = s.store.createMeeting({ title: `Acme ${n}`, startedAt: Date.UTC(2026, 10, 27 + n), endedAt: Date.UTC(2026, 10, 27 + n, 1), eventId: null, app: null, attendees: [], state: 'done' })
      s.store.setNotes(m.id, { enhanced: `- Acme renewal, round ${n}` })
    }
    await s.memories.sweep(); await s.memories.sweep()
    const ideas = s.memories.folderIdeas()
    expect(ideas).toMatchObject([{ name: 'Acme renewal' }])
    expect(ideas[0].meetingIds).toHaveLength(3)
    const made = s.memories.createIdeaFolder('acme renewal')
    expect(made.name).toBe('Acme renewal')
    expect(s.store.suggestedMeetings(made.id)).toHaveLength(3)
    expect(s.memories.folderIdeas()).toEqual([])
    s.store.deleteFolder(made.id)
    expect(s.memories.folderIdeas()).toHaveLength(1)
    s.memories.dismissIdea('Acme Renewal ')
    expect(s.memories.folderIdeas()).toEqual([])
  })

  it("gives Ask a folder's overview when the question names it, and lists decisions across folders", async () => {
    const s = setup('decision | Beta | The beta ships Friday.')
    const folder = s.store.createFolder('Beta launch')
    s.store.addToFolder(folder.id, s.m.id)
    await s.memories.sweep(); await s.memories.sweep(); await s.memories.sweep()
    const said = await s.memories.recall('how is the beta launch going?')
    expect(said).toContain('About the folder "Beta launch"')
    expect(said).toContain('Decisions that hold now:')
    expect(await s.memories.recall('tea or coffee?')).not.toContain('About the folder')
    expect(s.memories.decisionLog()).toMatchObject([{ fact: { text: 'The beta ships Friday.' }, folders: [{ id: folder.id }], people: ['Adam Gareau'] }])
  })

  it("writes a folder's summary again with the person's context, which shows on the overview (fork)", async () => {
    const s = setup('decision | Beta | The beta ships Friday.')
    const folder = s.store.createFolder('Beta launch')
    s.store.addToFolder(folder.id, s.m.id)
    await s.memories.sweep(); await s.memories.sweep()
    s.say('The beta ships Friday [1].')
    await s.memories.sweep()
    const stamp = () => s.store.db.prepare('SELECT stamp FROM memories_folder_summaries WHERE folder_id = ?').get(folder.id)
    const before = stamp()
    const asked = s.prompts.length
    s.say('The Friday beta is on track for Adam [1].')
    await s.memories.setContext(folder.id, '  Adam owns the launch. ')
    expect(s.prompts.at(-1)).toContain('<context>\nAdam owns the launch.\n</context>')
    expect(s.prompts).toHaveLength(asked + 1)
    expect(s.memories.overview(folder.id)).toMatchObject({ context: 'Adam owns the launch.', summary: { text: 'The Friday beta is on track for Adam[1].', stale: false } })
    expect(stamp()).not.toEqual(before)
    // the same words again: nothing written; a sweep doesn't write it again either
    await s.memories.setContext(folder.id, 'Adam owns the launch.')
    await s.memories.sweep(); await s.memories.sweep()
    expect(s.prompts).toHaveLength(asked + 1)
    // emptied: gone, and written again without it
    await s.memories.setContext(folder.id, '')
    expect(s.memories.overview(folder.id)!.context).toBe('')
    expect(s.prompts.at(-1)).not.toContain('<context>')
  })

  it("cites the facts behind a folder's summary, keeps the person's edit over sweeps, and rewrites it when asked", async () => {
    const s = setup('decision | Beta | The beta ships Friday.')
    const folder = s.store.createFolder('Beta launch')
    s.store.addToFolder(folder.id, s.m.id)
    await s.memories.sweep(); await s.memories.sweep()
    const fact = s.memories.facts()[0]
    s.say('The beta ships Friday [1].')
    await s.memories.sweep()
    expect(s.memories.overview(folder.id)!.summary).toMatchObject({ text: 'The beta ships Friday[1].', edited: false, stale: false, cites: [{ id: fact.id }] })
    // the person's own words: kept through sweeps, even once the facts change
    s.memories.editSummary(folder.id, '  The Friday beta, per the Slack call [1]. ')
    expect(s.memories.overview(folder.id)!.summary).toMatchObject({ text: 'The Friday beta, per the Slack call [1].', edited: true, stale: false, cites: [{ id: fact.id }] })
    s.memories.add({ kind: 'decision', subject: 'Beta launch', text: 'Beta launch moves to Monday.' })
    const asked = s.prompts.length
    await s.memories.sweep(); await s.memories.sweep()
    expect(s.prompts).toHaveLength(asked)
    expect(s.memories.overview(folder.id)!.summary).toMatchObject({ edited: true, stale: true })
    // Rewrite: written again now, the edit replaced
    s.say('The beta moves to Monday [1], not Friday [2].')
    await s.memories.rewriteSummary(folder.id)
    const after = s.memories.overview(folder.id)!.summary!
    expect(after).toMatchObject({ edited: false, stale: false })
    expect(after.cites.map((f) => f?.text)).toEqual(['Beta launch moves to Monday.', 'The beta ships Friday.'])
    // emptied: back to none, written again at the next sweeps
    s.memories.editSummary(folder.id, '   ')
    expect(s.memories.overview(folder.id)!.summary).toBeNull()
  })

  it('learns from a typed note with no summary (fork: a note, or one made from a file), with the note as its source', async () => {
    const s = setup('decision | Acme renewal | The Acme renewal is a 2-year term.')
    s.store.setNotes(s.m.id, { enhanced: '' })
    const folder = s.store.createFolder('Acme renewal')
    const n = s.store.createMeeting({ title: 'Acme MSA', startedAt: Date.UTC(2026, 10, 28), endedAt: null, eventId: null, app: null, attendees: [], state: 'prepared', folderId: folder.id })
    s.store.setNotes(n.id, { mine: 'Term: 24 months. Priya signs.' })
    await s.memories.sweep(); await s.memories.sweep()
    const asked = s.prompts.filter((p) => p.includes('<note>'))
    expect(asked).toHaveLength(1)
    expect(asked[0]).toContain('A note they wrote: Acme MSA')
    expect(asked[0]).toContain('Filed in: Acme renewal')
    expect(asked[0]).toContain('Term: 24 months')
    expect(s.memories.facts()[0].sources[0]).toMatchObject({ type: 'meeting', id: n.id, title: 'Acme MSA' })
    await s.memories.sweep()
    expect(s.prompts.filter((p) => p.includes('<note>'))).toHaveLength(1)
    s.store.setNotes(n.id, { mine: 'Term: 24 months. Priya signed.' })
    await s.memories.sweep(); await s.memories.sweep()
    expect(s.prompts.filter((p) => p.includes('<note>'))).toHaveLength(2)
  })

  it('learns from a finished meeting once it settled, and again only when its notes change', async () => {
    const s = setup('person | Adam Gareau | Adam Gareau runs onboarding.\nproject | Beta | The beta ships Friday.')
    // first seen: it waits a sweep in case it is still being edited
    await s.memories.sweep()
    expect(s.prompts).toHaveLength(0)
    expect(s.memories.pending()).toBe(1)
    await s.memories.sweep()
    expect(s.memories.facts().map((f) => f.text).sort()).toEqual(['Adam Gareau runs onboarding.', 'The beta ships Friday.'])
    expect(s.memories.facts()[0].sources[0]).toMatchObject({ type: 'meeting', id: s.m.id, title: 'Slack call w Adam' })
    expect(s.prompts[0]).toContain('Adam runs onboarding')
    expect(s.memories.pending()).toBe(0)
    await s.memories.sweep()
    expect(s.prompts).toHaveLength(1)
    s.store.setNotes(s.m.id, { mine: 'Adam prefers Slack' })
    await s.memories.sweep()
    expect(s.memories.pending()).toBe(1)
    await s.memories.sweep()
    expect(s.prompts).toHaveLength(2)
  })

  it('a fact it already knows gets one more source instead of a copy, and an edit is never written over', async () => {
    const s = setup('person | Adam Gareau | Adam Gareau runs onboarding.')
    const id = s.memories.add({ kind: 'person', subject: 'Adam Gareau', text: 'Adam runs onboarding for new customers.' })
    await s.memories.sweep(true)
    expect(s.memories.facts()).toHaveLength(1)
    expect(s.memories.facts()[0].sources.map((x) => x.type)).toEqual(['you', 'meeting'])
    // the model is shown what is known, with its number, and asked to update it: the person's edit stands
    expect(s.prompts[0]).toContain(`F${id} [person] Adam Gareau: Adam runs onboarding for new customers.`)
  })

  it('learns what the person said in an Ask thread', async () => {
    const s = setup('me | me | Dan is preparing the pricing deck.')
    s.store.setNotes(s.m.id, { enhanced: '' })
    const cid = s.library.current([], true)
    const turn = s.library.addTurn(cid, "/claude I'm preparing the pricing deck, what should be in it?", Date.now(), false)
    s.library.setTurn(turn, 'A price per seat, and the onboarding plan.', false, [])
    await s.memories.sweep(true)
    expect(s.prompts[0]).toContain("I'm preparing the pricing deck")
    expect(s.prompts[0]).not.toContain('/claude')
    expect(s.memories.facts()[0]).toMatchObject({ kind: 'me', text: 'Dan is preparing the pricing deck.' })
  })

  it('recalls what bears on a question, and the person themself always', async () => {
    const s = setup('NONE')
    s.memories.add({ kind: 'person', subject: 'Adam Gareau', text: 'Adam runs onboarding.' })
    s.memories.add({ kind: 'other', subject: '', text: 'The office serves tea.' })
    s.memories.add({ kind: 'me', subject: '', text: 'Dan leads sales.' })
    const text = await s.memories.recall('who handles onboarding?')
    expect(text).toContain('Adam Gareau: Adam runs onboarding.')
    expect(text).toContain('About the person: Dan leads sales.')
    expect(text).not.toContain('tea')
  })

  it('"remember" and "forget" in Ask', async () => {
    const s = setup('NONE')
    expect(memoryRequest('remember that Adam prefers tea')).toBe('remember')
    expect(memoryRequest('forget about the tea')).toBe('forget')
    expect(memoryRequest('do you remember what Adam said?')).toBeNull()
    const run = async (q: string) => { let out = ''; for await (const t of askMemories(null as never, '', q, [])) out += t; return out }
    expect(await run('remember that Adam prefers tea')).toContain("I'll remember that")
    expect(s.memories.facts()[0]).toMatchObject({ text: 'Adam prefers tea.', sources: [{ type: 'you' }] })
    expect(await run('forget that Adam likes tea')).toContain('Forgot: Adam prefers tea.')
    expect(s.memories.facts()).toHaveLength(0)
  })
})

describe('memoryCommand', () => {
  const fact = 'Adam owns onboarding'
  it.each([
    'remember that Adam owns onboarding',
    'Remember that Adam owns onboarding.\n',
    'remember: Adam owns onboarding',
    'remember this: Adam owns onboarding',
    'Please remember that Adam owns onboarding',
    'Can you remember that Adam owns onboarding?',
    'could you please remember: Adam owns onboarding?',
    'Hey, remember Adam owns onboarding',
    'ok so remember that Adam owns onboarding!',
    'I want you to remember that Adam owns onboarding',
    "I'd like you to keep in mind that Adam owns onboarding",
    'make sure you remember that Adam owns onboarding',
    'retain that Adam owns onboarding',
    'memorize that Adam owns onboarding',
    "don't forget that Adam owns onboarding",
    'don’t forget that Adam owns onboarding',
    'note that Adam owns onboarding',
    'make a note that Adam owns onboarding',
    'take note: Adam owns onboarding',
    'Save to memory: Adam owns onboarding',
    'add to your memory that Adam owns onboarding',
    'store this in memory: Adam owns onboarding',
    'save Adam owns onboarding to memory',
    'Adam owns onboarding, remember that',
    'Adam owns onboarding. Please remember this.',
    'Adam owns onboarding — keep that in mind',
    'Adam owns onboarding (save this to memory)',
    'Adam owns onboarding, remember',
    'Adam owns onboarding. Save to memory, please',
  ])('keeps %j', (said) => expect(memoryCommand(said)).toEqual({ op: 'remember', what: fact }))

  it('keeps a fact that starts with a question word once "that" says it is one', () =>
    expect(memoryCommand("remember that if Adam is out, Bea covers")).toEqual({ op: 'remember', what: "if Adam is out, Bea covers" }))

  it.each([
    'forget that Adam owns onboarding',
    'please forget about Adam owns onboarding',
    'stop remembering that Adam owns onboarding',
    'remove from memory: Adam owns onboarding',
    'delete Adam owns onboarding from your memory',
  ])('forgets %j', (said) => expect(memoryCommand(said)).toEqual({ op: 'forget', what: fact }))

  it.each([
    'What does Adam own?',
    'Do you remember what Adam owns?',
    'Can you remember who owns onboarding?',
    'remember when we talked about onboarding?',
    'Can you remember Adam\'s birthday?',
    "I can't remember who owns onboarding",
    "Thanks, I'll remember that",
    'Did you forget about the onboarding meeting?',
    'What did we decide about memory leaks?',
    'save the notes from yesterday',
    'notes: what did Adam say',
  ])('leaves %j as a question', (said) => expect(memoryCommand(said)).toBeNull())
})

describe('MemoryStore', () => {
  it('carries facts over from the tables of before the rename', () => {
    const db = new DatabaseSync(':memory:')
    db.exec(`CREATE TABLE brain_facts (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, subject TEXT NOT NULL DEFAULT '',
      text TEXT NOT NULL, sources TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, edited INTEGER NOT NULL DEFAULT 0,
      vector BLOB, vector_model TEXT);
      CREATE TABLE brain_learned (source TEXT PRIMARY KEY, stamp TEXT NOT NULL, at INTEGER NOT NULL);
      INSERT INTO brain_facts (kind, subject, text, created_at, updated_at) VALUES ('other', '', 'Adam owns onboarding.', 1, 1);
      INSERT INTO brain_learned (source, stamp, at) VALUES ('meeting:1', 'a', 1);`)
    const store = new MemoryStore(db)
    expect(store.facts().map((f) => f.text)).toEqual(['Adam owns onboarding.'])
    expect(store.learned('meeting:1')).toBe('a')
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'brain%'").all()).toEqual([])
  })
})
