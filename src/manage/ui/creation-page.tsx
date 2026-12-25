import type { Hono } from 'hono'
import { z } from 'zod'
import type { Runtime } from '../../config'
import type { BrowserSession } from '../../core'
import type { ContextualProjection } from '../../core/actor-projection'
import { previewCreation } from '../../core/contextual-creation'
import { ContextRefusal, type CreationOption, creationChoice } from '../../core/creation-context'
import { messages } from '../../i18n'
import { contextualBrowser, readAction } from './admin-browser'
import { CopyField } from './copy'
import { creationLabels, type ExplainedRefusal } from './creation-labels'
import { inheritedLabels } from './inherited-labels'
import { Notice, page, pageLink, type UiContext } from './page'

const creationPath = '/create'
const cancelledPath = `${creationPath}/cancelled`
const choice = z.strictObject({ context: z.string().optional() })

const Context = ({ kind, value }: { kind: string; value: string }) => (
  <>
    <strong>{kind}</strong> <code dir="ltr">{value}</code>
  </>
)

// `refused` is what the submitted choice met. Nothing is then selected, even when one unit remains.
function choicePage(
  c: UiContext,
  session: BrowserSession,
  contexts: CreationOption[],
  { automatic, refused }: { automatic?: string; refused?: ExplainedRefusal },
) {
  const { config } = c.env
  const labels = creationLabels(config)
  return page(
    c,
    session,
    labels.title,
    <>
      {refused && (
        <Notice config={config} tone="error">
          {labels.refused[refused]}
        </Notice>
      )}
      {automatic !== undefined && (
        <Notice config={config} tone="info">
          {labels.automatic}
        </Notice>
      )}
      {contexts.length > 0 && (
        <form class="forge-choice" method="post" action={creationPath}>
          <fieldset aria-describedby="context-help">
            <legend>{labels.legend}</legend>
            <p id="context-help">{labels.help}</p>
            {config.contractVersion === '3' && <p>{inheritedLabels(config).rule}</p>}
            {contexts.map(({ ref, kind }) => (
              <label>
                <input type="radio" name="context" value={ref} required checked={ref === automatic} />
                <span>
                  <Context kind={labels.kinds[kind]} value={ref} />
                </span>
              </label>
            ))}
          </fieldset>
          <div class="forge-choice__actions">
            <button class="forge-button forge-button--primary" type="submit">
              {labels.submit}
            </button>
            <a class="forge-button" href={cancelledPath}>
              {labels.cancel}
            </a>
          </div>
        </form>
      )}
    </>,
    { lead: labels.lead },
  )
}

// Optional preparation of a creation under a contextual version: the person chooses a context and passes it
// to their assistant. It stores nothing and grants nothing; the creation decides again.
export function registerCreationPage(app: Hono<{ Bindings: Runtime }>) {
  // A refusal the page can explain, with the choices that remain.
  const explain =
    (c: UiContext, session: BrowserSession, creatable: () => CreationOption[] = () => []) =>
    (error: unknown) => {
      if (!(error instanceof ContextRefusal)) throw error
      const { reason, remedy, code } = error
      if (
        reason !== 'context_required' &&
        reason !== 'context_not_allowed' &&
        reason !== 'no_creation_context' &&
        reason !== 'power_missing'
      )
        throw error
      c.status(code === 'forbidden' ? 403 : 400)
      // A missing power (contract version 3) names no other choice: every creatable context stays one.
      const contexts = reason === 'power_missing' ? creatable() : (remedy.contexts ?? [])
      return choicePage(c, session, contexts, { refused: contexts.length ? reason : 'no_creation_context' })
    }

  app.get(
    creationPath,
    contextualBrowser((c, session, _t, run) =>
      run('manage.create', ({ actor }) => {
        const { contexts, automatic } = creationChoice(actor)
        return choicePage(c, session, contexts, { automatic })
      }).catch(explain(c, session)),
    ),
  )

  // There was nothing to undo. It decides nothing, so it asks the application nothing.
  app.get(
    cancelledPath,
    contextualBrowser((c, session) => {
      const labels = creationLabels(c.env.config)
      return page(c, session, labels.cancelled, pageLink(creationPath, labels.restart), {
        lead: labels.cancelledLead,
      })
    }),
  )

  app.post(
    creationPath,
    contextualBrowser(async (c, session, t, run) => {
      const input = await readAction(c, t, choice)
      if (input instanceof Response) return input
      const { config } = c.env
      const labels = creationLabels(config)
      let actor: ContextualProjection | undefined
      return run('manage.prepare_creation', (operation) => {
        actor = operation.actor
        const { ref, kind, audience } = previewCreation(operation, input.context)
        const kindLabel = labels.kinds[kind]
        const inherited = audience.internalAccess === undefined ? inheritedLabels(config) : undefined
        return page(
          c,
          session,
          labels.reviewTitle,
          <div class="forge-choice__review">
            <section class="forge-panel-card" aria-labelledby="review-context">
              <h2 id="review-context">{labels.context}</h2>
              <div>
                <Context kind={kindLabel} value={ref} />
              </div>
              <p>{inherited?.creationContext ?? labels.contextHelp}</p>
            </section>
            <section class="forge-panel-card" aria-labelledby="review-audience">
              <h2 id="review-audience">{labels.audience}</h2>
              <ul>
                <li>{labels.private}</li>
                <li>
                  {inherited?.rule ?? labels.internal[audience.internalAccess === 'none' ? 'none' : 'editor']}
                </li>
              </ul>
              <p>{inherited?.creationAudience ?? labels.audienceHelp}</p>
            </section>
            <section class="forge-panel-card" aria-labelledby="review-hand-off">
              <h2 id="review-hand-off">{labels.handOff}</h2>
              <p>{labels.handOffHelp}</p>
              <CopyField value={labels.message(ref, kindLabel)} labels={messages(config)} block />
            </section>
            <div class="forge-choice__actions">
              <a class="forge-button" href={creationPath}>
                {labels.change}
              </a>
              <a class="forge-button" href={cancelledPath}>
                {labels.cancel}
              </a>
            </div>
          </div>,
          { lead: labels.reviewLead },
        )
      }).catch(explain(c, session, () => (actor ? creationChoice(actor).contexts : [])))
    }),
  )
}
