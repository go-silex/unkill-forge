const lead = ':where(.forge-panel--gallery .forge-gallery__item:has(.forge-gallery__read))'

// Titles that differ from the default properties. With a theme, the properties apply to them too.
export const defaultTitles = `
  :where(.forge-panel--gallery) :is(.forge-title, .forge-gallery__title) { font-family: Georgia, 'Times New Roman', serif }
  :where(.forge-public-intro) .forge-title { font-size: clamp(2rem, 5vw, 3.5rem); font-weight: 400 }
  :where(.forge-presenter__bar) .forge-title { font-weight: 700 }
  :where(.forge-presenter__bar .forge-title) a { color: var(--forge-link) }
`

export const publicGalleryStyle = `
  .forge-panel.forge-panel--gallery { width: 100%; margin-block: 0; padding-inline: clamp(1rem, 4vw, 3rem) }
  .forge-panel--gallery > :is(.forge-panel__header, .forge-panel__body) { width: min(100%, 76rem); margin-inline: auto }
  .forge-panel--gallery .forge-panel__header { overflow-wrap: anywhere; padding-block: var(--forge-space); border-block-end: 1px solid var(--forge-hairline) }
  .forge-panel--gallery .forge-language-switch { margin-inline-start: auto }
  .forge-public-intro { padding-block: calc(2 * var(--forge-space)) calc(3 * var(--forge-space)) }
  :where(.forge-public-intro) .forge-title { margin: 0; line-height: 1.05 }
  .forge-public-search { flex: 1 1 24rem; min-inline-size: 0 }
  :where(.forge-public-search) form { display: flex; flex-wrap: wrap; gap: var(--forge-space) }
  :where(.forge-public-search) input[type="search"] { flex: 1 1 11rem; min-inline-size: 0; max-inline-size: 24rem }
  .forge-public-count { align-self: center; margin: 0 0 0 auto; color: var(--forge-muted); font-size: var(--forge-text-small) }
  .forge-public-footer { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--forge-space); width: min(100%, 76rem); margin: calc(3 * var(--forge-space)) auto 0; padding-block: var(--forge-space); border-block-start: 1px solid var(--forge-hairline); color: var(--forge-muted); font-size: var(--forge-text-small); overflow-wrap: anywhere }
  :where(.forge-public-footer) a { display: inline-flex; align-items: center; min-block-size: var(--forge-control-height) }

  :where(.forge-panel--gallery) .forge-panel__body { padding: 0; border: 0; border-radius: 0; background: transparent }
  :where(.forge-panel--gallery) .forge-toolbar { align-items: center; padding-block-end: calc(2 * var(--forge-space)); border-block-end: 1px solid var(--forge-hairline) }
  :where(.forge-panel--gallery) .forge-gallery { gap: calc(4 * var(--forge-space)) calc(3 * var(--forge-space)); margin-block: calc(2 * var(--forge-space)) calc(4 * var(--forge-space)) }
  :where(.forge-panel--gallery) .forge-gallery:where(:not(.forge-gallery--list)) { grid-template-columns: repeat(auto-fill, minmax(min(100%, 19rem), 1fr)) }
  :where(.forge-panel--gallery) .forge-gallery__item { border: 0; border-radius: 0; background: transparent }
  :where(.forge-panel--gallery) .forge-gallery__card { border-radius: 0 }
  :where(.forge-panel--gallery) .forge-gallery__preview { border-radius: 0; background: var(--forge-surface) }
  :where(.forge-panel--gallery) .forge-gallery__caption { padding: calc(1.5 * var(--forge-space)) 0 0; min-height: 0 }
  :where(.forge-panel--gallery) .forge-gallery__title { display: block; font-size: clamp(1.3rem, 2vw, 1.65rem); font-weight: 400; line-height: 1.15 }
  :where(.forge-panel--gallery) .forge-gallery__meta { margin-block-start: var(--forge-space) }
  :where(.forge-panel--gallery) .forge-gallery__detail { padding: var(--forge-space) 0 0 }
  :where(.forge-panel--gallery .forge-gallery:not(.forge-gallery--list)) .forge-gallery__card:where(:not(:has(> .forge-gallery__preview))) { padding-block-start: var(--forge-space); border-block-start: 2px solid var(--forge-link) }

  .forge-gallery__item:where(:has(.forge-gallery__read)) { grid-column: 1 / -1; padding-block-end: calc(2 * var(--forge-space)); border-block-end: 1px solid var(--forge-hairline) }
  .forge-gallery__read { display: flex; align-items: center; gap: var(--forge-space); width: fit-content; margin-block-start: calc(3 * var(--forge-space)); padding: var(--forge-space) calc(2 * var(--forge-space)); min-height: var(--forge-control-height); font-weight: 600; font-size: var(--forge-text-base); color: var(--forge-page); background: var(--forge-ink); border-radius: calc(.5 * var(--forge-radius)) }
  .forge-gallery__read::after { content: ''; width: .45em; height: .45em; border-block-start: 1.5px solid; border-inline-end: 1.5px solid; transform: rotate(45deg) }
  ${lead} .forge-gallery__card { display: grid; grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr); align-items: center; gap: clamp(1rem, 4vw, 3rem) }
  ${lead} .forge-gallery__caption { padding: 0 }
  ${lead} .forge-gallery__title { font-size: clamp(1.75rem, 3.5vw, 3rem); letter-spacing: -.035em }

  :where(.forge-panel--gallery) .forge-gallery--list { gap: 0; border-block-start: 1px solid var(--forge-hairline) }
  :where(.forge-panel--gallery) .forge-gallery--list .forge-gallery__item { border-block-end: 1px solid var(--forge-hairline) }
  :where(.forge-panel--gallery) .forge-gallery--list .forge-gallery__caption { padding: 0 }
  :where(.forge-panel--gallery .forge-gallery--list) .forge-gallery__card:not(:has(> .forge-gallery__preview)) { grid-template-columns: minmax(0, 1fr) }
  :where(.forge-panel--gallery) .forge-gallery--list :where(.forge-gallery__card:not(:has(> .forge-gallery__preview))) .forge-gallery__caption { grid-column: 1 }
  :where(.forge-panel--gallery) .forge-gallery--list .forge-gallery__title { font-size: clamp(1.15rem, 2vw, 1.4rem) }
  :where(.forge-panel--gallery) .forge-gallery--list .forge-gallery__detail { padding: 0 0 var(--forge-space) }
  @media (max-width: 44.99rem) {
    :where(.forge-panel--gallery) .forge-public-count { margin-inline-start: 0 }
    :where(.forge-public-search) input[type="search"] { flex-basis: 100%; max-inline-size: 100% }
    :where(.forge-public-search) .forge-tag-filter { flex: 1 1 6rem }
    :where(.forge-panel--gallery) .forge-public-intro { padding-block: 0 calc(2 * var(--forge-space)) }
    ${lead} .forge-gallery__meta { display: flex; align-items: center; flex-wrap: wrap; justify-content: space-between; gap: var(--forge-space) }
    .forge-gallery__read { margin: 0; font-size: var(--forge-text-small) }
    ${lead} .forge-gallery__card { display: flex; flex-direction: column-reverse; align-items: stretch; gap: calc(2 * var(--forge-space)) }
  }
`
