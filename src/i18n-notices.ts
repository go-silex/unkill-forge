export const enNoticeTone = {
  info: 'Information',
  success: 'Success',
  warn: 'Warning',
  error: 'Error',
}

export const frNoticeTone: typeof enNoticeTone = {
  info: 'Information',
  success: 'Succès',
  warn: 'Avertissement',
  error: 'Erreur',
}

// Shown instead of the one-time notice when an action committed but its notice could not be stored.
export const enRecorded = {
  title: 'Action recorded',
  body: 'Forge saved this action but could not prepare its one-time notice. Check the list rather than repeating the action. A secret the action created is not shown: if you need it, revoke that item and create a new one.',
  list: 'Open the list',
}

export const frRecorded: typeof enRecorded = {
  title: 'Action enregistrée',
  body: 'Forge a enregistré cette action mais n’a pas pu préparer sa notice à usage unique. Consultez la liste plutôt que de refaire l’action. Un secret créé par l’action n’est pas affiché : si vous en avez besoin, révoquez cet élément et créez-en un nouveau.',
  list: 'Ouvrir la liste',
}
