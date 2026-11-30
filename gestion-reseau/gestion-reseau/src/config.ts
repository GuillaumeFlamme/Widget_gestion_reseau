import { type ImmutableObject } from 'jimu-core'

export interface LayerCfg {
  key: string
  title: string
  url: string
  geometryType: 'point' | 'polyline'
  /** URL de la couche de sauvegarde (utilisée par « Supprimer ») */
  backupUrl?: string
  /** Champs masqués dans le formulaire d'ajout (tous les autres sont affichés) */
  hiddenFieldsAdd?: string[]
  /** Champs masqués dans le formulaire de modification des attributs (tous les autres sont affichés) */
  hiddenFieldsEdit?: string[]
  /** Champs affichés sous forme de liste déroulante (valeurs déjà présentes dans la table). Aucun par défaut. */
  listFields?: string[]
}

/** Valeurs par défaut du champ « vérifié terrain » (utilisées tant que rien n'est saisi dans l'éditeur) */
export const DEFAULT_VERIF = {
  verifField: 'verif_terrain',
  verifYes: 'OUI',
  verifNo: 'NON'
}

/** Valeurs par défaut du champ « ajout » (utilisées tant que rien n'est saisi dans l'éditeur) */
export const DEFAULT_ADDED = {
  addedField: 'ajout',
  addedYes: 'OUI',
  addedNo: 'NON'
}

/** Consignes affichées dans le widget (modifiables dans l'éditeur). Vide = consigne masquée. */
export const DEFAULT_TEXTS = {
  txtMenu: 'Choisissez une action.',
  txtAddLayer: 'Cliquez sur « Dessiner sur la carte » puis tracez la nouvelle entité.',
  txtAddDrawPoint: 'Cliquez sur la carte pour placer le point.',
  txtAddDrawLine: 'Cliquez pour chaque sommet, double-clic pour terminer.',
  txtAddForm: 'La source, l’indicateur d’ajout, la date et l’auteur sont remplis automatiquement.',
  txtModifyGeometryPick: 'Cliquez sur l’entité dont vous voulez modifier le tracé.',
  txtModifyGeometryEdit: 'Déplacez les sommets (ou le point) sur la carte, puis enregistrez.',
  txtModifyAttrPick: 'Cliquez sur l’entité dont vous voulez modifier les attributs.',
  txtModifyAttrForm: 'Seuls les champs modifiés sont enregistrés. L’indicateur de modification, la date et l’auteur sont mis à jour automatiquement, sauf si vous les modifiez vous-même.',
  txtDelete: 'Cliquez sur une entité pour la marquer en doublon (un second clic annule).',
  txtVerify: 'Sélectionnez des entités (un second clic désélectionne), puis marquez-les « Vérifié terrain ».'
}
export type TextKey = keyof typeof DEFAULT_TEXTS

export interface Config extends Partial<Record<TextKey, string>> {
  layers: LayerCfg[]

  // Actions visibles pour l'utilisateur
  enableAdd: boolean
  enableModify: boolean
  /** Dans « Modifier » : autoriser la modification du tracé (segments) */
  enableModifyGeometry: boolean
  /** Dans « Modifier » : autoriser la modification de la table attributaire */
  enableModifyAttributes: boolean
  enableDelete: boolean
  enableVerify: boolean

  // Champ Doublon (booléen OUI / NON)
  doublonField: string
  doublonYes: string
  doublonNo: string

  // Champ « vérifié terrain » (NON par défaut, OUI une fois vérifié sur le terrain)
  verifField?: string
  verifYes?: string
  verifNo?: string

  // Champ « ajout » (NON par défaut, OUI pour une entité créée avec le widget)
  addedField?: string
  addedYes?: string
  addedNo?: string

  // Champ Source (valeur écrite à l'ajout: RECOLEMENT par défaut)
  sourceField: string
  sourceAdd: string

  // Champ « modifié » (OUI / NON): basculé sur OUI lors d'une modification de tracé ou d'attributs.
  // La source d'origine (Suez, Récolement, Ajout) n'est jamais écrasée.
  modifiedField: string
  modifiedYes: string
  modifiedNo: string

  // Champs d'audit
  majField: string
  lastEditField: string
  useFullName: boolean

  /** Accrochage automatique aux sommets de la couche en cours d'édition (Ajouter / Modifier) */
  snappingEnabled: boolean
  /** Distance d'accrochage en pixels */
  snappingDistance: number
  /** URLs des couches auxquelles le dessin s'accroche. Non défini = la couche en cours d'édition. */
  snapLayerUrls?: string[]

  /** Propose la bascule « Symbologie de travail » (À supprimer / Certifié terrain) dans le widget */
  enableWorkSymbology?: boolean

  /** Tolérance de clic en pixels */
  clickTolerance: number

  /** Message de confirmation de suppression. {n} = nombre d'entités. */
  confirmDeleteMessage: string
}

export type IMConfig = ImmutableObject<Config>
