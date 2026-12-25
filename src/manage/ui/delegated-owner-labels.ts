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
  // Contract version 2, where a person owns documents in the contexts they are attached to.
  contextual: {
    lead: 'Active internal people attached to this document’s context. The application confirms the person again when you transfer.',
    recoverHelp:
      'As a global administrator, you can become the owner of this artefact if the application confirms that you are attached to its context.',
  },
  recovery: {
    title: 'Document owners',
    lead: 'What the application says now about the owners on this page. Nothing changes until you transfer a document.',
    document: 'Document',
    owner: 'Recorded owner',
    state: 'Owner status',
    empty: 'No documents.',
    states: {
      effective: 'Can own it',
      recover: 'Needs a new owner',
      undetermined: 'Unknown',
    },
    noContext: 'This document has no context, so its ownership cannot be transferred.',
    choose: 'Choose an owner',
    chooseFor: (artefact: string) => `Choose an owner for ${artefact}`,
  },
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
  contextual: {
    lead: 'Personnes internes actives rattachées au contexte de ce document. L’application confirme de nouveau la personne au moment du transfert.',
    recoverHelp:
      'En tant qu’administrateur global, vous pouvez devenir propriétaire de cet artefact si l’application confirme que vous êtes rattaché à son contexte.',
  },
  recovery: {
    title: 'Propriétaires des documents',
    lead: 'Ce que l’application dit maintenant des propriétaires de cette page. Rien ne change tant que vous ne transférez pas un document.',
    document: 'Document',
    owner: 'Propriétaire enregistré',
    state: 'État du propriétaire',
    empty: 'Aucun document.',
    states: {
      effective: 'Peut le posséder',
      recover: 'À remplacer',
      undetermined: 'Inconnu',
    },
    noContext: 'Ce document n’a pas de contexte : sa propriété ne peut pas être transférée.',
    choose: 'Choisir un propriétaire',
    chooseFor: (artefact) => `Choisir un propriétaire pour ${artefact}`,
  },
}

export function delegatedOwnerLabels({ locale }: { locale: Locale }) {
  return locale === 'fr' ? fr : en
}
