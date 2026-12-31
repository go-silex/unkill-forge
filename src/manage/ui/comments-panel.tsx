import { raw } from 'hono/html'
import type { Child } from 'hono/jsx'
import type { Config } from '../../config'
import type { OutsideReaders } from '../../core/document-readers'
import inlineScripts from '../../reading-room/generated/inline-scripts.json'
import { roomPath } from '../../reading-room/paths'
import { commentLabels, outsideReaders } from './comment-labels'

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
export function CommentsPanel({
  config,
  slug,
  internal,
  outside,
}: {
  config: Config
  slug: string
  internal: boolean
  // Who could read a shared comment outside the team, for an internal member; null when nobody can.
  outside: OutsideReaders | null
}) {
  const labels = commentLabels(config)
  const who = outside && outsideReaders(config, outside)
  return (
    <div
      class="forge-comments"
      id="forge-comments-panel"
      data-endpoint={`${roomPath(slug)}/comments`}
      data-locale={config.locale === 'fr' ? 'fr-FR' : 'en-GB'}
      data-time-zone={config.timeZone}
      data-labels={JSON.stringify(labels.client)}
    >
      <noscript>
        <p>{labels.noScript}</p>
      </noscript>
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
      <form class="forge-comments__composer" data-scope={internal ? 'internal' : 'shared'} autocomplete="off">
        <h3>{labels.composer}</h3>
        <label>
          {labels.body}
          <textarea name="body" rows={3} maxlength={5000} required />
        </label>
        <blockquote class="forge-thread__quote" data-selection="" hidden />
        <div class="forge-comments__composer-footer">
          <label>
            {labels.target}
            <select name="forge-comment-target">
              <option value="artefact">{labels.artefact}</option>
              <option value="slide" disabled hidden>
                {labels.slide}
              </option>
              <option value="selection" disabled hidden>
                {labels.selection}
              </option>
            </select>
          </label>
          {who && (
            <label class="forge-comments__outside">
              <input type="checkbox" name="forge-comment-outside" />
              <span>{labels.showOutside(who)}</span>
            </label>
          )}
          <p class="forge-comments__readers" aria-live="polite">
            <span data-readers={who ? 'team' : undefined}>
              {internal ? labels.teamReads : labels.everyoneReads}
            </span>
            {who && <span data-readers="outside">{labels.outsideReads(who)}</span>}
          </p>
          <button type="submit" class="forge-button forge-button--primary" disabled>
            {labels.post}
          </button>
        </div>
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
      <script>{raw(inlineScripts.panel.code)}</script>
    </div>
  )
}
