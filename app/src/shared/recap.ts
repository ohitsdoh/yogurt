/** fork: the daily recap's settings and how it last went (main/recap/), as Settings shows them */
export type RecapStatus = {
  /** the work machine (an ssh host); '' is off */
  host: string
  /** the hour it is written, local time */
  hour: number
  /** one is being written now */
  running: boolean
  /** the last one written: its day, when, and its note */
  last?: { day: string; at: number; id?: string }
  /** why the last try failed (it is tried again every half hour) */
  error?: string
}
