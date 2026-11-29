import type { DatabaseSync } from 'node:sqlite'

/**
 * Fork addition: the brain's knowledge, kept in Yogurt's own database (tables of its own, made here): lasting facts
 * learned from meetings and Ask conversations, each with where it came from and its embedding for meaning search.
 */

import { asKind, type Fact, type Kind, type Source } from '../../shared/brain'

type Row = Record<string, unknown>
/** everything but the vector: listing facts never needs it */
const COLUMNS = 'id, kind, subject, text, sources, created_at, updated_at, edited'
/** a vector as stored: its own bytes, even when it is a view into a bigger buffer */
const bytes = (v: Float32Array) => new Uint8Array(v.buffer, v.byteOffset, v.byteLength)
const toFact = (r: Row): Fact => ({
  id: Number(r.id), kind: asKind(r.kind) ?? 'other', subject: String(r.subject), text: String(r.text),
  sources: JSON.parse(String(r.sources)), createdAt: Number(r.created_at), updatedAt: Number(r.updated_at), edited: Number(r.edited) === 1,
})

export class BrainStore {
  constructor(private db: DatabaseSync, private now = Date.now) {
    db.exec(`CREATE TABLE IF NOT EXISTS brain_facts (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, subject TEXT NOT NULL DEFAULT '',
      text TEXT NOT NULL, sources TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, edited INTEGER NOT NULL DEFAULT 0,
      vector BLOB, vector_model TEXT);
      CREATE TABLE IF NOT EXISTS brain_learned (source TEXT PRIMARY KEY, stamp TEXT NOT NULL, at INTEGER NOT NULL);`)
  }

  facts(): Fact[] { return (this.db.prepare(`SELECT ${COLUMNS} FROM brain_facts ORDER BY updated_at DESC, id DESC`).all() as Row[]).map(toFact) }
  fact(id: number): Fact | undefined { const r = this.db.prepare(`SELECT ${COLUMNS} FROM brain_facts WHERE id = ?`).get(id) as Row | undefined; return r && toFact(r) }

  /** edited: the person's own (learning never writes over it) */
  add(f: { kind: Kind; subject: string; text: string; sources: Source[]; edited?: boolean }, vector?: { model: string; v: Float32Array }): number {
    const at = this.now()
    const r = this.db.prepare('INSERT INTO brain_facts (kind, subject, text, sources, created_at, updated_at, edited, vector, vector_model) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(f.kind, f.subject.trim(), f.text.trim(), JSON.stringify(f.sources), at, at, f.edited ? 1 : 0, vector ? bytes(vector.v) : null, vector?.model ?? null)
    return Number(r.lastInsertRowid)
  }

  /** a new text (by the person: edited, so learning never writes over it), and/or one more source */
  update(id: number, o: { text?: string; kind?: Kind; subject?: string; source?: Source; edited?: boolean }) {
    const f = this.fact(id)
    if (!f) return
    const sources = o.source && !f.sources.some((s) => s.type === o.source!.type && s.id === o.source!.id) ? [...f.sources, o.source] : f.sources
    this.db.prepare('UPDATE brain_facts SET kind = ?, subject = ?, text = ?, sources = ?, updated_at = ?, edited = ? WHERE id = ?')
      .run(o.kind ?? f.kind, (o.subject ?? f.subject).trim(), (o.text ?? f.text).trim(), JSON.stringify(sources), this.now(), o.edited || f.edited ? 1 : 0, id)
    if (o.text !== undefined && o.text !== f.text) this.db.prepare('UPDATE brain_facts SET vector = NULL WHERE id = ?').run(id)
  }

  remove(id: number) { this.db.prepare('DELETE FROM brain_facts WHERE id = ?').run(id) }

  setVector(id: number, model: string, v: Float32Array) {
    this.db.prepare('UPDATE brain_facts SET vector = ?, vector_model = ? WHERE id = ?').run(bytes(v), model, id)
  }
  /** each fact's vector made by this model (the others need making again) */
  vectors(model: string): Map<number, Float32Array> {
    const out = new Map<number, Float32Array>()
    for (const r of this.db.prepare('SELECT id, vector FROM brain_facts WHERE vector IS NOT NULL AND vector_model = ?').all(model) as Row[]) {
      const b = r.vector as Uint8Array
      out.set(Number(r.id), new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)))
    }
    return out
  }
  withoutVector(model: string): Fact[] {
    return (this.db.prepare(`SELECT ${COLUMNS} FROM brain_facts WHERE vector IS NULL OR vector_model IS NOT ?`).all(model) as Row[]).map(toFact)
  }

  /** what a source was last learned from (a hash, or the last turn learned), so only what changed is read again */
  learned(source: string): string | undefined { return (this.db.prepare('SELECT stamp FROM brain_learned WHERE source = ?').get(source) as Row | undefined)?.stamp as string | undefined }
  setLearned(source: string, stamp: string) { this.db.prepare('INSERT INTO brain_learned (source, stamp, at) VALUES (?, ?, ?) ON CONFLICT(source) DO UPDATE SET stamp = excluded.stamp, at = excluded.at').run(source, stamp, this.now()) }
  /** everything learned again from the start (Relearn) */
  forgetLearned() { this.db.prepare('DELETE FROM brain_learned').run() }
}
