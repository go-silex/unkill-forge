import type { Locale } from '../../i18n'

const en = {
  titleField: 'Title',
  saveTitle: 'Save title',
  saved: 'Changes saved.',
  noValue: 'None',
  addValue: (family: string) => `Or add a new value: ${family}`,
  addValueHint: 'Lowercase letters, digits and hyphens. A new value replaces the choice above.',
  saveValue: (family: string) => `Save: ${family}`,
  severalValues: (values: string) =>
    `This document has several values: ${values}. Saving keeps only the one you choose.`,
  accessUnchanged: 'Moving a document to another folder does not change who can read it.',
  otherTags: 'Other tags',
  archive: 'Archive',
  unarchive: 'Bring back',
  archiveHelp:
    'Archiving removes the document from the lists. Its address, its readers and its links stay the same, and you can bring it back at any time. Deleting closes it to everyone.',
  archivedNotice:
    'This document is archived. It no longer appears in the lists, and its address still works.',
  archiveTitle: (title: string) => 'Archive “{title}”?'.replace('{title}', () => title),
  archiveBody:
    'The document leaves the lists. Everyone who can read it keeps their access, including people outside the team and anyone with an active share link. You can bring it back at any time.',
  outsideHistory: 'Sharing outside the team',
  noOutsideHistory: 'No sharing outside the team is recorded.',
  olderSharing: 'Older sharing',
  opened: (recipient: string) => `Opened to: ${recipient}`,
  closed: (recipient: string) => `Closed to: ${recipient}`,
  self: 'you',
  unnamed: 'a person not named here',
  public: 'everyone (public)',
  link: (label: string | null) => (label ? `share link “${label}”` : 'a share link'),
  links: (count: number) => (count === 1 ? '1 share link' : `${count} share links`),
  client: (name: string) => `external group ${name}`,
  group: (count: number) => (count === 1 ? 'a group' : `${count} groups`),
  groupUnnamed: 'Forge does not say here which group it is, nor whether it is outside the team.',
}

const fr: typeof en = {
  titleField: 'Titre',
  saveTitle: 'Enregistrer le titre',
  saved: 'Modifications enregistrées.',
  noValue: 'Aucun',
  addValue: (family) => `Ou ajouter une nouvelle valeur : ${family}`,
  addValueHint:
    'Lettres minuscules sans accent, chiffres et traits d’union. Une nouvelle valeur remplace le choix ci-dessus.',
  saveValue: (family) => `Enregistrer : ${family}`,
  severalValues: (values) =>
    `Ce document a plusieurs valeurs : ${values}. L’enregistrement garde seulement celle que vous choisissez.`,
  accessUnchanged: 'Changer un document de dossier ne change pas qui peut le lire.',
  otherTags: 'Autres tags',
  archive: 'Archiver',
  unarchive: 'Remettre dans les listes',
  archiveHelp:
    'Archiver retire le document des listes. Son adresse, ses lecteurs et ses liens restent les mêmes, et vous pouvez le remettre à tout moment. Supprimer le ferme à tout le monde.',
  archivedNotice:
    'Ce document est archivé. Il n’apparaît plus dans les listes, et son adresse fonctionne toujours.',
  archiveTitle: (title) => 'Archiver « {title} » ?'.replace('{title}', () => title),
  archiveBody:
    'Le document quitte les listes. Toutes les personnes qui peuvent le lire gardent leur accès, y compris à l’extérieur de l’équipe et avec un lien de partage actif. Vous pouvez le remettre à tout moment.',
  outsideHistory: 'Partages à l’extérieur',
  noOutsideHistory: 'Aucun partage à l’extérieur n’est enregistré.',
  olderSharing: 'Partages plus anciens',
  opened: (recipient) => `Ouvert à : ${recipient}`,
  closed: (recipient) => `Fermé à : ${recipient}`,
  self: 'vous',
  unnamed: 'une personne non nommée ici',
  public: 'tout le monde (public)',
  link: (label) => (label ? `lien de partage « ${label} »` : 'un lien de partage'),
  links: (count) => (count === 1 ? '1 lien de partage' : `${count} liens de partage`),
  client: (name) => `groupe externe ${name}`,
  group: (count) => (count === 1 ? 'un groupe' : `${count} groupes`),
  groupUnnamed: 'Forge ne dit pas ici de quel groupe il s’agit, ni s’il est extérieur à l’équipe.',
}

export function lifecycleLabels({ locale }: { locale: Locale }) {
  return locale === 'fr' ? fr : en
}
