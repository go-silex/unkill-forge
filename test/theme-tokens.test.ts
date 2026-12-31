import { expect, it } from 'vitest'
import guide from '../docs/self-hosting.md?raw'
import atlas from '../examples/themes/atlas/theme.css?raw'
import press from '../examples/themes/press/theme.css?raw'
import relay from '../examples/themes/relay/theme.css?raw'
import { themeTokens } from '../src/theme-tokens'
import { runtime } from './http'

const names = Object.keys(themeTokens)

it('reads only listed properties in the bundled stylesheet', async () => {
  const style = await (await runtime()('/style.css')).text()
  const used = new Set([...style.matchAll(/var\((--forge-[\w-]+)/g)].map(([, name]) => name))
  expect([...used].filter((name) => !names.includes(name))).toEqual([])
})

it('documents every property a theme may set, and no other', () => {
  const rows = [...guide.matchAll(/^\| `(--forge-[\w-]+)`/gm)].map(([, name]) => name)
  expect(rows.sort()).toEqual([...names].sort())
})

const hex = /#[0-9a-f]{6}\b/gi
const luminance = (color: string) => {
  const [r, g, b] = [1, 3, 5].map((start) => {
    const channel = Number.parseInt(color.slice(start, start + 2), 16) / 255
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const ratio = (a: string, b: string) => {
  const [dark, light] = [luminance(a), luminance(b)].sort((x, y) => x - y)
  return (light + 0.05) / (dark + 0.05)
}

for (const [theme, css] of Object.entries({ atlas, press, relay })) {
  it(`${theme} sets only listed properties, on :root alone`, () => {
    const rule = /^\s*:root \{([^{}]*)\}\s*$/.exec(css.replace(/\/\*[\s\S]*?\*\//g, ''))
    const set = [...(rule?.[1] ?? '').matchAll(/([\w-]+):/g)].map(([, name]) => name)
    expect(set.length).toBeGreaterThan(0)
    expect(set.filter((name) => !names.includes(name))).toEqual([])
  })

  it.each([
    ['light', 0],
    ['dark', 1],
  ] as const)(`${theme} keeps text and controls readable in %s`, (_, mode) => {
    // Every colour of the property in this mode: one, or each colour stop of the page image.
    const colours = (name: string) => {
      const value = new RegExp(`--forge-${name}: ([^;]+);`).exec(css)?.[1] ?? ''
      return [...value.matchAll(/light-dark\(([^()]*)\)/g)].flatMap(([, pair]) => {
        const values = pair.match(hex) ?? []
        return values[mode] ?? []
      })
    }
    const page = [...colours('page'), ...colours('page-image')]
    const backdrops = [...page, ...colours('surface')]
    const everywhere = [...backdrops, ...colours('sidebar')]
    const mark = colours('title-mark')
    const title = colours('title-ink')
    const checks: [string, string[], string[], number][] = [
      ['ink', colours('ink'), everywhere, 4.5],
      ['muted', colours('muted'), everywhere, 4.5],
      ['link', colours('link'), backdrops, 4.5],
      ['danger', colours('danger'), backdrops, 4.5],
      ['on-accent', colours('on-accent'), colours('accent'), 4.5],
      ['on-nav-current', colours('on-nav-current'), colours('nav-current'), 4.5],
      ['title', title.length ? title : colours('ink'), mark.length ? mark : backdrops, 4.5],
      ['focus', colours('focus'), everywhere, 3],
      ['hairline', colours('hairline'), backdrops, 3],
      // Buttons on the page, and the waiting dot on the current entry.
      ['accent', colours('accent'), [...backdrops, ...colours('nav-current')], 3],
    ]
    for (const [name, fronts, backs, least] of checks) {
      expect(fronts, name).toHaveLength(1)
      expect(backs.length, name).toBeGreaterThan(0)
      // Lighter than one colour of a gradient and darker than another: unreadable in between.
      expect(new Set(backs.map((back) => luminance(fronts[0]) > luminance(back))).size, name).toBe(1)
      for (const back of backs)
        expect(ratio(fronts[0], back), `${name} ${fronts[0]} on ${back}`).toBeGreaterThanOrEqual(least)
    }
  })
}
