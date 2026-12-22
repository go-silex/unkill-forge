import type { Runtime } from '../config'
import { ArtefactError } from './artefact-error'

export type LocalRuntime = { env: Pick<Runtime['env'], 'DB'>; config: Pick<Runtime['config'], 'authority'> }

// The database for a change of local administration: members, roles, robots, invitations, groups and
// their directory. Delegated, the application owns all of them (ADR-0002 §8), so every such change is
// refused here, in core, whatever its caller, form or local administrator.
export function localAdministration({ env, config }: LocalRuntime): D1Database {
  if (config.authority.mode === 'delegated')
    throw new ArtefactError('forbidden', 'The application administers this installation')
  return env.DB
}
