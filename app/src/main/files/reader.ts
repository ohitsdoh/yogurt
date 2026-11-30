import { utilityProcess } from 'electron'

/** a file that takes longer than this to read is left with no words (its note still keeps it) */
const READ_MS = 2 * 60_000

type Read = { ok: true; text: string; truncated: boolean } | { ok: false; error: string }

/**
 * Fork addition: an uploaded file's words, read in a utility process (files/worker.ts, built as workerPath) instead of
 * on the app's main thread, where pdf.js would parse a whole PDF at once. One process per file: it ends when it answers.
 */
export const fileReader = (workerPath: string) => (path: string): Promise<{ text: string; truncated: boolean }> => new Promise((resolve, reject) => {
  const child = utilityProcess.fork(workerPath, [], { serviceName: 'Yogurt File Reader' })
  let done = false
  const finish = (fn: () => void) => { if (done) return; done = true; clearTimeout(timer); child.kill(); fn() }
  const timer = setTimeout(() => finish(() => reject(new Error('reading the file took too long'))), READ_MS)
  child.once('message', (r: Read) => finish(() => (r.ok ? resolve({ text: r.text, truncated: r.truncated }) : reject(new Error(r.error)))))
  child.once('exit', (code) => finish(() => reject(new Error(`the file reader stopped (${code})`))))
  child.postMessage(path)
})
