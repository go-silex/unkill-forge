import { folderShareLabels } from '../src/manage/ui/folder-share-labels'
import { db } from './actor-projection-helpers'
import { manage } from './http'

export const path = '/folders/share?facet=client-acme'
export const labels = folderShareLabels({ locale: 'en' })

export const choices = (html: string) =>
  Array.from(html.matchAll(/<input type="checkbox" name="documents" value="([^"]+)"([^>]*)>/g)).map(
    ([, value, state]) => ({
      value,
      slug: value.split('/')[1],
      enabled: !state.includes('disabled'),
      checked: state.includes('checked'),
    }),
  )
// What the one form of the page with this action sends, as a browser without JavaScript does.
export const hidden = (html: string) =>
  Array.from(html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"/g))
    .map(([, name, value]) => [name, value])
    .filter(([name]) => ['facet', 'group', 'documents', 'cursor'].includes(name))
export const rows = (html: string) =>
  Array.from(html.matchAll(/<tr><th scope="row">(.*?)<\/th>(.*?)<\/tr>/gs)).map(([, title, cells]) =>
    [title, ...cells.split('</td>')].map((cell) => cell.replace(/<[^>]+>/g, '').trim()).filter(Boolean),
  )
export const form = (action: string, fields: string[][]) => ({
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded', origin: manage },
  body: new URLSearchParams([['action', action], ...fields]).toString(),
})
export const select = (html: string, ...slugs: string[]) => [
  ...hidden(html),
  ...choices(html)
    .filter(({ slug }) => slugs.includes(slug))
    .map(({ value }) => ['documents', value]),
]
export const readers = async (slug: string) =>
  await db
    .prepare(`SELECT count(*) AS count FROM artefact_grants ag JOIN artefacts a ON a.id = ag.artefact_id
        WHERE a.slug = ?`)
    .bind(slug)
    .first<number>('count')
