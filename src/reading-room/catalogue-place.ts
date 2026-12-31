// Where a person left the catalogue in this tab, kept in `sessionStorage` for the way back from a document.
export const cataloguePlace = 'forge-catalogue'
export type CataloguePlace = { url: string; scroll: number; returning?: boolean }
