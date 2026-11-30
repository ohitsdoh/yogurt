import { createHash } from 'node:crypto'
import type { Store } from '../store'
import type { Library } from '../library/store'
import type { Queue } from '../notes/queue'
import type { NotesModel } from '../notes/model'
import type { Llm } from '../notes/enhance'
import type { Embedder } from '../library/embedder'
import { claudeLane } from '../claude'
import { viaClaude } from '../../shared/claude'
import { factDate, fromYou, type Fact, type Kind, type Source } from '../../shared/memories'
import { learnStamp, MemoryStore } from './store'
import { citeSummary, decisionLog, folderFacts, folderIdeas, folderRecallText, folderSummaryPrompt, namedFolders, overviewOf, tidySummary, type Places } from './overview'
import type { DecisionEntry, FolderIdea, FolderOverview } from '../../shared/overview'
import { isMine, selfNames } from '../../shared/todos'
import { memoryCommand, conversationPrompt, meetingPrompt, notePrompt, parseLearned, recallText, type Learned } from './prompts'

/**
 * Fork addition: memories. Yogurt learns lasting facts from finished meetings and from Ask conversations, in the
 * background on the local model (a 'folder' job: never while recording, giving way to anything asked for), or with
 * Claude when the person asks for a relearn. Every Ask question gets what bears on it (recall). The person sees and
 * edits all of it on the Memories page.
 */

/** how close (dot product of unit vectors) counts as: the same fact; bearing on a question; what "forget …" meant */
const SAME = 0.9, RELEVANT = 0.2, MEANT = 0.45
/** facts shown to a model as already known; given to an Ask question; of the person's own, given always */
const KNOWN = 25, RECALLED = 12, ABOUT_ME = 8
/** looked for new meetings and turns this often (and soon after launch) */
const EVERY_MS = 3 * 60_000
/** an Ask question waits at most this long for its embedding (the engine may be busy learning): words instead */
const QUERY_MS = 1500
/** a folder overview's timeline holds at most this many things (overview.ts) */
const TIMELINE = 12

type Deps = {
  store: Pick<Store, 'db' | 'meeting' | 'notes' | 'folders' | 'folder' | 'foldersOf' | 'folderMeetingIds' | 'createFolder' | 'offerFolder'>
  library: Pick<Library, 'turns' | 'conversation'>
  /** fork: notes the person writes in folders, learned from like meetings */
  /** fork: the folder list changed here (a suggested folder made): the windows and folder suggestions follow */
  foldersChanged?: () => void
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

export function hookMemories(d: Deps) {
  const memories = new MemoryStore(d.store.db)
  // fork: the folder reads overviews make often, prepared once
  const meetingPlaces = d.store.db.prepare('SELECT fm.meeting_id, f.id, f.name FROM folder_meetings fm JOIN folders f ON f.id = fm.folder_id JOIN meetings m ON m.id = fm.meeting_id WHERE m.trashed_at IS NULL')
  const meetingsFiledSince = d.store.db.prepare(`SELECT fm.folder_id, count(*) AS n FROM folder_meetings fm JOIN memories_folder_seen s ON s.folder_id = fm.folder_id
    JOIN meetings m ON m.id = fm.meeting_id WHERE fm.added_at > s.at AND m.trashed_at IS NULL GROUP BY fm.folder_id`)
  const liveMeetings = d.store.db.prepare('SELECT id FROM meetings WHERE trashed_at IS NULL')
  const queued = new Set<string>()
  /** each source's stamp at the last sweep: one is learned once it stayed the same for a sweep (edits settle first) */
  const seen = new Map<string, string>()
  /** every fact's vector by this embedding model, kept as facts change */
  let vectors: Map<number, Float32Array> | undefined
  let relearning: Promise<void> | undefined
  /** what is still to learn, as of the last look (the Memories page shows it) */
  let left = 0

  /** every fact's vector: made for the ones without (new, edited, or from another model) */
  const ensureVectors = async (): Promise<Map<number, Float32Array> | undefined> => {
    if (!d.embedder.ready()) return undefined
    const model = d.embedder.model()
    vectors ??= memories.vectors(model)
    const missing = memories.withoutVector(model)
    for (let i = 0; i < missing.length; i += 16) {
      const part = missing.slice(i, i + 16)
      const vs = await d.embedder.docs(part.map((f) => ({ title: f.subject || f.kind, text: f.text })))
      vs?.forEach((v, k) => { memories.setVector(part[k].id, model, v); vectors!.set(part[k].id, v) })
    }
    return vectors
  }
  /** the k facts nearest a vector, at least min close */
  const nearest = (v: Float32Array, all: Map<number, Float32Array>, k: number, min = -1) =>
    [...all].map(([id, w]) => ({ id, s: dot(v, w) })).filter((c) => c.s >= min).sort((a, b) => b.s - a.s).slice(0, k)
  const changed = () => { left = pending().length; d.changed() }

  /** what a model should see as known: the facts nearest the text, those about its people, and the person's own */
  const knownFor = async (text: string, people: string[]): Promise<Fact[]> => {
    // a replaced decision is history: the model sees what holds now
    const all = memories.facts().filter((f) => !f.supersededBy)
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
      const f = memories.fact(l.id)
      if (f) memories.update(f.id, f.edited ? { source } : { text: l.text, source })
      if (f && !f.edited) vectors?.delete(f.id)
    }
    // fork: a decision that replaces an earlier one: the new one is added, the old one points at it
    for (const l of learned) if (l.op === 'supersede') {
      const old = memories.fact(l.id)
      if (!old || old.supersededBy) continue
      const vs = await ensureVectors()
      const v = vs && (await d.embedder.docs([{ title: old.subject || old.kind, text: l.text }]))?.[0]
      const id = memories.add({ kind: old.kind, subject: old.subject, text: l.text, sources: [source] }, v ? { model: d.embedder.model(), v } : undefined)
      if (v) vs?.set(id, v)
      memories.supersede(old.id, id)
    }
    const adds = learned.filter((l): l is Extract<Learned, { op: 'add' }> => l.op === 'add')
    const vs = adds.length ? await ensureVectors() : undefined
    const made = vs ? await d.embedder.docs(adds.map((l) => ({ title: l.subject || l.kind, text: l.text }))) : undefined
    adds.forEach((l, i) => {
      const v = made?.[i], same = v && vs && nearest(v, vs, 1, SAME)[0]
      if (same) return memories.update(same.id, { source })
      const id = memories.add({ kind: l.kind, subject: l.subject, text: l.text, sources: [source] }, v ? { model: d.embedder.model(), v } : undefined)
      // the next one in this batch can match it
      if (v) vs?.set(id, v)
    })
    if (learned.length) changed()
  }

  /**
   * Finished meetings with a summary, notes with typed words and no summary (typed by hand, made from an uploaded file,
   * or a note from before notes became meeting notes: learned again once it has one), and threads with answered turns,
   * that changed since they were learned
   */
  function pending(): Item[] {
    const out: Item[] = []
    const meetings = d.store.db.prepare(`SELECT m.id, n.enhanced, n.mine FROM meetings m JOIN notes n ON n.meeting_id = m.id WHERE m.trashed_at IS NULL AND (
      (m.state IN ('done', 'stopped') AND TRIM(coalesce(n.enhanced, '')) != '') OR (m.state = 'prepared' AND TRIM(coalesce(n.enhanced, '')) = '' AND TRIM(n.mine) != ''))`).all() as Array<Record<string, unknown>>
    for (const r of meetings) {
      const id = String(r.id), key = `meeting:${id}`, stamp = learnStamp(r.enhanced == null ? null : String(r.enhanced), String(r.mine))
      if (memories.learned(key) !== stamp) out.push({ key, stamp, meetingId: id, ask: async (llm) => {
        const m = d.store.meeting(id), n = d.store.notes(id)
        if (!m || !(n.enhanced?.trim() || n.mine.trim())) return undefined
        // the rest of the model's window, less what it knows and writes (about 3 characters a token)
        const room = Math.max(4000, (llm.contextSize - 3000) * 3)
        const source: Source = { type: 'meeting', id, title: m.title, at: m.startedAt }
        if (!n.enhanced?.trim()) {
          const known = await knownFor(n.mine.slice(0, 6000), [])
          return { known, maxTokens: 700, source, prompt: notePrompt({ title: m.title, date: day(m.startedAt), kind: 'note', folders: d.store.foldersOf(id).map((f) => f.name), body: n.mine.slice(0, room) }, known, d.me()) }
        }
        const people = m.attendees.map((a) => a.name).filter(Boolean)
        const known = await knownFor(n.enhanced.slice(0, 6000), people)
        return { known, maxTokens: 900, source,
          prompt: meetingPrompt({ title: m.title, date: day(m.startedAt), people, summary: n.enhanced.slice(0, room), mine: n.mine.slice(0, room / 4) }, known, d.me()) }
      } })
    }
    const threads = d.store.db.prepare("SELECT conversation_id, MAX(id) AS last FROM conversation_turns WHERE answer != '' AND stopped = 0 GROUP BY conversation_id").all() as Array<Record<string, unknown>>
    for (const r of threads) {
      const id = String(r.conversation_id), key = `conversation:${id}`, stamp = String(r.last)
      if (Number(memories.learned(key) ?? 0) < Number(stamp)) out.push({ key, stamp, ask: async () => {
        const after = Number(memories.learned(key) ?? 0)
        // what the person said since; "remember …" and "forget …" were kept as they were said
        const turns = d.library.turns(id).filter((t) => t.id > after && t.id <= Number(stamp) && t.answer && !t.stopped)
          .map((t) => ({ question: viaClaude(t.question).text, answer: t.answer })).filter((t) => !memoryCommand(t.question))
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
    if (!signal?.aborted) memories.setLearned(item.key, item.stamp)
  }

  /** fork: where each meeting and note sits, for sorting facts into folders (overview.ts) */
  function places(): Places {
    const out: Places = new Map()
    const put = (key: string, id: unknown, name: unknown) => { const list = out.get(key) ?? []; list.push({ id: String(id), name: String(name) }); out.set(key, list) }
    for (const r of meetingPlaces.all() as Array<Record<string, unknown>>) put(`meeting:${r.meeting_id}`, r.id, r.name)
    return out
  }
  /** a folder's facts, and a hash of them (with its name) that says when its summary is out of date */
  function factsOf(folder: { id: string; name: string }, all = memories.facts(), where = places()) {
    const facts = folderFacts(all, folder, where)
    // fork: the person's context for the folder is part of what it is written from: changing it writes it again
    const context = memories.folderContext(folder.id)
    // v2: summaries mark the facts behind each sentence, so ones written before are written again once
    return { facts, context, stamp: hash(`v2\0${folder.name}\0${context ? `${context}\0` : ''}${facts.map((f) => `${f.id}:${f.updatedAt}`).sort().join(',')}`) }
  }
  /**
   * By folder looked at before: facts learned (or heard again) and meetings filed there since. The person's own note
   * edits don't count. folderFacts decides each fact on its own, so only the facts newer than the look are sorted.
   */
  function freshSince(folders: Array<{ id: string; name: string }>, seenAt: Map<string, number>, all = memories.facts(), where = places()): Record<string, number> {
    const filed = new Map((meetingsFiledSince.all() as Array<Record<string, unknown>>).map((r) => [String(r.folder_id), Number(r.n)]))
    const out: Record<string, number> = {}
    for (const folder of folders) {
      const since = seenAt.get(folder.id)
      if (since == null) continue
      const n = folderFacts(all.filter((f) => f.updatedAt > since), folder, where).length + (filed.get(folder.id) ?? 0)
      if (n) out[folder.id] = n
    }
    return out
  }
  const summaryKey = (folderId: string) => `folder-summary:${folderId}`
  /**
   * One folder's "where it stands" written (again) on the local model, its [n] marks kept as the facts they name; the
   * windows are told when it starts (it shows as writing) and when it is done. Nothing when one is already on its way.
   */
  function writeSummary(folder: { id: string; name: string }, facts: Fact[], stamp: string, context = ''): Promise<void> {
    const key = summaryKey(folder.id)
    if (queued.has(key)) return Promise.resolve()
    queued.add(key)
    d.changed()
    return d.queue.enqueue(async (signal) => {
      const llm = await d.model.llm(signal)
      const { prompt, given } = folderSummaryPrompt(folder.name, facts, day, context)
      const answer = await llm.chat(prompt, () => {}, { maxTokens: 360, temperature: 0.2 })
      const { text, cites } = citeSummary(tidySummary(answer), given)
      if (!signal.aborted && text) memories.setSummary(folder.id, stamp, text, { cites })
    }, 'folder').catch((e) => console.error('could not write the overview of folder', folder.id, e)).finally(() => { queued.delete(key); d.changed() })
  }
  /**
   * Each folder whose facts changed and then stayed the same for a sweep gets its "where it stands" written again,
   * one background job each (all at once when forced); a folder with no facts left has none, and the person's own
   * words stay until they ask for a rewrite.
   */
  function summarize(force = false): Promise<void> {
    const all = memories.facts(), where = places()
    const jobs: Promise<void>[] = []
    let cleared = false
    for (const folder of d.store.folders()) {
      const { facts, stamp, context } = factsOf(folder, all, where)
      const key = summaryKey(folder.id)
      const had = memories.summary(folder.id)
      if (had?.edited) continue
      if (!facts.length) { if (had) { memories.clearSummary(folder.id); cleared = true } continue }
      if (had?.stamp === stamp) continue
      const settled = force || seen.get(key) === stamp
      seen.set(key, stamp)
      if (settled) jobs.push(writeSummary(folder, facts, stamp, context))
    }
    if (cleared) changed()
    return Promise.all(jobs).then(() => { if (jobs.length) changed() })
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
        .catch((e) => console.error('could not learn memories from', item.key, e)).finally(() => { queued.delete(item.key) }))
    }
    return Promise.all(jobs).then(() => { if (jobs.length) changed() }).then(() => summarize(force))
  }

  const api = {
    /** the background sweeps: soon after launch, then every few minutes */
    start() {
      setTimeout(() => void sweep(), 30_000).unref?.()
      setInterval(() => void sweep(), EVERY_MS).unref?.()
    },
    /** what memories hold that bears on a question, for its prompt ('' when nothing does) */
    async recall(question: string): Promise<string> {
      const all = memories.facts().filter((f) => !f.supersededBy)
      if (!all.length && !d.store.folders().length) return ''
      const pick = new Set(all.filter((f) => f.kind === 'me').slice(0, ABOUT_ME).map((f) => f.id))
      const vs = await ensureVectors().catch(() => undefined)
      const q = vs && await within(d.embedder.query(question), QUERY_MS).catch(() => undefined)
      if (q && vs) for (const c of nearest(q, vs, RECALLED, RELEVANT)) pick.add(c.id)
      else {
        // no embedding (yet, or not in time): facts that share a word with the question
        const asked = new Set(words(question))
        for (const f of all) if (pick.size < RECALLED + ABOUT_ME && words(`${f.subject} ${f.text}`).some((w) => asked.has(w))) pick.add(f.id)
      }
      // fork: a folder the question names brings its overview (where it stands, decisions that hold now)
      const named = namedFolders(question, d.store.folders()).slice(0, 2)
      const everything = named.length ? memories.facts() : [], where = named.length ? places() : new Map()
      const folders = named.map((folder) => {
        const { facts, stamp } = factsOf(folder, everything, where)
        const decisions = facts.filter((f) => f.kind === 'decision' && !f.supersededBy).sort((a, b) => factDate(b) - factDate(a))
        // the person's own summary, once newer facts came in, may say what no longer holds: the decisions speak instead
        const s = memories.summary(folder.id)
        const summary = s && !(s.edited && s.stamp !== stamp) ? s.text : undefined
        return summary || decisions.length ? folderRecallText(folder.name, summary, decisions, day) : ''
      }).filter(Boolean)
      return [recallText(all.filter((f) => pick.has(f.id)), day), ...folders].filter(Boolean).join('\n\n')
    },
    /** fork: every decision, newest first, with its folders and who was in its meetings (overview.ts) */
    decisionLog(): DecisionEntry[] {
      return decisionLog(memories.facts(), d.store.folders(), places(), (id) => d.store.meeting(id)?.attendees.map((a) => a.name).filter(Boolean) ?? [])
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
      const f = best ? memories.fact(best.id) : undefined
      if (f) api.remove(f.id)
      return f
    },
    facts: () => memories.facts(),
    /** fork: a folder's overview, from what memories know (overview.ts); undefined for a folder that is gone */
    overview(folderId: string): FolderOverview | undefined {
      const folder = d.store.folder(folderId)
      if (!folder) return undefined
      const all = memories.facts()
      const { facts, stamp } = factsOf(folder, all)
      const s = memories.summary(folderId)
      const byId = new Map(all.map((f) => [f.id, f]))
      const summary = s ? { text: s.text, at: s.at, edited: s.edited, stale: s.stamp !== stamp, cites: s.cites.map((id) => byId.get(id) ?? null) } : null
      // newest first, and the timeline shows at most 12 things: no more meetings are read than that
      const meetings = d.store.folderMeetingIds(folderId).slice(0, TIMELINE).flatMap((id) => { const m = d.store.meeting(id); return m ? [{ id, title: m.title, at: m.startedAt }] : [] })
      const seenAt = memories.seenAt(folderId)
      const names = selfNames([d.me()])
      return overviewOf({ folderId, facts, summary, context: memories.folderContext(folderId), writing: queued.has(summaryKey(folderId)), meetings,
        seenAt, fresh: seenAt == null ? 0 : freshSince([folder], new Map([[folderId, seenAt]]), facts)[folderId] ?? 0, mine: (subject) => isMine(subject, names) })
    },
    /** fork: a folder's "where it stands" written again now, from its facts as they are (an edit of the person's is replaced) */
    rewriteSummary(folderId: string): Promise<void> {
      const folder = d.store.folder(folderId)
      if (!folder) return Promise.resolve()
      const { facts, stamp, context } = factsOf(folder)
      return facts.length ? writeSummary(folder, facts, stamp, context) : Promise.resolve()
    },
    /**
     * fork: what the person says about a folder, read whenever its overview is written; saving it writes the overview
     * again now (unless the person wrote that themself). Blank removes it.
     */
    setContext(folderId: string, text: string): Promise<void> {
      const folder = d.store.folder(folderId)
      if (!folder) return Promise.resolve()
      const words = text.trim()
      if (words === memories.folderContext(folderId)) return Promise.resolve()
      memories.setFolderContext(folderId, words)
      d.changed()
      return memories.summary(folderId)?.edited ? Promise.resolve() : api.rewriteSummary(folderId)
    },
    /** fork: the person's own "where it stands" for a folder; blank goes back to the written one at the next sweep */
    editSummary(folderId: string, text: string) {
      const folder = d.store.folder(folderId)
      if (!folder) return
      const words = text.replace(/\s+/g, ' ').trim()
      if (!words) memories.clearSummary(folderId)
      else memories.setSummary(folderId, factsOf(folder).stamp, words, { edited: true, cites: memories.summary(folderId)?.cites ?? [] })
      d.changed()
    },
    /** fork: projects that keep coming up in meetings with no folder for them yet (overview.ts) */
    folderIdeas(): FolderIdea[] {
      const live = new Set((liveMeetings.all() as Array<Record<string, unknown>>).map((r) => String(r.id)))
      return folderIdeas(memories.facts(), d.store.folders(), memories.dismissedFolderNames(), (id) => live.has(id))
    },
    /** fork: a suggested folder made: its meetings are offered for it, each waiting on the person like any suggestion */
    createIdeaFolder(name: string) {
      const idea = api.folderIdeas().find((i) => i.name.toLocaleLowerCase() === name.toLocaleLowerCase())
      const folder = d.store.createFolder(idea?.name ?? name)
      if (idea) d.store.offerFolder(folder.id, idea.meetingIds)
      d.changed(); d.foldersChanged?.()
      return folder
    },
    dismissIdea(name: string) { memories.dismissFolderName(name.replace(/\s+/g, ' ').trim().toLocaleLowerCase()); d.changed() },
    /** fork: the person looked at a folder's page now (the page tells the sidebar itself: no broadcast) */
    seen(folderId: string) { memories.setSeen(folderId) },
    /** fork: by folder, how much is new since the person last looked (folders never looked at have nothing new) */
    fresh: (): Record<string, number> => freshSince(d.store.folders(), memories.seenAll()),
    /** a fact the person gives; added in a folder's overview (fork), it is filed in that folder */
    add(f: { kind: Kind; subject: string; text: string }, folderId?: string): number {
      const folder = folderId ? d.store.folder(folderId) : undefined
      const source: Source = folder ? { type: 'folder', id: folder.id, title: folder.name, at: Date.now() } : fromYou()
      const id = memories.add({ ...f, sources: [source], edited: true }); changed(); return id
    },
    edit(id: number, f: { kind?: Kind; subject?: string; text?: string }) { memories.update(id, { ...f, edited: true }); if (f.text !== undefined) vectors?.delete(id); changed() },
    remove(id: number) { memories.remove(id); vectors?.delete(id); changed() },
    pending: () => left,
    relearning: () => !!relearning,
    /**
     * Everything learned again (facts stay; new ones merge in). With Claude: one source after another now, off the
     * local queue; without: the background sweep, at once.
     */
    relearn(o: { claude?: boolean } = {}): Promise<void> {
      if (relearning) return relearning
      memories.forgetLearned()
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
export type Memories = ReturnType<typeof hookMemories>

/** the hooked memories (index.ts), for Ask; undefined in tests that don't hook them */
let current: Memories | undefined
export const memoriesNow = (): Memories | undefined => current
