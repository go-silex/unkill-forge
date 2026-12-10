export const catalogueStyle = `
  .forge-catalogue-table { table-layout: fixed; margin-block: var(--forge-space); }
  .forge-catalogue-table th:first-child { width: auto }
  .forge-catalogue-table th:nth-child(2) { width: 15% }
  .forge-catalogue-table th:nth-child(3) { width: 8% }
  .forge-catalogue-table th:nth-child(4) { width: 14% }
  .forge-catalogue-table th:last-child { width: 9% }
  .forge-catalogue-table :is(th, td) { padding: calc(.5 * var(--forge-space)) var(--forge-space) }
  .forge-catalogue-title, .forge-catalogue-action a { display: flex; align-items: center; min-height: var(--forge-control-height) }
  .forge-catalogue-title { min-width: 0; font-weight: 600 }
  .forge-catalogue-title span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap }
  .forge-catalogue-title:is(:hover, :focus) span { overflow: visible; white-space: normal; overflow-wrap: anywhere }
  .forge-catalogue-secondary { display: flex; align-items: center; gap: var(--forge-space); min-width: 0; color: var(--forge-muted); overflow: hidden; white-space: nowrap }
  .forge-catalogue-secondary > span:first-child { overflow: hidden; text-overflow: ellipsis }
  .forge-catalogue-secondary .forge-tags { flex-wrap: nowrap; margin: 0 }
  .forge-catalogue-access { overflow-wrap: anywhere }
  .forge-catalogue-action a { width: fit-content; min-width: 44px; justify-content: center }
  @media (min-width: 45.01rem) {
    .forge-catalogue-title { min-height: 32px }
  }
  @media (max-width: 45rem) {
    .forge-catalogue-table, .forge-catalogue-table tbody { display: block; width: 100% }
    .forge-catalogue-table { margin-block-start: 0 }
    .forge-catalogue-table thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap }
    .forge-catalogue-table tr { display: grid; grid-template-columns: minmax(0, 1fr) auto; border-bottom: 1px solid var(--forge-hairline) }
    .forge-catalogue-table td { min-width: 0; border: 0 }
    .forge-catalogue-name { grid-column: 1 / -1 }
    .forge-catalogue-table .forge-catalogue-extra { display: none }
    .forge-catalogue-title span { overflow: visible; white-space: normal; overflow-wrap: anywhere }
    .forge-catalogue-secondary { flex-wrap: wrap; white-space: normal; overflow-wrap: anywhere }
    .forge-catalogue-secondary .forge-tags { flex-wrap: wrap }
  }
`
