import type { Locale } from '../../i18n'

// What Manage says in delegated mode, where internal access is each person's current rank in the
// document's context and no document stores a level. The core decides; this copy never does.
const en = {
  rule: 'Internal people have the role they currently hold in the document’s context. This does not apply to a document whose inherited access is off. Private means not public and does not remove that access. Adding or removing groups and share links does not remove it either.',
  // The catalogue's name for a private document without groups: its context still opens it.
  notPublicNoGroups: 'Not public, no groups',
  notPublic: 'Not public',
  rank: 'Your role',
  visibilityHelp:
    'Anyone can read public documents. Groups can add to the access people inherit from the context.',
  refused:
    'Internal access cannot be set on a document here: internal people have the role they currently hold in its context. Nothing was changed. Send the request again without an internal access level.',
  restored: 'Access inherited from its context',
  firstAudience:
    'A new page starts private: not public, no group and no share link. Internal people who have a role in its context can still open it, with that role. Only approve this example if that access is right for you.',
  verifyAgent:
    'After connecting, run the list_artefacts tool. It lists the documents you can read; an empty list also confirms the connection.',
  firstPrompt:
    'Use list_artefacts to check the connection to Forge. Propose a new page with slug hello and one file, index.html: <!doctype html><h1>Hello Forge</h1>. If a context must be chosen, ask me which one; never pick it yourself. Wait for my confirmation of the content and of the context. Only then call publish with expectedRevision: 0. If hello exists, stop. Do not set an internal access level, do not make it public and do not create a share link. Verify access with get_artefact and return the page URL.',
}

const fr: typeof en = {
  rule: 'Les personnes internes ont le rôle qu’elles détiennent actuellement dans le contexte du document. Cela ne vaut pas pour un document dont l’accès hérité est désactivé. « Privé » veut dire non public et ne retire pas cet accès. Ajouter ou retirer des groupes ou des liens de partage ne le retire pas non plus.',
  notPublicNoGroups: 'Non public, sans groupe',
  notPublic: 'Non public',
  rank: 'Votre rôle',
  visibilityHelp:
    'Tout le monde peut lire un document public. Les groupes peuvent ajouter des droits à l’accès hérité du contexte.',
  refused:
    'L’accès interne ne se règle pas sur un document ici : les personnes internes ont le rôle qu’elles détiennent actuellement dans son contexte. Rien n’a été modifié. Renvoyez la demande sans niveau d’accès interne.',
  restored: 'Accès hérité de son contexte',
  firstAudience:
    'Une nouvelle page est privée au départ : ni publique, ni partagée par groupe ou par lien. Les personnes internes qui ont un rôle dans son contexte peuvent quand même l’ouvrir, avec ce rôle. Ne validez cet exemple que si ces accès vous conviennent.',
  verifyAgent:
    'Une fois connecté, lancez l’outil list_artefacts. Il liste les documents que vous pouvez lire ; une liste vide confirme aussi la connexion.',
  firstPrompt:
    'Utilise list_artefacts pour vérifier la connexion à Forge. Propose une page avec l’identifiant hello et un seul fichier, index.html : <!doctype html><h1>Hello Forge</h1>. S’il faut choisir un contexte, demande-moi lequel ; ne le choisis jamais toi-même. Attends ma confirmation du contenu et du contexte avant d’appeler publish avec expectedRevision: 0. Si hello existe, arrête-toi. Ne fixe aucun niveau d’accès interne, ne rends pas la page publique et ne crée pas de lien de partage. Vérifie les accès avec get_artefact et donne-moi l’URL de la page.',
}

export function contextRankLabels({ locale }: { locale: Locale }) {
  return locale === 'fr' ? fr : en
}
