import type { Hono } from 'hono'
import type { Child } from 'hono/jsx'
import type { Runtime } from '../../config'
import { isDelegated } from '../../core/actor-projection'
import { canPublish } from '../../core/creation-context'
import { type CopyLabels, messages } from '../../i18n'
import { localClientPath } from '../oauth/local-client'
import { operationBrowser } from './admin-browser'
import { cataloguePath } from './catalogue-page'
import { contextRankLabels } from './context-rank-labels'
import { CopyField } from './copy'
import { delegatedAccountLabels } from './delegated-account-labels'
import { Notice, page, pageLink } from './page'

const connectPath = '/connect'
function ConnectClient({
  labels,
  name,
  kind,
  steps,
  open,
}: {
  labels: CopyLabels
  name: string
  kind: string
  steps: readonly (readonly [instruction: Child, snippet?: string])[]
  open?: boolean
}) {
  return (
    <details class="forge-connect-client" name="forge-client" open={open}>
      <summary>
        {name} <small>{kind}</small>
      </summary>
      <ol class="forge-steps">
        {steps.map(([instruction, snippet]) => (
          <li>
            {instruction}
            {snippet && <CopyField value={snippet} labels={labels} block />}
          </li>
        ))}
      </ol>
    </details>
  )
}

export function registerConnectPage(app: Hono<{ Bindings: Runtime }>) {
  app.get(
    connectPath,
    operationBrowser('manage.connect', 'member', async (c, session, { actor }, t) => {
      const origin = c.env.config.manageOrigin
      const labels = messages(c.env.config)
      const url = `${origin}/mcp`
      const omp = {
        type: 'http',
        url,
        oauth: {
          clientId: origin + localClientPath,
          redirectUri: 'http://127.0.0.1:3000/callback',
        },
      }
      const variable = 'FORGE_API_TOKEN'
      // Delegated: the first page is open to its context, and publishing names no internal level.
      const byContext =
        c.env.config.authority.mode === 'delegated' ? contextRankLabels(c.env.config) : undefined
      return page(
        c,
        session,
        t('connect'),
        <>
          <section class="forge-connect-endpoint" aria-labelledby="connect-endpoint">
            <h2 id="connect-endpoint">{t('endpoint')}</h2>
            <CopyField value={url} labels={labels} />
            <p>{t('endpointNote')}</p>
          </section>
          <section aria-labelledby="connect-clients">
            <h2 id="connect-clients">{t('yourClient')}</h2>
            <ConnectClient
              labels={labels}
              name="claude.ai"
              kind={t('clientWeb')}
              steps={[
                [
                  <ul>
                    <li>{t('claudeAiIndividual')}</li>
                    <li>{t('claudeAiTeam')}</li>
                  </ul>,
                ],
                [t('claudeAiAuthorize')],
              ]}
            />
            <ConnectClient
              labels={labels}
              name="Claude Desktop"
              kind={t('clientDesktop')}
              steps={[[t('claudeDesktop')]]}
            />
            <ConnectClient
              labels={labels}
              name="Claude Code"
              kind={t('clientTerminal')}
              steps={[
                [t('claudeCodeRun'), `claude mcp add --transport http forge ${url}`],
                [t('claudeCodeAuthorize')],
              ]}
              open
            />
            <ConnectClient
              labels={labels}
              name="Codex"
              kind={t('clientTerminal')}
              steps={[[t('codex'), `codex mcp add forge --url ${url}\ncodex mcp login forge`]]}
            />
            <ConnectClient
              labels={labels}
              name="OMP"
              kind={t('clientTerminal')}
              steps={[
                [t('ompConfig'), JSON.stringify({ mcpServers: { forge: omp } }, null, 2)],
                [t('ompReload')],
                [t('ompAuthorize')],
              ]}
            />
            {/* A robot is a local account: delegated, the application registers its own services. */}
            {!isDelegated(actor) && (
              <ConnectClient
                labels={labels}
                name="Hermes"
                kind={t('clientRobot')}
                steps={[
                  [t('hermesCredentials')],
                  [t('hermesEnv'), `${variable}=…`],
                  [
                    t('hermesConfig'),
                    `mcp_servers:\n  forge:\n    url: ${JSON.stringify(url)}\n    headers:\n      Authorization: "Bearer \${${variable}}"`,
                  ],
                ]}
              />
            )}
          </section>
          <Notice config={c.env.config} tone="info" title={t('verifyConnection')}>
            <p>{byContext?.verifyAgent ?? t('verifyAgent')}</p>
            {isDelegated(actor) && pageLink('/connections', delegatedAccountLabels(c.env.config).connections)}
          </Notice>
          {canPublish(actor) && (
            <section id="first-publish" class="forge-panel-card" aria-labelledby="first-publish-title">
              <h2 id="first-publish-title">{t('firstPublish')}</h2>
              <p>{byContext?.firstAudience ?? t('firstAudience')}</p>
              <CopyField value={byContext?.firstPrompt ?? t('firstPrompt')} labels={labels} block />
              <p>{t('firstOpen')}</p>
              <a class="forge-button" href={`${cataloguePath}?q=hello`}>
                {t('findHello')}
              </a>
            </section>
          )}
        </>,
        { actor },
      )
    }),
  )
}
