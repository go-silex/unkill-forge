// Pure verifier: the recovery controller owns admission and the work ledger.
function recoveryDrained(report: unknown, scope: { closure: string; sources: readonly string[] }): boolean {
  if (!report || typeof report !== 'object' || !('closure' in report) || !('writers' in report)) {
    return false
  }
  if (report.closure !== scope.closure || !scope.closure || !Array.isArray(report.writers)) {
    return false
  }
  const missing = new Set(scope.sources)
  if (!missing.size || missing.size !== scope.sources.length) return false
  for (const writer of report.writers) {
    if (writer?.admission !== 'closed' || writer.inFlight !== 0 || !missing.delete(writer.source)) {
      return false
    }
  }
  return missing.size === 0
}

if (import.meta.main) {
  const [closure = '', ...sources] = Bun.argv.slice(2)
  try {
    if (recoveryDrained(await Bun.stdin.json(), { closure, sources })) {
      console.log('Admission closed; zero writes in flight.')
    } else {
      console.error('Drain not proven; keep writes closed.')
      process.exitCode = 1
    }
  } catch {
    console.error('No valid drain report; keep writes closed.')
    process.exitCode = 1
  }
}
