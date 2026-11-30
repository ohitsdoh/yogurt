import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import yazl from 'yazl'
import { openStore } from '../src/main/store'
import { migrateDocs } from '../src/main/docs/migrate'
import { mergeBackup } from '../src/main/backup'
import { FileStore, diskName } from '../src/main/files/store'
import { docxText, extractText, htmlText, pptxText } from '../src/main/files/extract'
import { learnStamp, MemoryStore } from '../src/main/memories/store'
import { fileBadge, fileSize, titleFromName, FILE_TEXT_MAX } from '../src/shared/files'

const dirs: string[] = []
const stores: ReturnType<typeof openStore>[] = []
afterEach(() => { stores.splice(0).forEach((s) => s.close()); dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })) })
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'yogurt-files-')); dirs.push(d); return d }

const AGREEMENT = join(import.meta.dirname, '../e2e/fixtures/agreement.pdf')
/** a zip with these entries, written to path */
const zip = (path: string, entries: Record<string, string>) => new Promise<void>((done, fail) => {
  const z = new yazl.ZipFile()
  for (const [name, text] of Object.entries(entries)) z.addBuffer(Buffer.from(text), name)
  z.end()
  const parts: Buffer[] = []
  z.outputStream.on('data', (c: Buffer) => parts.push(c)).on('end', () => { writeFileSync(path, Buffer.concat(parts)); done() }).on('error', fail)
})

describe('reading an uploaded file (fork: files/extract.ts)', () => {
  it('reads a PDF page by page', async () => {
    expect((await extractText(AGREEMENT)).text).toBe('Master services agreement\nTerm: 24 months')
  })
  it('reads Word and PowerPoint files, slide by slide', async () => {
    const d = tmp()
    await zip(join(d, 'plan.docx'), { 'word/document.xml': '<w:document><w:body><w:p><w:r><w:t>Plan &amp; scope</w:t></w:r></w:p><w:p><w:r><w:t>Ship</w:t><w:tab/><w:t>Friday</w:t></w:r></w:p></w:body></w:document>' })
    expect((await extractText(join(d, 'plan.docx'))).text).toBe('Plan & scope\nShip\tFriday')
    await zip(join(d, 'deck.pptx'), {
      'ppt/slides/slide10.xml': '<p:sld><a:p><a:r><a:t>Ten</a:t></a:r></a:p></p:sld>',
      'ppt/slides/slide2.xml': '<p:sld><a:p><a:r><a:t>Pricing</a:t></a:r><a:r><a:t> tiers</a:t></a:r></a:p><a:p><a:r><a:t>Gold</a:t></a:r></a:p></p:sld>',
      'ppt/slides/slide1.xml': '<p:sld><a:p><a:r><a:t>Hello</a:t></a:r></a:p></p:sld>',
    })
    expect((await extractText(join(d, 'deck.pptx'))).text).toBe('Slide 1\nHello\n\nSlide 2\nPricing tiers\nGold\n\nSlide 3\nTen')
  })
  it('reads text and web pages; has nothing for a picture or a damaged file', async () => {
    const d = tmp()
    writeFileSync(join(d, 'a.md'), '# Notes\r\n\r\n\r\n\r\n- one   \n')
    expect((await extractText(join(d, 'a.md'))).text).toBe('# Notes\n\n- one')
    writeFileSync(join(d, 'p.html'), '<html><style>x{}</style><body><h1>Title</h1><p>One&nbsp;two &lt;3</p><script>alert(1)</script><ul><li>a</li></ul></body></html>')
    expect((await extractText(join(d, 'p.html'))).text).toBe('Title\nOne two <3\n- a')
    writeFileSync(join(d, 'x.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0]))
    expect((await extractText(join(d, 'x.png'))).text).toBe('')
    writeFileSync(join(d, 'README'), Buffer.from([1, 0, 2]))
    expect((await extractText(join(d, 'README'))).text).toBe('')
    writeFileSync(join(d, 'bad.pdf'), 'not a pdf')
    await expect(extractText(join(d, 'bad.pdf'))).rejects.toThrow()
  })
  it('cuts a very long file at a word', async () => {
    const d = tmp()
    writeFileSync(join(d, 'long.txt'), 'word '.repeat(FILE_TEXT_MAX))
    const r = await extractText(join(d, 'long.txt'))
    expect(r.truncated).toBe(true)
    expect(r.text.length).toBeLessThanOrEqual(FILE_TEXT_MAX)
    expect(r.text.endsWith('word')).toBe(true)
  })
  it('turns XML parts into lines', () => {
    expect(docxText(['<w:p><w:t>a</w:t><w:br/><w:t>b</w:t></w:p>'])).toBe('a\nb\n')
    expect(pptxText(['<a:p></a:p>'])).toBe('')
    expect(htmlText('<p>a</p><p>b</p>')).toBe('a\nb\n')
  })
})

describe('names and sizes (fork: shared/files.ts)', () => {
  it('titles a note after its file, and shows sizes and kinds briefly', () => {
    expect(titleFromName('/x/Acme_MSA v3.pdf')).toBe('Acme MSA v3')
    expect(titleFromName('.env')).toBe('.env')
    expect(fileSize(999)).toBe('999 B')
    expect(fileSize(2_160_000)).toBe('2.2 MB')
    expect(fileSize(840_000)).toBe('840 KB')
    expect(fileBadge('a.docx')).toBe('DOCX')
    expect(fileBadge('Makefile')).toBe('')
    expect(diskName('../../etc/passwd')).toBe('passwd')
    expect(diskName('.hidden')).toBe('_hidden')
  })
})

describe('keeping uploaded files (fork: files/store.ts)', () => {
  it("copies a file into its note's folder and lists it; the note gone for good takes it along", async () => {
    const d = tmp(), store = openStore(':memory:'); stores.push(store)
    const files = new FileStore(store.db, join(d, 'meetings'))
    const m = store.createMeeting({ title: 'MSA', startedAt: 1, endedAt: null, eventId: null, app: null, attendees: [], state: 'prepared' })
    writeFileSync(join(d, 'MSA.pdf'), 'pdf bytes')
    const f = await files.add(m.id, join(d, 'MSA.pdf'), 'MSA.pdf', 9)
    expect(f).toMatchObject({ name: 'MSA.pdf', size: 9 })
    const path = files.path(f.id)!
    expect(path.startsWith(join(d, 'meetings', m.id, 'files', f.id))).toBe(true)
    expect(readFileSync(path, 'utf8')).toBe('pdf bytes')
    expect(files.list(m.id)).toEqual([f])
    store.deleteMeeting(m.id)
    expect(files.path(f.id)).toBeUndefined()
  })
  it('never gives a path outside the note\'s folder', async () => {
    const d = tmp(), store = openStore(':memory:'); stores.push(store)
    const files = new FileStore(store.db, join(d, 'meetings'))
    const m = store.createMeeting({ title: 'x', startedAt: 1, endedAt: null, eventId: null, app: null, attendees: [], state: 'prepared' })
    store.db.prepare("INSERT INTO meeting_files (id, meeting_id, name, size, rel_path, added_at) VALUES ('f1', ?, 'x', 1, '../../secret', 1)").run(m.id)
    expect(files.path('f1')).toBeUndefined()
  })
})

/** the tables notes and logs had before they became meeting notes, as an older Yogurt (or its backup) has them */
function oldDocs(db: ReturnType<typeof openStore>['db']) {
  db.exec(`CREATE TABLE IF NOT EXISTS docs (id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '',
      kind TEXT NOT NULL DEFAULT 'note', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, trashed_at INTEGER);
    CREATE TABLE IF NOT EXISTS folder_docs (folder_id TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
      doc_id TEXT NOT NULL REFERENCES docs(id) ON DELETE CASCADE, added_at INTEGER NOT NULL, PRIMARY KEY (folder_id, doc_id));`)
  return (d: { id: string; title?: string; body: string; kind?: 'note' | 'log'; at: number; trashedAt?: number; folders?: string[] }) => {
    db.prepare('INSERT INTO docs (id, title, body, kind, created_at, updated_at, trashed_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(d.id, d.title ?? '', d.body, d.kind ?? 'note', d.at, d.at, d.trashedAt ?? null)
    for (const f of d.folders ?? []) db.prepare('INSERT INTO folder_docs (folder_id, doc_id, added_at) VALUES (?, ?, ?)').run(f, d.id, d.at)
  }
}
const docCount = (db: ReturnType<typeof openStore>['db']) => Number((db.prepare('SELECT count(*) AS n FROM docs').get() as { n: number }).n)

describe('notes and logs become meeting notes (fork: docs/migrate.ts)', () => {
  it("keeps each one's id, words, folders, date and place in the Trash, then removes the doc", () => {
    const store = openStore(':memory:'); stores.push(store)
    const acme = store.createFolder('Acme'), legal = store.createFolder('Legal')
    const add = oldDocs(store.db)
    add({ id: 'note-1', title: 'Pricing', body: '# Plan\n\n- 2-year term', at: 1000, folders: [acme.id, legal.id] })
    add({ id: 'log-1', kind: 'log', body: '**Nov 29** — called Priya', at: 2000, trashedAt: 2500 })
    expect(migrateDocs(store.db)).toBe(2)
    expect(store.meeting('note-1')).toMatchObject({ title: 'Pricing', startedAt: 1000, state: 'prepared' })
    expect(store.meeting('note-1')!.trashedAt ?? null).toBeNull()
    expect(store.notes('note-1')).toMatchObject({ mine: '# Plan\n\n- 2-year term', enhanced: null })
    expect(store.folderMeetingIds(acme.id)).toEqual(['note-1'])
    expect(store.folderMeetingIds(legal.id)).toEqual(['note-1'])
    expect(store.meeting('log-1')).toMatchObject({ title: 'Untitled log', startedAt: 2000, trashedAt: 2500 })
    expect(docCount(store.db)).toBe(0)
    // again: nothing left to do
    expect(migrateDocs(store.db)).toBe(0)
  })
  it('moves what Memories learned to the note, so it is not learned again', () => {
    const store = openStore(':memory:'); stores.push(store)
    const memories = new MemoryStore(store.db)
    oldDocs(store.db)({ id: 'd1', body: 'Priya wants a 2-year term', at: 1 })
    memories.setLearned('doc:d1', '123')
    const fact = memories.add({ kind: 'decision', subject: 'Acme', text: 'A 2-year term.', sources: [{ type: 'note', id: 'd1', title: 'x', at: 1 }] })
    migrateDocs(store.db)
    expect(memories.learned('doc:d1')).toBeUndefined()
    expect(memories.learned('meeting:d1')).toBe(learnStamp(null, 'Priya wants a 2-year term'))
    expect(memories.facts().find((f) => f.id === fact)!.sources[0]).toMatchObject({ type: 'meeting', id: 'd1' })
  })
  it('leaves a note already here as it is', () => {
    const store = openStore(':memory:'); stores.push(store)
    const add = oldDocs(store.db)
    add({ id: 'd1', body: 'old words', at: 1 })
    migrateDocs(store.db)
    store.setNotes('d1', { mine: 'new words' })
    add({ id: 'd1', body: 'old words', at: 1 })
    expect(migrateDocs(store.db)).toBe(0)
    expect(store.notes('d1').mine).toBe('new words')
    expect(docCount(store.db)).toBe(0)
  })
  it("brings an older backup's notes in as meeting notes, in folders the backup brings too", () => {
    const from = openStore(':memory:'), into = openStore(':memory:'); stores.push(from, into)
    const f = from.createFolder('Acme')
    oldDocs(from.db)({ id: 'd1', title: 'Strategy', body: 'text', at: 5, folders: [f.id] })
    mergeBackup(into.db, from.db)
    expect(into.meeting('d1')).toMatchObject({ title: 'Strategy', state: 'prepared' })
    expect(into.notes('d1').mine).toBe('text')
    expect(into.folderMeetingIds(f.id)).toEqual(['d1'])
    // twice adds nothing, and never changes a note already here; the backup itself is left as it was
    into.setNotes('d1', { mine: 'changed here' })
    mergeBackup(into.db, from.db)
    expect(into.notes('d1').mine).toBe('changed here')
    expect(docCount(from.db)).toBe(1)
  })
})
