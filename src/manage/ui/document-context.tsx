import type { Config } from '../../config'
import type { DocumentSharing } from '../../core/document-sharing'
import { artefactLabels } from './artefact-labels'
import { contextRankLabels } from './context-rank-labels'
import { creationLabels } from './creation-labels'
import { delegatedAccessLabels } from './delegated-access-labels'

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
  const labels = delegatedAccessLabels(config)
  const { attachment, context, inheritedRank, openings } = sharing
  const answer = (held: boolean) => (held ? labels.yes : labels.no)
  const facts: [string, string][] = [
    [contextRankLabels(config).rank, artefactLabels(config).levels[inheritedRank]],
    [labels.internal, answer(openings.internal)],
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
          <p>{labels.independent}</p>
        </>
      ) : (
        <p>{attachment === 'none' ? labels.none : labels.detached}</p>
      )}
      {!manager && <p>{labels.managersOnly}</p>}
    </section>
  )
}
