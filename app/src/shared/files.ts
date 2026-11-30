/**
 * Fork addition: files uploaded into Yogurt (main/files/). An upload is a note like any other: a meeting note named
 * after the file, its words read out of the file into the notes (so Memories and the folder overview learn from it,
 * and Ask reads it when asked in the note, its folder, or a conversation it is attached to, as it reads typed notes),
 * and the original kept with it, to open. Uploaded from a folder it lands in that folder; uploaded in Ask, the
 * conversation is about it.
 */

/** an upload bigger than this is refused (the original is copied into Yogurt's own folder) */
export const FILE_MAX_BYTES = 200 * 1024 * 1024
/** files taken in one upload */
export const FILES_PER_UPLOAD = 20
/** the most of a file's words that go into its note: more than a long book, still quick to show and save */
export const FILE_TEXT_MAX = 400_000

export type NoteFile = { id: string; name: string; size: number }

/** a file an upload couldn't take, by name, with why */
export type UploadFailure = { name: string; reason: 'too-big' | 'unreadable' | 'failed' }
/** what an upload made: the notes, in the order given, and the files it couldn't take */
export type UploadResult = { meetingIds: string[]; failed: UploadFailure[] }

/** a file's name without its extension, as its note's title */
export const titleFromName = (name: string): string => {
  const base = name.replace(/^.*[\\/]/, '')
  const dot = base.lastIndexOf('.')
  return (dot > 0 ? base.slice(0, dot) : base).replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim() || base
}

/** a size the way Finder says it: 840 KB, 2.1 MB */
export function fileSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`
  const units = ['KB', 'MB', 'GB']
  let n = bytes / 1000, u = 0
  while (n >= 1000 && u < units.length - 1) { n /= 1000; u++ }
  return `${n >= 100 ? Math.round(n) : n.toFixed(1).replace(/\.0$/, '')} ${units[u]}`
}

/** the extension, upper case, for a badge: PDF, DOCX; empty when it has none */
export const fileBadge = (name: string): string => {
  const m = /\.([a-z0-9]{1,6})$/i.exec(name)
  return m ? m[1].toUpperCase() : ''
}
