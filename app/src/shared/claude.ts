/**
 * Fork addition: send one request to Claude Code instead of the local notes model.
 * A question (Ask) or a "Regenerate" note that starts with "/claude" goes to Claude; everything else stays local.
 */
export const CLAUDE_PREFIX = '/claude'

const PREFIX = new RegExp(`^\\s*${CLAUDE_PREFIX}\\b[\\s:,-]*`, 'i')

/** whether the text asks for Claude, and the text without the prefix */
export function viaClaude(text: string): { claude: boolean; text: string } {
  return PREFIX.test(text) ? { claude: true, text: text.replace(PREFIX, '') } : { claude: false, text }
}
