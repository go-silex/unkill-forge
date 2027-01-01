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
    .filter(([name]) => ['facet', 'client', 'documents', 'cursor'].includes(name))
// The text of each cell of the table, row by row.
export async function rows(html: string) {
  const found: string[][] = []
  const reader = new HTMLRewriter()
    .on('tbody tr', {
      element() {
        found.push([])
      },
    })
    .on('tbody th, tbody td', {
      element() {
        found[found.length - 1].push('')
      },
      text({ text }) {
        const row = found[found.length - 1]
        row[row.length - 1] += text
      },
    })
  await reader.transform(new Response(html)).text()
  return found
}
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
