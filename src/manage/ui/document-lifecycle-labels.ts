import type { Locale } from '../../i18n'

const en = {
  titleField: 'Title',
  saveTitle: 'Save title',
  titleSaved: 'Title updated.',
  noValue: 'None',
  addValue: (family: string) => `Or add a new value: ${family}`,
  addValueHint: 'Lowercase letters, digits and hyphens. A new value replaces the choice above.',
  saveValue: (family: string) => `Save: ${family}`,
  valueSaved: (family: string) => `${family} updated.`,
  severalValues: (values: string) =>
    `This document has several values: ${values}. Saving keeps only the one you choose.`,
  accessUnchanged: 'Moving a document to another folder does not change who can read it.',
  otherTags: 'Other tags',
  archive: 'Archive',
  unarchive: 'Bring back',
  archiveHelp:
    'Archiving removes the document from the lists. Its address, its readers and its links stay the same, and you can bring it back at any time. Deleting closes it to everyone.',
  archivedHelp: 'This document is archived: it no longer appears in the lists.',
  archivedNotice:
    'This document is archived. It no longer appears in the lists, and its address still works.',
  archiveTitle: (title: string) => 'Archive “{title}”?'.replace('{title}', () => title),
  archiveBody:
    'The document leaves the lists. Its readers and its share links keep their access. You can bring it back at any time.',
  keepAccess: {
    public: 'It is public: anyone can still read it.',
    links: 'Anyone who has an active share link can still read it.',
    groups: 'Readers outside the team keep their access.',
  },
  archived: 'Document archived.',
  unarchived: 'Document back in the lists.',
  outsideHistory: 'Sharing outside the team',
  noOutsideHistory: 'No sharing outside the team is recorded.',
  olderSharing: 'Older sharing',
  self: 'you',
  unnamed: 'a person not named here',
  groupUnnamed: 'Forge does not say here which group it is, nor whether it is outside the team.',
  opened: {
    public: 'Made public',
    link: (label: string | null) => (label ? `Shared by link: ${label}` : 'Shared by link'),
    client: (name: string) => `Shared with the external group ${name}`,
    group: 'Shared with a group',
  },
  closed: {
    public: 'No longer public',
    link: (label: string | null) => (label ? `Share link disabled: ${label}` : 'Share link disabled'),
    links: (count: number) => (count === 1 ? '1 share link disabled' : `${count} share links disabled`),
    client: (name: string) => `Access removed: external group ${name}`,
    group: (count: number) => (count === 1 ? 'Access removed: a group' : `Access removed: ${count} groups`),
  },
}

const fr: typeof en = {
  titleField: 'Titre',
  saveTitle: 'Enregistrer le titre',
  titleSaved: 'Titre mis à jour.',
  noValue: 'Aucun',
  addValue: (family) => `Ou ajouter une nouvelle valeur : ${family}`,
  addValueHint:
    'Lettres minuscules sans accent, chiffres et traits d’union. Une nouvelle valeur remplace le choix ci-dessus.',
  saveValue: (family) => `Enregistrer : ${family}`,
  valueSaved: (family) => `${family} : modification enregistrée.`,
  severalValues: (values) =>
    `Ce document a plusieurs valeurs : ${values}. L’enregistrement garde seulement celle que vous choisissez.`,
  accessUnchanged: 'Changer un document de dossier ne change pas qui peut le lire.',
  otherTags: 'Autres tags',
  archive: 'Archiver',
  unarchive: 'Remettre dans les listes',
  archiveHelp:
    'Archiver retire le document des listes. Son adresse, ses lecteurs et ses liens restent les mêmes, et vous pouvez le remettre à tout moment. Supprimer le ferme à tout le monde.',
  archivedHelp: 'Ce document est archivé : il n’apparaît plus dans les listes.',
  archivedNotice:
    'Ce document est archivé. Il n’apparaît plus dans les listes, et son adresse fonctionne toujours.',
  archiveTitle: (title) => 'Archiver « {title} » ?'.replace('{title}', () => title),
  archiveBody:
    'Le document quitte les listes. Ses lecteurs et ses liens de partage gardent leur accès. Vous pouvez le remettre à tout moment.',
  keepAccess: {
    public: 'Il est public : tout le monde peut encore le lire.',
    links: 'Toute personne qui a un lien de partage actif peut encore le lire.',
    groups: 'Les lecteurs extérieurs à l’équipe gardent leur accès.',
  },
  archived: 'Document archivé.',
  unarchived: 'Document remis dans les listes.',
  outsideHistory: 'Partages à l’extérieur',
  noOutsideHistory: 'Aucun partage à l’extérieur n’est enregistré.',
  olderSharing: 'Partages plus anciens',
  self: 'vous',
  unnamed: 'une personne non nommée ici',
  groupUnnamed: 'Forge ne dit pas ici de quel groupe il s’agit, ni s’il est extérieur à l’équipe.',
  opened: {
    public: 'Rendu public',
    link: (label) => (label ? `Partagé par lien : ${label}` : 'Partagé par lien'),
    client: (name) => `Partagé avec le groupe externe ${name}`,
    group: 'Partagé avec un groupe',
  },
  closed: {
    public: 'N’est plus public',
    link: (label) => (label ? `Lien de partage désactivé : ${label}` : 'Lien de partage désactivé'),
    links: (count) => (count === 1 ? '1 lien de partage désactivé' : `${count} liens de partage désactivés`),
    client: (name) => `Accès retiré : groupe externe ${name}`,
    group: (count) => (count === 1 ? 'Accès retiré : un groupe' : `Accès retiré : ${count} groupes`),
  },
}

export function lifecycleLabels({ locale }: { locale: Locale }) {
  return locale === 'fr' ? fr : en
}
