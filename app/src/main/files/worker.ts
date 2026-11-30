import { extractText } from './extract'

/**
 * Fork addition: reads one uploaded file's words in a utility process of its own (files/reader.ts), so a long PDF
 * never holds up the app: one path in, its words (or why not) out, then it ends.
 */
process.parentPort.once('message', ({ data }: { data: string }) => {
  void extractText(data).then(
    (r) => process.parentPort.postMessage({ ok: true, ...r }),
    (e: unknown) => process.parentPort.postMessage({ ok: false, error: e instanceof Error ? e.message : String(e) }),
  )
})
