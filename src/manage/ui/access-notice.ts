import type { Runtime } from '../../config'
import { type Actor, isDelegated } from '../../core/actor-projection'
import { ArtefactError } from '../../core/artefact-error'
import { documentReaders } from '../../core/document-readers'
import { adminMessages } from '../../i18n'
import { artefactLabels } from './artefact-labels'

// What a recorded change leaves, read back from the stored document; nothing for someone who can no longer
// read it. A failed read says nothing either: it must not invite a second change.
export async function accessNow({ env, config }: Runtime, actor: Actor, id: string) {
  const readers = await documentReaders(env.DB, actor, id).catch((error: unknown) => {
    if (!(error instanceof ArtefactError))
      console.error('Forge access notice unavailable', error instanceof Error ? error.name : 'unknown')
  })
  if (!readers) return undefined
  const { scope, client, shared } = readers.level
  const { levelNow, openOutside, openings } = artefactLabels(config)
  const open = [
    ...(scope === 'public' ? [openings.public] : []),
    // Delegated, only the application knows whether a stored group is archived.
    ...(client ? [isDelegated(actor) ? openings.activeClient : openings.client] : []),
    ...(shared ? [openings.shared] : []),
  ]
  const outside = openOutside(new Intl.ListFormat(config.locale).format(open))
  return scope ? `${levelNow(adminMessages(config.locale)(scope))} ${outside}` : outside
}
