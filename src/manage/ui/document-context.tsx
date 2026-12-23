import type { Config } from '../../config'
import type { DocumentSharing } from '../../core/document-sharing'
import { artefactLabels } from './artefact-labels'
import { contextualAccessLabels } from './contextual-access-labels'
import { creationLabels } from './creation-labels'
import { inheritedLabels } from './inherited-labels'

// The document's context, apart from its owner and audience, and each fact about the actor in it.
export function DocumentContext({
  config,
  sharing,
  manager,
}: {
  config: Config
  sharing: DocumentSharing
  manager: boolean
}) {
  const labels = contextualAccessLabels(config)
  const { attachment, context, receivesInternal, inheritedRank, openings } = sharing
  // Contract version 3 describes the actor by the rank they inherit instead of what they receive.
  const inherited = inheritedRank === undefined ? undefined : inheritedLabels(config)
  const answer = (held: boolean | undefined) => (held ? labels.yes : labels.no)
  const facts: [string, string][] = [
    inheritedRank === undefined
      ? [labels.receives, answer(receivesInternal)]
      : [inheritedLabels(config).rank, artefactLabels(config).levels[inheritedRank]],
    [inherited?.internal ?? labels.internal, answer(openings.internal)],
    [labels.identified, answer(openings.identified)],
    [labels.anonymous, answer(openings.anonymous)],
  ]
  return (
    <section class="forge-panel-card" aria-labelledby="document-context">
      <h2 id="document-context">{labels.context}</h2>
      {context ? (
        <>
          <p>
            <strong>{creationLabels(config).kinds[context.kind]}</strong> <code dir="ltr">{context.ref}</code>
          </p>
          <dl class="forge-detail__audience">
            {facts.map(([label, value]) => (
              <>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </>
            ))}
          </dl>
          <p>{inherited?.independent ?? labels.independent}</p>
        </>
      ) : (
        <p>{attachment === 'none' ? labels.none : (inherited?.detached ?? labels.detached)}</p>
      )}
      {!manager && <p>{labels.managersOnly}</p>}
    </section>
  )
}
