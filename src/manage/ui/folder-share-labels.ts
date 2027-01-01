import type { ShareResult, ShareReview } from '../../core/group-share'
import { maxSharedDocuments, type ShareRefusal } from '../../core/group-share-recipient'
import type { Locale } from '../../i18n'

type Labels = {
  title: string
  titleFor: (client: string) => string
  lead: string
  choose: string
  limit: string
  noGroup: string
  closedGroup: string
  setGroup: string
  cannotShare: string
  nothingToShare: string
  review: string
  chooseOne: string
  tooMany: string
  groupChanged: string
  client: string
  reviewTitle: (client: string) => string
  reviewLead: string
  document: string
  type: string
  access: string
  effect: string
  effects: Record<ShareReview['status'], string>
  confirm: (count: number, client: string) => string
  nothingReady: string
  back: string
  resultTitle: string
  shared: (count: number, client: string) => string
  outcome: string
  outcomes: Record<ShareResult['status'], string>
  reasons: Record<ShareRefusal, string>
  more: string
  toFolder: string
}

const en: Labels = {
  title: 'Share with the client',
  titleFor: (client) => `Share with ${client}`,
  lead: 'Choose the documents to show the client. Nothing is shared before you confirm.',
  choose: 'Documents',
  limit: `Choose up to ${maxSharedDocuments} documents at a time.`,
  noGroup:
    'This folder is not linked to a client group, so Forge does not know who to share with. An administrator can choose the group.',
  closedGroup:
    'The client group of this folder is archived, so it can no longer receive documents. An administrator can choose another group.',
  setGroup: 'Choose the client group',
  cannotShare: 'You cannot share this document',
  nothingToShare: 'You cannot share any document on this page.',
  review: 'Review',
  chooseOne: 'Choose at least one document.',
  tooMany: `Choose at most ${maxSharedDocuments} documents.`,
  groupChanged: 'The client group of this folder has changed. Nothing was shared. Choose again.',
  client: 'the client',
  reviewTitle: (client) => `Share with ${client}?`,
  reviewLead:
    'Everyone in this group will be able to read the documents, later versions included. Documents added to the folder later are not shared.',
  document: 'Document',
  type: 'Type',
  access: 'Access today',
  effect: 'After you confirm',
  effects: { ready: 'Will be shared', already: 'Already shared', refused: 'Will not be shared' },
  confirm: (count, client) => `Share ${count} document${count === 1 ? '' : 's'} with ${client}`,
  nothingReady: 'None of these documents will be shared.',
  back: 'Choose again',
  resultTitle: 'Sharing result',
  shared: (count, client) =>
    count ? `${count} document${count === 1 ? '' : 's'} shared with ${client}.` : 'No document was shared.',
  outcome: 'Result',
  outcomes: { shared: 'Shared', already: 'Already shared', refused: 'Not shared' },
  reasons: {
    changed: 'It has changed since you reviewed it. Review it again.',
    moved: 'It is no longer in this folder.',
    not_allowed: 'You are not allowed to share it.',
    group: 'This group cannot receive this document.',
    apart: 'It cannot be shared together with the others. Share it on its own.',
    failed: 'Something went wrong. Check its access before you try again.',
  },
  more: 'Share other documents',
  toFolder: 'Back to the folder',
}

const plural = (count: number) => (count < 2 ? '' : 's')
const fr: Labels = {
  title: 'Partager avec le client',
  titleFor: (client) => `Partager avec ${client}`,
  lead: 'Choisissez les documents à montrer au client. Rien n’est partagé avant votre confirmation.',
  choose: 'Documents',
  limit: `Choisissez jusqu’à ${maxSharedDocuments} documents à la fois.`,
  noGroup:
    'Ce dossier n’est relié à aucun groupe du client : Forge ne sait pas avec qui partager. Un administrateur peut choisir le groupe.',
  closedGroup:
    'Le groupe du client de ce dossier est archivé : il ne peut plus recevoir de document. Un administrateur peut choisir un autre groupe.',
  setGroup: 'Choisir le groupe du client',
  cannotShare: 'Vous ne pouvez pas partager ce document',
  nothingToShare: 'Vous ne pouvez partager aucun document de cette page.',
  review: 'Vérifier',
  chooseOne: 'Choisissez au moins un document.',
  tooMany: `Choisissez au plus ${maxSharedDocuments} documents.`,
  groupChanged: 'Le groupe du client de ce dossier a changé. Rien n’a été partagé. Choisissez de nouveau.',
  client: 'le client',
  reviewTitle: (client) => `Partager avec ${client} ?`,
  reviewLead:
    'Toutes les personnes de ce groupe pourront lire les documents, y compris leurs prochaines versions. Les documents ajoutés plus tard au dossier ne sont pas partagés.',
  document: 'Document',
  type: 'Type',
  access: 'Accès actuel',
  effect: 'Après confirmation',
  effects: { ready: 'Sera partagé', already: 'Déjà partagé', refused: 'Ne sera pas partagé' },
  confirm: (count, client) => `Partager ${count} document${plural(count)} avec ${client}`,
  nothingReady: 'Aucun de ces documents ne sera partagé.',
  back: 'Choisir de nouveau',
  resultTitle: 'Résultat du partage',
  shared: (count, client) =>
    count
      ? `${count} document${plural(count)} partagé${plural(count)} avec ${client}.`
      : 'Aucun document n’a été partagé.',
  outcome: 'Résultat',
  outcomes: { shared: 'Partagé', already: 'Déjà partagé', refused: 'Non partagé' },
  reasons: {
    changed: 'Il a changé depuis votre vérification. Vérifiez-le de nouveau.',
    moved: 'Il n’est plus dans ce dossier.',
    not_allowed: 'Vous n’avez pas le droit de le partager.',
    group: 'Ce groupe ne peut pas recevoir ce document.',
    apart: 'Il ne peut pas être partagé en même temps que les autres. Partagez-le seul.',
    failed: 'Une erreur est survenue. Vérifiez son accès avant de réessayer.',
  },
  more: 'Partager d’autres documents',
  toFolder: 'Retour au dossier',
}

export function folderShareLabels({ locale }: { locale: Locale }) {
  return locale === 'fr' ? fr : en
}
