import { raw } from 'hono/html'
import type { Child } from 'hono/jsx'
import type { Config } from '../../config'
import { commentsPanelScript } from '../../reading-room/panel-script'
import { roomPath } from '../../reading-room/paths'
import { commentLabels } from './comment-labels'

function Choice(props: {
  name: string
  value: string
  checked?: boolean
  disabled?: boolean
  children: Child
}) {
  return (
    <label>
      <input
        type="radio"
        name={props.name}
        value={props.value}
        checked={props.checked}
        disabled={props.disabled}
      />
      <span>{props.children}</span>
    </label>
  )
}

// Server-rendered shell; the hashed panel script fills it from `/view/<slug>/comments`.
export function CommentsPanel({ config, slug }: { config: Config; slug: string }) {
  const labels = commentLabels(config)
  return (
    <div
      class="forge-comments"
      id="forge-comments-panel"
      data-endpoint={`${roomPath(slug)}/comments`}
      data-locale={config.locale === 'fr' ? 'fr-FR' : 'en-GB'}
      data-time-zone={config.timeZone}
      data-labels={JSON.stringify(labels.client)}
    >
      <fieldset class="forge-comments__filter" data-filter="where" hidden>
        <legend>{labels.show}</legend>
        <Choice name="forge-comments-where" value="slide">
          {labels.thisSlide} (<span data-count="here">0</span>)
        </Choice>
        <Choice name="forge-comments-where" value="all" checked>
          {labels.all} (<span data-count="all">0</span>)
        </Choice>
      </fieldset>
      <fieldset class="forge-comments__filter">
        <legend>{labels.status}</legend>
        <Choice name="forge-comments-status" value="open" checked>
          {labels.open} (<span data-count="open">0</span>)
        </Choice>
        <Choice name="forge-comments-status" value="resolved">
          {labels.resolved} (<span data-count="resolved">0</span>)
        </Choice>
      </fieldset>
      <p class="forge-comments__status" role="status" />
      <p class="forge-comments__error" role="alert" hidden />
      <form class="forge-comments__composer">
        <h3>{labels.composer}</h3>
        <label>
          {labels.body}
          <textarea name="body" rows={4} maxlength={5000} required />
        </label>
        <fieldset>
          <legend>{labels.target}</legend>
          <Choice name="forge-comment-target" value="selection" disabled>
            {labels.selection}
          </Choice>
          <blockquote class="forge-thread__quote" data-selection="" hidden />
          <Choice name="forge-comment-target" value="slide" disabled>
            {labels.slide} <span data-slide-number="" />
          </Choice>
          <Choice name="forge-comment-target" value="artefact" checked>
            {labels.artefact}
          </Choice>
        </fieldset>
        <fieldset data-scope="" hidden>
          <legend>{labels.scope}</legend>
          <Choice name="forge-comment-scope" value="internal" checked>
            {labels.internal}
          </Choice>
          <Choice name="forge-comment-scope" value="shared">
            {labels.shared}
          </Choice>
        </fieldset>
        <p data-shared="" hidden>
          {labels.scope}: {labels.shared}
        </p>
        <button type="submit" class="forge-button forge-button--primary" disabled>
          {labels.post}
        </button>
      </form>
      <ol class="forge-comments__threads" />
      <p class="forge-comments__empty">{labels.empty}</p>
      <section class="forge-comments__orphans" hidden>
        <h3>
          {labels.orphaned} (<span data-count="orphaned">0</span>)
        </h3>
        <p>{labels.orphanedHelp}</p>
        <ol />
      </section>
      <script>{raw(commentsPanelScript)}</script>
    </div>
  )
}
