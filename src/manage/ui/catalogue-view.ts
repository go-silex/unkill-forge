import { setBrowserPreference } from '../../browser-preference'
import type { GalleryView } from '../../gallery'
import { readCookie } from '../../http'

export const catalogueViewPath = '/_forge/catalogue-view'
const cookie = '__Host-forge-catalogue-view'

export function isCatalogueView(value: string | null): value is GalleryView {
  return value === 'list' || value === 'grid'
}

export function catalogueView(request: Request, explicit: GalleryView | undefined): GalleryView {
  if (explicit) return explicit
  const value = readCookie(request, cookie)
  return isCatalogueView(value) ? value : 'list'
}

export function setCatalogueView(request: Request, origin: string) {
  return setBrowserPreference(request, origin, new Headers(), {
    field: 'view',
    cookie,
    accepts: isCatalogueView,
  })
}
