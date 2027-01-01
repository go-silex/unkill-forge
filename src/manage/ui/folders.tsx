import type { Config } from '../../config'
import type { Folder } from '../../core/folders'
import { catalogueLabels } from './catalogue-labels'

// Without a tag, the page that holds every folder of the same list.
export function folderHref({ tag, archived }: { tag?: Folder['tag']; archived: boolean }) {
  const folder = tag === null ? 'unfiled=1' : tag && `facet=${tag}`
  const query = [folder, archived && 'archived=1'].filter(Boolean).join('&')
  return query ? `/artefacts?${query}` : '/artefacts'
}

export const sharePath = '/folders/share'
export const previewPath = '/folders/preview'
export const folderPreviewHref = (tag: string) => `${previewPath}?facet=${tag}`
export const folderShareHref = (tag: string) => `${sharePath}?facet=${tag}`

export const folderName = (config: Config, { name }: Folder) => name ?? catalogueLabels(config).unfiled

// `previews`: the cover of each folder's latest document, in the same order.
export function FolderCards({
  config,
  title,
  folders,
  previews,
}: {
  config: Config
  title: string
  folders: readonly Folder[]
  previews: readonly (string | null | undefined)[]
}) {
  const labels = catalogueLabels(config)
  const number = new Intl.NumberFormat(config.locale)
  return (
    <section class="forge-folders">
      <h2>{title}</h2>
      {/* biome-ignore lint/a11y/noRedundantRoles: Safari removes unstyled lists from the accessibility tree. */}
      <ul class="forge-folders__list" role="list">
        {folders.map((folder, index) => (
          <li>
            <a class="forge-folder" href={folderHref(folder)}>
              <span class="forge-folder__cover">
                {previews[index] && (
                  <img class="forge-folder__preview" src={previews[index]} alt="" loading="lazy" />
                )}
              </span>
              <span class="forge-folder__caption">
                <span class="forge-folder__name">{folderName(config, folder)}</span>{' '}
                <span class="forge-folder__count">
                  {folder.count
                    ? labels.documentCount(folder.count, number.format(folder.count))
                    : labels.empty}
                </span>
              </span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  )
}

// The value of a document in the other families, such as its type.
export function documentKinds({ catalogueFacets }: Config, tags: readonly string[]) {
  const values = tags.flatMap((tag) => {
    const family = catalogueFacets.find(({ prefix }) => tag.startsWith(prefix) && tag !== prefix)
    return family && !family.folders ? [tag.slice(family.prefix.length)] : []
  })
  return values.join(' · ') || '—'
}
