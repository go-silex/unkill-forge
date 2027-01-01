import { copyFile, mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { Page } from '@playwright/test'
import { read } from './fixture'

export const slugs = ['after-dusk', 'tide-log', 'field-kit'] as const
export const output = resolve('test-results/pages')
export const base = '/unkill-forge/'

// Only the approved English samples are searchable. There is no Worker behind Pages.
const interaction = `
const form = document.querySelector('.forge-public-search form')
const query = form.elements.q
const tag = form.elements.tag
const gallery = document.querySelector('.forge-gallery')
const cards = [...gallery.children].map(element => ({
  element,
  slug: element.querySelector('a').getAttribute('href').split('/')[0],
  title: element.querySelector('.forge-gallery__title').textContent.toLowerCase(),
  tag: element.querySelector('.forge-tag').textContent
}))
const count = document.querySelector('.forge-public-count')
const empty = document.querySelector('.forge-empty')
const views = document.querySelectorAll('.forge-views a')
const clear = document.querySelector('#clear-filters')
const lead = document.querySelector('.forge-gallery__read')
const initial = new URLSearchParams(location.search)
let list = initial.get('view') === 'list'
query.value = (initial.get('q') || '').slice(0, query.maxLength)
tag.value = initial.get('tag') || ''
if (tag.selectedIndex < 0) tag.value = ''
function update() {
  const params = new URLSearchParams()
  const text = query.value.trim()
  const needle = text.toLowerCase()
  if (text) params.set('q', text)
  if (tag.value) params.set('tag', tag.value)
  let shown = 0
  for (const card of cards) {
    const matches = card.title.includes(needle) || card.slug.includes(needle) || card.tag.includes(needle)
    card.element.hidden = !matches || (tag.value !== '' && card.tag !== tag.value)
    if (!card.element.hidden) shown++
  }
  clear.hidden = !text && !tag.value
  count.textContent = (clear.hidden ? '' : shown + ' of ') + cards.length + ' documents'
  empty.hidden = shown !== 0
  gallery.classList.toggle('forge-gallery--list', list)
  lead.classList.toggle('forge-gallery__read', !list && shown > 1)
  lead.hidden = list || shown <= 1
  for (const [index, view] of views.entries()) {
    if (index === 1) params.set('view', 'list')
    view.href = './' + (params.size ? '?' + params : '')
    if (index === Number(list)) view.setAttribute('aria-current', 'page')
    else view.removeAttribute('aria-current')
  }
  history.replaceState(null, '', views[Number(list)].href)
}
form.addEventListener('submit', event => { event.preventDefault(); update() })
query.addEventListener('input', update)
tag.addEventListener('change', update)
clear.addEventListener('click', () => { query.value = ''; tag.value = ''; update(); query.focus() })
views.forEach((link, index) => link.addEventListener('click', event => {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  list = index === 1
  update()
}))
update()
form.hidden = false
document.querySelector('.forge-views').hidden = false
`

export async function exportPages(page: Page) {
  const response = await page.goto(`${read}/`)
  if (!response?.ok()) throw new Error('Public gallery unavailable')

  // Serialize a detached copy. Keep the Worker page intact; the browser tests
  // navigate to the exported files under the repository path, not this document.
  const source = await page.evaluate(
    ({ slugs, interaction }) => {
      const copy = document.cloneNode(true) as Document
      const get = (selector: string) => {
        const element = copy.querySelector<HTMLElement>(selector)
        if (!element) throw new Error(`Missing gallery element: ${selector}`)
        return element
      }
      copy.title = 'Éditions · Forge demo'
      get('.forge-language-switch').remove()
      const repo = 'https://github.com/unkillablecompanies/unkill-forge'
      const link = get('header a')
      link.setAttribute('href', repo)
      link.textContent = 'View Forge on GitHub'
      get('footer a').setAttribute('href', 'NOTICE.txt')
      get('footer a').textContent = 'Credits'
      get('footer span').textContent = 'Read-only demo'
      get('.forge-public-intro').insertAdjacentHTML(
        'beforeend',
        '<p class="forge-lead">Read-only demo · Three fictional publications from a coastal field station.</p>',
      )
      get('link[rel="icon"]').setAttribute('href', 'favicon.svg')
      get('link[rel="stylesheet"]').setAttribute('href', 'style.css')
      get('.forge-brand__logo').setAttribute('src', 'logo.svg')
      for (const slug of slugs) {
        get(`.forge-gallery__card[href$="/a/${slug}/"]`).setAttribute('href', `${slug}/index.html`)
        get(`img[src="/_forge/preview/${slug}"]`).setAttribute('src', `${slug}/og.jpg`)
      }
      const form = get('.forge-public-search form')
      form.setAttribute('action', './')
      form.hidden = true
      form.insertAdjacentHTML(
        'beforeend',
        '<button id="clear-filters" class="forge-button" type="button" hidden>Clear</button>',
      )
      get('.forge-public-count').setAttribute('aria-live', 'polite')
      get('.forge-views').hidden = true
      get('.forge-views a:first-child').setAttribute('href', './')
      get('.forge-views a:last-child').setAttribute('href', './?view=list')
      get('.forge-gallery').insertAdjacentHTML(
        'afterend',
        '<p class="forge-empty" hidden>No documents match your search.</p>',
      )
      const script = copy.createElement('script')
      script.textContent = interaction
      copy.body.append(script)
      return `<!doctype html>\n${copy.documentElement.outerHTML}`
    },
    { slugs, interaction },
  )
  if (
    /forge\.example|\/_forge\/|station-handover|owner@example\.test|Keep the last stop|\bcrew\b/i.test(source)
  )
    throw new Error('Unexpected non-public gallery reference')

  await mkdir(output, { recursive: true })
  await writeFile(resolve(output, 'index.html'), source)
  for (const asset of ['style.css', 'logo.svg', 'favicon.svg']) {
    const result = await page.goto(`${read}/${asset}`)
    if (!result?.ok()) throw new Error(`Missing public asset: ${asset}`)
    const body =
      asset === 'style.css'
        ? `${await result.text()}\n[hidden]{display:none!important}\n`
        : await result.body()
    await writeFile(resolve(output, asset), body)
  }
  for (const slug of slugs) {
    const destination = resolve(output, slug)
    await mkdir(destination, { recursive: true })
    for (const file of ['index.html', 'og.jpg']) {
      await copyFile(resolve('examples/demo/public', slug, file), resolve(destination, file))
    }
  }
  await copyFile(resolve('LICENSE'), resolve(output, 'LICENSE'))
  await writeFile(
    resolve(output, 'NOTICE.txt'),
    'The original publication HTML, inline SVGs, data and JPEG artwork are distributed under the included MIT license. The fictional publications were created for Forge. JPEG lettering was rendered with Fira Sans Regular and Bold 4.203, by Carrois Corporate GbR and Edenspiekermann AG; digitized data © 2012–2016 The Mozilla Foundation and Telefonica S.A., SIL Open Font License 1.1: https://openfontlicense.org/open-font-license-official-text/. No font files are included.\n',
  )
}
