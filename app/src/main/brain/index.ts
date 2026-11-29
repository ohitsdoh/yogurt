import { createHash } from 'node:crypto'
import type { Store } from '../store'
import type { Queue } from '../notes/queue'
import type { NotesModel } from '../notes/model'
import type { Llm } from '../notes/enhance'
import type { Embedder } from '../library/embedder'
import { claudeLane } from '../claude'
import { BrainStore, type Fact, type Kind, type Source } from './store'
import { conversationPrompt, meetingPrompt, parseLearned, recallText, type Learned } from './prompts'

/**
 * Fork addition: the brain. It learns lasting facts from finished meetings and from Ask conversations, in the
 * background on the local model (a 'folder' job: never while recording, giving way to anything asked for), or with
 * Claude when the person asks for a relearn. Every Ask question gets what bears on it (recall). The person sees and
 * edits all of it on the Brain page.
 */

/** this close (dot product of unit vectors) and a new fact is the one already known */
const SAME = 0.9
/** facts shown to a model as already known, and given to an Ask question */
const KNOWN = 25, RECALLED = 12
/** looked for new meetings and turns this often (and soon after launch) */
const EVERY_MS = 3 * 60_000

type Deps = {
  store: Pick<Store, 'db' | 'meeting' | 'notes'>
  queue: Pick<Queue, 'enqueue'>
  model: Pick<NotesModel, 'llm'>
  embedder: Pick<Embedder, 'ready' | 'model' | 'query' | 'docs'>
  /** the person's name, and their names to leave out of "the people" */
  me: () => string
  changed: () => void
  everyMs?: number
}
type Row = Record<string, unknown>
const day = (ms: number) => new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
const dot = (a: Float32Array, b: Float32Array) => { let s = 0; for (let i = 0; i < Math.min(a.length, b.length); i++) s += a[i] * b[i]; return s }
const hash = (s: string) => createHash('sha1').update(s).digest('hex')

export function hookBrain(d: Deps) {
  const brain = new BrainStore(d.store.db)
  const queued = new Set<string>()
  let vectors: Map<number, Float32Array> | undefined
  let relearning: Promise<void> | undefined

  /** every fact's vector: made for the ones without (new, edited, or from another model) */
  const ensureVectors = async (): Promise<Map<number, Float32Array> | undefined> => {
    if (!d.embedder.ready()) return undefined
    const model = d.embedder.model()
    const missing = brain.withoutVector(model)
    for (let i = 0; i < missing.length; i += 16) {
      const part = missing.slice(i, i + 16)
      const vs = await d.embedder.docs(part.map((f) => ({ title: f.subject || f.kind, text: f.text })))
      vs?.forEach((v, k) => brain.setVector(part[k].id, model, v))
      vectors = undefined
    }
    return (vectors ??= brain.vectors(model))
  }
  const closest = (v: Float32Array, all: Map<number, Float32Array>, k: number) =>
    [...all].map(([id, w]) => ({ id, s: dot(v, w) })).sort((a, b) => b.s - a.s).slice(0, k)

  /** what a model should see as known: the facts nearest the text, those about its people, and the person's own */
  const knownFor = async (text: string, people: string[]): Promise<Fact[]> => {
    const all = brain.facts()
    if (!all.length) return []
    const named = new Set(people.map((p) => p.toLocaleLowerCase()))
    const pick = new Set(all.filter((f) => f.kind === 'me' || named.has(f.subject.toLocaleLowerCase())).map((f) => f.id))
    const vs = await ensureVectors()
    const v = vs && (await d.embedder.docs([{ title: '', text: text.slice(0, 6000) }]))?.[0]
    if (v && vs) for (const c of closest(v, vs, KNOWN)) pick.add(c.id)
    return all.filter((f) => pick.has(f.id)).slice(0, KNOWN)
  }

  /** what a model learned, kept: a new fact this close to a known one is that one (with one more source); edits stand */
  const keep = async (learned: Learned[], source: Source) => {
    const model = d.embedder.model()
    for (const l of learned) {
      if (l.op === 'update') {
        const f = brain.fact(l.id)
        if (f && !f.edited) brain.update(f.id, { text: l.text, source })
        else if (f) brain.update(f.id, { source })
        continue
      }
      const vs = await ensureVectors()
      const v = vs && (await d.embedder.docs([{ title: l.subject || l.kind, text: l.text }]))?.[0]
      const same = v && vs && closest(v, vs, 1).find((c) => c.s >= SAME)
      if (same) brain.update(same.id, { source })
      else brain.add({ kind: l.kind, subject: l.subject, text: l.text, sources: [source] }, v ? { model, v } : undefined)
      vectors = undefined
    }
    if (learned.length) d.changed()
  }

  /** room for what the model reads: the rest of its window, less what it knows and writes (a guess at 3 chars a token) */
  const room = (llm: Llm) => Math.max(4000, (llm.contextSize - 3000) * 3)

  async function learnMeeting(id: string, llm: Llm, signal?: AbortSignal) {
    const m = d.store.meeting(id), n = d.store.notes(id)
    if (!m || !n.enhanced?.trim()) return
    const stamp = hash(`${n.enhanced}\0${n.mine}`)
    const people = m.attendees.map((a) => a.name).filter(Boolean)
    const known = await knownFor(n.enhanced, people)
    const cut = room(llm)
    const answer = await llm.chat(meetingPrompt({ title: m.title, date: day(m.startedAt), people, summary: n.enhanced.slice(0, cut), mine: n.mine.slice(0, cut / 4) }, known, d.me()),
      () => {}, { maxTokens: 900, temperature: 0.2 })
    if (signal?.aborted) return
    await keep(parseLearned(answer, new Set(known.map((f) => f.id))), { type: 'meeting', id, title: m.title, at: m.startedAt })
    brain.setLearned(`meeting:${id}`, stamp)
  }

  async function learnConversation(id: string, llm: Llm, signal?: AbortSignal) {
    const after = Number(brain.learned(`conversation:${id}`) ?? 0)
    const turns = d.store.db.prepare("SELECT id, question, answer FROM conversation_turns WHERE conversation_id = ? AND id > ? AND answer != '' AND stopped = 0 ORDER BY id").all(id, after) as Row[]
    if (!turns.length) return
    const title = String((d.store.db.prepare('SELECT title FROM conversations WHERE id = ?').get(id) as Row | undefined)?.title ?? '') || 'Ask'
    const text = turns.map((t) => ({ question: String(t.question).replace(/^\s*\/claude\b\s*/i, ''), answer: String(t.answer) }))
    const known = await knownFor(text.map((t) => t.question).join('\n'), [])
    const answer = await llm.chat(conversationPrompt(text, known, d.me()), () => {}, { maxTokens: 700, temperature: 0.2 })
    if (signal?.aborted) return
    await keep(parseLearned(answer, new Set(known.map((f) => f.id))), { type: 'conversation', id, title, at: Date.now() })
    brain.setLearned(`conversation:${id}`, String(turns.at(-1)!.id))
  }

  /** what changed since it was learned: finished meetings with a new summary or notes, threads with new turns */
  function pending(): Array<{ key: string; meetingId?: string; learn: (llm: Llm, signal?: AbortSignal) => Promise<void> }> {
    const out: ReturnType<typeof pending> = []
    const meetings = d.store.db.prepare("SELECT m.id, n.enhanced, n.mine FROM meetings m JOIN notes n ON n.meeting_id = m.id WHERE m.trashed_at IS NULL AND m.state = 'done' AND n.enhanced IS NOT NULL AND TRIM(n.enhanced) != ''").all() as Row[]
    for (const r of meetings) {
      const id = String(r.id)
      if (brain.learned(`meeting:${id}`) !== hash(`${r.enhanced}\0${r.mine}`)) out.push({ key: `meeting:${id}`, meetingId: id, learn: (llm, s) => learnMeeting(id, llm, s) })
    }
    const threads = d.store.db.prepare("SELECT conversation_id, MAX(id) AS last FROM conversation_turns WHERE answer != '' AND stopped = 0 GROUP BY conversation_id").all() as Row[]
    for (const r of threads) {
      const id = String(r.conversation_id)
      if (Number(brain.learned(`conversation:${id}`) ?? 0) < Number(r.last)) out.push({ key: `conversation:${id}`, learn: (llm, s) => learnConversation(id, llm, s) })
    }
    return out
  }

  /** each thing to learn, one job at a time on the local model in the background; settles when those are done */
  function sweep(): Promise<void> {
    if (relearning) return Promise.resolve()
    const jobs: Promise<void>[] = []
    for (const p of pending()) {
      if (queued.has(p.key)) continue
      queued.add(p.key)
      jobs.push(d.queue.enqueue(async (signal) => { await p.learn(await d.model.llm(signal), signal) }, 'folder', p.meetingId)
        .catch((e) => console.error('the brain could not learn from', p.key, e)).finally(() => { queued.delete(p.key) }))
    }
    return Promise.all(jobs).then(() => {})
  }
  setTimeout(() => void sweep(), 30_000).unref?.()
  setInterval(() => void sweep(), d.everyMs ?? EVERY_MS).unref?.()

  const api = {
    /** what the brain knows that bears on a question, for its prompt ('' when nothing does) */
    async recall(question: string): Promise<string> {
      const all = brain.facts()
      if (!all.length) return ''
      const pick = new Set(all.filter((f) => f.kind === 'me').slice(0, 8).map((f) => f.id))
      const vs = await ensureVectors().catch(() => undefined)
      const q = vs && await d.embedder.query(question).catch(() => undefined)
      if (q && vs) {
        for (const c of closest(q, vs, RECALLED)) if (c.s > 0.2) pick.add(c.id)
      } else {
        // no embedding model yet: facts that share a word with the question
        const words = new Set(question.toLocaleLowerCase().match(/\p{L}{4,}/gu) ?? [])
        for (const f of all) if (pick.size < RECALLED && (`${f.subject} ${f.text}`.toLocaleLowerCase().match(/\p{L}{4,}/gu) ?? []).some((w) => words.has(w))) pick.add(f.id)
      }
      return recallText(all.filter((f) => pick.has(f.id)), day)
    },
    /** "remember …": kept at once, as the person said it */
    async remember(text: string): Promise<Fact> {
      const kind: Kind = /\b(i|i'm|i am|my|me|mine)\b/i.test(text) ? 'me' : 'other'
      await keep([{ op: 'add', kind, subject: '', text }], { type: 'you', title: 'You', at: Date.now() })
      return brain.facts()[0]
    },
    /** "forget …": the fact nearest what was said, if one is near enough */
    async forget(text: string): Promise<Fact | undefined> {
      const vs = await ensureVectors()
      const q = vs && await d.embedder.query(text)
      const best = q && vs && closest(q, vs, 1).find((c) => c.s > 0.45)
      const f = best ? brain.fact(best.id) : undefined
      if (f) { brain.remove(f.id); vectors = undefined; d.changed() }
      return f
    },
    facts: () => brain.facts(),
    add(f: { kind: Kind; subject: string; text: string }) { const id = brain.add({ ...f, sources: [{ type: 'you', title: 'You', at: Date.now() }] }); brain.update(id, { edited: true }); vectors = undefined; d.changed(); return id },
    edit(id: number, f: { kind?: Kind; subject?: string; text?: string }) { brain.update(id, { ...f, edited: true }); vectors = undefined; d.changed() },
    remove(id: number) { brain.remove(id); vectors = undefined; d.changed() },
    /** how much is still to learn (the Brain page shows it) */
    pending: () => pending().length + (relearning ? 1 : 0),
    relearning: () => !!relearning,
    /**
     * Everything learned again (facts stay; new ones merge in). With Claude: one source after another now, off the
     * local queue; without: the background sweep picks it all up.
     */
    relearn(o: { claude?: boolean } = {}): Promise<void> {
      if (relearning) return relearning
      brain.forgetLearned()
      if (!o.claude) { d.changed(); return sweep() }
      relearning = (async () => {
        d.changed()
        for (const p of pending()) await claudeLane.enqueue(async () => { await p.learn(await d.model.llm(undefined, { claude: true })) }).catch((e) => console.error('relearning with Claude failed for', p.key, e))
      })().finally(() => { relearning = undefined; d.changed() })
      return relearning
    },
    sweep,
  }
  current = api
  return api
}
export type Brain = ReturnType<typeof hookBrain>

/** the brain once hooked (index.ts), for Ask; none in tests that don't hook one */
let current: Brain | undefined
export const brainNow = (): Brain | undefined => current
