import { createHash } from 'node:crypto'
import type { Store } from '../store'
import type { Library } from '../library/store'
import type { Queue } from '../notes/queue'
import type { NotesModel } from '../notes/model'
import type { Llm } from '../notes/enhance'
import type { Embedder } from '../library/embedder'
import { claudeLane } from '../claude'
import { viaClaude } from '../../shared/claude'
import { fromYou, type Fact, type Kind, type Source } from '../../shared/brain'
import { BrainStore } from './store'
import { brainCommand, conversationPrompt, meetingPrompt, parseLearned, recallText, type Learned } from './prompts'

/**
 * Fork addition: the brain. It learns lasting facts from finished meetings and from Ask conversations, in the
 * background on the local model (a 'folder' job: never while recording, giving way to anything asked for), or with
 * Claude when the person asks for a relearn. Every Ask question gets what bears on it (recall). The person sees and
 * edits all of it on the Brain page.
 */

/** how close (dot product of unit vectors) counts as: the same fact; bearing on a question; what "forget …" meant */
const SAME = 0.9, RELEVANT = 0.2, MEANT = 0.45
/** facts shown to a model as already known; given to an Ask question; of the person's own, given always */
const KNOWN = 25, RECALLED = 12, ABOUT_ME = 8
/** looked for new meetings and turns this often (and soon after launch) */
const EVERY_MS = 3 * 60_000
/** an Ask question waits at most this long for its embedding (the engine may be busy learning): words instead */
const QUERY_MS = 1500

type Deps = {
  store: Pick<Store, 'db' | 'meeting' | 'notes'>
  library: Pick<Library, 'turns' | 'conversation'>
  queue: Pick<Queue, 'enqueue'>
  model: Pick<NotesModel, 'llm'>
  embedder: Pick<Embedder, 'ready' | 'model' | 'query' | 'docs'>
  /** the person's name, for the prompts */
  me: () => string
  changed: () => void
}
/** something to learn from: what it is, what it was when looked at, and how to ask a model about it */
type Item = { key: string; stamp: string; meetingId?: string; ask: (llm: Llm) => Promise<{ prompt: string; known: Fact[]; source: Source; maxTokens: number } | undefined> }

const day = (ms: number) => new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
const dot = (a: Float32Array, b: Float32Array) => { let s = 0; for (let i = 0; i < Math.min(a.length, b.length); i++) s += a[i] * b[i]; return s }
const hash = (s: string) => createHash('sha1').update(s).digest('hex')
const words = (s: string) => s.toLocaleLowerCase().match(/\p{L}{4,}/gu) ?? []
const within = <T>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<undefined>((r) => setTimeout(() => r(undefined), ms).unref?.())])

export function hookBrain(d: Deps) {
  const brain = new BrainStore(d.store.db)
  const queued = new Set<string>()
  /** each source's stamp at the last sweep: one is learned once it stayed the same for a sweep (edits settle first) */
  const seen = new Map<string, string>()
  /** every fact's vector by this embedding model, kept as facts change */
  let vectors: Map<number, Float32Array> | undefined
  let relearning: Promise<void> | undefined
  /** what is still to learn, as of the last look (the Brain page shows it) */
  let left = 0

  /** every fact's vector: made for the ones without (new, edited, or from another model) */
  const ensureVectors = async (): Promise<Map<number, Float32Array> | undefined> => {
    if (!d.embedder.ready()) return undefined
    const model = d.embedder.model()
    vectors ??= brain.vectors(model)
    const missing = brain.withoutVector(model)
    for (let i = 0; i < missing.length; i += 16) {
      const part = missing.slice(i, i + 16)
      const vs = await d.embedder.docs(part.map((f) => ({ title: f.subject || f.kind, text: f.text })))
      vs?.forEach((v, k) => { brain.setVector(part[k].id, model, v); vectors!.set(part[k].id, v) })
    }
    return vectors
  }
  /** the k facts nearest a vector, at least min close */
  const nearest = (v: Float32Array, all: Map<number, Float32Array>, k: number, min = -1) =>
    [...all].map(([id, w]) => ({ id, s: dot(v, w) })).filter((c) => c.s >= min).sort((a, b) => b.s - a.s).slice(0, k)
  const changed = () => { left = pending().length; d.changed() }

  /** what a model should see as known: the facts nearest the text, those about its people, and the person's own */
  const knownFor = async (text: string, people: string[]): Promise<Fact[]> => {
    const all = brain.facts()
    if (!all.length) return []
    const named = new Set(people.map((p) => p.toLocaleLowerCase()))
    const pick = new Set(all.filter((f) => f.kind === 'me' || named.has(f.subject.toLocaleLowerCase())).map((f) => f.id))
    const vs = await ensureVectors()
    const v = vs && (await d.embedder.docs([{ title: '', text }]))?.[0]
    if (v && vs) for (const c of nearest(v, vs, KNOWN)) pick.add(c.id)
    return all.filter((f) => pick.has(f.id)).slice(0, KNOWN)
  }

  /** what a model learned, kept: a new fact this close to a known one is that one (with one more source); edits stand */
  const keep = async (learned: Learned[], source: Source) => {
    for (const l of learned) if (l.op === 'update') {
      const f = brain.fact(l.id)
      if (f) brain.update(f.id, f.edited ? { source } : { text: l.text, source })
      if (f && !f.edited) vectors?.delete(f.id)
    }
    const adds = learned.filter((l): l is Extract<Learned, { op: 'add' }> => l.op === 'add')
    const vs = adds.length ? await ensureVectors() : undefined
    const made = vs ? await d.embedder.docs(adds.map((l) => ({ title: l.subject || l.kind, text: l.text }))) : undefined
    adds.forEach((l, i) => {
      const v = made?.[i], same = v && vs && nearest(v, vs, 1, SAME)[0]
      if (same) return brain.update(same.id, { source })
      const id = brain.add({ kind: l.kind, subject: l.subject, text: l.text, sources: [source] }, v ? { model: d.embedder.model(), v } : undefined)
      // the next one in this batch can match it
      if (v) vs?.set(id, v)
    })
    if (learned.length) changed()
  }

  /** finished meetings with a summary, and threads with answered turns, that changed since they were learned */
  function pending(): Item[] {
    const out: Item[] = []
    const meetings = d.store.db.prepare("SELECT m.id, n.enhanced, n.mine FROM meetings m JOIN notes n ON n.meeting_id = m.id WHERE m.trashed_at IS NULL AND m.state IN ('done', 'stopped') AND n.enhanced IS NOT NULL AND TRIM(n.enhanced) != ''").all() as Array<Record<string, unknown>>
    for (const r of meetings) {
      const id = String(r.id), key = `meeting:${id}`, stamp = hash(`${r.enhanced}\0${r.mine}`)
      if (brain.learned(key) !== stamp) out.push({ key, stamp, meetingId: id, ask: async (llm) => {
        const m = d.store.meeting(id), n = d.store.notes(id)
        if (!m || !n.enhanced?.trim()) return undefined
        const people = m.attendees.map((a) => a.name).filter(Boolean)
        const known = await knownFor(n.enhanced.slice(0, 6000), people)
        // the rest of the model's window, less what it knows and writes (about 3 characters a token)
        const room = Math.max(4000, (llm.contextSize - 3000) * 3)
        return { known, maxTokens: 900, source: { type: 'meeting', id, title: m.title, at: m.startedAt },
          prompt: meetingPrompt({ title: m.title, date: day(m.startedAt), people, summary: n.enhanced.slice(0, room), mine: n.mine.slice(0, room / 4) }, known, d.me()) }
      } })
    }
    const threads = d.store.db.prepare("SELECT conversation_id, MAX(id) AS last FROM conversation_turns WHERE answer != '' AND stopped = 0 GROUP BY conversation_id").all() as Array<Record<string, unknown>>
    for (const r of threads) {
      const id = String(r.conversation_id), key = `conversation:${id}`, stamp = String(r.last)
      if (Number(brain.learned(key) ?? 0) < Number(stamp)) out.push({ key, stamp, ask: async () => {
        const after = Number(brain.learned(key) ?? 0)
        // what the person said since; "remember …" and "forget …" were kept as they were said
        const turns = d.library.turns(id).filter((t) => t.id > after && t.id <= Number(stamp) && t.answer && !t.stopped)
          .map((t) => ({ question: viaClaude(t.question).text, answer: t.answer })).filter((t) => !brainCommand(t.question))
        if (!turns.length) return undefined
        const known = await knownFor(turns.map((t) => t.question).join('\n'), [])
        return { known, maxTokens: 700, source: { type: 'conversation', id, title: d.library.conversation(id)?.title || 'Ask', at: Date.now() }, prompt: conversationPrompt(turns, known, d.me()) }
      } })
    }
    return out
  }

  /** one source learned: asked, read, kept, and marked as learned as it was when looked at */
  async function learn(item: Item, llm: Llm, signal?: AbortSignal) {
    const asked = await item.ask(llm)
    if (asked) {
      const answer = await llm.chat(asked.prompt, () => {}, { maxTokens: asked.maxTokens, temperature: 0.2 })
      if (signal?.aborted) return
      await keep(parseLearned(answer, new Set(asked.known.map((f) => f.id))), asked.source)
    }
    if (!signal?.aborted) brain.setLearned(item.key, item.stamp)
  }

  /**
   * Each source that changed and then stayed the same for a sweep, one job at a time on the local model in the
   * background (all of them when forced); settles when those jobs are done.
   */
  function sweep(force = false): Promise<void> {
    if (relearning) return Promise.resolve()
    const items = pending()
    left = items.length
    const jobs: Promise<void>[] = []
    for (const item of items) {
      const settled = force || seen.get(item.key) === item.stamp
      seen.set(item.key, item.stamp)
      if (!settled || queued.has(item.key)) continue
      queued.add(item.key)
      jobs.push(d.queue.enqueue(async (signal) => { await learn(item, await d.model.llm(signal), signal) }, 'folder', item.meetingId)
        .catch((e) => console.error('the brain could not learn from', item.key, e)).finally(() => { queued.delete(item.key) }))
    }
    return Promise.all(jobs).then(() => { if (jobs.length) changed() })
  }

  const api = {
    /** the background sweeps: soon after launch, then every few minutes */
    start() {
      setTimeout(() => void sweep(), 30_000).unref?.()
      setInterval(() => void sweep(), EVERY_MS).unref?.()
    },
    /** what the brain knows that bears on a question, for its prompt ('' when nothing does) */
    async recall(question: string): Promise<string> {
      const all = brain.facts()
      if (!all.length) return ''
      const pick = new Set(all.filter((f) => f.kind === 'me').slice(0, ABOUT_ME).map((f) => f.id))
      const vs = await ensureVectors().catch(() => undefined)
      const q = vs && await within(d.embedder.query(question), QUERY_MS).catch(() => undefined)
      if (q && vs) for (const c of nearest(q, vs, RECALLED, RELEVANT)) pick.add(c.id)
      else {
        // no embedding (yet, or not in time): facts that share a word with the question
        const asked = new Set(words(question))
        for (const f of all) if (pick.size < RECALLED + ABOUT_ME && words(`${f.subject} ${f.text}`).some((w) => asked.has(w))) pick.add(f.id)
      }
      return recallText(all.filter((f) => pick.has(f.id)), day)
    },
    /** "remember …": kept at once, as the person said it */
    async remember(text: string): Promise<void> {
      const kind: Kind = /\b(i|i'm|i am|my|me|mine)\b/i.test(text) ? 'me' : 'other'
      await keep([{ op: 'add', kind, subject: '', text }], fromYou())
    },
    /** "forget …": the fact nearest what was said, if one is near enough */
    async forget(text: string): Promise<Fact | undefined> {
      const vs = await ensureVectors()
      const q = vs && await d.embedder.query(text)
      const best = q && vs && nearest(q, vs, 1, MEANT)[0]
      const f = best ? brain.fact(best.id) : undefined
      if (f) api.remove(f.id)
      return f
    },
    facts: () => brain.facts(),
    add(f: { kind: Kind; subject: string; text: string }): number { const id = brain.add({ ...f, sources: [fromYou()], edited: true }); changed(); return id },
    edit(id: number, f: { kind?: Kind; subject?: string; text?: string }) { brain.update(id, { ...f, edited: true }); if (f.text !== undefined) vectors?.delete(id); changed() },
    remove(id: number) { brain.remove(id); vectors?.delete(id); changed() },
    pending: () => left,
    relearning: () => !!relearning,
    /**
     * Everything learned again (facts stay; new ones merge in). With Claude: one source after another now, off the
     * local queue; without: the background sweep, at once.
     */
    relearn(o: { claude?: boolean } = {}): Promise<void> {
      if (relearning) return relearning
      brain.forgetLearned()
      if (!o.claude) { changed(); return sweep(true) }
      relearning = (async () => {
        d.changed()
        for (const item of pending()) await claudeLane.enqueue(async () => { await learn(item, await d.model.llm(undefined, { claude: true })) }).catch((e) => console.error('relearning with Claude failed for', item.key, e))
      })().finally(() => { relearning = undefined; changed() })
      return relearning
    },
    sweep,
  }
  left = pending().length
  current = api
  return api
}
export type Brain = ReturnType<typeof hookBrain>

/** the brain once hooked (index.ts), for Ask; none in tests that don't hook one */
let current: Brain | undefined
export const brainNow = (): Brain | undefined => current
