import { favicon, logo } from '../brand/defaults'
import { faviconPng } from '../brand/favicon-png'
import { assetHeaders, fetchThemeAsset } from './brand-response'
import { brandStylesheet } from './brand-style'
import type { Config } from './config'

export const themePrefix = '/_theme/'
export const themeStylesheet = `${themePrefix}theme.css`
export const forgePageSources = "style-src 'self'; img-src 'self'; font-src 'self'"

export function brandMark(config: Config, mark: 'logo' | 'favicon') {
  const filename = config.brand[mark]
  return filename ? `${themePrefix}${filename}` : `/${mark}.svg`
}

// Reject noncanonical paths if the incoming Request still exposes them.
function rawRequestPath(request: Request, url: URL) {
  return request.url.slice(url.origin.length).split(/[?#]/, 1)[0]
}

export async function themeAsset(request: Request, url: URL, theme?: Fetcher): Promise<Response> {
  const { method } = request
  const notFound = () => new Response(null, { status: 404, headers: assetHeaders() })
  if (!theme || (method !== 'GET' && method !== 'HEAD')) return notFound()

  const pathname = rawRequestPath(request, url)
  if (pathname !== url.pathname || !pathname.startsWith(themePrefix)) return notFound()
  // Only pass literal, allowlisted paths to the binding; never decode or follow redirects.
  const file = pathname.slice(themePrefix.length)
  const type =
    file === 'theme.css'
      ? 'text/css; charset=utf-8'
      : /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.svg$/.test(file)
        ? 'image/svg+xml'
        : /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.png$/.test(file)
          ? 'image/png'
          : /^fonts\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.woff2$/.test(file)
            ? 'font/woff2'
            : null
  if (!type) return notFound()

  return (await fetchThemeAsset(request, url, theme, file, type)) ?? notFound()
}

export function rootIcon(request: Request, url: URL, config: Config) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return null
  if (url.pathname !== '/favicon.ico' && url.pathname !== '/apple-touch-icon.png') return null
  if (rawRequestPath(request, url) !== url.pathname) return null
  return serveRootIcon(request, url, config)
}

async function serveRootIcon(request: Request, url: URL, config: Config) {
  const type = 'image/png'
  const file = config.brand.favicon
  if (config.theme && file?.endsWith('.png')) {
    // Config validation already restricts this filename to a literal root asset.
    const themed = await fetchThemeAsset(request, url, config.theme, file, type, true)
    if (themed) return themed
  }
  return new Response(request.method === 'HEAD' ? null : faviconPng, { headers: assetHeaders(type) })
}

export function brandAsset(method: string, path: string, config: Config) {
  if (method !== 'GET' && method !== 'HEAD') return null
  if (path !== '/favicon.svg' && path !== '/logo.svg' && path !== '/style.css') return null
  const css = path === '/style.css'
  return new Response(
    method === 'HEAD'
      ? null
      : css
        ? brandStylesheet(config.brand.accent, !!config.theme)
        : path === '/logo.svg'
          ? logo
          : favicon,
    {
      headers: assetHeaders(css ? 'text/css; charset=utf-8' : 'image/svg+xml; charset=utf-8'),
    },
  )
}
