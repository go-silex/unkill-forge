import { z } from 'zod'
import { setFavourite } from '../../core/favourites'
import type { BrowserSession } from '../../core/index'
import { readForm } from '../../http'
import type { AdminTranslate } from '../../i18n'
import { manageError } from '../access'
import type { OperationRunner } from './admin-browser'
import type { UiContext } from './page'

const favouriteAction = z.union([
  z.strictObject({ save: z.uuid(), query: z.string().optional() }),
  z.strictObject({ remove: z.uuid(), query: z.string().optional() }),
])

const catalogueFields: Record<string, true> = {
  q: true,
  visibility: true,
  tag: true,
  facet: true,
  group: true,
  unfiled: true,
  favourites: true,
  mine: true,
  archived: true,
  cursor: true,
  sort: true,
  view: true,
}

// One saved or removed favourite is one operation; a malformed form makes no lookup.
export async function catalogueFavourite(
  c: UiContext,
  _session: BrowserSession,
  t: AdminTranslate,
  run: OperationRunner,
): Promise<Response> {
  const form = await readForm(c.req.raw)
  const input = form && favouriteAction.safeParse(Object.fromEntries(form))
  if (!input || !input.success || input.data.query?.startsWith('?'))
    return manageError(c.env.config, 400, t('malformed'), { home: '/artefacts' })

  const query = new URLSearchParams()
  for (const [name, value] of new URLSearchParams(input.data.query)) {
    if (Object.hasOwn(catalogueFields, name)) query.append(name, value)
  }
  if (query.has('favourites')) query.delete('cursor')
  const action = input.data
  const id = 'save' in action ? action.save : action.remove
  await run(
    'manage.favourite',
    ({ actor }, runtime) => setFavourite(runtime, actor, id, 'save' in action),
    'member',
    { id },
  )
  const target = query.size ? `/artefacts?${query}` : '/artefacts'
  return c.redirect(query.has('favourites') ? target : `${target}#favourite-${id}`, 303)
}
