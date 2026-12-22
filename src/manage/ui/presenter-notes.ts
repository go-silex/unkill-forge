import { ArtefactError } from '../../core/artefact-error'
import { documentRuntime, sessionRuntime } from '../../core/mcp-authority'
import { AuthorityUnavailable, runOperation } from '../../core/operation'
import { getNotes } from '../../core/revision-notes'
import { authenticateBrowser } from '../login'
import { renderNotes } from './notes-markdown'
import type { UiContext } from './page'

// `GET /view/<slug>/notes?revision=N`: the console's notes for the revision on display, rendered
// as §13 describes. Internal readers only; everyone else gets the not-found of a missing artefact.
export async function presenterNotes(c: UiContext) {
  const site = c.req.header('Sec-Fetch-Site')
  if (site !== undefined && site !== 'same-origin') return c.json({ error: 'forbidden' }, 403)
  const session = await authenticateBrowser(c.req.raw, c.env)
  if (session instanceof Response) return session
  const value = c.req.query('revision') ?? ''
  if (!/^[1-9]\d{0,8}$/.test(value)) return c.json({ error: 'invalid_input' }, 400)
  const slug = c.req.param('slug') ?? ''
  const runtime = sessionRuntime(await documentRuntime(c.env, slug), session)
  try {
    const { revision, notes } = await runOperation(
      runtime,
      'room.notes',
      { credential: { type: 'session', session }, member: session.member },
      ({ actor }) => getNotes(runtime, actor, slug, Number(value)),
    )
    return c.json({
      revision,
      global: notes ? await renderNotes(notes.global) : '',
      slides: notes
        ? await Promise.all(
            notes.slides.map(async ({ key, body }) => ({ key, html: await renderNotes(body) })),
          )
        : [],
    })
  } catch (error) {
    if (error instanceof AuthorityUnavailable) {
      c.header('Retry-After', '5')
      return c.json({ error: 'unavailable' }, 503)
    }
    if (
      !(error instanceof ArtefactError) ||
      !['not_found', 'forbidden', 'invalid_input'].includes(error.code)
    )
      throw error
    return c.json({ error: 'not_found' }, 404)
  }
}
