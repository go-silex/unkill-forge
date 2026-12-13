import handover from '../../examples/demo/internal/index.html?raw'
import slides from '../../examples/demo/public/after-dusk/index.html?raw'
import moon from '../../examples/demo/public/after-dusk/og.jpg?inline'
import catalogue from '../../examples/demo/public/catalogue.json' with { type: 'json' }
import guide from '../../examples/demo/public/field-kit/index.html?raw'
import pools from '../../examples/demo/public/field-kit/og.jpg?inline'
import report from '../../examples/demo/public/tide-log/index.html?raw'
import tides from '../../examples/demo/public/tide-log/og.jpg?inline'

const content: Record<string, { html: string; cover: string }> = {
  'after-dusk': { html: slides, cover: moon },
  'field-kit': { html: guide, cover: pools },
  'tide-log': { html: report, cover: tides },
}

export const publications = catalogue.map((entry) => {
  const files = content[entry.slug]
  if (!files) throw new Error(`Missing demo files for ${entry.slug}`)
  return { ...entry, ...files }
})
export const internal = { slug: 'station-handover', title: 'Station handover', tag: 'crew', html: handover }
