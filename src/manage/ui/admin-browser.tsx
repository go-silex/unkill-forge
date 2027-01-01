import type { z } from 'zod'
import type { Runtime } from '../../config'
import type { Actor } from '../../core/actor-projection'
import { type MemberRequirement, requireMember } from '../../core/artefact-access'
import { ArtefactError } from '../../core/artefact-error'
import { GroupGrantWriteError, InternalAccessRequiredError } from '../../core/artefact-grants'
import { AccessConfirmationError } from '../../core/artefacts'
import { ContextRefusal, type DocumentName } from '../../core/creation-context'
import { ExternalSharingError } from '../../core/external-sharing'
import type { BrowserSession, Member } from '../../core/index'
import { sessionRuntime } from '../../core/mcp-authority'
import {
  AuthorityUnavailable,
  type DelegatedOperation,
  type OperationCaller,
  type OperationContext,
  runDelegatedOperation,
  runOperation,
} from '../../core/operation'
import type { DelegatedLinkNotice } from '../../core/ui-flash'
import { readForm } from '../../http'
import { type AdminMessage, type AdminTranslate, adminMessages, messages } from '../../i18n'
import { isOpeningRefusal } from '../../i18n-sharing'
import { manageError } from '../access'
import { authenticateBrowser, requireBrowserSession } from '../login'
import { artefactLabels } from './artefact-labels'
import { contextRankLabels } from './context-rank-labels'
import { delegatedAccountLabels } from './delegated-account-labels'
import { flash } from './flash'
import { pageLink, type UiContext } from './page'

type BrowserHandler = (
  c: UiContext,
  session: BrowserSession,
  actor: Member,
  t: AdminTranslate,
) => Promise<Response>
type OperationHandler = (
  c: UiContext,
  session: BrowserSession,
  operation: OperationContext,
  t: AdminTranslate,
  runtime: Runtime,
) => Promise<Response>
// Runs the request's one protected operation; its refusal answers the request. `runtime` is the one
// its reads and writes must use.
export type OperationRunner = <T>(
  operation: string,
  decide: (context: OperationContext, runtime: Runtime) => Promise<T>,
  minimum?: MemberRequirement,
  about?: DocumentName,
) => Promise<T>
// `recorded`: the action committed. Returned results default to true; refusals and repeatable steps pass false.
// `actor`: the operation's actor, so a page rendered for the result shows its facts.
export type ActionResult = ({ message: AdminMessage } | { notice: string }) & {
  path?: string
  // Who can read the document now (`accessNow`), said after the result.
  access?: string
  secret?: string
  link?: DelegatedLinkNotice
  artefactId?: string
  recorded?: boolean
  actor?: Actor
}

function refusal(c: UiContext, t: AdminTranslate, error: unknown, hideForbidden: boolean) {
  const { config } = c.env
  // Delegated, a person the application refuses or cannot confirm can still withdraw their credentials.
  const credentials = config.authority.mode === 'delegated'
  if (error instanceof AuthorityUnavailable) {
    const response = manageError(config, 503, messages(config).sharing.unavailable, {
      retry: true,
      credentials,
    })
    response.headers.set('Retry-After', '5')
    return response
  }
  if (!(error instanceof ArtefactError)) throw error
  // The core reports it only to an actor whose ordinary access allows the action, so it hides nothing.
  if (error instanceof ExternalSharingError) {
    const { refused, stillAllowed } = messages(config).sharing
    return manageError(config, 403, `${refused} ${stillAllowed}`, { home: '/artefacts' })
  }
  if (error instanceof ContextRefusal && isOpeningRefusal(error.reason))
    return manageError(config, 403, messages(config).sharing.byContext[error.reason], { home: '/artefacts' })
  if (error instanceof GroupGrantWriteError && credentials)
    return manageError(config, 400, messages(config).sharing.recipientRefused, { home: '/artefacts' })
  // The core refuses a whole request that names a collective level; the page says why.
  if (error instanceof ContextRefusal && error.reason === 'inherited_access_fixed')
    return manageError(config, 400, contextRankLabels(config).refused, { home: '/artefacts' })
  // So is any other refusal about a context.
  const hidden = hideForbidden && error.code === 'forbidden' && !(error instanceof ContextRefusal)
  const status =
    error.code === 'not_found' || hidden
      ? 404
      : error.code === 'forbidden'
        ? 403
        : error.code === 'conflict'
          ? 409
          : 400
  if (status === 403 && credentials)
    return manageError(config, 403, delegatedAccountLabels(config).denied, {
      home: '/artefacts',
      credentials,
    })
  return manageError(config, status, t(status === 404 ? 'not_found' : error.code), { home: '/artefacts' })
}

export function browser(minimum: 'member' | 'internal' | 'admin', handler: BrowserHandler) {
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
      return refusal(c, t, error, false)
    }
  }
}

// Signs the request in for its one operation, with the database its session guards.
function sessionRoute(
  handler: (
    c: UiContext,
    session: BrowserSession,
    t: AdminTranslate,
    runtime: Runtime,
    caller: OperationCaller,
  ) => Promise<Response>,
  hideForbidden: boolean,
) {
  return async (c: UiContext) => {
    const t = adminMessages(c.env.config.locale)
    const session = await authenticateBrowser(c.req.raw, c.env)
    if (session instanceof Response) return session
    // Pending members land on the Manage home, which explains that approval is required.
    if (
      c.env.config.authority.mode !== 'delegated' &&
      session.member.status === 'pending' &&
      c.req.method === 'GET'
    )
      return c.redirect('/', 303)
    const caller = { credential: { type: 'session' as const, session }, member: session.member }
    try {
      return await handler(c, session, t, sessionRuntime(c.env, session), caller)
    } catch (error) {
      return refusal(c, t, error, hideForbidden)
    }
  }
}

// One request is one protected operation (ADR-0002 §5): its actor decides every row of the page or
// the whole action. Delegated, the session only authenticates; its member's status, role and
// affiliation decide nothing. The handler validates the request before `run`, so a malformed one
// makes no lookup, and calls `run` at most once.
export function sessionOperation(
  handler: (
    c: UiContext,
    session: BrowserSession,
    t: AdminTranslate,
    run: OperationRunner,
  ) => Promise<Response>,
  hideForbidden = false,
) {
  return sessionRoute((c, session, t, runtime, caller) => {
    // Every such route names the slug of an artefact.
    const slug = c.req.param('slug')
    const run: OperationRunner = (operation, decide, minimum = 'member', about) =>
      runOperation(
        runtime,
        operation,
        caller,
        (context) => {
          requireMember(context.actor, minimum)
          return decide(context, runtime)
        },
        about ?? (slug === undefined ? undefined : { slug }),
      )
    return handler(c, session, t, run)
  }, hideForbidden)
}

// The same for an operation that resolves its context itself, delegated only. In any other installation the page does not exist.
export function delegatedBrowser(
  handler: (
    c: UiContext,
    session: BrowserSession,
    t: AdminTranslate,
    run: <T>(operation: string, decide: (context: DelegatedOperation) => T | Promise<T>) => Promise<T>,
  ) => Promise<Response>,
) {
  const route = sessionRoute(
    (c, session, t, runtime, caller) =>
      handler(c, session, t, (operation, decide) =>
        runDelegatedOperation(runtime, operation, null, caller, async (context) => decide(context)),
      ),
    false,
  )
  return (c: UiContext) => (c.env.config.authority.mode === 'delegated' ? route(c) : c.notFound())
}

export function operationBrowser(
  operation: string,
  minimum: MemberRequirement,
  handler: OperationHandler,
  hideForbidden = false,
) {
  return sessionOperation(
    (c, session, t, run) =>
      run(operation, (context, runtime) => handler(c, session, context, t, runtime), minimum),
    hideForbidden,
  )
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
  const input = await readAction(c, t, schema)
  if (input instanceof Response) return input
  return settleAction(c, session, path, () => run(input), detail)
}

// The submitted form, or the 400 page of a malformed one.
export async function readAction<S extends z.ZodType>(
  c: UiContext,
  t: AdminTranslate,
  schema: S,
  repeatedField?: string,
  limit?: number,
): Promise<z.output<S> | Response> {
  const form = await readForm(c.req.raw, repeatedField, limit)
  const fields: Record<string, unknown> | null = form && Object.fromEntries(form)
  // Every value of the repeated field, only when the form names it.
  if (form && fields && repeatedField && form.has(repeatedField))
    fields[repeatedField] = form.getAll(repeatedField)
  const parsed = fields && schema.safeParse(fields)
  if (!parsed?.success) return manageError(c.env.config, 400, t('malformed'), { home: '/artefacts' })
  return parsed.data
}

// Reports a completed action, or a refused one that the page explains, as a notice on `path`.
// Forbidden and unavailable refusals propagate to the route's error page.
export async function settleAction(
  c: UiContext,
  session: BrowserSession,
  path: string,
  action: () => Promise<ActionResult>,
  detail = false,
) {
  const t = adminMessages(c.env.config.locale)
  let result: ActionResult
  try {
    result = await action()
  } catch (error) {
    // Delegated, the number of links is for Managers, which the next page decides: the notice omits it.
    if (error instanceof AccessConfirmationError && c.env.config.authority.mode !== 'delegated') {
      const notice = artefactLabels(c.env.config).revokeCountChanged(error.activeLinks)
      return flash(c, session, path, notice)
    }
    if (error instanceof InternalAccessRequiredError)
      return flash(c, session, path, messages(c.env.config).sharing.internalRequired)
    if (
      !(error instanceof ArtefactError) ||
      error instanceof GroupGrantWriteError ||
      (error instanceof ContextRefusal && error.reason === 'inherited_access_fixed') ||
      error.code === 'forbidden' ||
      (detail && error.code === 'not_found')
    )
      throw error
    result = { message: error.code, recorded: false }
  }
  const { secret, link, artefactId, recorded = true, actor } = result
  const done = 'notice' in result ? result.notice : t(result.message)
  const notice = result.access ? `${done} ${result.access}` : done
  return flash(c, session, result.path ?? path, notice, { secret, link, artefactId, recorded, actor })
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
