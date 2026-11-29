import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore } from '../src/main/store'
import { DocStore } from '../src/main/docs/store'
import { docPreview, logLine, withEntry } from '../src/shared/docs'
import { mergeBackup } from '../src/main/backup'

const stores: ReturnType<typeof openStore>[] = []
const dirs: string[] = []
afterEach(() => { stores.splice(0).forEach(s => s.close()); dirs.splice(0).forEach(d => rmSync(d, { recursive: true, force: true })) })
function setup(path = ':memory:') {
  const store = openStore(path); stores.push(store)
  let now = 1000
  const docs = new DocStore(store.db, () => now)
  return { store, docs, tick: (ms = 1) => { now += ms } }
}

describe('notes (fork: docs/)', () => {
  it('makes a note in a folder, lists it there and everywhere, newest change first', () => {
    const { store, docs, tick } = setup()
    const acme = store.createFolder('Acme'), other = store.createFolder('Other')
    const a = docs.create({ kind: 'note', folderId: acme.id }); tick()
    const b = docs.create({ kind: 'log' }); tick()
    expect(a).toMatchObject({ title: '', body: '', kind: 'note', folders: [{ id: acme.id, name: 'Acme', icon: 'folder', color: 'default' }] })
    expect(docs.list(acme.id).map(d => d.id)).toEqual([a.id])
    expect(docs.list(other.id)).toEqual([])
    expect(docs.list().map(d => d.id)).toEqual([b.id, a.id])
    docs.save(a.id, { title: '  Strategy \n notes ', body: '# Plan\n\n- **Ask** for a 2-year term' })
    expect(docs.doc(a.id)).toMatchObject({ title: 'Strategy notes', preview: 'Plan Ask for a 2-year term', updatedAt: 1002 })
    expect(docs.list().map(d => d.id)).toEqual([a.id, b.id])
  })
  it('files a note in several folders, and a deleted folder leaves the note', () => {
    const { store, docs } = setup()
    const acme = store.createFolder('Acme'), pricing = store.createFolder('Pricing')
    const d = docs.create({ kind: 'note', folderId: acme.id })
    expect(docs.setFolder(d.id, pricing.id, true)).toBe(true)
    expect(docs.doc(d.id)!.folders.map(f => f.name)).toEqual(['Acme', 'Pricing'])
    store.deleteFolder(acme.id)
    expect(docs.doc(d.id)!.folders.map(f => f.name)).toEqual(['Pricing'])
    expect(docs.setFolder(d.id, pricing.id, false)).toBe(true)
    expect(docs.doc(d.id)!.folders).toEqual([])
    expect(docs.setFolder(d.id, 'missing', true)).toBe(false)
    expect(docs.setFolder('missing', pricing.id, true)).toBe(false)
  })
  it('a note in the Trash is hidden, keeps its folders, and comes back', () => {
    const { store, docs } = setup()
    const f = store.createFolder('Acme')
    const d = docs.create({ kind: 'note', folderId: f.id })
    docs.save(d.id, { body: 'text' })
    expect(docs.trash(d.id)).toBe(true)
    expect(docs.doc(d.id)).toBeUndefined()
    expect(docs.list(f.id)).toEqual([])
    expect(docs.stamps()).toEqual([])
    expect(docs.save(d.id, { body: 'nope' })).toBe(false)
    expect(docs.restore(d.id)).toBe(true)
    expect(docs.doc(d.id)).toMatchObject({ body: 'text', folders: [{ id: f.id }] })
  })
  it('keeps notes across reopening', () => {
    const dir = mkdtempSync(join(tmpdir(), 'yogurt-docs-')); dirs.push(dir)
    const path = join(dir, 'yogurt.db')
    const a = setup(path)
    const d = a.docs.create({ kind: 'log' }); a.docs.save(d.id, { title: 'Log', body: 'entry' })
    const b = setup(path)
    expect(b.docs.doc(d.id)).toMatchObject({ title: 'Log', body: 'entry', kind: 'log' })
  })
  it('adds log entries newest first, each on its own line', () => {
    const one = logLine('  Priya wants   a 2-year term ', 'Nov 29, 4:30 PM')
    expect(one).toBe('**Nov 29, 4:30 PM** — Priya wants a 2-year term')
    const body = withEntry(withEntry('', one), logLine('Signed', 'Nov 30, 9:00 AM'))
    expect(body).toBe('**Nov 30, 9:00 AM** — Signed\n\n**Nov 29, 4:30 PM** — Priya wants a 2-year term')
    expect(docPreview(body)).toBe('Nov 30, 9:00 AM — Signed Nov 29, 4:30 PM — Priya wants a 2-year term')
    expect(docPreview('x'.repeat(300))).toHaveLength(140)
  })
  it('a backup brings its notes, with their places in folders that are here', () => {
    const from = setup(), into = setup()
    const f = from.store.createFolder('Acme')
    const d = from.docs.create({ kind: 'note', folderId: f.id }); from.docs.save(d.id, { title: 'Strategy', body: 'text' })
    const mine = into.docs.create({ kind: 'note' }); into.docs.save(mine.id, { title: 'Mine' })
    mergeBackup(into.store.db, from.store.db)
    expect(into.docs.doc(d.id)).toMatchObject({ title: 'Strategy', body: 'text', folders: [{ id: f.id, name: 'Acme' }] })
    expect(into.docs.list().map(x => x.title).sort()).toEqual(['Mine', 'Strategy'])
    // twice adds nothing, and never changes a note already here
    into.docs.save(d.id, { title: 'Renamed here' })
    mergeBackup(into.store.db, from.store.db)
    expect(into.docs.list().map(x => x.title).sort()).toEqual(['Mine', 'Renamed here'])
  })
})
