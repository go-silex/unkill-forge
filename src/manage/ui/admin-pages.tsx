import { Hono } from 'hono'
import type { Runtime } from '../../config'
import { registerArtefactPages } from './admin-artefacts'
import { browser } from './admin-browser'
import { registerConnectPage } from './admin-connect'
import { registerOwnerAndDeletedPages } from './admin-lifecycle'
import { registerRedirectPages } from './admin-redirects'
import { registerTokenPages } from './admin-tokens'
import { cataloguePage, cataloguePath } from './catalogue-page'

export const adminPages = new Hono<{ Bindings: Runtime }>({
  getPath: (request) => new URL(request.url).pathname,
})

adminPages.get(cataloguePath, browser('member', cataloguePage))
registerArtefactPages(adminPages)
registerOwnerAndDeletedPages(adminPages)
registerTokenPages(adminPages)
registerRedirectPages(adminPages)
registerConnectPage(adminPages)
