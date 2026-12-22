import type { Runtime } from './config'
import { galleryGeneratedCover, galleryPreviewFiles, openCover, previewPrefix } from './core/gallery-previews'
import type { Member } from './core/index'
import { pagePreviewParam, takePagePreview } from './core/page-previews'
import { artefactPath } from './core/read-path'
import { authenticateBrowser, requireBrowserSession } from './manage/login'
import { readHeaders } from './read/headers'

export async function galleryPreview(
  request: Request,
  url: URL,
  runtime: Runtime,
  scope: 'public' | 'member',
) {
  const headers = readHeaders()
  headers.set('Content-Security-Policy', "default-src 'none'; sandbox; frame-ancestors 'none'")
  headers.set('Cross-Origin-Resource-Policy', 'same-origin')
  const notFound = () => new Response(null, { status: 404, headers })
  const head = request.method === 'HEAD'
  if ((!head && request.method !== 'GET') || (scope === 'public' && !runtime.config.publicIndex))
    return notFound()
  // The manage session can reach sibling-origin requests. Accept only images embedded by Manage itself.
  if (
    scope === 'member' &&
    (request.headers.get('Sec-Fetch-Site') !== 'same-origin' ||
      request.headers.get('Sec-Fetch-Dest') !== 'image')
  )
    return notFound()
  const target = artefactPath(`/a/${url.pathname.slice(previewPrefix.length)}`)
  if (!target || target.path !== undefined) return notFound()

  const sendImage = (type: string, size: number, body: ArrayBuffer | null) => {
    headers.set('Content-Type', type)
    headers.set('Content-Length', String(size))
    // The manage host never opens cover bytes as a document. Browsers can still embed the raster.
    if (scope === 'member') headers.set('Content-Disposition', 'attachment')
    return new Response(head ? null : body, { headers })
  }

  try {
    // Delegated, a cover is only the one-use continuation of the page that decided it: no lookup,
    // and nothing without that page's live, fresh session. An image request never starts a
    // revalidation, so a refused session is only a 404 here.
    if (scope === 'member' && runtime.config.authority.mode === 'delegated') {
      const session = await authenticateBrowser(request, runtime)
      const cover =
        !(session instanceof Response) &&
        (await takePagePreview(runtime, {
          token: url.searchParams.get(pagePreviewParam),
          sessionHash: session.idHash,
          slug: target.slug,
          head,
        }))
      return cover ? sendImage(cover.type, cover.size, cover.body) : notFound()
    }
    let audience: 'public' | Member = 'public'
    if (scope === 'member') {
      const session = await requireBrowserSession(request, runtime)
      if (session instanceof Response || session.member.status !== 'active') return notFound()
      audience = session.member
    }
    const candidates = await galleryPreviewFiles(runtime, target.slug, audience)
    for (const file of candidates) {
      const body = await openCover(runtime.env.BLOBS, file, head)
      if (body) return sendImage(file.type, file.size, body)
    }
    const generated = await galleryGeneratedCover(runtime, target.slug, audience, head)
    return generated ? sendImage('image/jpeg', generated.size, generated.body) : notFound()
  } catch (error) {
    console.error('Forge preview failed', error instanceof Error ? error.name : 'unknown')
    return new Response(null, { status: 503, headers })
  }
}
