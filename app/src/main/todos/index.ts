import { createHash } from 'node:crypto'
import { myNextSteps, selfNames } from '../../shared/todos'
import type { TodoStore } from './store'
import type { Meeting } from '../store'

/**
 * Fork addition: to-dos from meetings. When a meeting's summary is written, and when the person edits it (once it has
 * settled, so a half-typed line doesn't become a to-do), its "Next steps" lines that are theirs are added as to-dos.
 * Nothing here asks a model: the summary already says who will do what. Once after launch every summary is looked
 * over, which catches ones imported or changed while Yogurt was closed.
 */
const SETTLE_MS = 15_000
const hash = (s: string) => createHash('sha1').update(s).digest('hex')

export function hookTodos(d: { todos: TodoStore; meeting: (id: string) => Pick<Meeting, 'state' | 'trashedAt'> | undefined; enhanced: (id: string) => string | null
  /** the names the person goes by (their own, the computer's) */
  names: () => string[]; changed: () => void }) {
  const waiting = new Map<string, ReturnType<typeof setTimeout>>()
  /** one summary's next steps read again if it (or the person's names) changed since; how many were new */
  function read(id: string, state: string, md: string, names: string[], synced = d.todos.synced(id)): number {
    if (state === 'recording' || !md.trim()) return 0
    const stamp = hash(`${names.join(',')}\0${md}`)
    if (synced === stamp) return 0
    const added = d.todos.addFromMeeting(id, myNextSteps(md, names))
    d.todos.setSynced(id, stamp)
    return added
  }
  function sync(id: string) {
    const m = d.meeting(id), md = d.enhanced(id)
    if (m && m.trashedAt == null && md && read(id, m.state, md, selfNames(d.names()))) d.changed()
  }
  /** every summary, in one pass and one write */
  function syncAll(): number {
    const names = selfNames(d.names())
    const added = d.todos.together(() => d.todos.summaries().reduce((n, s) => n + read(s.id, s.state, s.enhanced, names, s.synced ?? undefined), 0))
    if (added) d.changed()
    return added
  }
  return {
    /** a summary just written: read now */
    summarized(id: string) { clearTimeout(waiting.get(id)); waiting.delete(id); sync(id) },
    /** a summary saved by hand (or imported): read once it stops changing */
    edited(id: string) {
      clearTimeout(waiting.get(id))
      waiting.set(id, setTimeout(() => { waiting.delete(id); sync(id) }, SETTLE_MS))
      waiting.get(id)?.unref?.()
    },
    syncAll,
    start() { setTimeout(syncAll, 20_000).unref?.() },
  }
}
