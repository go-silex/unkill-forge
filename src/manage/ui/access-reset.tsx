import type { Hono } from 'hono'
import { z } from 'zod'
import type { Config, Runtime } from '../../config'
import { findResetTarget, type ResetTarget, resetAccess } from '../../core/access-reset'
import { time } from '../../dates'
import { messages } from '../../i18n'
import { accessResetLabels } from './access-reset-labels'
import { operationBrowser, readAction, sessionOperation } from './admin-browser'
import { Action, Notice, page, pageLink } from './page'

const accessResetPath = '/admin/access-reset'
// The confirmation names the person it showed twice: by the identity source's subject and by the local
// record it was found under.
const resetForm = z.strictObject({
  action: z.literal('reset'),
  subject: z.string().min(1),
  memberId: z.string().min(1),
})

// Two different subjects never look the same: only visible ASCII shows as is. Anything else shows as
// %{code}, and so does the percent sign itself, which makes the notation reversible.
const visible = (subject: string) =>
  subject.replace(/[^!-$&-~]/gu, (character) => `%{${character.codePointAt(0)?.toString(16).toUpperCase()}}`)

function delegation({ authority, providers }: Config) {
  if (authority.mode !== 'delegated') throw new Error('An access reset requires delegated mode')
  const { application, identitySource, instance } = authority
  const source = providers.find(({ id }) => id === identitySource)?.label ?? identitySource
  return { application: new URL(application).host, source, instance }
}

function Target({ config, target, self }: { config: Config; target: ResetTarget; self: boolean }) {
  const labels = accessResetLabels(config)
  const { application, source, instance } = delegation(config)
  const { memberId, subject, name, email, lastSignIn } = target
  const facts = [
    [labels.name, <strong dir="auto">{name}</strong>],
    [labels.identifier, <code>{visible(subject)}</code>],
    [labels.email, email ?? labels.noEmail],
    [labels.source, source],
    [labels.installation, <code>{instance}</code>],
    [labels.lastSignIn, time(config, lastSignIn)],
  ] as const
  return (
    <section class="forge-panel-card" aria-labelledby="reset-target">
      <h2 id="reset-target">{labels.target}</h2>
      <dl class="forge-facts">
        {facts.map(([label, value]) => (
          <div>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {self && (
        <Notice config={config} tone="warn">
          <p>{labels.self}</p>
        </Notice>
      )}
      <h3>{labels.consequencesTitle}</h3>
      <p>{labels.ends}</p>
      <p>{labels.keeps}</p>
      <p>{labels.notBan(application)}</p>
      <Action
        path={accessResetPath}
        action="reset"
        variant="danger"
        label={labels.end}
        fields={{ subject, memberId }}
        confirm={{
          title: labels.confirmTitle(name),
          body: labels.confirmBody(visible(subject)),
          label: labels.end,
          cancel: messages(config).confirmation.cancel,
        }}
      />
    </section>
  )
}

// Selects one person by the exact subject of the identity source. It lists and suggests nobody.
const selectionPage = operationBrowser(
  'manage.access_reset',
  'admin',
  async (c, session, context, _, runtime) => {
    const { config } = c.env
    const labels = accessResetLabels(config)
    const { application, source } = delegation(config)
    const subject = c.req.query('subject') ?? ''
    const target = subject ? await findResetTarget(runtime, context, subject) : null
    return page(
      c,
      session,
      labels.title,
      <>
        <form method="get" action={accessResetPath} class="forge-action">
          <label>
            {labels.subject}
            <input
              name="subject"
              value={subject}
              required
              size={36}
              autocomplete="off"
              autocapitalize="none"
              spellcheck={false}
              aria-describedby="reset-subject-hint"
            />
          </label>
          <button class="forge-button" type="submit">
            {labels.find}
          </button>
        </form>
        <p id="reset-subject-hint" class="forge-admin-meta">
          {labels.subjectHint(application, source)}
        </p>
        {subject && !target && (
          <Notice config={config} tone="warn">
            <p>{labels.unknown}</p>
          </Notice>
        )}
        {target && <Target config={config} target={target} self={target.memberId === session.member.id} />}
      </>,
      { lead: labels.lead, actor: context.actor },
    )
  },
)

// The response itself reports a committed reset. A redirect would need another lookup to show it, and an
// outage there would say that nothing changed; it would also need the session that a self-reset ends.
const resetAction = sessionOperation(async (c, session, t, run) => {
  const input = await readAction(c, t, resetForm)
  if (input instanceof Response) return input
  const labels = accessResetLabels(c.env.config)
  const actor = await run(
    'manage.access_reset_action',
    async (context, runtime) => {
      await resetAccess(runtime, context, input)
      return context.actor
    },
    'admin',
  )
  const self = input.memberId === session.member.id
  return page(
    c,
    session,
    labels.title,
    <Notice config={c.env.config} tone="success">
      <p>{self ? labels.selfDone : labels.done(visible(input.subject))}</p>
      {self ? pageLink('/', labels.signIn) : pageLink(accessResetPath, labels.another)}
    </Notice>,
    { actor: self ? undefined : actor },
  )
})

// Delegated only: standalone administrators remove a member on their own page instead.
export function registerAccessResetPage(app: Hono<{ Bindings: Runtime }>) {
  app.get(accessResetPath, (c, next) =>
    c.env.config.authority.mode === 'delegated' ? selectionPage(c) : next(),
  )
  app.post(accessResetPath, (c, next) =>
    c.env.config.authority.mode === 'delegated' ? resetAction(c) : next(),
  )
}
