import { open, readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import yauzl from 'yauzl'
import { FILE_TEXT_MAX } from '../../shared/files'

/**
 * Fork addition: the words in an uploaded file, as plain text for its note. PDFs are read with pdf.js (text only:
 * nothing is drawn, no fonts loaded, no scripts run); Word and PowerPoint files are zips of XML, read here; anything
 * that is text already is read as it is. Everything else (pictures, scanned PDFs, archives) has no words to read:
 * its note keeps only the file. Nothing here leaves the Mac.
 */

const TEXT = new Set(['.txt', '.md', '.markdown', '.csv', '.tsv', '.json', '.yaml', '.yml', '.xml', '.log', '.ini', '.toml', '.srt', '.vtt',
  '.js', '.jsx', '.ts', '.tsx', '.py', '.rb', '.go', '.rs', '.java', '.kt', '.swift', '.c', '.h', '.cpp', '.hpp', '.cs', '.php', '.sh', '.sql', '.css', '.scss'])
const HTML = new Set(['.html', '.htm'])

/** the words, cut to FILE_TEXT_MAX; empty when the file has none Yogurt can read */
export async function extractText(path: string): Promise<{ text: string; truncated: boolean }> {
  const ext = extname(path).toLowerCase()
  if (ext === '.pdf') return clip(tidy(await pdfText(path)))
  if (ext === '.docx') return clip(tidy(docxText(await zipEntries(path, (n) => n === 'word/document.xml'))))
  if (ext === '.pptx') return clip(tidy(pptxText(await zipEntries(path, (n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)))))
  if (!HTML.has(ext) && !TEXT.has(ext) && ext) return { text: '', truncated: false }
  // only the start of a long text file is read: no more than its note can hold (a page's tags take room too)
  const { buf, whole } = await head(path, FILE_TEXT_MAX * (HTML.has(ext) ? 8 : 4))
  // a file with no extension is read only when it looks like text (no NUL bytes near the start)
  if (!ext && buf.subarray(0, 8000).includes(0)) return { text: '', truncated: false }
  const r = clip(tidy(HTML.has(ext) ? htmlText(buf.toString('utf8')) : buf.toString('utf8')))
  return whole ? r : { text: r.text, truncated: true }
}

/** the first `bytes` of a file, and whether that was all of it */
async function head(path: string, bytes: number): Promise<{ buf: Buffer; whole: boolean }> {
  const f = await open(path, 'r')
  try {
    const buf = Buffer.alloc(bytes + 1)
    const { bytesRead } = await f.read(buf, 0, bytes + 1, 0)
    return { buf: buf.subarray(0, Math.min(bytesRead, bytes)), whole: bytesRead <= bytes }
  } finally { await f.close() }
}

/** blank runs and stray spaces gone; at most one empty line between paragraphs */
const tidy = (s: string): string => s.replace(/\r\n?/g, '\n').replace(/[ \t\f\v ]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()

const clip = (s: string): { text: string; truncated: boolean } => s.length <= FILE_TEXT_MAX ? { text: s, truncated: false }
  : { text: s.slice(0, FILE_TEXT_MAX).replace(/\s+\S*$/, ''), truncated: true }

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
const decodeEntities = (s: string): string => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
  if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m }
  return ENTITIES[e.toLowerCase()] ?? m
})

/** a web page's words: scripts and styles dropped, blocks on their own lines */
export const htmlText = (html: string): string => decodeEntities(html
  .replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1>/gi, '')
  .replace(/<br\s*\/?>/gi, '\n')
  .replace(/<\/(p|div|li|h[1-6]|tr|section|article|header|footer|blockquote|pre)>/gi, '\n')
  .replace(/<li\b[^>]*>/gi, '- ')
  .replace(/<[^>]+>/g, '')
  .replace(/[ \t]+/g, ' '))

/** a Word document's words: each paragraph a line, tabs and breaks kept */
export const docxText = (xmls: string[]): string => decodeEntities((xmls[0] ?? '')
  .replace(/<w:tab\/>/g, '\t').replace(/<w:br\/>/g, '\n').replace(/<\/w:p>/g, '\n')
  .replace(/<[^>]+>/g, ''))

/** a deck's words, slide by slide */
export const pptxText = (slides: string[]): string => slides.map((xml, i) => {
  const lines = xml.split(/<\/a:p>/).map((p) => decodeEntities([...p.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1]).join(''))).filter((l) => l.trim())
  return lines.length ? `Slide ${i + 1}\n${lines.join('\n')}` : ''
}).filter(Boolean).join('\n\n')

/** the entries of a zip that `want` picks, as text, in the zip's own order (slides sorted by number) */
function zipEntries(path: string, want: (name: string) => boolean): Promise<string[]> {
  return new Promise((resolve, reject) => {
    yauzl.open(path, { lazyEntries: true, autoClose: true }, (err, zip) => {
      if (err || !zip) return reject(err ?? new Error('not a zip'))
      const found: Array<{ name: string; text: string }> = []
      zip.on('error', reject)
      zip.on('end', () => resolve(found.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true })).map((f) => f.text)))
      zip.on('entry', (entry: yauzl.Entry) => {
        // the XML of one part: a few MB at most; a bigger one is skipped rather than read into memory
        if (!want(entry.fileName) || entry.uncompressedSize > 50 * 1024 * 1024) { zip.readEntry(); return }
        zip.openReadStream(entry, (e, stream) => {
          if (e || !stream) return reject(e ?? new Error('unreadable entry'))
          const parts: Buffer[] = []
          stream.on('data', (c: Buffer) => parts.push(c))
          stream.on('error', reject)
          stream.on('end', () => { found.push({ name: entry.fileName, text: Buffer.concat(parts).toString('utf8') }); zip.readEntry() })
        })
      })
      zip.readEntry()
    })
  })
}

type TextItem = { str?: string; hasEOL?: boolean }
/** a PDF's words, page by page; a scanned PDF (pictures of pages) has none */
async function pdfText(path: string): Promise<string> {
  // pdf.js parses in this process (a utility process: files/reader.ts), not a worker of its own; it doesn't take a
  // utility process for Node, so it is handed its worker code here instead of looking for a browser worker
  const g = globalThis as { pdfjsWorker?: unknown }
  g.pdfjsWorker ??= await import('pdfjs-dist/legacy/build/pdf.worker.mjs')
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  // a view of the file's bytes, not a copy (pdf.js takes a Uint8Array that isn't a Buffer)
  const file = await readFile(path)
  const data = new Uint8Array(file.buffer, file.byteOffset, file.byteLength)
  const task = getDocument({ data, useSystemFonts: false, disableFontFace: true, verbosity: 0 })
  const doc = await task.promise
  try {
    const pages: string[] = []
    let size = 0
    for (let p = 1; p <= doc.numPages && size < FILE_TEXT_MAX; p++) {
      const page = await doc.getPage(p)
      const { items } = await page.getTextContent()
      const text = (items as TextItem[]).map((i) => (i.str ?? '') + (i.hasEOL ? '\n' : '')).join('')
      page.cleanup()
      if (text.trim()) { pages.push(text); size += text.length }
    }
    return pages.join('\n\n')
  } finally { await task.destroy() }
}
