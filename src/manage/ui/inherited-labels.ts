import type { Locale } from '../../i18n'

// What Manage says under contract version 3, where internal access is each person's current rank in the
// document's context and no document stores a level. The core decides; this copy never does.
const en = {
  rule: 'Internal people have the rank they currently hold in the document’s context. Private means not public and does not remove that access. Adding or removing groups and share links does not remove it either.',
  // The catalogue's name for a private document without groups: its context still opens it.
  notPublicNoGroups: 'Not public, no groups',
  notPublic: 'Not public',
  rank: 'Your inherited rank',
  independent:
    'Your place in this context comes from the application. Your inherited rank applies to this document; each other line is independent and gives you no rights on it.',
  internal:
    'You can open documents to its internal people, one of the powers needed to create or restore one',
  detached:
    'This document belongs to a context you are not attached to, so you inherit no rank on it. You cannot open it to external groups or to anyone. You can still give access to an internal group available for it.',
  visibilityHelp:
    'Anyone can read public artefacts. Group grants can add to the access people inherit from the context.',
  refused:
    'Internal access cannot be set on a document here: internal people have the rank they currently hold in its context. Nothing was changed. Send the request again without an internal access level.',
  restored: 'Access inherited from its context',
  restorePower:
    'Restoring needs the power to open documents to the internal people of this context and, for public access or share links, the power to open them to anyone. You lack one of them: the restore will be refused.',
  creationContext:
    'The document will belong to it for good. Internal people who hold a rank in this context can open it, at that rank.',
  creationAudience:
    'This is a separate decision. To start with public access or groups, tell your assistant; Forge refuses what this context does not allow. The access inherited from the context cannot be changed.',
  accountChange: (application: string) =>
    `Your identity, groups, administration and your rank in each context are managed in ${application}. Contact its administrators; a change applies on your next action in Forge. Internal people have on each artefact the rank they currently hold in its context. Groups, visibility and share links are managed in Forge, on the artefact’s page.`,
  firstAudience:
    'A new page starts private: not public, no group and no share link. Internal people who hold a rank in its context can still open it, at that rank. Only approve this example if that audience is right for you.',
  verifyAgent:
    'After connecting, run the list_artefacts tool. It lists the artefacts you can read; an empty list also confirms the connection.',
  firstPrompt:
    'Use list_artefacts to check the connection to Forge. Propose a new page with slug hello and one file, index.html: <!doctype html><h1>Hello Forge</h1>. If a context must be chosen, ask me which one; never pick it yourself. Wait for my confirmation of the content and of the context. Only then call publish with expectedRevision: 0. If hello exists, stop. Do not set an internal access level, do not make it public and do not create a share link. Verify the audience with get_artefact and return the page URL.',
}

const fr: typeof en = {
  rule: 'Les personnes internes ont le rang qu’elles détiennent actuellement dans le contexte du document. « Privé » veut dire non public et ne retire pas cet accès. Ajouter ou retirer des groupes ou des liens de partage ne le retire pas non plus.',
  notPublicNoGroups: 'Non public, sans groupe',
  notPublic: 'Non public',
  rank: 'Votre rang hérité',
  independent:
    'Votre place dans ce contexte vient de l’application. Votre rang hérité s’applique à ce document ; chaque autre ligne est indépendante et ne vous donne aucun droit sur lui.',
  internal:
    'Vous pouvez ouvrir des documents à ses personnes internes, l’un des pouvoirs exigés pour en créer ou en restaurer un',
  detached:
    'Ce document appartient à un contexte auquel vous n’êtes pas rattaché : vous n’y héritez d’aucun rang. Vous ne pouvez pas l’ouvrir à des groupes externes ni à tout le monde. Vous pouvez encore donner accès à un groupe interne disponible pour lui.',
  visibilityHelp:
    'Tout le monde peut lire un artefact public. Les groupes peuvent ajouter des droits à l’accès hérité du contexte.',
  refused:
    'L’accès interne ne se règle pas sur un document ici : les personnes internes ont le rang qu’elles détiennent actuellement dans son contexte. Rien n’a été modifié. Renvoyez la demande sans niveau d’accès interne.',
  restored: 'Accès hérité de son contexte',
  restorePower:
    'La restauration exige le pouvoir d’ouvrir des documents aux personnes internes de ce contexte et, pour l’accès public ou les liens de partage, celui de les ouvrir à tout le monde. Il vous en manque un : la restauration sera refusée.',
  creationContext:
    'Le document y restera définitivement. Les personnes internes qui détiennent un rang dans ce contexte pourront l’ouvrir, à ce rang.',
  creationAudience:
    'C’est une décision distincte. Pour commencer avec un accès public ou des groupes, dites-le à votre assistant ; Forge refuse ce que ce contexte ne permet pas. L’accès hérité du contexte ne se modifie pas.',
  accountChange: (application) =>
    `Votre identité, vos groupes, votre administration et votre rang dans chaque contexte se gèrent dans ${application}. Contactez ses administrateurs ; un changement s’applique dès votre prochaine action dans Forge. Les personnes internes ont sur chaque artefact le rang qu’elles détiennent actuellement dans son contexte. Les groupes, la visibilité et les liens de partage se gèrent dans Forge, sur la page de l’artefact.`,
  firstAudience:
    'Une nouvelle page est privée au départ : ni publique, ni partagée par groupe ou par lien. Les personnes internes qui détiennent un rang dans son contexte peuvent quand même l’ouvrir, à ce rang. Ne validez cet exemple que si ces accès vous conviennent.',
  verifyAgent:
    'Une fois connecté, lancez l’outil list_artefacts. Il liste les artefacts que vous pouvez lire ; une liste vide confirme aussi la connexion.',
  firstPrompt:
    'Utilise list_artefacts pour vérifier la connexion à Forge. Propose une page avec l’identifiant hello et un seul fichier, index.html : <!doctype html><h1>Hello Forge</h1>. S’il faut choisir un contexte, demande-moi lequel ; ne le choisis jamais toi-même. Attends ma confirmation du contenu et du contexte avant d’appeler publish avec expectedRevision: 0. Si hello existe, arrête-toi. Ne fixe aucun niveau d’accès interne, ne rends pas la page publique et ne crée pas de lien de partage. Vérifie les accès avec get_artefact et donne-moi l’URL de la page.',
}

export function inheritedLabels({ locale }: { locale: Locale }) {
  return locale === 'fr' ? fr : en
}
