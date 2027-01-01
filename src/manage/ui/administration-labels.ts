import type { Locale } from '../../i18n'

const en = {
  lead: 'Everything an administrator looks after. A label marks what is waiting for you.',
  about: {
    members: 'Approve access requests, invite people and choose what they can do.',
    groups: 'Give several people access to a document at once.',
    bots: 'Accounts for assistants and scripts, and the tokens they sign in with.',
    owners: 'Documents whose owner has left. Give them to someone else.',
    recovery: 'See who owns each document, and replace an owner who can no longer have it.',
    restricted: 'Documents without general access for internal members.',
    folders: 'Give each folder of the catalogue the name people see.',
    deleted: 'Bring back a document deleted by mistake, or erase it for good.',
    redirects: 'Send an old address to a new one.',
    links: 'Short addresses that are easy to share.',
    accessReset: 'Sign a person out everywhere and cancel their tokens.',
  },
  restricted: 'Restricted documents',
  restrictedLead:
    'New documents are always open to internal members. These ones were restricted before that rule and stay so until someone changes them. Open a document to change who can read it.',
  noRestricted: 'No restricted documents: every document is open to internal members.',
  requests: (count: string) => `Requests waiting: ${count}`,
  documents: (count: string) => `Documents: ${count}`,
}

const fr: typeof en = {
  lead: 'Tout ce dont un administrateur s’occupe. Une étiquette signale ce qui vous attend.',
  about: {
    members: 'Accepter les demandes d’accès, inviter des personnes et choisir leurs droits.',
    groups: 'Donner accès à un document à plusieurs personnes à la fois.',
    bots: 'Les comptes des assistants et des scripts, et les jetons qui leur servent à se connecter.',
    owners: 'Les documents dont le propriétaire est parti. Confiez-les à quelqu’un d’autre.',
    recovery: 'Voir à qui appartient chaque document et remplacer un propriétaire qui ne peut plus l’être.',
    restricted: 'Les documents sans accès général pour les membres internes.',
    folders: 'Donner à chaque dossier du catalogue le nom que les gens voient.',
    deleted: 'Récupérer un document supprimé par erreur ou l’effacer définitivement.',
    redirects: 'Renvoyer une ancienne adresse vers une nouvelle.',
    links: 'Des adresses courtes, faciles à partager.',
    accessReset: 'Déconnecter une personne partout et annuler ses jetons.',
  },
  restricted: 'Documents restreints',
  restrictedLead:
    'Les nouveaux documents sont toujours ouverts aux membres internes. Ceux-ci ont été restreints avant cette règle et le restent tant que personne ne les modifie. Ouvrez un document pour changer qui peut le lire.',
  noRestricted: 'Aucun document restreint : tous sont ouverts aux membres internes.',
  requests: (count) => `Demandes en attente : ${count}`,
  documents: (count) => `Documents : ${count}`,
}

export function administrationLabels({ locale }: { locale: Locale }) {
  return locale === 'fr' ? fr : en
}
