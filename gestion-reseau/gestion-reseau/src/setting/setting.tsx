/** @jsx jsx */
import { React, jsx, Immutable, type AllWidgetSettingProps } from 'jimu-core'
import { MapWidgetSelector, SettingSection, SettingRow } from 'jimu-ui/advanced/setting-components'
import { JimuMapViewComponent, type JimuMapView, loadArcGISJSAPIModules } from 'jimu-arcgis'
import { Button, Checkbox, Label, Select, Option, TextInput, TextArea } from 'jimu-ui'
import { DEFAULT_TEXTS, DEFAULT_VERIF, DEFAULT_ADDED, type TextKey, type IMConfig, type LayerCfg } from '../config'

const { useState, useEffect } = React

interface Detected {
  key: string
  title: string
  url: string
  geometryType: 'point' | 'polyline' | 'polygon'
}

const GEOM_LABEL: Record<string, string> = { point: 'points', polyline: 'lignes', polygon: 'polygones' }

const normGeom = (g: string): 'point' | 'polyline' | 'polygon' | null => {
  const s = (g || '').toLowerCase()
  if (s.includes('polygon')) return 'polygon'
  if (s.includes('polyline')) return 'polyline'
  if (s.includes('point')) return 'point'
  return null
}

export default function Setting (props: AllWidgetSettingProps<IMConfig>) {
  const cfg: any = props.config
  const [jmv, setJmv] = useState<JimuMapView | null>(null)
  const [detected, setDetected] = useState<Detected[]>([])
  const [loading, setLoading] = useState(false)
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const [fieldsByKey, setFieldsByKey] = useState<Record<string, any[]>>({})

  const set = (key: string, value: any) => {
    props.onSettingChange({ id: props.id, config: props.config.set(key as any, value) })
  }

  // Détection des couches (entités et sous-couches de services de carte) de la carte choisie
  useEffect(() => {
    if (!jmv) { setDetected([]); return }
    let cancelled = false
    setLoading(true)
    const run = async () => {
      const out: Detected[] = []
      const layers: any[] = jmv.view.map.allLayers.toArray()
      for (const l of layers) {
        try {
          if (l.type === 'feature') {
            await l.load()
            const g = normGeom(l.geometryType)
            if (!g || !l.url) continue
            const url = l.layerId !== undefined && l.layerId !== null && !/\/\d+$/.test(l.url) ? `${l.url}/${l.layerId}` : l.url
            out.push({ key: url, title: l.title || url, url, geometryType: g })
          } else if (l.type === 'map-image') {
            await l.load()
            for (const sub of l.allSublayers.toArray()) {
              if (sub.sublayers) continue
              try {
                await sub.load()
                const g = normGeom(sub.geometryType)
                if (!g) continue
                const url = `${l.url}/${sub.id}`
                out.push({ key: url, title: `${l.title} / ${sub.title}`, url, geometryType: g })
              } catch (e) { /* sous-couche illisible: ignorée */ }
            }
          }
        } catch (e) { /* couche illisible: ignorée */ }
      }
      if (!cancelled) { setDetected(out); setLoading(false) }
    }
    run()
    return () => { cancelled = true }
  }, [jmv])

  const layers: LayerCfg[] = cfg.layers ? cfg.layers.asMutable({ deep: true }) : []

  // Les couches éditables sont des lignes ou des points; les polygones (cadastre…) servent seulement à l'accrochage
  const editable = detected.filter(d => d.geometryType !== 'polygon')

  // Champs de chaque couche éditable (pour choisir ceux des formulaires)
  useEffect(() => {
    const missing = layers.filter(l => fieldsByKey[l.key] === undefined)
    if (!missing.length) return
    let cancelled = false
    loadArcGISJSAPIModules(['esri/layers/FeatureLayer']).then(async ([FeatureLayer]) => {
      for (const l of missing) {
        let fields: any[] = []
        try {
          const fl = new FeatureLayer({ url: l.url })
          await fl.load()
          fields = (fl.fields || [])
            .filter((f: any) => !['geometry', 'blob', 'raster', 'xml'].includes(f.type))
            .map((f: any) => ({ name: f.name, alias: f.alias, type: f.type, editable: f.editable, hasDomain: f.domain?.type === 'coded-value' }))
        } catch (e) { /* couche illisible: liste vide */ }
        if (!cancelled) setFieldsByKey(prev => ({ ...prev, [l.key]: fields }))
      }
    })
    return () => { cancelled = true }
  }, [layers.map(l => l.key).join('|')])

  const toggleLayer = (d: Detected, on: boolean) => {
    const next = on
      ? [...layers, { key: d.key, title: d.title, url: d.url, geometryType: d.geometryType as 'point' | 'polyline', backupUrl: '' }]
      : layers.filter(l => l.key !== d.key)
    set('layers', Immutable(next))
  }

  const autoNames = [cfg.doublonField, cfg.verifField ?? DEFAULT_VERIF.verifField, cfg.addedField ?? DEFAULT_ADDED.addedField, cfg.sourceField, cfg.modifiedField, cfg.majField, cfg.lastEditField]
    .filter(Boolean).map((n: string) => n.toLowerCase())

  const setFieldShown = (key: string, kind: 'Add' | 'Edit', name: string, shown: boolean) => {
    const prop = kind === 'Add' ? 'hiddenFieldsAdd' : 'hiddenFieldsEdit'
    set('layers', Immutable(layers.map(l => {
      if (l.key !== key) return l
      const cur: string[] = (l as any)[prop] || []
      const without = cur.filter(n => n.toLowerCase() !== name.toLowerCase())
      return { ...l, [prop]: shown ? without : [...without, name] }
    })))
  }

  const setFieldList = (key: string, name: string, on: boolean) => {
    set('layers', Immutable(layers.map(l => {
      if (l.key !== key) return l
      const cur: string[] = l.listFields || []
      const without = cur.filter(n => n.toLowerCase() !== name.toLowerCase())
      return { ...l, listFields: on ? [...without, name] : without }
    })))
  }

  const showAllFields = (key: string) => {
    set('layers', Immutable(layers.map(l => (l.key === key ? { ...l, hiddenFieldsAdd: [], hiddenFieldsEdit: [] } : l))))
  }

  // Couches d'accrochage: tant que rien n'est choisi, c'est la couche en cours d'édition
  const snapUrls: string[] = cfg.snapLayerUrls ? Array.from(cfg.snapLayerUrls as string[]) : layers.map(l => l.url)
  const toggleSnap = (url: string, on: boolean) => {
    const next = on ? (snapUrls.includes(url) ? snapUrls : [...snapUrls, url]) : snapUrls.filter(u => u !== url)
    set('snapLayerUrls', Immutable(next))
  }

  const setBackup = (key: string, backupUrl: string) => {
    set('layers', Immutable(layers.map(l => (l.key === key ? { ...l, backupUrl } : l))))
  }

  const txt = (label: string, key: string, def = '') => (
    <SettingRow flow='wrap' label={label}>
      <TextInput className='w-100' size='sm' value={cfg[key] ?? def} onChange={(e) => set(key, e.target.value)} />
    </SettingRow>
  )

  const area = (label: string, key: TextKey) => (
    <SettingRow key={key} flow='wrap' label={label}>
      <TextArea className='w-100' value={cfg[key] ?? DEFAULT_TEXTS[key]} onChange={(e) => set(key, e.target.value)} />
    </SettingRow>
  )

  /** Groupe déroulant de consignes */
  const group = (id: string, title: string, items: [string, TextKey][]) => (
    <div key={id} style={{ marginBottom: 4 }}>
      <div
        role='button'
        tabIndex={0}
        aria-expanded={!!open[id]}
        style={{ cursor: 'pointer', fontWeight: 600, padding: '6px 0', userSelect: 'none' }}
        onClick={() => setOpen(o => ({ ...o, [id]: !o[id] }))}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen(o => ({ ...o, [id]: !o[id] })) } }}
      >
        {open[id] ? '▾' : '▸'} {title}
      </div>
      {open[id] && items.map(([label, key]) => area(label, key))}
    </div>
  )

  /** Champs d'une couche: cases « Ajout » et « Modification » */
  const fieldsPanel = (lc: LayerCfg) => {
    const id = `fields:${lc.key}`
    const fields = fieldsByKey[lc.key]
    const hiddenAdd = (lc.hiddenFieldsAdd || []).map(n => n.toLowerCase())
    const hiddenEdit = (lc.hiddenFieldsEdit || []).map(n => n.toLowerCase())
    const listNames = (lc.listFields || []).map(n => n.toLowerCase())
    const grid: React.CSSProperties = { display: 'grid', gridTemplateColumns: '1fr 46px 46px 46px', alignItems: 'center', gap: 4 }
    return (
      <div key={lc.key} style={{ marginBottom: 4 }}>
        <div
          role='button'
          tabIndex={0}
          aria-expanded={!!open[id]}
          style={{ cursor: 'pointer', fontWeight: 600, padding: '6px 0', userSelect: 'none' }}
          onClick={() => setOpen(o => ({ ...o, [id]: !o[id] }))}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen(o => ({ ...o, [id]: !o[id] })) } }}
        >
          {open[id] ? '▾' : '▸'} {lc.title}
        </div>
        {open[id] && (
          <div>
            {fields === undefined && <div>Chargement des champs…</div>}
            {fields && fields.length === 0 && <div>Champs indisponibles pour cette couche.</div>}
            {fields && fields.length > 0 && (
              <div>
                <div style={{ ...grid, fontWeight: 600, fontSize: 12, marginBottom: 4 }}>
                  <span>Champ</span>
                  <span style={{ textAlign: 'center' }}>Ajout</span>
                  <span style={{ textAlign: 'center' }}>Modif.</span>
                  <span style={{ textAlign: 'center' }}>Liste</span>
                </div>
                {fields.map((f: any) => {
                  const lower = f.name.toLowerCase()
                  const isAuto = autoNames.includes(lower)
                  const addLocked = isAuto || f.editable === false || ['oid', 'global-id', 'guid'].includes(f.type)
                  // Pas de liste pour les dates, les identifiants et les champs qui ont déjà une liste de domaine
                  const listLocked = f.hasDomain || ['date', 'date-only', 'time-only', 'timestamp-offset', 'oid', 'global-id', 'guid'].includes(f.type)
                  return (
                    <div key={f.name} style={{ ...grid, padding: '1px 0' }}>
                      <span title={f.name} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {f.alias || f.name}
                        {isAuto && <span style={{ opacity: 0.6 }}> (auto)</span>}
                      </span>
                      <span style={{ textAlign: 'center' }}>
                        <Checkbox
                          checked={!addLocked && !hiddenAdd.includes(lower)}
                          disabled={addLocked}
                          onChange={(_e, checked) => setFieldShown(lc.key, 'Add', f.name, checked)}
                        />
                      </span>
                      <span style={{ textAlign: 'center' }}>
                        <Checkbox
                          checked={!hiddenEdit.includes(lower)}
                          onChange={(_e, checked) => setFieldShown(lc.key, 'Edit', f.name, checked)}
                        />
                      </span>
                      <span style={{ textAlign: 'center' }} title={f.hasDomain ? 'Ce champ a déjà une liste (domaine)' : undefined}>
                        <Checkbox
                          checked={!listLocked && listNames.includes(lower)}
                          disabled={listLocked}
                          onChange={(_e, checked) => setFieldList(lc.key, f.name, checked)}
                        />
                      </span>
                    </div>
                  )
                })}
                <div style={{ marginTop: 8 }}>
                  <Button size='sm' onClick={() => showAllFields(lc.key)}>Tout cocher</Button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    )
  }

  const resetTexts = () => {
    let c: any = props.config
    ;(Object.keys(DEFAULT_TEXTS) as TextKey[]).forEach(k => { c = c.set(k, DEFAULT_TEXTS[k]) })
    props.onSettingChange({ id: props.id, config: c })
  }

  const chk = (label: string, key: string, def = false) => (
    <SettingRow>
      <Label className='d-flex align-items-center w-100' style={{ gap: 8 }}>
        <Checkbox checked={cfg[key] === undefined ? def : !!cfg[key]} onChange={(_e, checked) => set(key, checked)} />
        {label}
      </Label>
    </SettingRow>
  )

  return (
    <div className='widget-setting-gestion-reseau'>
      <SettingSection title='Carte'>
        <SettingRow>
          <MapWidgetSelector
            useMapWidgetIds={props.useMapWidgetIds}
            onSelect={(ids) => props.onSettingChange({ id: props.id, useMapWidgetIds: ids })}
          />
        </SettingRow>
        {props.useMapWidgetIds?.[0] && (
          <JimuMapViewComponent useMapWidgetId={props.useMapWidgetIds[0]} onActiveViewChange={setJmv} />
        )}
      </SettingSection>

      <SettingSection title='Couches éditables'>
        {loading && <div>Analyse des couches…</div>}
        {!loading && detected.length === 0 && <div>Choisissez une carte pour lister ses couches (lignes et points).</div>}
        {editable.map(d => {
          const sel = layers.find(l => l.key === d.key)
          const backups = editable.filter(b => b.geometryType === d.geometryType && b.key !== d.key)
          return (
            <div key={d.key} style={{ marginBottom: 10 }}>
              <Label className='d-flex align-items-center w-100' style={{ gap: 8 }}>
                <Checkbox checked={!!sel} onChange={(_e, checked) => toggleLayer(d, checked)} />
                {d.title} ({GEOM_LABEL[d.geometryType]})
              </Label>
              {sel && (
                <SettingRow flow='wrap' label='Couche de sauvegarde (facultative)'>
                  <Select size='sm' value={sel.backupUrl || ''} onChange={(e) => setBackup(d.key, e.target.value)}>
                    <Option value=''>Aucune</Option>
                    {backups.map(b => <Option key={b.key} value={b.url}>{b.title}</Option>)}
                  </Select>
                </SettingRow>
              )}
            </div>
          )
        })}
      </SettingSection>

      <SettingSection title='Champs des formulaires'>
        <div style={{ fontSize: 12, opacity: 0.8, marginBottom: 10 }}>
          Pour chaque couche, choisissez les champs affichés à l’ajout et à la modification des attributs.
          Tous les champs sont cochés par défaut : décochez ceux à masquer. Les champs remplis automatiquement
          (auto) et les champs en lecture seule ne sont pas proposés à l’ajout. La colonne « Liste » (décochée par
          défaut) transforme un champ en liste déroulante, alimentée par les valeurs déjà présentes dans la table.
        </div>
        {layers.length === 0 && <div>Cochez d’abord des couches éditables.</div>}
        {layers.map(l => fieldsPanel(l))}
      </SettingSection>

      <SettingSection title='Actions disponibles'>
        {chk('Ajouter', 'enableAdd')}
        {chk('Modifier', 'enableModify')}
        {chk('Modifier : tracé (segments)', 'enableModifyGeometry', true)}
        {chk('Modifier : table attributaire', 'enableModifyAttributes', true)}
        {chk('Supprimer', 'enableDelete')}
        {chk('Vérifié', 'enableVerify')}
      </SettingSection>

      <SettingSection title='Symbologie de travail'>
        {chk('Proposer la bascule « Symbologie de travail »', 'enableWorkSymbology', true)}
        <div style={{ fontSize: 12, opacity: 0.8 }}>
          Superpose temporairement une symbologie « À supprimer » (doublons), « Certifié terrain » (vérifiés) et « Ajouté » (champ ajout = OUI), sans
          toucher à la webmap. Elle s’active toute seule dans les actions Supprimer et Vérifié terrain.
        </div>
      </SettingSection>

      <SettingSection title='Champ doublon'>
        {txt('Nom du champ', 'doublonField')}
        {txt('Valeur doublon', 'doublonYes')}
        {txt('Valeur non doublon', 'doublonNo')}
      </SettingSection>

      <SettingSection title='Champ « vérifié terrain »'>
        {txt('Nom du champ', 'verifField', DEFAULT_VERIF.verifField)}
        {txt('Valeur vérifié sur le terrain', 'verifYes', DEFAULT_VERIF.verifYes)}
        {txt('Valeur non vérifié (à l’ajout)', 'verifNo', DEFAULT_VERIF.verifNo)}
      </SettingSection>

      <SettingSection title='Champ « ajout » (oui / non)'>
        {txt('Nom du champ', 'addedField', DEFAULT_ADDED.addedField)}
        {txt('Valeur ajouté', 'addedYes', DEFAULT_ADDED.addedYes)}
        {txt('Valeur non ajouté', 'addedNo', DEFAULT_ADDED.addedNo)}
      </SettingSection>

      <SettingSection title='Champ source'>
        {txt('Nom du champ', 'sourceField')}
        {txt('Valeur à l’ajout', 'sourceAdd', 'RECOLEMENT')}
      </SettingSection>

      <SettingSection title='Champ « modifié » (oui / non)'>
        {txt('Nom du champ', 'modifiedField')}
        {txt('Valeur modifié', 'modifiedYes')}
        {txt('Valeur non modifié (à l’ajout)', 'modifiedNo')}
      </SettingSection>

      <SettingSection title='Traçabilité'>
        {txt('Champ date de mise à jour', 'majField')}
        {txt('Champ dernier éditeur', 'lastEditField')}
        {chk('Utiliser le nom complet plutôt que l’identifiant', 'useFullName')}
      </SettingSection>

      <SettingSection title='Accrochage des sommets'>
        {chk('Activer l’accrochage (Ajouter / Modifier)', 'snappingEnabled', true)}
        <SettingRow flow='wrap' label='Distance d’accrochage (pixels)'>
          <TextInput
            className='w-100'
            size='sm'
            type='number'
            value={String(cfg.snappingDistance ?? 15)}
            onChange={(e) => set('snappingDistance', Math.max(1, Number(e.target.value) || 15))}
          />
        </SettingRow>
        <div style={{ fontSize: 12, opacity: 0.8, margin: '8px 0' }}>
          Cochez les couches auxquelles le dessin peut s’accrocher. Tant que rien n’a été modifié ici,
          l’accrochage se fait sur la couche en cours d’édition.
        </div>
        {detected.map(d => (
          <Label key={d.key} className='d-flex align-items-center w-100' style={{ gap: 8 }}>
            <Checkbox checked={snapUrls.includes(d.url)} onChange={(_e, checked) => toggleSnap(d.url, checked)} />
            {d.title} ({GEOM_LABEL[d.geometryType]})
          </Label>
        ))}
      </SettingSection>

      <SettingSection title='Textes'>
        <div style={{ fontSize: 12, opacity: 0.8, marginBottom: 10 }}>
          Modifiez les consignes affichées dans le widget. Un champ laissé vide masque la consigne.
          « Réinitialiser tous les textes » remet les textes par défaut.
        </div>
        {group('menu', 'Menu', [['Aucune action choisie', 'txtMenu']])}
        {group('add', 'Ajouter', [
          ['Entre la couche et « Dessiner sur la carte »', 'txtAddLayer'],
          ['Pendant le dessin d’un point', 'txtAddDrawPoint'],
          ['Pendant le dessin d’une ligne', 'txtAddDrawLine'],
          ['Au-dessus du formulaire', 'txtAddForm']
        ])}
        {group('modGeom', 'Modifier : tracé', [
          ['Avant la sélection', 'txtModifyGeometryPick'],
          ['Pendant l’édition', 'txtModifyGeometryEdit']
        ])}
        {group('modAttr', 'Modifier : attributs', [
          ['Avant la sélection', 'txtModifyAttrPick'],
          ['Au-dessus du formulaire', 'txtModifyAttrForm']
        ])}
        {group('delete', 'Supprimer', [['Consigne', 'txtDelete']])}
        {group('verify', 'Vérifié terrain', [['Consigne', 'txtVerify']])}
        <div style={{ marginTop: 10 }}>
          <Button size='sm' onClick={resetTexts}>Réinitialiser tous les textes</Button>
        </div>
      </SettingSection>

      <SettingSection title='Formulaire et comportement'>
        <SettingRow flow='wrap' label='Tolérance de clic (pixels)'>
          <TextInput
            className='w-100'
            size='sm'
            type='number'
            value={String(cfg.clickTolerance ?? 6)}
            onChange={(e) => set('clickTolerance', Math.max(1, Number(e.target.value) || 6))}
          />
        </SettingRow>
        {txt('Message de confirmation de suppression ({n} = nombre d’entités)', 'confirmDeleteMessage')}
      </SettingSection>
    </div>
  )
}
