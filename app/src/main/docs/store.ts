import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { folderAppearance } from '../store'
import { asDocKind, docPreview, type Doc, type DocFolder, type DocKind, type DocSummary } from '../../shared/docs'

/**
 * Fork addition: notes, kept in Yogurt's own database in tables of their own (made here, after the folders table):
 * docs holds each note; folder_docs which folders it is in, as folder_meetings does for meetings. Deleting a folder
 * leaves its notes; a note in the Trash keeps its places in folders, so restoring puts it back.
 */
type Row = Record<string, unknown>
/** enough of a note's start for its preview (lists never need the whole body) */
const HEAD = 'substr(body, 1, 2000) AS head'
const FOLDERS = 'SELECT fd.doc_id, f.id, f.name, f.icon, f.color FROM folder_docs fd JOIN folders f ON f.id = fd.folder_id'
const ORDER = 'ORDER BY f.name COLLATE NOCASE, f.created_at'

export class DocStore {
  constructor(private db: DatabaseSync, private now = Date.now) {
    db.exec(`CREATE TABLE IF NOT EXISTS docs (id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '',
        kind TEXT NOT NULL DEFAULT 'note', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, trashed_at INTEGER);
      CREATE TABLE IF NOT EXISTS folder_docs (
        folder_id TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE, doc_id TEXT NOT NULL REFERENCES docs(id) ON DELETE CASCADE,
        added_at INTEGER NOT NULL, PRIMARY KEY (folder_id, doc_id));
      CREATE INDEX IF NOT EXISTS folder_docs_doc ON folder_docs(doc_id);`)
  }

  /** the folders of the given notes (one query), by note id */
  private foldersOf(rows: Row[]): Map<string, DocFolder[]> {
    const out = new Map<string, DocFolder[]>()
    if (!rows.length) return out
    const ids = rows.map(r => String(r.id))
    for (const r of this.db.prepare(`${FOLDERS} WHERE fd.doc_id IN (${ids.map(() => '?').join(', ')}) ${ORDER}`).all(...ids) as Row[]) {
      const id = String(r.doc_id)
      out.set(id, [...out.get(id) ?? [], { id: String(r.id), name: String(r.name), ...folderAppearance(r.icon, r.color) }])
    }
    return out
  }
  private summaries(rows: Row[]): DocSummary[] {
    const folders = this.foldersOf(rows)
    return rows.map(r => ({ id: String(r.id), title: String(r.title), kind: asDocKind(r.kind) ?? 'note', createdAt: Number(r.created_at), updatedAt: Number(r.updated_at),
      preview: docPreview(String(r.head ?? r.body ?? '')), folders: folders.get(String(r.id)) ?? [] }))
  }

  /** a new, empty note (in a folder when one is given and still there) */
  create(o: { kind: DocKind; title?: string; folderId?: string }): Doc {
    const id = randomUUID(), at = this.now()
    this.db.exec('SAVEPOINT doc_create')
    try {
      this.db.prepare('INSERT INTO docs (id, title, body, kind, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, (o.title ?? '').trim(), '', o.kind, at, at)
      if (o.folderId) this.setFolder(id, o.folderId, true)
      this.db.exec('RELEASE doc_create')
    } catch (e) { this.db.exec('ROLLBACK TO doc_create; RELEASE doc_create'); throw e }
    return this.doc(id)!
  }
  /** a note not in the Trash */
  doc(id: string): Doc | undefined {
    const r = this.db.prepare('SELECT * FROM docs WHERE id = ? AND trashed_at IS NULL').get(id) as Row | undefined
    return r && { ...this.summaries([r])[0], body: String(r.body) }
  }
  /** the notes in a folder, or every note when none is given; most recently changed first */
  list(folderId?: string): DocSummary[] {
    const cols = `d.id, d.title, d.kind, d.created_at, d.updated_at, ${HEAD}`
    const rows = folderId === undefined
      ? this.db.prepare(`SELECT ${cols} FROM docs d WHERE d.trashed_at IS NULL ORDER BY d.updated_at DESC, d.id`).all()
      : this.db.prepare(`SELECT ${cols} FROM docs d JOIN folder_docs fd ON fd.doc_id = d.id WHERE fd.folder_id = ? AND d.trashed_at IS NULL ORDER BY d.updated_at DESC, d.id`).all(folderId)
    return this.summaries(rows as Row[])
  }
  /** a change to a note's title or body; false when it is gone or in the Trash (an unchanged note is not touched) */
  save(id: string, o: { title?: string; body?: string }): boolean {
    const title = o.title === undefined ? null : o.title.replace(/\s+/g, ' ').trim()
    const body = o.body ?? null
    this.db.prepare(`UPDATE docs SET title = COALESCE(?, title), body = COALESCE(?, body), updated_at = ? WHERE id = ? AND trashed_at IS NULL
      AND (title IS NOT COALESCE(?, title) OR body IS NOT COALESCE(?, body))`).run(title, body, this.now(), id, title, body)
    return !!this.db.prepare('SELECT 1 FROM docs WHERE id = ? AND trashed_at IS NULL').get(id)
  }
  trash(id: string): boolean { return Number(this.db.prepare('UPDATE docs SET trashed_at = ? WHERE id = ? AND trashed_at IS NULL').run(this.now(), id).changes) > 0 }
  restore(id: string): boolean { return Number(this.db.prepare('UPDATE docs SET trashed_at = NULL WHERE id = ? AND trashed_at IS NOT NULL').run(id).changes) > 0 }
  /** files a note in a folder, or takes it out; false when either is gone */
  setFolder(id: string, folderId: string, on: boolean): boolean {
    if (!this.db.prepare('SELECT 1 FROM docs WHERE id = ?').get(id) || !this.db.prepare('SELECT 1 FROM folders WHERE id = ?').get(folderId)) return false
    if (on) this.db.prepare('INSERT OR IGNORE INTO folder_docs (folder_id, doc_id, added_at) VALUES (?, ?, ?)').run(folderId, id, this.now())
    else this.db.prepare('DELETE FROM folder_docs WHERE folder_id = ? AND doc_id = ?').run(folderId, id)
    return true
  }
  /** every note with words in it (not in the Trash), by when it last changed: what memories learn from */
  stamps(): Array<{ id: string; updatedAt: number }> {
    return (this.db.prepare("SELECT id, updated_at FROM docs WHERE trashed_at IS NULL AND TRIM(body) != ''").all() as Row[]).map(r => ({ id: String(r.id), updatedAt: Number(r.updated_at) }))
  }
  /** which folders each note not in the Trash is in (id and name), for sorting what memories learn into folders */
  folderLinks(): Array<{ docId: string; folderId: string; name: string }> {
    return (this.db.prepare(`${FOLDERS} JOIN docs d ON d.id = fd.doc_id WHERE d.trashed_at IS NULL`).all() as Row[]).map(r => ({ docId: String(r.doc_id), folderId: String(r.id), name: String(r.name) }))
  }
}

/**
 * A backup's notes that aren't here, with their places in folders that are here (folders new here are added first):
 * backup.ts calls it inside its transaction. A note already here is never changed.
 */
export function mergeDocs(into: DatabaseSync, from: DatabaseSync): number {
  const has = (db: DatabaseSync, t: string) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t)
  if (!has(from, 'docs') || !has(into, 'docs')) return 0
  const cols = ['id', 'title', 'body', 'kind', 'created_at', 'updated_at', 'trashed_at']
  const here = into.prepare('SELECT 1 FROM docs WHERE id = ?')
  const write = into.prepare(`INSERT INTO docs (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
  const place = has(from, 'folder_docs') && has(into, 'folder_docs')
    ? into.prepare('INSERT OR IGNORE INTO folder_docs (folder_id, doc_id, added_at) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM folders WHERE id = ?)') : undefined
  let added = 0
  for (const r of from.prepare(`SELECT ${cols.join(', ')} FROM docs`).all() as Row[]) {
    if (typeof r.id !== 'string' || here.get(r.id)) continue
    write.run(...cols.map(c => r[c] as string | number | null)); added++
    if (place) for (const p of from.prepare('SELECT folder_id, added_at FROM folder_docs WHERE doc_id = ?').all(r.id) as Row[]) place.run(p.folder_id as string, r.id, p.added_at as number, p.folder_id as string)
  }
  return added
}
