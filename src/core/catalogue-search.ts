import { unpackArtefactTags } from './artefact-tags'
import { type GallerySearch, gallerySearch } from './gallery-search'
import { adminPageSize } from './pagination'

export const catalogueQueryLimit = 200
export const catalogueCountLimit = 1_000
const searchBatchSize = 100

export function catalogueSearch(query: string) {
  return gallerySearch(query, catalogueQueryLimit)
}

export async function scanCataloguePage<
  Row extends { slug: string; displayTitle: string; tagList: string | null; kept?: number },
  Position,
  Entry,
>(
  { query, matches }: GallerySearch,
  after: Position | undefined,
  seek: (after: Position | undefined, limit: number) => Promise<Row[]>,
  position: (row: Row) => Position,
  entry: (row: Row, tags: string[]) => Entry,
): Promise<{ artefacts: Entry[]; next: Position | undefined }> {
  const artefacts: Entry[] = []
  let remaining = catalogueCountLimit
  // Without a query, the first batch fills the page unless many candidates are left out.
  let batch = query ? searchBatchSize : adminPageSize
  while (remaining > 0) {
    const size = Math.min(batch, remaining)
    const rows = await seek(after, size + 1)
    let consumed = 0
    while (consumed < size && consumed < rows.length && artefacts.length < adminPageSize) {
      const row = rows[consumed++]
      if (row.kept === 0) continue
      const tags = unpackArtefactTags(row.tagList)
      if (matches({ slug: row.slug, title: row.displayTitle, tags })) artefacts.push(entry(row, tags))
    }
    if (consumed === rows.length) break
    // Resume after the last examined candidate, not the lookahead or last match.
    after = position(rows[consumed - 1])
    remaining -= consumed
    batch = searchBatchSize
    if (artefacts.length === adminPageSize || remaining === 0) return { artefacts, next: after }
  }
  return { artefacts, next: undefined }
}
