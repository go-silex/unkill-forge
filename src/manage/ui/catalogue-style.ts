export const catalogueStyle = `
  .forge-folders { margin-block: calc(2 * var(--forge-space)) calc(4 * var(--forge-space)) }
  .forge-folders__list { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, clamp(9.5rem, 15vw, 12rem)), 1fr)); gap: calc(3 * var(--forge-space)) calc(2 * var(--forge-space)); list-style: none; margin: 0; padding: 0 }
  .forge-folder { position: relative; display: flex; flex-direction: column; height: 100%; padding-block-start: .75rem; border-radius: var(--forge-card-radius); color: var(--forge-ink); text-decoration: none; overflow-wrap: anywhere }
  .forge-folder::before { content: ""; position: absolute; inset-block-start: 0; inset-inline-start: 0; width: 42%; height: 1.5rem; border-radius: var(--forge-card-radius) var(--forge-card-radius) 0 0; background: var(--forge-folder) }
  .forge-folder__cover { position: relative; display: block; height: 6rem; overflow: hidden; border-start-end-radius: var(--forge-card-radius); background: var(--forge-folder) }
  .forge-folder__preview { position: absolute; inset-block-start: .75rem; inset-inline-start: .75rem; width: 62%; aspect-ratio: 16 / 9; object-fit: contain; border-radius: calc(.5 * var(--forge-card-radius)); background: var(--forge-surface); transform: rotate(-3deg) }
  .forge-folder__preview::after { content: ""; position: absolute; inset: 0; background: inherit }
  .forge-folder__caption { flex: 1; display: flex; flex-direction: column; padding: calc(1.5 * var(--forge-space)); border: 1px solid var(--forge-hairline); border-block-start: 0; border-radius: 0 0 var(--forge-card-radius) var(--forge-card-radius); background: var(--forge-surface) }
  .forge-folder__name { font-weight: 600 }
  .forge-folder:is(:hover, :focus-visible) .forge-folder__name { text-decoration: underline }
  .forge-folder__count { color: var(--forge-muted); font-size: var(--forge-text-small) }
  .forge-catalogue-table { table-layout: fixed; margin-block: var(--forge-space); }
  .forge-catalogue-table th:first-child { width: auto }
  .forge-catalogue-table th:nth-child(2) { width: 10rem }
  .forge-catalogue-table th:nth-child(3) { width: 6rem }
  .forge-catalogue-table th:nth-child(4) { width: 9rem }
  .forge-catalogue-table th:last-child { width: 13rem }
  .forge-catalogue-table th { font-weight: 500; font-size: var(--forge-text-small); letter-spacing: .015em }
  :where(.forge-catalogue-table tbody) tr:where(:hover, :focus-within) { background: color-mix(in srgb, var(--forge-ink) 3%, transparent) }
  .forge-catalogue-table :is(th, td) { padding: calc(.5 * var(--forge-space)) var(--forge-space) }
  :where(.forge-catalogue-identity) { display: flex; align-items: center; gap: calc(1.5 * var(--forge-space)); min-width: 0 }
  :where(.forge-catalogue-text) { min-width: 0; flex: 1 }
  :where(.forge-catalogue-cover) {
    display: block; flex: 0 0 5.5rem; aspect-ratio: 16 / 9; overflow: hidden;
    border: 1px solid var(--forge-hairline); border-radius: var(--forge-radius);
    background: repeating-linear-gradient(130deg, var(--forge-surface) 0 6px, var(--forge-hairline) 6px 7px);
  }
  :where(.forge-catalogue-cover img) { display: block; position: relative; width: 100%; aspect-ratio: 16 / 9; object-fit: contain; background: var(--forge-surface) }
  :where(.forge-catalogue-cover img)::after { content: ""; position: absolute; inset: 0; background: inherit }
  .forge-catalogue-title, .forge-catalogue-action a { display: flex; align-items: center; min-height: var(--forge-control-height) }
  .forge-catalogue-title { min-width: 0; color: var(--forge-ink); font-size: var(--forge-text-base); font-weight: 600; letter-spacing: -.015em; text-decoration-color: color-mix(in srgb, currentColor 20%, transparent) }
  .forge-catalogue-title:where(:hover, :focus-visible) { text-decoration-color: currentColor }
  .forge-catalogue-title span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap }
  .forge-catalogue-title:is(:hover, :focus) span { overflow: visible; white-space: normal; overflow-wrap: anywhere }
  .forge-catalogue-secondary { display: flex; align-items: center; gap: var(--forge-space); min-width: 0; color: var(--forge-muted); overflow: hidden; white-space: nowrap }
  .forge-catalogue-secondary > span:first-child { overflow: hidden; text-overflow: ellipsis }
  .forge-catalogue-secondary .forge-tags { flex-wrap: nowrap; margin: 0 }
  .forge-catalogue-access { overflow-wrap: anywhere }
  .forge-catalogue-actions { display: flex; align-items: center; gap: var(--forge-space) }
  .forge-catalogue-actions a { display: inline-flex; align-items: center; min-height: max(44px, var(--forge-control-height)) }
  .forge-favourite {
    display: inline-grid; place-items: center; flex: none; width: 44px; height: 44px; padding: 0;
    background: transparent; border: 0; border-radius: var(--forge-radius); color: var(--forge-muted); cursor: pointer;
  }
  .forge-favourite:target { scroll-margin-block: 35vh }
  .forge-favourite[aria-pressed="true"], .forge-favourite:is(:hover, :focus-visible) { color: var(--forge-link) }
  .forge-favourite:is(:hover, :focus-visible) { background: color-mix(in srgb, currentColor 8%, transparent) }
  .forge-catalogue-action a { width: fit-content; min-width: 44px; justify-content: center; font-weight: 600; text-decoration: none; gap: calc(.5 * var(--forge-space)) }
  .forge-catalogue-action a:where(:hover, :focus-visible) { text-decoration: underline }
  .forge-catalogue-action a:last-child::after { content: ''; height: .4em; width: .4em; border-block-start: 1.5px solid; border-inline-end: 1.5px solid; transform: rotate(45deg) }
  @media (max-width: 80rem) {
    .forge-catalogue-table th:nth-child(2) { width: 7rem }
    .forge-catalogue-table .forge-catalogue-extra { display: none }
  }
  @media (min-width: 60.01rem) {
    .forge-catalogue-title { min-height: 32px }
  }
  @media (max-width: 60rem) {
    .forge-catalogue-table, .forge-catalogue-table tbody { display: block; width: 100% }
    .forge-catalogue-table { margin-block-start: 0 }
    .forge-catalogue-table thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap }
    .forge-catalogue-table tr { display: grid; grid-template-columns: minmax(0, 1fr) auto; border-bottom: 1px solid var(--forge-hairline) }
    .forge-catalogue-table td { min-width: 0; border: 0 }
    .forge-catalogue-access { align-self: center }
    .forge-catalogue-name { grid-column: 1 / -1 }
    :where(.forge-catalogue-cover) { flex-basis: 3.75rem }
    .forge-catalogue-title span { overflow: visible; white-space: normal; overflow-wrap: anywhere }
    .forge-catalogue-secondary { flex-wrap: wrap; white-space: normal; overflow-wrap: anywhere }
    .forge-catalogue-secondary .forge-tags { flex-wrap: wrap }
  }
`
