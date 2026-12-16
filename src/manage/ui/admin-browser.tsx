import type { z } from 'zod'
import { requireMember } from '../../core/artefact-access'
import { ArtefactError } from '../../core/artefact-error'
import { GroupGrantWriteError } from '../../core/artefact-grants'
import { AccessConfirmationError } from '../../core/artefacts'
import type { BrowserSession, Member } from '../../core/index'
import { readForm } from '../../http'
import { type AdminMessage, type AdminTranslate, adminMessages } from '../../i18n'
import { manageError } from '../access'
import { requireBrowserSession } from '../login'
import { artefactLabels } from './artefact-labels'
import { flash } from './flash'
import { pageLink, type UiContext } from './page'

type BrowserHandler = (
  c: UiContext,
  session: BrowserSession,
  actor: Member,
  t: AdminTranslate,
) => Promise<Response>
// `recorded`: the action committed. Returned results default to true; refusals and repeatable steps pass false.
type ActionResult = ({ message: AdminMessage } | { notice: string }) & {
  path?: string
  secret?: string
  artefactId?: string
  recorded?: boolean
}

function browserRoute(
  minimum: 'member' | 'internal' | 'admin',
  handler: BrowserHandler,
  hideForbidden: boolean,
) {
  return async (c: UiContext) => {
    const t = adminMessages(c.env.config.locale)
    const session = await requireBrowserSession(c.req.raw, c.env)
    if (session instanceof Response) return session
    // Pending members land on the Manage home, which explains that approval is required.
    if (session.member.status === 'pending' && c.req.method === 'GET') return c.redirect('/', 303)
    try {
      requireMember(session.member, minimum)
      return await handler(c, session, session.member, t)
    } catch (error) {
      if (!(error instanceof ArtefactError)) throw error
      const status =
        error.code === 'not_found' || (hideForbidden && error.code === 'forbidden')
          ? 404
          : error.code === 'forbidden'
            ? 403
            : error.code === 'conflict'
              ? 409
              : 400
      return manageError(c.env.config, status, t(status === 404 ? 'not_found' : error.code), {
        home: '/artefacts',
      })
    }
  }
}

export function browser(minimum: 'member' | 'internal' | 'admin', handler: BrowserHandler) {
  return browserRoute(minimum, handler, false)
}

export function artefactBrowser(handler: BrowserHandler) {
  return browserRoute('member', handler, true)
}

export async function runAction<S extends z.ZodType>(
  c: UiContext,
  session: BrowserSession,
  t: AdminTranslate,
  path: string,
  schema: S,
  run: (input: z.output<S>) => Promise<ActionResult>,
  detail = false,
) {
  const form = await readForm(c.req.raw)
  if (!form) return manageError(c.env.config, 400, t('malformed'), { home: '/artefacts' })
  const parsed = schema.safeParse(Object.fromEntries(form))
  if (!parsed.success) return manageError(c.env.config, 400, t('malformed'), { home: '/artefacts' })
  let result: ActionResult
  try {
    result = await run(parsed.data)
  } catch (error) {
    if (error instanceof AccessConfirmationError) {
      const notice = artefactLabels(c.env.config).revokeCountChanged(error.activeLinks)
      return flash(c, session, path, notice)
    }
    if (
      !(error instanceof ArtefactError) ||
      error instanceof GroupGrantWriteError ||
      error.code === 'forbidden' ||
      (detail && error.code === 'not_found')
    )
      throw error
    result = { message: error.code, recorded: false }
  }
  const { secret, artefactId, recorded = true } = result
  const notice = 'notice' in result ? result.notice : t(result.message)
  return flash(c, session, result.path ?? path, notice, { secret, artefactId, recorded })
}

export function nextPage(
  path: string,
  cursor: string | undefined,
  label: string,
  params?: URLSearchParams,
  key = 'cursor',
) {
  if (!cursor) return null
  const query = new URLSearchParams(params)
  query.set(key, cursor)
  return pageLink(`${path}?${query}`, label)
}
