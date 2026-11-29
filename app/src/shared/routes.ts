/** The renderer can navigate only within this workspace. Fork: also Memories, notes (/docs), a note (/doc/<id>) and the Decision log (/decisions, or one folder's). */
export const isAppRoute = (route: unknown): route is string => typeof route === 'string' &&
  (['', '/meetings', '/chat', '/trash', '/settings', '/settings/calendar', '/settings/recordings', '/settings/notes-model', '/memories', '/docs', '/decisions'].includes(route) || /^\/(?:note|chat|folder|doc|decisions)\/[\w-]+$/.test(route))
