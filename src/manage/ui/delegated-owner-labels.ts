import type { Locale } from '../../i18n'

const en = {
  title: (artefact: string) => `Transfer ownership of ${artefact}`,
  lead: 'Active internal people the application lets you see. It confirms the person again when you transfer.',
  search: 'Search people',
  empty: 'No people found.',
  person: 'Person',
  action: 'Action',
  choose: 'Transfer ownership',
  confirmTitle: (person: string) => `Transfer ownership to ${person}?`,
  confirmBody:
    'The audience and share links stay the same. The current owner keeps only the access they give them.',
  ineligible: 'This person cannot receive the artefact. Its owner has not changed.',
  recover: 'Take ownership',
  recoverHelp: 'As a global administrator, you can become the owner of this artefact.',
  recoverTitle: 'Take ownership of this artefact?',
  back: (slug: string) => `Back to ${slug}`,
}

const fr: typeof en = {
  title: (artefact) => `Transférer la propriété de ${artefact}`,
  lead: 'Personnes internes actives que l’application vous laisse voir. Elle confirme de nouveau la personne au moment du transfert.',
  search: 'Rechercher une personne',
  empty: 'Aucune personne trouvée.',
  person: 'Personne',
  action: 'Action',
  choose: 'Transférer la propriété',
  confirmTitle: (person) => `Transférer la propriété à ${person} ?`,
  recover: 'Prendre la propriété',
  recoverHelp: 'En tant qu’administrateur global, vous pouvez devenir propriétaire de cet artefact.',
  recoverTitle: 'Prendre la propriété de cet artefact ?',
  ineligible: 'Cette personne ne peut pas recevoir l’artefact. Son propriétaire n’a pas changé.',
  confirmBody:
    'L’audience et les liens de partage ne changent pas. Le propriétaire actuel garde seulement l’accès qu’ils lui donnent.',
  back: (slug) => `Retour à ${slug}`,
}

export function delegatedOwnerLabels({ locale }: { locale: Locale }) {
  return locale === 'fr' ? fr : en
}
