
/**
 * Fork addition: the person's own to-dos (main/todos/). After each meeting, the summary's "Next steps" lines that are
 * theirs ("**You:** …", or their own name) become to-dos in the meeting's folders; they check them off themselves, and
 * can add, reword or delete any. A to-do deleted or checked off never comes back when the summary is written again.
 */
export const TODO_MAX = 500
export type Todo = {
  id: number
  text: string
  createdAt: number
  /** when it was checked off; null while open */
  doneAt: number | null
  /** the meeting it came from (null: added by hand) */
  meeting: { id: string; title: string; startedAt: number } | null
  /** the folder it was added in by hand (null: it lives wherever its meeting is filed) */
  folderId: string | null
}

const HEADING = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/
const STEPS = /next steps|action items?|to-?dos?|follow[- ]?ups?/i
// "- **Name:** what", "- **Name**: what", "* **You and Bo:** what"
const BULLET = /^\s*[-*+]\s+\*\*([^*]+?)\*\*\s*:?\s*(.+)$/

const norm = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim().toLocaleLowerCase()

/** the words that stand for the person in a "Next steps" line: You, me, and each of their names, full and first */
export function selfNames(myNames: string[]): string[] {
  const names = myNames.map(norm).filter(Boolean)
  return [...new Set(['you', 'me', 'myself', ...names, ...names.map((n) => n.split(' ')[0]).filter((f) => f.length > 1)])]
}

/** whether a line's name is the person's (alone or among others: "You and Bo") */
export function isMine(name: string, names: string[]): boolean {
  const who = norm(name.replace(/:\s*$/, ''))
  return names.includes(who) || who.split(/\s*(?:,|&|\/|\band\b|\bet\b|\by\b|\bund\b)\s*/).some((part) => names.includes(part.trim()))
}

/** a to-do's words, tidied: plain text on one line (as a note's preview), with a capital first letter */
export const tidyTodo = (text: string) => {
  const t = docPreview(text, TODO_MAX)
  return t.charAt(0).toLocaleUpperCase() + t.slice(1)
}

/** what makes two to-dos from one meeting the same, so a summary written again doesn't add one twice */
export const todoKey = (text: string) => text.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/**
 * The person's own next steps in a summary. They are read from the section headed "Next steps" (or "Action items",
 * "To-dos", "Follow-ups"); a summary in another language has its own heading word, so then the last section is read,
 * when its bullets are in the "**Name:** what" form the summaries use.
 */
export function myNextSteps(markdown: string, names: string[]): string[] {
  const sections: Array<{ title: string; lines: string[] }> = []
  for (const line of markdown.split('\n')) {
    const h = HEADING.exec(line)
    if (h) sections.push({ title: h[1], lines: [] })
    else sections.at(-1)?.lines.push(line)
  }
  const named = sections.filter((s) => STEPS.test(s.title))
  const read = named.length ? named : sections.slice(-1).filter((s) => s.lines.some((l) => BULLET.test(l)))
  const out: string[] = [], seen = new Set<string>()
  for (const s of read) for (const line of s.lines) {
    const b = BULLET.exec(line)
    if (!b || !isMine(b[1], names)) continue
    const text = tidyTodo(b[2]), key = todoKey(text)
    if (text && !seen.has(key)) { seen.add(key); out.push(text) }
  }
  return out
}

/** the first words of Markdown as plain text, for a list: no Markdown marks, one line */
function docPreview(body: string, max = 140): string {
  const plain = body.replace(/```[\s\S]*?```/g, ' ').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^\s{0,3}(?:#{1,6}|[-*+]|\d+[.)]|>)\s+/gm, '')
    .replace(/[*_`~]+/g, '').replace(/\s+/g, ' ').trim()
  return plain.length > max ? `${plain.slice(0, max - 1).trimEnd()}…` : plain
}
