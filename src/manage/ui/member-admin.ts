import { z } from 'zod'
import { isAdmin } from '../../core/admin'
import { messages } from '../../i18n'
import { manageError } from '../access'
import { requireBrowserSession } from '../login'
import type { UiContext } from './page'

// Shared by the member and robot pages.
export const roleSchema = z.enum(['member', 'admin'])
export const idSchema = z.uuid()

export function withQuery(path: string, params: Record<string, string | undefined>) {
  const query = new URLSearchParams()
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined) query.set(name, value)
  }
  return query.size === 0 ? path : `${path}?${query}`
}

export async function memberAdmin(c: UiContext) {
  const session = await requireBrowserSession(c.req.raw, c.env)
  if (session instanceof Response) return session
  const { config, env } = c.env
  const common = messages(config)
  if (!isAdmin(session.member)) return manageError(config, 403, common.forbidden, { home: '/artefacts' })
  return { session, config, db: env.DB, common, text: common.legacy, actor: session.member.id }
}
