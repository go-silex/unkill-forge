import { z } from 'zod'
import { setFavourite } from '../../core/favourites'
import type { Member } from '../../core/index'
import { readForm } from '../../http'
import type { AdminTranslate } from '../../i18n'
import { manageError } from '../access'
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
  favourites: true,
  cursor: true,
  sort: true,
  view: true,
}

export async function catalogueFavourite(c: UiContext, actor: Member, t: AdminTranslate): Promise<Response> {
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
  await setFavourite(c.env, actor, id, 'save' in action)
  const target = query.size ? `/artefacts?${query}` : '/artefacts'
  return c.redirect(query.has('favourites') ? target : `${target}#favourite-${id}`, 303)
}
