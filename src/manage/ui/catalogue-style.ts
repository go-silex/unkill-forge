// A document without a cover: a blank sheet, drawn here because the page loads no image for it.
const line = 'linear-gradient(var(--forge-hairline), var(--forge-hairline))'
const blankCover = `
    ${line} 50% 42% / 24% 2px no-repeat, ${line} 50% 58% / 24% 2px no-repeat, ${line} 46% 74% / 14% 2px no-repeat,
    linear-gradient(var(--forge-surface), var(--forge-surface)) 50% 100% / 40% 82% no-repeat,
    color-mix(in srgb, var(--forge-ink) 6%, var(--forge-page))`

export const catalogueStyle = `
  .forge-folders { margin-block: 0 calc(4 * var(--forge-space)) }
  .forge-folders h2 { margin-block: 0 calc(1.5 * var(--forge-space)) }
  .forge-folders__list { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 9.5rem), 1fr)); gap: calc(2 * var(--forge-space)); list-style: none; margin: 0; padding: 0 }
  .forge-folder { position: relative; display: flex; flex-direction: column; height: 100%; padding-block-start: .5rem; border-radius: var(--forge-card-radius); color: var(--forge-ink); text-decoration: none; overflow-wrap: anywhere }
  .forge-folder::before { content: ""; position: absolute; inset-block-start: 0; inset-inline-start: 0; width: 38%; height: 1.25rem; border-radius: var(--forge-card-radius) var(--forge-card-radius) 0 0; background: var(--forge-folder) }
  .forge-folder__cover { position: relative; display: block; height: 5.25rem; overflow: hidden; border-start-end-radius: var(--forge-card-radius); background: var(--forge-folder) }
  .forge-folder__cover:empty::before { content: ""; position: absolute; inset: .75rem .75rem 0; border-radius: calc(.5 * var(--forge-card-radius)) calc(.5 * var(--forge-card-radius)) 0 0; background: color-mix(in srgb, var(--forge-surface) 55%, transparent) }
  /* The latest cover sits inside the folder and its lower part goes behind the front. */
  .forge-folder__preview { position: absolute; inset-block-start: .75rem; inset-inline: .75rem; width: calc(100% - 1.5rem); aspect-ratio: 16 / 9; object-fit: contain; border-radius: calc(.5 * var(--forge-card-radius)) calc(.5 * var(--forge-card-radius)) 0 0; background: var(--forge-surface); transition: transform .15s }
  .forge-folder__preview::after { content: ""; position: absolute; inset: 0; background: inherit }
  .forge-folder:is(:hover, :focus-visible) .forge-folder__preview { transform: translateY(-.25rem) }
  .forge-folder__caption { position: relative; flex: 1; display: flex; flex-direction: column; padding: var(--forge-space) calc(1.5 * var(--forge-space)) calc(1.25 * var(--forge-space)); border: 1px solid var(--forge-hairline); border-radius: 0 0 var(--forge-card-radius) var(--forge-card-radius); background: var(--forge-surface) }
  .forge-folder__name { font-weight: 600 }
  .forge-folder__count { color: var(--forge-muted); font-size: var(--forge-text-small) }
  .forge-folders + h2 { margin-block: 0 var(--forge-space) }
  .forge-catalogue-table { table-layout: fixed; margin-block: 0 }
  .forge-catalogue-table th:first-child { width: auto }
  .forge-catalogue-table th:nth-child(2) { width: 12rem }
  .forge-catalogue-table th:nth-child(3) { width: 8rem }
  .forge-catalogue-table th:last-child { width: 10.5rem; text-align: end }
  :where(.forge-catalogue-table) :is(th, td):last-child { padding-inline-end: 0 }
  :where(.forge-catalogue-table) .forge-catalogue-actions { justify-content: end }
  .forge-catalogue-table th { font-weight: 500; font-size: var(--forge-text-small) }
  :where(.forge-catalogue-table tbody) tr:where(:hover, :focus-within) { background: color-mix(in srgb, var(--forge-ink) 3%, transparent) }
  .forge-catalogue-table :is(th, td) { padding: var(--forge-space) }
  :where(.forge-catalogue-table) :is(th, td):first-child { padding-inline-start: 0 }
  :where(.forge-catalogue-identity) { display: flex; align-items: center; gap: calc(1.5 * var(--forge-space)); min-width: 0 }
  :where(.forge-catalogue-text) { min-width: 0; flex: 1 }
  :where(.forge-catalogue-cover) {
    display: block; flex: 0 0 4.5rem; aspect-ratio: 16 / 9; overflow: hidden;
    border: 1px solid var(--forge-hairline); border-radius: calc(.75 * var(--forge-radius)); background: ${blankCover};
  }
  :where(.forge-catalogue-cover img) { display: block; position: relative; width: 100%; aspect-ratio: 16 / 9; object-fit: contain; background: var(--forge-surface) }
  :where(.forge-catalogue-cover img)::after { content: ""; position: absolute; inset: 0; background: inherit }
  .forge-catalogue-title { display: flex; min-width: 0; color: var(--forge-ink); font-size: var(--forge-text-base); font-weight: 600; text-decoration: none }
  .forge-catalogue-title:where(:hover, :focus-visible) { text-decoration: underline }
  .forge-catalogue-title span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap }
  .forge-catalogue-title:is(:hover, :focus) span { overflow: visible; white-space: normal; overflow-wrap: anywhere }
  .forge-catalogue-about { margin: 0; color: var(--forge-muted); font-size: var(--forge-text-small); overflow-wrap: anywhere }
  .forge-catalogue-access { overflow-wrap: anywhere }
  .forge-catalogue-actions { display: flex; align-items: center; gap: calc(.25 * var(--forge-space)) }
  .forge-catalogue-actions a {
    display: inline-flex; align-items: center; min-height: var(--forge-control-height); padding-inline: var(--forge-space);
    border-radius: var(--forge-radius); color: var(--forge-muted); font-weight: 500; font-size: var(--forge-text-small); text-decoration: none;
  }
  .forge-catalogue-actions a:where(:hover, :focus-visible) { background: color-mix(in srgb, var(--forge-ink) 6%, transparent); color: var(--forge-ink) }
  .forge-favourite {
    display: inline-grid; place-items: center; flex: none; width: var(--forge-control-height); height: var(--forge-control-height); padding: 0;
    background: transparent; border: 0; border-radius: var(--forge-radius); color: var(--forge-muted); cursor: pointer;
  }
  .forge-favourite:target { scroll-margin-block: 35vh }
  .forge-favourite[aria-pressed="true"], .forge-favourite:is(:hover, :focus-visible) { color: var(--forge-link) }
  .forge-favourite:is(:hover, :focus-visible) { background: color-mix(in srgb, currentColor 8%, transparent) }
  :where([data-catalogue-results]) .forge-gallery { align-items: stretch; margin-block: 0 }
  :where([data-catalogue-results]) .forge-gallery__item { display: flex; flex-direction: column }
  :where([data-catalogue-results]) .forge-gallery__caption { min-height: 0; padding: calc(1.5 * var(--forge-space)) calc(1.5 * var(--forge-space)) 0 }
  :where([data-catalogue-results]) .forge-gallery__card:not(:has(> img))::before {
    content: ""; display: block; aspect-ratio: 16 / 9; border-radius: var(--forge-card-radius) var(--forge-card-radius) 0 0; background: ${blankCover};
  }
  :where([data-catalogue-results]) .forge-gallery__detail { flex: 1; display: flex; flex-direction: column; gap: var(--forge-space); padding: calc(.25 * var(--forge-space)) calc(1.5 * var(--forge-space)) calc(.5 * var(--forge-space)) }
  .forge-catalogue-meta { display: flex; flex-wrap: wrap; align-items: center; gap: calc(.5 * var(--forge-space)) var(--forge-space); margin-block-start: auto }
  .forge-catalogue-meta > :last-child { margin-inline-start: auto }
  :where(.forge-gallery) .forge-catalogue-actions { margin-inline: calc(-1 * var(--forge-space)); padding-block-start: calc(.5 * var(--forge-space)); border-block-start: 1px solid var(--forge-hairline) }
  :where(.forge-gallery) .forge-favourite { order: 1; margin-inline-start: auto }
  @media (max-width: 80rem) {
    .forge-catalogue-table .forge-catalogue-extra { display: none }
  }
  @media (max-width: 60rem) {
    .forge-catalogue-table, .forge-catalogue-table tbody { display: block; width: 100% }
    .forge-catalogue-table thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap }
    .forge-catalogue-table tr { display: grid; grid-template-columns: minmax(0, 1fr) auto; border-bottom: 1px solid var(--forge-hairline) }
    .forge-catalogue-table td { min-width: 0; border: 0 }
    .forge-catalogue-table td:not(:first-child) { padding-block-start: 0 }
    .forge-catalogue-access { align-self: center }
    .forge-catalogue-table .forge-catalogue-access { padding-inline-start: 0 }
    .forge-catalogue-name { grid-column: 1 / -1 }
    .forge-catalogue-title span { overflow: visible; white-space: normal; overflow-wrap: anywhere }
  }
`
