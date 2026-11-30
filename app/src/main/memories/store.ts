import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'

/**
 * Fork addition: memories, kept in Yogurt's own database (tables of its own, made here): lasting facts
 * learned from meetings and Ask conversations, each with where it came from and its embedding for meaning search.
 */

import { asKind, type Fact, type Kind, type Source } from '../../shared/memories'

type Row = Record<string, unknown>
/** everything but the vector: listing facts never needs it */
const COLUMNS = 'id, kind, subject, text, sources, created_at, updated_at, edited, superseded_by'
/** a vector as stored: its own bytes, even when it is a view into a bigger buffer */
const bytes = (v: Float32Array) => new Uint8Array(v.buffer, v.byteOffset, v.byteLength)
const toFact = (r: Row): Fact => ({
  id: Number(r.id), kind: asKind(r.kind) ?? 'other', subject: String(r.subject), text: String(r.text),
  sources: JSON.parse(String(r.sources)), createdAt: Number(r.created_at), updatedAt: Number(r.updated_at), edited: Number(r.edited) === 1,
  ...(r.superseded_by == null ? {} : { supersededBy: Number(r.superseded_by) }),
})

/**
 * How a meeting note is marked as learned: by its summary and typed words, so a change to either reads it again. A note
 * with no summary (typed, or made from a file) is stamped by its words alone.
 */
export const learnStamp = (enhanced: string | null, mine: string): string => createHash('sha1').update(`${enhanced ?? ''}\0${mine}`).digest('hex')

export class MemoryStore {
  constructor(private db: DatabaseSync, private now = Date.now) {
    // these tables were brain_facts and brain_learned before the rename: what was learned then carries over
    const has = (name: string) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name)
    for (const [from, to] of [['brain_facts', 'memories_facts'], ['brain_learned', 'memories_learned']])
      if (has(from) && !has(to)) db.exec(`ALTER TABLE ${from} RENAME TO ${to}`)
    db.exec(`CREATE TABLE IF NOT EXISTS memories_facts (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, subject TEXT NOT NULL DEFAULT '',
      text TEXT NOT NULL, sources TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, edited INTEGER NOT NULL DEFAULT 0,
      vector BLOB, vector_model TEXT);
      CREATE TABLE IF NOT EXISTS memories_learned (source TEXT PRIMARY KEY, stamp TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS memories_folder_summaries (folder_id TEXT PRIMARY KEY REFERENCES folders(id) ON DELETE CASCADE,
        stamp TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS memories_dismissed_folders (name TEXT PRIMARY KEY, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS memories_folder_seen (folder_id TEXT PRIMARY KEY REFERENCES folders(id) ON DELETE CASCADE, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS memories_folder_context (folder_id TEXT PRIMARY KEY REFERENCES folders(id) ON DELETE CASCADE, text TEXT NOT NULL, at INTEGER NOT NULL);`)
    // fork: a decision replaced by a later one points at it, and stays as history
    if (!(db.prepare('PRAGMA table_info(memories_facts)').all() as Row[]).some((c) => c.name === 'superseded_by')) db.exec('ALTER TABLE memories_facts ADD COLUMN superseded_by INTEGER')
    // fork: a summary the person edited is theirs (never written over); the facts its [n] marks point at, in order
    const summaryCols = (db.prepare('PRAGMA table_info(memories_folder_summaries)').all() as Row[]).map((c) => c.name)
    if (!summaryCols.includes('edited')) db.exec('ALTER TABLE memories_folder_summaries ADD COLUMN edited INTEGER NOT NULL DEFAULT 0')
    if (!summaryCols.includes('cites')) db.exec("ALTER TABLE memories_folder_summaries ADD COLUMN cites TEXT NOT NULL DEFAULT '[]'")
  }

  facts(): Fact[] { return (this.db.prepare(`SELECT ${COLUMNS} FROM memories_facts ORDER BY updated_at DESC, id DESC`).all() as Row[]).map(toFact) }
  fact(id: number): Fact | undefined { const r = this.db.prepare(`SELECT ${COLUMNS} FROM memories_facts WHERE id = ?`).get(id) as Row | undefined; return r && toFact(r) }

  /** edited: the person's own (learning never writes over it) */
  add(f: { kind: Kind; subject: string; text: string; sources: Source[]; edited?: boolean }, vector?: { model: string; v: Float32Array }): number {
    const at = this.now()
    const r = this.db.prepare('INSERT INTO memories_facts (kind, subject, text, sources, created_at, updated_at, edited, vector, vector_model) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(f.kind, f.subject.trim(), f.text.trim(), JSON.stringify(f.sources), at, at, f.edited ? 1 : 0, vector ? bytes(vector.v) : null, vector?.model ?? null)
    return Number(r.lastInsertRowid)
  }

  /** a new text (by the person: edited, so learning never writes over it), and/or one more source */
  update(id: number, o: { text?: string; kind?: Kind; subject?: string; source?: Source; edited?: boolean }) {
    const f = this.fact(id)
    if (!f) return
    const sources = o.source && !f.sources.some((s) => s.type === o.source!.type && s.id === o.source!.id) ? [...f.sources, o.source] : f.sources
    this.db.prepare('UPDATE memories_facts SET kind = ?, subject = ?, text = ?, sources = ?, updated_at = ?, edited = ? WHERE id = ?')
      .run(o.kind ?? f.kind, (o.subject ?? f.subject).trim(), (o.text ?? f.text).trim(), JSON.stringify(sources), this.now(), o.edited || f.edited ? 1 : 0, id)
    if (o.text !== undefined && o.text !== f.text) this.db.prepare('UPDATE memories_facts SET vector = NULL WHERE id = ?').run(id)
  }

  /** a removed fact's history stays: what it replaced becomes current again */
  remove(id: number) {
    this.db.prepare('UPDATE memories_facts SET superseded_by = NULL WHERE superseded_by = ?').run(id)
    this.db.prepare('DELETE FROM memories_facts WHERE id = ?').run(id)
  }
  /** an older fact replaced by a newer one (a changed decision) */
  supersede(oldId: number, newId: number) { if (oldId !== newId) this.db.prepare('UPDATE memories_facts SET superseded_by = ?, updated_at = ? WHERE id = ?').run(newId, this.now(), oldId) }

  setVector(id: number, model: string, v: Float32Array) {
    this.db.prepare('UPDATE memories_facts SET vector = ?, vector_model = ? WHERE id = ?').run(bytes(v), model, id)
  }
  /** each fact's vector made by this model (the others need making again) */
  vectors(model: string): Map<number, Float32Array> {
    const out = new Map<number, Float32Array>()
    for (const r of this.db.prepare('SELECT id, vector FROM memories_facts WHERE vector IS NOT NULL AND vector_model = ?').all(model) as Row[]) {
      const b = r.vector as Uint8Array
      out.set(Number(r.id), new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)))
    }
    return out
  }
  withoutVector(model: string): Fact[] {
    return (this.db.prepare(`SELECT ${COLUMNS} FROM memories_facts WHERE vector IS NULL OR vector_model IS NOT ?`).all(model) as Row[]).map(toFact)
  }

  /** what a source was last learned from (a hash, or the last turn learned), so only what changed is read again */
  learned(source: string): string | undefined { return (this.db.prepare('SELECT stamp FROM memories_learned WHERE source = ?').get(source) as Row | undefined)?.stamp as string | undefined }
  setLearned(source: string, stamp: string) { this.db.prepare('INSERT INTO memories_learned (source, stamp, at) VALUES (?, ?, ?) ON CONFLICT(source) DO UPDATE SET stamp = excluded.stamp, at = excluded.at').run(source, stamp, this.now()) }
  /**
   * A folder's "where it stands" (overview.ts): the facts it was written from (a hash), whether the person wrote it
   * themself, and the fact ids its [1], [2]… marks point at.
   */
  summary(folderId: string): { text: string; at: number; stamp: string; edited: boolean; cites: number[] } | undefined {
    const r = this.db.prepare('SELECT text, at, stamp, edited, cites FROM memories_folder_summaries WHERE folder_id = ?').get(folderId) as Row | undefined
    return r && { text: String(r.text), at: Number(r.at), stamp: String(r.stamp), edited: Number(r.edited) === 1, cites: JSON.parse(String(r.cites)) as number[] }
  }
  setSummary(folderId: string, stamp: string, text: string, o: { cites?: number[]; edited?: boolean } = {}) {
    this.db.prepare(`INSERT INTO memories_folder_summaries (folder_id, stamp, text, at, edited, cites) SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM folders WHERE id = ?)
      ON CONFLICT(folder_id) DO UPDATE SET stamp = excluded.stamp, text = excluded.text, at = excluded.at, edited = excluded.edited, cites = excluded.cites`)
      .run(folderId, stamp, text, this.now(), o.edited ? 1 : 0, JSON.stringify(o.cites ?? []), folderId)
  }
  /** when the person last looked at a folder's page (for "new since you last looked") */
  seenAt(folderId: string): number | null {
    const r = this.db.prepare('SELECT at FROM memories_folder_seen WHERE folder_id = ?').get(folderId) as Row | undefined
    return r ? Number(r.at) : null
  }
  /** every folder's last look, by folder id */
  seenAll(): Map<string, number> { return new Map((this.db.prepare('SELECT folder_id, at FROM memories_folder_seen').all() as Row[]).map((r) => [String(r.folder_id), Number(r.at)])) }
  setSeen(folderId: string) {
    this.db.prepare('INSERT INTO memories_folder_seen (folder_id, at) SELECT ?, ? WHERE EXISTS (SELECT 1 FROM folders WHERE id = ?) ON CONFLICT(folder_id) DO UPDATE SET at = excluded.at')
      .run(folderId, this.now(), folderId)
  }
  /** a suggested new folder the person turned down, by its name (lower case): not suggested again */
  dismissFolderName(name: string) { this.db.prepare('INSERT OR IGNORE INTO memories_dismissed_folders (name, at) VALUES (?, ?)').run(name, this.now()) }
  dismissedFolderNames(): Set<string> { return new Set((this.db.prepare('SELECT name FROM memories_dismissed_folders').all() as Row[]).map((r) => String(r.name))) }
  /** fork: what the person says about a folder (background, who's who, what matters), read when its overview is written; '' for none */
  folderContext(folderId: string): string { return String((this.db.prepare('SELECT text FROM memories_folder_context WHERE folder_id = ?').get(folderId) as Row | undefined)?.text ?? '') }
  setFolderContext(folderId: string, text: string) {
    if (!text) this.db.prepare('DELETE FROM memories_folder_context WHERE folder_id = ?').run(folderId)
    else this.db.prepare('INSERT INTO memories_folder_context (folder_id, text, at) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM folders WHERE id = ?) ON CONFLICT(folder_id) DO UPDATE SET text = excluded.text, at = excluded.at')
      .run(folderId, text, this.now(), folderId)
  }
  clearSummary(folderId: string) { this.db.prepare('DELETE FROM memories_folder_summaries WHERE folder_id = ?').run(folderId) }
  /** everything learned again from the start (Relearn) */
  forgetLearned() { this.db.prepare('DELETE FROM memories_learned').run() }
}
