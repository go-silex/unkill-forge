// The whole contract with a theme: every property it may set, with its default.
// A pair holds the light and dark values. A single value serves both, or follows properties that differ.
export const themeTokens: Record<string, string | readonly [light: string, dark: string]> = {
  '--forge-font-sans':
    '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", "Noto Sans", Arial, sans-serif',
  '--forge-font-mono': 'ui-monospace, monospace',
  '--forge-page': ['#fff', '#0a0a0a'],
  '--forge-page-image': 'none',
  '--forge-surface': ['#fff', '#171717'],
  '--forge-sidebar': 'color-mix(in srgb, var(--forge-ink) 2.5%, var(--forge-page))',
  '--forge-ink': ['#0a0a0a', '#fafafa'],
  '--forge-muted': ['#666', '#a3a3a3'],
  '--forge-hairline': ['#e5e5e5', '#2e2e2e'],
  // `BRAND.accent` replaces this default.
  '--forge-accent': ['#171717', '#e5e5e5'],
  // White, or near-black on a light accent, whoever sets it. Nothing in between: it would meet the accent.
  '--forge-on-accent': 'oklch(from var(--forge-accent) clamp(.205, (.62 - l) * infinity, 1) 0 0)',
  '--forge-link': ['#171717', '#fafafa'],
  '--forge-danger': ['#c4161c', '#ff8a8c'],
  '--forge-focus': ['#737373', '#a3a3a3'],
  '--forge-nav-current': 'color-mix(in srgb, var(--forge-accent) 8%, var(--forge-surface))',
  '--forge-on-nav-current': 'var(--forge-link)',
  '--forge-folder': ['#e2e2e2', '#3a3a3a'],
  '--forge-font-title': 'var(--forge-font-sans)',
  '--forge-title-weight': '600',
  '--forge-title-case': 'none',
  '--forge-title-ink': 'var(--forge-ink)',
  '--forge-title-mark': 'transparent',
  '--forge-radius': '.5rem',
  '--forge-card-radius': 'calc(1.25 * var(--forge-radius))',
  '--forge-control-height': '2.25rem',
  '--forge-space': '.5rem',
  '--forge-text-small': '.8125rem',
  '--forge-text-base': '.875rem',
  '--forge-text-heading': '1rem',
  '--forge-text-title': '1.5rem',
}

const declare = (entries: [name: string, value: string][]) =>
  entries.map(([name, value]) => `${name}: ${value};`).join(' ')

export const lightTokens = declare(
  Object.entries(themeTokens).map(([name, value]) => [name, typeof value === 'string' ? value : value[0]]),
)
export const darkTokens = declare(
  Object.entries(themeTokens).flatMap(([name, value]) =>
    typeof value === 'string' ? [] : [[name, value[1]]],
  ),
)
