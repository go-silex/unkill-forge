import { Hono } from 'hono'
import type { Runtime } from '../../config'
import { registerAccessResetPage } from './access-reset'
import { registerArtefactPages } from './admin-artefacts'
import { operationBrowser, sessionOperation } from './admin-browser'
import { registerConnectPage } from './admin-connect'
import { registerFolderPages } from './admin-folders'
import { registerOwnerAndDeletedPages } from './admin-lifecycle'
import { registerRedirectPages } from './admin-redirects'
import { registerTokenPages } from './admin-tokens'
import { registerAdministrationPages } from './administration'
import { catalogueFavourite } from './catalogue-favourite'
import { cataloguePage, cataloguePath } from './catalogue-page'
import { registerCreationPage } from './creation-page'
import { registerDelegatedAccessPage } from './delegated-access-page'
import { registerDelegatedAccountPages } from './delegated-account'
import { registerDelegatedOwnerPage } from './delegated-owner'
import { registerFolderPreviewPage } from './folder-preview'
import { registerFolderSharePage } from './folder-share'
import { registerOwnershipRecoveryPage } from './ownership-recovery'

export const adminPages = new Hono<{ Bindings: Runtime }>({
  getPath: (request) => new URL(request.url).pathname,
})

adminPages.get(cataloguePath, operationBrowser('manage.catalogue', 'member', cataloguePage))
adminPages.post(cataloguePath, sessionOperation(catalogueFavourite, true))
registerArtefactPages(adminPages)
registerAdministrationPages(adminPages)
registerCreationPage(adminPages)
registerFolderSharePage(adminPages)
registerFolderPreviewPage(adminPages)
registerDelegatedOwnerPage(adminPages)
registerDelegatedAccessPage(adminPages)
registerOwnershipRecoveryPage(adminPages)
registerOwnerAndDeletedPages(adminPages)
registerTokenPages(adminPages)
registerDelegatedAccountPages(adminPages)
registerAccessResetPage(adminPages)
registerRedirectPages(adminPages)
registerFolderPages(adminPages)
registerConnectPage(adminPages)
