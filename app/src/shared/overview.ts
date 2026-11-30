import type { Fact } from './memories'

/** Fork addition: a suggested new folder: a project that keeps coming up in meetings, with no folder for it yet */
export type FolderIdea = { name: string; meetingIds: string[] }

/** Fork addition: a decision across folders, for the Decision log: which folders it belongs to and who was in the meetings it came from */
export type DecisionEntry = { fact: Fact; folders: Array<{ id: string; name: string }>; people: string[] }

/** Fork addition: a folder's overview (main/memories/overview.ts), as its page shows it */
export type TimelineItem = { type: 'meeting' | 'note' | 'decision'; id: string; title: string; at: number }
export type FolderOverview = {
  folderId: string
  /**
   * "where it stands", written by the model from the folder's facts (or by the person: edited); null until there is
   * one. Its [n] marks point at cites[n - 1] (null for a fact since removed). stale: facts changed since it was written.
   */
  summary: { text: string; at: number; edited: boolean; stale: boolean; cites: Array<Fact | null> } | null
  /** fork: what the person says about the folder (background, who's who, what matters), read when the summary is written; '' for none */
  context: string
  /** a new summary is being written */
  writing: boolean
  /** how many facts belong to the folder */
  facts: number
  /** the decisions that hold now, newest first */
  decisions: Fact[]
  /** by a current decision's id: the ones it replaced, newest first (fork: SUPERSEDES) */
  replaced: Record<number, Fact[]>
  commitments: Fact[]
  /** when the person last looked at the folder's page (null: never) */
  seenAt: number | null
  /** facts learned and meetings added since then */
  fresh: number
  /** meetings, notes and decisions, newest first */
  timeline: TimelineItem[]
}
