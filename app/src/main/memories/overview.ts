import { factDate, type Fact } from '../../shared/memories'
import { CITE, uncited } from '../../shared/citations'
import type { DecisionEntry, FolderIdea, FolderOverview } from '../../shared/overview'

/**
 * Fork addition: a folder's overview, written from memories. A fact belongs to a folder through the meetings and notes
 * it came from. When that meeting or note is in several folders, the fact goes to the ones whose name it mentions, or
 * to all of them when it mentions none, so a meeting about Acme and pricing doesn't fill both folders with everything.
 * Facts the person told Yogurt, or that came from Ask, join a folder when their subject is about it.
 */

/** where a meeting or note sits: the names of every folder it is in, by its source key (meeting:<id>, note:<id>) */
export type Places = Map<string, Array<{ id: string; name: string }>>

const SKIP = new Set(['the', 'and', 'for', 'with', 'from', 'into', 'our', 'your', 'meeting', 'meetings', 'notes', 'misc', 'other', 'general'])
/** the words of a text, lower case, three letters or more */
const tokens = (s: string) => s.toLocaleLowerCase().match(/\p{L}[\p{L}\p{N}]{2,}/gu) ?? []
/** a folder name's words that say what it is about */
export const nameWords = (name: string) => tokens(name).filter((w) => !SKIP.has(w))
const mentions = (f: Fact, words: string[]) => {
  if (!words.length) return false
  const said = new Set(tokens(`${f.subject} ${f.text}`))
  return words.some((w) => said.has(w))
}

/** the facts that belong to one folder */
export function folderFacts(facts: Fact[], folder: { id: string; name: string }, places: Places): Fact[] {
  const own = nameWords(folder.name)
  return facts.filter((f) => {
    // added in a folder's overview: filed there, and nowhere else
    const added = f.sources.filter((s) => s.type === 'folder')
    if (added.length) return added.some((s) => s.id === folder.id)
    const homes = f.sources.flatMap((s) => (s.type === 'meeting' || s.type === 'note') && s.id ? [places.get(`${s.type}:${s.id}`) ?? []] : [])
    const here = homes.filter((h) => h.some((p) => p.id === folder.id))
    if (!here.length) {
      // told directly or in Ask: only when its subject is this folder's thing
      const about = homes.length === 0 && f.kind !== 'me' ? nameWords(f.subject) : []
      return about.length > 0 && about.every((w) => own.includes(w))
    }
    // from a meeting or note filed only here: it belongs
    if (here.some((h) => h.length === 1)) return true
    // filed in several: the folders it mentions, or all of them when it mentions none
    const others = here.flatMap((h) => h.filter((p) => p.id !== folder.id))
    return mentions(f, own) || !others.some((p) => mentions(f, nameWords(p.name)))
  })
}

/** at least this many meetings before a project is suggested as a folder, and at most this many suggestions at a time */
const IDEA_MEETINGS = 3, IDEAS = 3

/**
 * Projects (and the subjects of decisions and commitments) heard about in several meetings, that no folder's name
 * already covers and the person hasn't turned down; those in the most meetings first.
 */
export function folderIdeas(facts: Fact[], folders: Array<{ name: string }>, dismissed: Set<string>, live: (meetingId: string) => boolean): FolderIdea[] {
  const people = new Set(facts.filter((f) => f.kind === 'person').map((f) => f.subject.toLocaleLowerCase()))
  const taken = folders.flatMap((f) => nameWords(f.name))
  const groups = new Map<string, { names: Map<string, number>; meetings: Set<string> }>()
  for (const f of facts) {
    if (f.supersededBy || !['project', 'decision', 'commitment'].includes(f.kind)) continue
    const subject = f.subject.replace(/\s+/g, ' ').trim(), key = subject.toLocaleLowerCase()
    if (!subject || key === 'me' || people.has(key) || !nameWords(subject).length) continue
    const g = groups.get(key) ?? { names: new Map(), meetings: new Set() }
    g.names.set(subject, (g.names.get(subject) ?? 0) + 1)
    for (const s of f.sources) if (s.type === 'meeting' && s.id && live(s.id)) g.meetings.add(s.id)
    groups.set(key, g)
  }
  return [...groups].filter(([key, g]) => g.meetings.size >= IDEA_MEETINGS && !dismissed.has(key) && !nameWords(key).some((w) => taken.includes(w)))
    .sort((a, b) => b[1].meetings.size - a[1].meetings.size || a[0].localeCompare(b[0])).slice(0, IDEAS)
    .map(([, g]) => ({ name: [...g.names].sort((a, b) => b[1] - a[1])[0][0], meetingIds: [...g.meetings] }))
}

/** every decision, newest first, with the folders it belongs to and who was in its meetings (the Decision log) */
export function decisionLog(facts: Fact[], folders: Array<{ id: string; name: string }>, places: Places, people: (meetingId: string) => string[]): DecisionEntry[] {
  // folderFacts decides each fact on its own, so only the decisions need sorting into folders
  const decisions = facts.filter((f) => f.kind === 'decision')
  const homes = new Map<number, Array<{ id: string; name: string }>>()
  for (const folder of folders) for (const f of folderFacts(decisions, folder, places)) homes.set(f.id, [...homes.get(f.id) ?? [], { id: folder.id, name: folder.name }])
  const attended = new Map<string, string[]>()
  const who = (id: string) => attended.get(id) ?? attended.set(id, people(id)).get(id)!
  return decisions.sort((a, b) => factDate(b) - factDate(a)).map((f) => ({
    fact: f, folders: homes.get(f.id) ?? [],
    people: [...new Set(f.sources.flatMap((s) => s.type === 'meeting' && s.id ? who(s.id) : []))].sort((a, b) => a.localeCompare(b)),
  }))
}

/** a folder a question names, for Ask: where it stands and the decisions that hold now */
export function folderRecallText(name: string, summary: string | undefined, decisions: Fact[], day: (ms: number) => string): string {
  return [`About the folder "${name}" (it may be out of date: what the meetings say comes first):`,
    ...(summary ? [`Where it stands: ${uncited(summary)}`] : []),
    ...(decisions.length ? ['Decisions that hold now:', ...decisions.slice(0, 10).map((f) => `- ${f.text} (${day(factDate(f))})`)] : [])].join('\n')
}

/** the folders a question names: every meaningful word of the folder's name is in the question */
export function namedFolders<T extends { name: string }>(question: string, folders: T[]): T[] {
  const said = new Set(tokens(question))
  return folders.filter((f) => { const w = nameWords(f.name); return w.length > 0 && w.every((x) => said.has(x)) })
}


/** at most this many facts go into a summary's prompt, numbered [1]… so its sentences can say which they rest on */
const SUMMARY_FACTS = 60

/**
 * The prompt for a folder's "where it stands": a few plain sentences from what is known, each marked with the facts it
 * rests on. Given back with the facts as numbered (newest first), which citeSummary reads the marks against.
 */
export function folderSummaryPrompt(name: string, facts: Fact[], day: (ms: number) => string, context = ''): { prompt: string; given: Fact[] } {
  const given = [...facts].sort((a, b) => factDate(b) - factDate(a)).slice(0, SUMMARY_FACTS)
  const line = (f: Fact, i: number) => `[${i + 1}] (${f.supersededBy ? `${f.kind}, replaced later` : f.kind}) ${f.subject && f.kind !== 'me' ? `${f.subject}: ` : ''}${f.text} (${day(factDate(f))})`
  return { given, prompt: [
    `These are facts from the person's meetings and notes about "${name}", newest first, each with its number.`,
    '<facts>', ...given.map(line), '</facts>', '',
    // fork: the person's own background for the folder steers what matters and how things are named; it is not a fact to cite
    ...(context ? [`What the person says about "${name}" (background to read the facts by, and what they care about most; not a fact, never cite it):`,
      '<context>', context, '</context>', ''] : []),
    `In 2 or 3 short sentences, say where "${name}" stands now: what has been decided, what is next or open, and anything blocking it. Newer facts win over older ones that disagree.`,
    'Name things exactly as the facts do: which survey, study, client, product or person. Never write "a survey" or "the project" when a fact says which one; if no fact says which, say that it is not named.',
    ...(context ? ['Use that background to choose what matters and to name things the way the person does, but say only what the facts support.'] : []),
    'End each sentence with the numbers of the facts it rests on, like [2] or [3][7]. Plain sentences, no list, no heading, nothing made up. If the facts say too little, write one sentence about what is known.',
  ].join('\n') }
}

/** a model's summary, tidied: one paragraph, no heading or quotes, not too long */
export function tidySummary(answer: string): string {
  const text = answer.replace(/^\s*#+.*$/gm, '').replace(/^\s*(?:where it stands|summary)\s*:\s*/i, '').replace(/\s+/g, ' ').trim().replace(/^"(.*)"$/, '$1')
  return text.length > 700 ? `${text.slice(0, 699).replace(/\s+\S*$/, '')}…` : text
}

/** citations side by side ("[3][1]", "[2, 4] [5]"): one run, read as one */
const CITE_RUN = new RegExp(`(?:\\s*${CITE.source})+`, 'g')

/**
 * A summary's [n] marks turned into the facts they name: each run of marks becomes one, renumbered 1, 2… in the order
 * the facts first appear, with the fact ids behind them. A number naming no fact given is dropped, as is a repeat.
 */
export function citeSummary(text: string, given: Fact[]): { text: string; cites: number[] } {
  const cites: number[] = []
  const number = (id: number) => (cites.indexOf(id) + 1) || cites.push(id)
  const out = text.replace(CITE_RUN, (run) => {
    const ids = [...new Set([...run.matchAll(CITE)].flatMap((m) => m[1].split(',')).map((n) => given[Number(n) - 1]?.id).filter((id): id is number => id !== undefined))]
    return ids.length ? `[${ids.map(number).join(', ')}]` : ''
  })
  return { text: out.trim(), cites }
}

/** a folder's overview, from its facts and what it holds */
export function overviewOf(o: { folderId: string; facts: Fact[]; summary: FolderOverview['summary']; context?: string; writing: boolean; seenAt?: number | null; fresh?: number;
  meetings: Array<{ id: string; title: string; at: number }>; notes?: Array<{ id: string; title: string; at: number }>
  /** fork: whether a subject is the person themself; their own commitments are their to-dos (todos/), so the overview keeps what others owe */
  mine?: (subject: string) => boolean }): FolderOverview {
  const newest = [...o.facts].sort((a, b) => factDate(b) - factDate(a))
  const decisions = newest.filter((f) => f.kind === 'decision')
  // what each decision that holds now replaced, back along the chain
  const byNext = new Map<number, Fact[]>()
  for (const f of newest) if (f.supersededBy) byNext.set(f.supersededBy, [...byNext.get(f.supersededBy) ?? [], f])
  const replaced: Record<number, Fact[]> = {}
  for (const d of decisions.filter((f) => !f.supersededBy)) {
    const chain: Fact[] = [], seen = new Set([d.id])
    for (let at = byNext.get(d.id) ?? []; at.length;) {
      const next = at.filter((f) => !seen.has(f.id))
      next.forEach((f) => seen.add(f.id)); chain.push(...next)
      at = next.flatMap((f) => byNext.get(f.id) ?? [])
    }
    if (chain.length) replaced[d.id] = chain.sort((a, b) => factDate(b) - factDate(a))
  }
  const timeline = [
    ...o.meetings.map((m) => ({ type: 'meeting' as const, id: m.id, title: m.title, at: m.at })),
    ...(o.notes ?? []).map((n) => ({ type: 'note' as const, id: n.id, title: n.title, at: n.at })),
    ...decisions.map((f) => ({ type: 'decision' as const, id: String(f.id), title: f.text, at: factDate(f) })),
  ].sort((a, b) => b.at - a.at).slice(0, 12)
  return { folderId: o.folderId, summary: o.summary, context: o.context ?? '', writing: o.writing, facts: o.facts.length, seenAt: o.seenAt ?? null, fresh: o.fresh ?? 0, decisions: decisions.filter((f) => !f.supersededBy), replaced,
    commitments: newest.filter((f) => f.kind === 'commitment' && !f.supersededBy && !(o.mine && (!f.subject.trim() || o.mine(f.subject)))), timeline }
}
