// Replaced by Wrangler at build time only; it is not a Worker binding.
declare const FORGE_SAME_SITE_PROOF: string | undefined

export function distinctDnsHosts(read: string, manage: string): [string, string] | undefined {
  const a = URL.parse(read)
  const b = URL.parse(manage)
  if (!a || !b || a.origin !== read || b.origin !== manage) return
  const valid = (host: string) => {
    const name = host.replace(/\.$/, '')
    return (
      name.length <= 253 &&
      /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(name) &&
      !/^\d+(?:\.\d+)+$/.test(name)
    )
  }
  if (!valid(a.hostname) || !valid(b.hostname) || a.hostname === b.hostname) return
  return [a.hostname, b.hostname]
}

export function reservedSameSite(a: string, b: string): boolean {
  a = a.replace(/\.$/, '')
  b = b.replace(/\.$/, '')
  if (
    (a === 'example.com' || a.endsWith('.example.com')) &&
    (b === 'example.com' || b.endsWith('.example.com'))
  )
    return true
  for (const suffix of ['.example', '.test']) {
    if (!a.endsWith(suffix) || !b.endsWith(suffix)) continue
    const aLabels = a.slice(0, -suffix.length).split('.')
    const bLabels = b.slice(0, -suffix.length).split('.')
    if (aLabels.at(-1) === bLabels.at(-1)) return true
  }
  return false
}

export function sameSiteOrigins(read: string, manage: string): boolean {
  const hosts = distinctDnsHosts(read, manage)
  if (!hosts) return false
  if (typeof FORGE_SAME_SITE_PROOF !== 'undefined')
    return FORGE_SAME_SITE_PROOF === JSON.stringify([read, manage])
  return reservedSameSite(...hosts)
}
