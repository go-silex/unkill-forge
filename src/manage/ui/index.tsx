import { Hono } from 'hono'
import type { Runtime } from '../../config'
import { messages } from '../../i18n'
import { isUnambiguousBrowserPath, manageError } from '../access'
import { adminPages } from './admin-pages'
import { entryPages } from './entry-pages'
import { groupPages } from './groups'
import { memberPages } from './members'
import { robotPages } from './robots'
import { roomPages } from './room'
import { roomComments } from './room-comments'
import { shareLinkPages } from './share-link-visits'
import { shortLinkPages } from './short-links'

// Keep routing and the outer Origin guard on the same, un-decoded path.
const app = new Hono<{ Bindings: Runtime }>({ getPath: (request) => new URL(request.url).pathname })
app.onError((error, c) => {
  console.error('Forge UI request failed', error.name)
  const { config } = c.env
  return manageError(config, 503, messages(config).unavailable)
})
app.notFound((c) => {
  const { config } = c.env
  const { method } = c.req.raw
  const t = messages(config)
  return (method === 'GET' || method === 'HEAD') && isUnambiguousBrowserPath(c.req.path)
    ? manageError(config, 404, t.access.notFoundLead)
    : c.text(t.notFound, 404)
})

app.route('/', entryPages)
app.route('/', memberPages)
app.route('/', robotPages)
app.route('/', adminPages)
app.route('/', groupPages)
app.route('/', shareLinkPages)
app.route('/', roomPages)
app.route('/', roomComments)
app.route('/', shortLinkPages)

export { app as manageUi }
