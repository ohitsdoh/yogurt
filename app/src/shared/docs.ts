/**
 * Fork addition: notes (main/docs/): files the person writes and keeps editing, any number per folder, beside the
 * folder's meetings. A note can be in several folders, or none. A log is a note with quick dated entries, newest first.
 */
import type { FolderAppearance } from './folderAppearance'

export const DOC_KINDS = ['note', 'log'] as const
export type DocKind = typeof DOC_KINDS[number]
export const DOC_TITLE_MAX = 200
export const DOC_BODY_MAX = 1_000_000
export const DOC_ENTRY_MAX = 4000
export type DocFolder = { id: string; name: string } & FolderAppearance
export type DocSummary = { id: string; title: string; kind: DocKind; createdAt: number; updatedAt: number; preview: string; folders: DocFolder[] }
export type Doc = DocSummary & { body: string }

export const asDocKind = (k: unknown): DocKind | undefined => (DOC_KINDS as readonly unknown[]).includes(k) ? k as DocKind : undefined

/** the first words of a note as plain text, for a list: no Markdown marks, one line */
export function docPreview(body: string, max = 140): string {
  const plain = body.replace(/```[\s\S]*?```/g, ' ').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^\s{0,3}(?:#{1,6}|[-*+]|\d+[.)]|>)\s+/gm, '')
    .replace(/[*_`~]+/g, '').replace(/\s+/g, ' ').trim()
  return plain.length > max ? `${plain.slice(0, max - 1).trimEnd()}…` : plain
}

/** a log entry as the line it adds: when, in bold, then the words (one paragraph) */
export const logLine = (text: string, when: string) => `**${when}** — ${text.replace(/\s+/g, ' ').trim()}`

/** a log with one more entry: newest first, so the latest is what opening it shows */
export const withEntry = (body: string, line: string) => body.trim() ? `${line}\n\n${body.trimStart()}` : line

/** a note's name as lists and sources show it: its title, or what kind of note it is */
export const docTitle = (d: { title: string; kind: DocKind }) => d.title || (d.kind === 'log' ? 'Untitled log' : 'Untitled note')
