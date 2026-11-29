import { setBrowserPreference } from './browser-preference'
import type { Config } from './config'
import { readCookie } from './http'

export const schemePath = '/_forge/scheme'
const cookie = '__Host-forge-scheme'
export type ForcedScheme = 'light' | 'dark'

function isForcedScheme(value: string | null): value is ForcedScheme {
  return value === 'light' || value === 'dark'
}

export function offersSchemeChoice(config: Config): boolean {
  return !config.theme || config.brand.schemeChoice === true
}

export function visitorScheme(request: Request, config: Config): ForcedScheme | undefined {
  if (!offersSchemeChoice(config)) return
  const value = readCookie(request, cookie)
  return isForcedScheme(value) ? value : undefined
}

const preference = {
  field: 'scheme',
  cookie,
  accepts: (value: string) => value === 'system' || isForcedScheme(value),
  clearValue: 'system',
}

export function setScheme(request: Request, origin: string, headers: Headers): Promise<Response> {
  return setBrowserPreference(request, origin, headers, preference)
}
