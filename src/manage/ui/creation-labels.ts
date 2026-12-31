import type { CreationOption } from '../../core/creation-context'
import type { Locale } from '../../i18n'

// The refusals the preparation form explains; any other is an error page.
export type ExplainedRefusal =
  'context_required' | 'context_not_allowed' | 'no_creation_context' | 'power_missing'

const en = {
  title: 'Prepare a new document',
  lead: 'Optional. Choose where the document will belong, then pass the choice to your assistant. Nothing is published here.',
  legend: 'Context of the document',
  help: 'A document keeps its context for good. These are references, not names: if you do not recognise yours, ask before choosing.',
  kinds: { unit: 'Unit', aggregate: 'Aggregate' } satisfies Record<CreationOption['kind'], string>,
  automatic: 'You can create in only one unit, so it is selected.',
  submit: 'Review the choice',
  cancel: 'Cancel',
  cancelled: 'Preparation cancelled',
  cancelledLead: 'No context was kept and nothing was published.',
  restart: 'Prepare a new document',
  refused: {
    context_required: 'Choose a context. None is chosen for you.',
    context_not_allowed:
      'You cannot create a document in this context. Nothing else was chosen: choose again.',
    no_creation_context: 'You cannot create a document in any context.',
    power_missing:
      'By default, a new document is open to the internal people of its context, and you do not have the power to open it to them here. Nothing else was chosen: choose another context, ask your assistant to create the document without opening it to everyone inside, or ask the application’s administrators.',
  },
  reviewTitle: 'Review your choice',
  reviewLead: 'Nothing is saved or published. Forge checks the choice again when the document is created.',
  context: 'Context',
  contextHelp:
    'The document will belong to it for good. Internal people who have a role in this context can open it, with that role.',
  audience: 'Access at the start',
  private: 'No public access, group or share link.',
  audienceHelp:
    'This is a separate decision. To start with public access or groups, tell your assistant; Forge refuses what this context does not allow. Your assistant can also create the document without opening it to everyone inside; a Manager can change that later in the document’s Share panel.',
  handOff: 'Pass the choice to your assistant',
  handOffHelp:
    'Copy this message into the conversation. It gives no right. If the context is no longer available, the creation is refused and never moves to another one.',
  message: (ref: string, kind: string) =>
    `Create the new Forge document in this context (${kind}):\n${ref}\nPass this reference unchanged as "context". If Forge refuses it, ask me; do not use another one.`,
  change: 'Choose another context',
}

const fr: typeof en = {
  title: 'Préparer un nouveau document',
  lead: 'Facultatif. Choisissez le contexte du document, puis transmettez ce choix à votre assistant. Rien n’est publié ici.',
  legend: 'Contexte du document',
  help: 'Un document garde son contexte définitivement. Ce sont des références, pas des noms : si vous ne reconnaissez pas la vôtre, demandez avant de choisir.',
  kinds: { unit: 'Unité', aggregate: 'Agrégat' },
  automatic: 'Vous ne pouvez créer que dans une seule unité : elle est sélectionnée.',
  submit: 'Vérifier le choix',
  cancel: 'Annuler',
  cancelled: 'Préparation annulée',
  cancelledLead: 'Aucun contexte n’a été gardé et rien n’a été publié.',
  restart: 'Préparer un nouveau document',
  refused: {
    context_required: 'Choisissez un contexte. Aucun n’est choisi pour vous.',
    context_not_allowed:
      'Vous ne pouvez pas créer de document dans ce contexte. Aucun autre n’a été choisi : choisissez de nouveau.',
    no_creation_context: 'Vous ne pouvez créer de document dans aucun contexte.',
    power_missing:
      'Par défaut, un nouveau document est ouvert aux personnes internes de son contexte, et vous n’avez pas le pouvoir de le leur ouvrir ici. Aucun autre n’a été choisi : choisissez un autre contexte, demandez à votre assistant de créer le document sans l’ouvrir à toutes les personnes internes ou contactez les administrateurs de l’application.',
  },
  reviewTitle: 'Vérifier votre choix',
  reviewLead: 'Rien n’est enregistré ni publié. Forge vérifie de nouveau le choix à la création du document.',
  context: 'Contexte',
  contextHelp:
    'Le document y restera définitivement. Les personnes internes qui ont un rôle dans ce contexte pourront l’ouvrir, avec ce rôle.',
  audience: 'Accès au départ',
  private: 'Ni accès public, ni groupe, ni lien de partage.',
  audienceHelp:
    'C’est une décision distincte. Pour commencer avec un accès public ou des groupes, dites-le à votre assistant ; Forge refuse ce que ce contexte ne permet pas. Votre assistant peut aussi créer le document sans l’ouvrir à toutes les personnes internes ; un Gestionnaire peut changer ce choix ensuite dans le panneau Partager du document.',
  handOff: 'Transmettre le choix à votre assistant',
  handOffHelp:
    'Copiez ce message dans la conversation. Il ne donne aucun droit. Si le contexte n’est plus disponible, la création est refusée et ne passe jamais à un autre.',
  message: (ref, kind) =>
    `Crée le nouveau document Forge dans ce contexte (${kind}) :\n${ref}\nTransmets cette référence sans la modifier dans « context ». Si Forge la refuse, demande-moi ; n’en utilise pas d’autre.`,
  change: 'Choisir un autre contexte',
}

export function creationLabels({ locale }: { locale: Locale }) {
  return locale === 'fr' ? fr : en
}
