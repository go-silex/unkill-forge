import { Hono } from 'hono'
import { html } from 'hono/html'
import { AccessCard, CardLink } from '../../access-card'
import type { Runtime } from '../../config'
import { inviteKey } from '../../core/invites'
import { publicHome } from '../../core/read-path'
import { isDocumentNavigation } from '../../http'
import { messages } from '../../i18n'
import { PendingAccess, SignIn, signInCsp } from '../access'
import { authenticateBrowser, openInvite, requireBrowserSession, returnPath } from '../login'

// Where a person arrives: sign-in, an invitation, or the Manage home.
export const entryPages = new Hono<{ Bindings: Runtime }>({
  getPath: (request) => new URL(request.url).pathname,
})

entryPages.get('/login', (c) => {
  const { config } = c.env
  const context = c.req.query('invite')
  const query = new URLSearchParams(
    context && inviteKey.test(context)
      ? { invite: context }
      : { return: returnPath(c.req.query('return') ?? null, config.manageOrigin) },
  )
  return c.html(html`<!doctype html>${<SignIn config={config} query={query} />}`, 200, signInCsp)
})

entryPages.get('/invite/:token', async (c) => {
  const redirect = await openInvite(c.env, c.req.param('token'))
  if (redirect) return redirect
  const { config } = c.env
  const t = messages(config)
  c.header('Referrer-Policy', 'no-referrer')
  return c.html(
    html`<!doctype html>${(
      <AccessCard
        config={config}
        variant="invite"
        title={t.access.invalidInvite}
        lead={t.access.invalidInviteLead}
        status={404}
        homeLink
        actions={
          <CardLink href="/login" primary>
            {t.signIn}
          </CardLink>
        }
      />
    )}`,
    404,
  )
})

entryPages.get('/', async (c) => {
  const request = c.req.raw
  const anonymousLocation =
    c.req.query('from') === 'read' && isDocumentNavigation(request)
      ? c.env.config.publicIndex
        ? `${c.env.config.readOrigin}${publicHome}`
        : '/login?return=%2Fartefacts'
      : undefined
  // Delegated, the home page only routes: the catalogue's operation decides, never the local status.
  const delegated = c.env.config.authority.mode === 'delegated'
  const session = await (delegated ? authenticateBrowser : requireBrowserSession)(
    request,
    c.env,
    anonymousLocation,
  )
  if (session instanceof Response) return session
  if (delegated || session.member.status === 'active') return c.redirect('/artefacts', 303)
  return c.html(html`<!doctype html>${<PendingAccess config={c.env.config} member={session.member} />}`)
})
