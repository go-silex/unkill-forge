import type { Locale } from '../../i18n'

const en = {
  title: 'Folders',
  help: 'Give each folder the name people see. Its tag and its documents do not change.',
  add: 'New folder',
  folder: 'Folder',
  tag: 'Tag',
  tagHint: (prefix: string) => `The tag documents carry. It starts with ${prefix}`,
  name: 'Name',
  unnamed: 'No name yet',
  group: 'Client group',
  groupReference: 'Client group reference',
  groupHint: 'For future sharing. Choosing a group shares nothing.',
  referenceHint:
    'The reference your application gives this group. It is not checked here, and nothing is shared.',
  noGroup: 'No group',
  groupName: (name: string, slug: string, active: boolean) =>
    `${name} · ${slug}${active ? '' : ' (archived)'}`,
  edit: 'Edit',
  save: 'Save',
  remove: 'Remove the name',
  removeTitle: (name: string, tag: string) => `Remove the name “${name}” from ${tag}?`,
  removeBody:
    'The folder shows its tag again, or disappears if it is empty, and forgets its client group. Documents keep their tag.',
  none: 'No folder yet.',
  saved: 'Folder saved.',
  removed: 'Name removed.',
}

const fr: typeof en = {
  title: 'Dossiers',
  help: 'Donnez à chaque dossier le nom que les gens voient. Son étiquette et ses documents ne changent pas.',
  add: 'Nouveau dossier',
  folder: 'Dossier',
  tag: 'Étiquette',
  tagHint: (prefix) => `L’étiquette que portent les documents. Elle commence par ${prefix}`,
  name: 'Nom',
  unnamed: 'Pas encore de nom',
  group: 'Groupe du client',
  groupReference: 'Référence du groupe du client',
  groupHint: 'Pour un futur partage. Choisir un groupe ne partage rien.',
  referenceHint:
    'La référence que votre application donne à ce groupe. Elle n’est pas vérifiée ici, et rien n’est partagé.',
  noGroup: 'Aucun groupe',
  groupName: (name, slug, active) => `${name} · ${slug}${active ? '' : ' (archivé)'}`,
  edit: 'Modifier',
  save: 'Enregistrer',
  remove: 'Retirer le nom',
  removeTitle: (name, tag) => `Retirer le nom « ${name} » de ${tag} ?`,
  removeBody:
    'Le dossier affiche de nouveau son étiquette, ou disparaît s’il est vide, et oublie son groupe. Les documents gardent leur étiquette.',
  none: 'Aucun dossier pour le moment.',
  saved: 'Dossier enregistré.',
  removed: 'Nom retiré.',
}

export function folderSettingsLabels({ locale }: { locale: Locale }) {
  return locale === 'fr' ? fr : en
}
