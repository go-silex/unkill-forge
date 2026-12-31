import { accent } from '../brand/defaults'

// The whole contract with a theme: every property it may set, with its default.
// A pair holds the light and dark values. A single value serves both, or follows properties that differ.
export const themeTokens: Record<string, string | readonly [light: string, dark: string]> = {
  '--forge-font-sans': 'system-ui, sans-serif',
  '--forge-font-mono': 'ui-monospace, monospace',
  '--forge-page': ['#fdfcf9', '#1c1b19'],
  '--forge-page-image': 'none',
  '--forge-surface': ['#fff', '#252421'],
  '--forge-sidebar': 'color-mix(in srgb, var(--forge-ink) 4%, var(--forge-page))',
  '--forge-ink': ['#252421', '#f4f2e9'],
  '--forge-muted': ['#65635e', '#b3ada3'],
  '--forge-hairline': ['#dfddd5', '#45433d'],
  // `BRAND.accent` replaces this default.
  '--forge-accent': accent,
  '--forge-on-accent': '#fff',
  '--forge-link': ['#993d18', '#ffa881'],
  '--forge-danger': ['#aa2436', '#ff9da9'],
  '--forge-focus': ['#963611', '#ffbd8e'],
  '--forge-nav-current': 'color-mix(in srgb, var(--forge-accent) 11%, var(--forge-surface))',
  '--forge-on-nav-current': 'var(--forge-link)',
  '--forge-folder': ['#e6d3b4', '#5b4526'],
  '--forge-font-title': 'var(--forge-font-sans)',
  '--forge-title-weight': '650',
  '--forge-title-case': 'none',
  '--forge-title-ink': 'var(--forge-ink)',
  '--forge-title-mark': 'transparent',
  '--forge-radius': '.5rem',
  '--forge-card-radius': 'var(--forge-radius)',
  '--forge-control-height': '44px',
  '--forge-space': '.5rem',
  '--forge-text-small': '.8125rem',
  '--forge-text-base': '.9375rem',
  '--forge-text-heading': '1.125rem',
  '--forge-text-title': 'clamp(1.625rem, 4vw, 2.125rem)',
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
