import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite'
import { todoKey, type Todo } from '../../shared/todos'

/**
 * Fork addition: the person's to-dos, in Yogurt's own database in tables of their own (made here, after meetings and
 * folders). One taken from a meeting keeps its meeting (and a key, so the same next step is added once); one added by
 * hand keeps the folder it was added in. Deleting one leaves a mark, so a summary written again doesn't bring it back.
 */
type Row = Record<string, unknown>
const SELECT = `SELECT t.id, t.text, t.created_at, t.done_at, t.folder_id, m.id AS meeting_id, m.title AS meeting_title, m.started_at AS meeting_started
  FROM todos t LEFT JOIN meetings m ON m.id = t.meeting_id`
const toTodo = (r: Row): Todo => ({
  id: Number(r.id), text: String(r.text), createdAt: Number(r.created_at), doneAt: r.done_at == null ? null : Number(r.done_at),
  folderId: r.folder_id == null ? null : String(r.folder_id),
  meeting: r.meeting_id == null ? null : { id: String(r.meeting_id), title: String(r.meeting_title), startedAt: Number(r.meeting_started) },
})
// open ones first, newest meeting (or newest added) first; checked off ones after, most recently done first
const ORDER = 'ORDER BY (t.done_at IS NOT NULL), CASE WHEN t.done_at IS NULL THEN -COALESCE(m.started_at, t.created_at) ELSE -t.done_at END, t.id'
// not deleted, and not from a meeting that is gone or in the Trash
const LIVE = 't.deleted_at IS NULL AND (t.meeting_id IS NULL OR (m.id IS NOT NULL AND m.trashed_at IS NULL))'
const IN_FOLDER = ' AND (t.folder_id = ? OR t.meeting_id IN (SELECT meeting_id FROM folder_meetings WHERE folder_id = ?))'

export class TodoStore {
  /** statements made once: node:sqlite keeps no cache of its own, and the launch sweep runs some once per meeting */
  private readonly sql = new Map<string, StatementSync>()
  constructor(private db: DatabaseSync, private now = Date.now) {
    db.exec(`CREATE TABLE IF NOT EXISTS todos (id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL,
        meeting_id TEXT REFERENCES meetings(id) ON DELETE CASCADE, folder_id TEXT REFERENCES folders(id) ON DELETE CASCADE,
        key TEXT, created_at INTEGER NOT NULL, done_at INTEGER, deleted_at INTEGER);
      CREATE UNIQUE INDEX IF NOT EXISTS todos_meeting_key ON todos(meeting_id, key) WHERE meeting_id IS NOT NULL;
      CREATE TABLE IF NOT EXISTS todos_synced (meeting_id TEXT PRIMARY KEY REFERENCES meetings(id) ON DELETE CASCADE, stamp TEXT NOT NULL);`)
  }
  private stmt(query: string) {
    let s = this.sql.get(query)
    if (!s) { s = this.db.prepare(query); this.sql.set(query, s) }
    return s
  }
  /** a write that reports whether it changed a row */
  private changed(query: string, ...args: SQLInputValue[]): boolean { return Number(this.stmt(query).run(...args).changes) > 0 }

  /** a meeting's next steps for the person; ones already here (open, done or deleted) stay as they are. How many were new */
  addFromMeeting(meetingId: string, texts: string[]): number {
    return texts.filter((t) => this.changed('INSERT OR IGNORE INTO todos (text, meeting_id, key, created_at) SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM meetings WHERE id = ?)',
      t, meetingId, todoKey(t), this.now(), meetingId)).length
  }
  /** one the person writes, in a folder when one is given (and still there) */
  add(text: string, folderId?: string): Todo | undefined {
    const folder = folderId && this.stmt('SELECT 1 FROM folders WHERE id = ?').get(folderId) ? folderId : null
    const r = this.stmt('INSERT INTO todos (text, folder_id, created_at) VALUES (?, ?, ?)').run(text, folder, this.now())
    return this.todo(Number(r.lastInsertRowid))
  }
  todo(id: number): Todo | undefined {
    const r = this.stmt(`${SELECT} WHERE t.id = ? AND ${LIVE}`).get(id) as Row | undefined
    return r && toTodo(r)
  }
  /** a folder's to-dos (added there, or from its meetings), or every one */
  list(folderId?: string): Todo[] {
    const one = folderId !== undefined
    return (this.stmt(`${SELECT} WHERE ${LIVE}${one ? IN_FOLDER : ''} ${ORDER}`).all(...(one ? [folderId, folderId] : [])) as Row[]).map(toTodo)
  }
  setDone(id: number, done: boolean): boolean { return this.changed('UPDATE todos SET done_at = ? WHERE id = ? AND deleted_at IS NULL', done ? this.now() : null, id) }
  edit(id: number, text: string): boolean { return this.changed('UPDATE todos SET text = ? WHERE id = ? AND deleted_at IS NULL', text, id) }
  remove(id: number): boolean { return this.changed('UPDATE todos SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL', this.now(), id) }
  restore(id: number): boolean { return this.changed('UPDATE todos SET deleted_at = NULL WHERE id = ? AND deleted_at IS NOT NULL', id) }
  /** what a meeting's summary was when its next steps were last read (a hash) */
  synced(meetingId: string): string | undefined { return (this.stmt('SELECT stamp FROM todos_synced WHERE meeting_id = ?').get(meetingId) as Row | undefined)?.stamp as string | undefined }
  setSynced(meetingId: string, stamp: string) {
    this.stmt('INSERT INTO todos_synced (meeting_id, stamp) SELECT ?, ? WHERE EXISTS (SELECT 1 FROM meetings WHERE id = ?) ON CONFLICT(meeting_id) DO UPDATE SET stamp = excluded.stamp').run(meetingId, stamp, meetingId)
  }
  /** every summarized meeting not in the Trash, with what its next steps were last read from: for the launch sweep */
  summaries(): Array<{ id: string; state: string; enhanced: string; synced: string | null }> {
    return (this.stmt(`SELECT m.id, m.state, n.enhanced, s.stamp FROM meetings m JOIN notes n ON n.meeting_id = m.id LEFT JOIN todos_synced s ON s.meeting_id = m.id
      WHERE m.trashed_at IS NULL AND n.enhanced IS NOT NULL AND TRIM(n.enhanced) != ''`).all() as Row[])
      .map((r) => ({ id: String(r.id), state: String(r.state), enhanced: String(r.enhanced), synced: r.stamp == null ? null : String(r.stamp) }))
  }
  /** many writes as one (the launch sweep) */
  together<T>(write: () => T): T {
    this.db.exec('SAVEPOINT todos_write')
    try { const v = write(); this.db.exec('RELEASE todos_write'); return v }
    catch (e) { this.db.exec('ROLLBACK TO todos_write; RELEASE todos_write'); throw e }
  }
}
