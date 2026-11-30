/** @jsx jsx */
import { React, jsx, css, SessionManager, WidgetState, type AllWidgetProps } from 'jimu-core'
import { JimuMapViewComponent, type JimuMapView, loadArcGISJSAPIModules } from 'jimu-arcgis'
import { Alert, Checkbox, Label } from 'jimu-ui'
import { DEFAULT_TEXTS, DEFAULT_VERIF, DEFAULT_ADDED, type TextKey, type IMConfig, type LayerCfg } from '../config'

const { useState, useEffect, useRef } = React

type Mode = 'add' | 'modify' | 'delete' | 'verify'
type ModifyKind = 'geometry' | 'attributes'
type Msg = { text: string, type: 'info' | 'success' | 'warning' | 'error' }

/* ----------------------------- Utilitaires ----------------------------- */

const NUMERIC = ['small-integer', 'integer', 'single', 'double', 'long', 'big-integer']
const SKIP_TYPES = ['oid', 'global-id', 'geometry', 'blob', 'raster', 'guid', 'xml']
const NOCACHE = { cacheBust: true }

function chunk<T> (arr: T[], n: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n))
  return out
}

const findField = (layer: any, name: string) =>
  name ? layer.fields?.find((f: any) => f.name.toLowerCase() === name.toLowerCase()) : null

const needField = (layer: any, name: string) => {
  const f = findField(layer, name)
  if (!f) throw new Error(`Champ « ${name} » introuvable dans la couche « ${layer.title || layer.url} ».`)
  return f
}

const coerce = (f: any, v: string) => (NUMERIC.includes(f.type) ? Number(v) : v)
const sqlLit = (f: any, v: string) =>
  NUMERIC.includes(f.type) ? String(Number(v)) : `'${String(v).replace(/'/g, "''")}'`
const sameVal = (a: any, b: any) =>
  a !== null && a !== undefined && String(a).trim().toLowerCase() === String(b).trim().toLowerCase()

const sameLayerUrl = (l: any, url: string) => {
  if (!l.url) return false
  const base = String(l.url).replace(/\/+$/, '')
  if (base === url) return true
  return l.layerId !== undefined && l.layerId !== null && `${base}/${l.layerId}` === url
}

const toInputValue = (f: any, v: any): string => {
  if (v === null || v === undefined) return ''
  if (f.type === 'date') {
    const d = new Date(v)
    return isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10)
  }
  return String(v)
}

const convertValue = (f: any, raw: string) => {
  if (NUMERIC.includes(f.type)) {
    const n = Number(raw)
    if (isNaN(n)) throw new Error(`Le champ « ${f.alias || f.name} » doit être un nombre.`)
    return n
  }
  if (f.type === 'date') return new Date(raw).getTime()
  if (f.domain?.type === 'coded-value') {
    const cv = f.domain.codedValues.find((c: any) => String(c.code) === raw)
    return cv ? cv.code : raw
  }
  return raw
}

const hlSymbol = (geom: any) =>
  geom.type === 'point'
    ? { type: 'simple-marker', style: 'circle', size: 11, color: [0, 200, 255, 0.4], outline: { color: [0, 200, 255], width: 2 } }
    : { type: 'simple-line', color: [0, 200, 255], width: 5 }

/** Types de champs pour lesquels une liste déroulante n'a pas de sens */
const LIST_LOCKED = ['date', 'date-only', 'time-only', 'timestamp-offset', 'oid', 'global-id', 'guid']

/** Valeurs distinctes déjà présentes dans la table pour un champ (pour les listes déroulantes) */
async function fetchDistinct (layer: any, field: any): Promise<string[]> {
  const seen = new Set<string>()
  const paged = !!layer.capabilities?.query?.supportsPagination
  const collect = async (distinct: boolean) => {
    let start = 0
    for (let page = 0; page < 40; page++) {
      const before = seen.size
      const q: any = await layer.queryFeatures({
        where: '1=1',
        outFields: [field.name],
        returnGeometry: false,
        returnDistinctValues: distinct,
        orderByFields: distinct ? [field.name] : undefined,
        ...(paged ? { start, num: 1000 } : {})
      }, NOCACHE)
      q.features.forEach((ft: any) => {
        const v = ft.attributes[field.name]
        if (v !== null && v !== undefined && String(v).trim() !== '') seen.add(String(v))
      })
      if (!paged || !q.exceededTransferLimit || seen.size === before) break
      start += q.features.length
    }
  }
  try {
    await collect(true)
  } catch (e) {
    seen.clear() // le service ne gère pas « distinct »: on dédoublonne côté navigateur
    await collect(false)
  }
  const numeric = NUMERIC.includes(field.type)
  return Array.from(seen).sort((a, b) => (numeric ? Number(a) - Number(b) : a.localeCompare(b, 'fr', { numeric: true })))
}

/* ------------------------- Symbologie de travail ------------------------- */

const svgUri = (svg: string) => `data:image/svg+xml;base64,${btoa(svg)}`
const SVG_CROSS = "<svg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 16 16'><path d='M3 3L13 13M13 3L3 13' fill='none' stroke='#dc2626' stroke-width='2.6' stroke-linecap='round'/></svg>"
const SVG_BADGE = "<svg xmlns='http://www.w3.org/2000/svg' width='18' height='18' viewBox='0 0 18 18'><circle cx='9' cy='9' r='8' fill='#1d9bf0' stroke='#ffffff' stroke-width='1.5'/><path d='M5.2 9.3l2.6 2.6 5-5.4' fill='none' stroke='#ffffff' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'/></svg>"

const SVG_PLUS = "<svg xmlns='http://www.w3.org/2000/svg' width='18' height='18' viewBox='0 0 18 18'><circle cx='9' cy='9' r='8' fill='#1d9bf0' stroke='#ffffff' stroke-width='1.5'/><path d='M9 4.8v8.4M4.8 9h8.4' fill='none' stroke='#ffffff' stroke-width='2' stroke-linecap='round'/></svg>"

const WORK_SYMBOLS: Record<string, any> = {
  delLine: { type: 'simple-line', color: [250, 204, 21, 1], width: 3, cap: 'round', join: 'round' },
  verLine: { type: 'simple-line', color: [67, 176, 42, 1], width: 2.5, cap: 'round', join: 'round' },
  addLine: { type: 'simple-line', color: [67, 176, 42, 1], width: 2.5, cap: 'round', join: 'round' },
  cross: { type: 'picture-marker', url: svgUri(SVG_CROSS), width: 10, height: 10 },
  badge: { type: 'picture-marker', url: svgUri(SVG_BADGE), width: 13, height: 13 },
  plus: { type: 'picture-marker', url: svgUri(SVG_PLUS), width: 13, height: 13 },
  delPointBack: { type: 'simple-marker', style: 'circle', size: 11, color: [250, 204, 21, 1], outline: { color: [255, 255, 255, 1], width: 1 } }
}

/** Points régulièrement répartis le long d'une ligne (au moins un, au milieu pour les lignes courtes) */
function samplePoints (geom: any, spacing: number): { x: number, y: number }[] {
  if (geom.type === 'point') return [{ x: geom.x, y: geom.y }]
  const segs: { x1: number, y1: number, x2: number, y2: number, len: number, start: number }[] = []
  let total = 0
  ;(geom.paths || []).forEach((path: number[][]) => {
    for (let i = 1; i < path.length; i++) {
      const len = Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1])
      if (len > 0) {
        segs.push({ x1: path[i - 1][0], y1: path[i - 1][1], x2: path[i][0], y2: path[i][1], len, start: total })
        total += len
      }
    }
  })
  if (!total) return []
  const n = Math.min(80, Math.max(1, Math.round(total / spacing)))
  const out: { x: number, y: number }[] = []
  let si = 0
  for (let k = 0; k < n; k++) {
    const d = ((k + 0.5) * total) / n
    while (si < segs.length - 1 && segs[si].start + segs[si].len < d) si++
    const sg = segs[si]
    const t = (d - sg.start) / sg.len
    out.push({ x: sg.x1 + (sg.x2 - sg.x1) * t, y: sg.y1 + (sg.y2 - sg.y1) * t })
  }
  return out
}

/* ---------------------------------- Style ---------------------------------- */

const rootStyle = css`
  padding: 12px;
  height: 100%;
  overflow-y: auto;
  font-size: 13px;
  line-height: 1.4;
  color: #1f2937;

  /* Onglets d'actions et sélecteurs segmentés */
  .gr-tabs, .gr-seg {
    display: flex;
    gap: 4px;
    padding: 4px;
    background: #eceff4;
    border-radius: 10px;
    margin-bottom: 14px;
  }
  .gr-seg { margin-bottom: 10px; padding: 3px; border-radius: 8px; }
  .gr-tab {
    flex: 1;
    border: 0;
    background: transparent;
    padding: 9px 6px;
    border-radius: 8px;
    font-weight: 600;
    color: #5b6472;
    cursor: pointer;
    transition: background 0.15s, color 0.15s, box-shadow 0.15s;
  }
  .gr-seg .gr-tab { padding: 6px 4px; border-radius: 6px; font-weight: 500; }
  .gr-tab:hover { background: #e0e5ec; }
  .gr-tab.is-active {
    background: #ffffff;
    color: #12315f;
    box-shadow: 0 1px 3px rgba(15, 23, 42, 0.18);
  }

  /* Couleur propre à chaque action */
  .gr-tabs .gr-tab {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    column-gap: 4px;
    row-gap: 2px;
    min-width: 0;
    padding: 8px 3px;
    font-size: 12px;
    line-height: 1.15;
  }
  .gr-tab-label { display: block; text-align: center; }

  /* Bouton Quitter */
  .gr-tabs .gr-tab--quit { flex: 0 0 auto; padding: 8px 8px; color: #475569; }
  .gr-tabs .gr-tab--quit:hover:not(:disabled) { background: #e2e8f0; }
  .gr-tabs .gr-tab--quit:disabled { color: #94a3b8; cursor: default; background: transparent; }
  .gr-ico--quit { --ico: #64748b; }
  .gr-confirm--warn { background: #fffbeb; border-color: #fde68a; color: #78350f; margin-bottom: 12px; }
  .gr-tabs .gr-tab--add { color: #15803d; }
  .gr-tabs .gr-tab--modify { color: #b45309; }
  .gr-tabs .gr-tab--delete { color: #b42318; }
  .gr-tabs .gr-tab--verify { color: #1d9bf0; }
  .gr-tabs .gr-tab--add:hover { background: #dcfce7; }
  .gr-tabs .gr-tab--modify:hover { background: #fef3c7; }
  .gr-tabs .gr-tab--delete:hover { background: #fee2e2; }
  .gr-tabs .gr-tab--verify:hover { background: #e0f2fe; }
  .gr-tabs .gr-tab--add.is-active { background: #15803d; color: #fff; }
  .gr-tabs .gr-tab--modify.is-active { background: #d97706; color: #fff; }
  .gr-tabs .gr-tab--delete.is-active { background: #c62828; color: #fff; }
  .gr-tabs .gr-tab--verify.is-active { background: #1d9bf0; color: #fff; }

  /* Badge certifié: pastille de la couleur du texte, coche inversée */
  /* Pastilles d'action: rond coloré + symbole blanc (inversé quand l'onglet est actif) */
  .gr-ico { flex: none; }
  .gr-ico circle { fill: var(--ico); }
  .gr-ico .sym { stroke: #fff; }
  .gr-ico--add { --ico: #16a34a; --act: #15803d; }
  .gr-ico--modify { --ico: #ea7d0a; --act: #d97706; }
  .gr-ico--delete { --ico: #dc2626; --act: #c62828; }
  .gr-tab.is-active .gr-ico circle { fill: #fff; }
  .gr-tab.is-active .gr-ico .sym { stroke: var(--act); }

  .gr-badge { flex: none; }
  .gr-badge polygon { fill: currentColor; }
  .gr-badge path { stroke: #fff; }
  .gr-tab.is-active .gr-badge path { stroke: #1d9bf0; }
  .gr-tab.is-active .gr-badge polygon { fill: #fff; }

  /* Boutons */
  .gr-btn {
    border: 1px solid transparent;
    border-radius: 8px;
    padding: 9px 14px;
    font-weight: 600;
    font-size: 13px;
    cursor: pointer;
    transition: background 0.15s, border-color 0.15s, transform 0.05s;
  }
  .gr-btn:active:not(:disabled) { transform: translateY(1px); }
  .gr-btn:disabled { cursor: not-allowed; box-shadow: none; }
  .gr-btn--primary:disabled { background: #a5b8ec; }
  .gr-btn--success:disabled { background: #8fc6a2; }
  .gr-btn--danger:disabled { background: #e4a3a3; }
  .gr-btn--blue:disabled { background: #94d0f7; }
  .gr-btn--neutral:disabled { background: #f1f5f9; color: #94a3b8; border-color: #e2e8f0; }
  .gr-btn:focus-visible, .gr-tab:focus-visible, .gr-input:focus-visible {
    outline: 2px solid #7aa7ff;
    outline-offset: 2px;
  }
  .gr-btn--primary { background: #1d4ed8; color: #fff; }
  .gr-btn--primary:hover:not(:disabled) { background: #1e40af; }
  .gr-btn--success { background: #15803d; color: #fff; }
  .gr-btn--success:hover:not(:disabled) { background: #116531; }
  .gr-btn--danger { background: #c62828; color: #fff; }
  .gr-btn--danger:hover:not(:disabled) { background: #a31f1f; }
  .gr-btn--blue { background: #1d9bf0; color: #fff; }
  .gr-btn--blue:hover:not(:disabled) { background: #1a88d4; }
  .gr-btn--neutral { background: #fff; color: #334155; border-color: #cbd5e1; }
  .gr-btn--neutral:hover:not(:disabled) { background: #f1f5f9; }
  .gr-btn--block { width: 100%; }

  .gr-actions { display: flex; gap: 8px; margin-top: 12px; flex-wrap: wrap; }
  .gr-actions .gr-btn { flex: 1; min-width: 110px; }

  /* Cartes et formulaire */
  .gr-card {
    background: #f8fafc;
    border: 1px solid #e2e8f0;
    border-radius: 10px;
    padding: 12px;
    margin-bottom: 12px;
  }
  .gr-card-title { font-weight: 700; margin-bottom: 8px; color: #0f172a; }
  .gr-field { margin-bottom: 10px; }
  .gr-field:last-of-type { margin-bottom: 0; }
  .gr-label {
    display: block;
    font-size: 12px;
    font-weight: 600;
    color: #475569;
    margin-bottom: 4px;
  }
  .gr-req { color: #c62828; margin-left: 2px; }
  .gr-input {
    width: 100%;
    padding: 7px 9px;
    border: 1px solid #cbd5e1;
    border-radius: 6px;
    background: #fff;
    font: inherit;
    color: inherit;
  }
  .gr-input:disabled { background: #eef2f6; color: #64748b; cursor: not-allowed; }
  .gr-input:focus { border-color: #2563eb; box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.18); outline: none; }
  .gr-form-scroll { max-height: 46vh; overflow-y: auto; padding-right: 4px; }

  .gr-hint, .gr-stat {
    background: #f8fafc;
    border: 1px solid #e2e8f0;
    border-radius: 10px;
    padding: 8px 12px;
  }
  .gr-hint { font-size: 12px; color: #475569; margin-bottom: 10px; }
  .gr-card .gr-hint { background: none; border: 0; padding: 0; }
  .gr-layer { display: flex; align-items: center; gap: 8px; padding: 3px 0; }

  /* Compteurs */
  .gr-stat { display: flex; align-items: baseline; gap: 8px; margin-bottom: 12px; }
  .gr-stat-num { font-size: 26px; font-weight: 700; color: #12315f; }
  .gr-stat--danger .gr-stat-num { color: #c62828; }

  /* Symbologie de travail */
  .gr-work {
    background: #f8fafc;
    border: 1px solid #e2e8f0;
    border-radius: 10px;
    padding: 8px 12px;
    margin-bottom: 12px;
  }
  .gr-work-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .gr-work-title { font-weight: 600; color: #0f172a; }
  .gr-work .gr-hint { background: none; border: 0; padding: 0; margin: 8px 0 0; }
  .gr-work-legend { display: flex; flex-wrap: wrap; gap: 6px 16px; margin-top: 8px; font-size: 12px; color: #475569; }
  .gr-work-legend span { display: inline-flex; align-items: center; gap: 6px; }
  .gr-switch {
    position: relative;
    flex: none;
    width: 58px;
    height: 26px;
    border: 0;
    border-radius: 13px;
    background: #cbd5e1;
    cursor: pointer;
    transition: background 0.18s;
  }
  .gr-switch.is-on { background: #1d4ed8; }
  .gr-switch:focus-visible { outline: 2px solid #7aa7ff; outline-offset: 2px; }
  .gr-switch-text {
    position: absolute;
    top: 0;
    bottom: 0;
    display: flex;
    align-items: center;
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.3px;
    color: #fff;
    left: 9px;
  }
  .gr-switch:not(.is-on) .gr-switch-text { left: auto; right: 8px; color: #475569; }
  .gr-switch-knob {
    position: absolute;
    top: 3px;
    left: 3px;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    background: #fff;
    box-shadow: 0 1px 3px rgba(15, 23, 42, 0.35);
    transition: transform 0.18s;
  }
  .gr-switch.is-on .gr-switch-knob { transform: translateX(32px); }

  /* Confirmation de suppression */
  .gr-confirm {
    background: #fef2f2;
    border: 1px solid #f5c2c0;
    border-radius: 10px;
    padding: 12px;
    color: #7f1d1d;
  }
`

/* ----------------------- Petits composants d'interface ----------------------- */

function Btn (p: {
  variant?: 'primary' | 'success' | 'danger' | 'blue' | 'neutral'
  block?: boolean
  disabled?: boolean
  onClick: () => void
  children: any
}) {
  return (
    <button
      type='button'
      className={`gr-btn gr-btn--${p.variant || 'neutral'}${p.block ? ' gr-btn--block' : ''}`}
      disabled={p.disabled}
      onClick={p.onClick}
    >
      {p.children}
    </button>
  )
}

/** Badge « compte certifié » */
function VerifiedBadge () {
  const pts: string[] = []
  for (let i = 0; i < 24; i++) {
    const r = i % 2 === 0 ? 11 : 9.4
    const a = ((i * 15 - 90) * Math.PI) / 180
    pts.push(`${(12 + r * Math.cos(a)).toFixed(2)},${(12 + r * Math.sin(a)).toFixed(2)}`)
  }
  return (
    <svg className='gr-badge' viewBox='0 0 24 24' width='15' height='15' aria-hidden='true'>
      <polygon points={pts.join(' ')} />
      <path d='M7.6 12.4l3 3 5.8-6.2' fill='none' strokeWidth='2.4' strokeLinecap='round' strokeLinejoin='round' />
    </svg>
  )
}

/** Pastille ronde colorée avec un symbole blanc: + (ajouter), / (modifier), x (supprimer) */
function ActionIcon (p: { kind: 'add' | 'modify' | 'delete' }) {
  const d = p.kind === 'add'
    ? 'M12 7v10M7 12h10'
    : p.kind === 'modify'
      ? 'M8.2 15.8L15.8 8.2'
      : 'M8.6 8.6l6.8 6.8M15.4 8.6l-6.8 6.8'
  return (
    <svg className={`gr-ico gr-ico--${p.kind}`} viewBox='0 0 24 24' width='14' height='14' aria-hidden='true'>
      <circle cx='12' cy='12' r='11' />
      <path className='sym' d={d} fill='none' strokeWidth='2.6' strokeLinecap='round' />
    </svg>
  )
}

/** Symbole « marche / arrêt » pour Quitter */
function QuitIcon () {
  return (
    <svg className='gr-ico gr-ico--quit' viewBox='0 0 24 24' width='14' height='14' aria-hidden='true'>
      <circle cx='12' cy='12' r='11' />
      <path className='sym' d='M12 6.6v5.2M8.5 9a5 5 0 1 0 7 0' fill='none' strokeWidth='2.2' strokeLinecap='round' />
    </svg>
  )
}

function Seg (p: {
  items: { value: string, label: any }[]
  value: string
  onChange: (v: string) => void
  className?: string
  variants?: Record<string, string>
  icons?: Record<string, any>
  extra?: any
}) {
  return (
    <div className={p.className || 'gr-seg'}>
      {p.items.map(it => (
        <button
          key={it.value}
          type='button'
          className={`gr-tab${p.variants?.[it.value] ? ` gr-tab--${p.variants[it.value]}` : ''}${p.value === it.value ? ' is-active' : ''}`}
          onClick={() => p.onChange(it.value)}
        >
          <span className='gr-tab-label'>{it.label}</span>
          {p.icons?.[it.value]}
        </button>
      ))}
      {p.extra}
    </div>
  )
}

/* -------------------------------- Widget -------------------------------- */

export default function Widget (props: AllWidgetProps<IMConfig>) {
  const cfg = props.config
  const layersCfg: LayerCfg[] = cfg.layers ? cfg.layers.asMutable({ deep: true }) : []

  // Champ « vérifié terrain »: NON de base, OUI une fois vérifié sur le terrain
  const verifField: string = cfg.verifField ?? DEFAULT_VERIF.verifField
  const verifYes: string = cfg.verifYes ?? DEFAULT_VERIF.verifYes
  const verifNo: string = cfg.verifNo ?? DEFAULT_VERIF.verifNo
  const addedField: string = cfg.addedField ?? DEFAULT_ADDED.addedField
  const addedYes: string = cfg.addedYes ?? DEFAULT_ADDED.addedYes
  const addedNo: string = cfg.addedNo ?? DEFAULT_ADDED.addedNo
  const workEnabled = cfg.enableWorkSymbology !== false

  const [esri, setEsri] = useState<any>(null)
  const [jmv, setJmv] = useState<JimuMapView | null>(null)
  const [canEdit, setCanEdit] = useState<boolean | null>(null)
  const [userObj, setUserObj] = useState<any>(null)

  const [mode, setMode] = useState<Mode | null>(null)
  const [modifyKind, setModifyKind] = useState<ModifyKind>('geometry')
  const [singleKey, setSingleKey] = useState('')
  const [activeKeys, setActiveKeys] = useState<string[]>([])
  const [loadedTick, setLoadedTick] = useState(0)
  const [selTool, setSelTool] = useState<'point' | 'rectangle'>('point')

  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<Msg | null>(null)

  const [drawing, setDrawing] = useState(false)
  const [draft, setDraft] = useState<{ geometry: any } | null>(null)
  const [formVals, setFormVals] = useState<Record<string, string>>({})
  const [editing, setEditing] = useState<{ oid: number, dirty: boolean } | null>(null)
  const [editAttr, setEditAttr] = useState<{ oid: number } | null>(null)
  const [doublonCount, setDoublonCount] = useState<number | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [confirmQuit, setConfirmQuit] = useState(false)
  const [snapIssues, setSnapIssues] = useState<string[]>([])
  const [workSym, setWorkSym] = useState(false)
  const [workInRange, setWorkInRange] = useState(true)
  const [listValues, setListValues] = useState<Record<string, string[]>>({})
  const [verifCount, setVerifCount] = useState(0)

  const layerCache = useRef(new Map<string, any>())
  const highlightRef = useRef<any>(null)
  const sketchLayerRef = useRef<any>(null)
  const svmRef = useRef<any>(null)
  const editGraphicRef = useRef<any>(null)
  const editOrigRef = useRef('')
  const attrOrigRef = useRef<Record<string, string>>({})
  const verifRef = useRef(new Map<string, Map<number, any>>())
  const busyRef = useRef(false)
  const handlers = useRef<any>({})
  const snapHelpers = useRef(new Map<string, any>())
  const workLayerRef = useRef<any>(null)
  const workDataRef = useRef<{ del: any[], ver: any[], add: any[], extent: any, vis: string }>({ del: [], ver: [], add: [], extent: null, vis: '' })
  const workSeqRef = useRef(0)
  const workTimer = useRef<any>(null)
  const lastResRef = useRef(0)
  const workSymRef = useRef(false)
  const listLoadedRef = useRef(new Set<string>())
  workSymRef.current = workSym // reflète toujours la bascule (lu par les rappels asynchrones)

  const userName: string = userObj
    ? ((cfg.useFullName ? userObj.fullName : '') || userObj.username || '')
    : ''

  const modifyKinds: ModifyKind[] = [
    cfg.enableModifyGeometry !== false ? 'geometry' : null,
    cfg.enableModifyAttributes !== false ? 'attributes' : null
  ].filter(Boolean) as ModifyKind[]

  /* --------------------------- Chargement initial --------------------------- */

  useEffect(() => {
    loadArcGISJSAPIModules([
      'esri/layers/FeatureLayer',
      'esri/layers/GraphicsLayer',
      'esri/Graphic',
      'esri/geometry/Extent',
      'esri/geometry/geometryEngine',
      'esri/widgets/Sketch/SketchViewModel',
      'esri/core/reactiveUtils'
    ]).then(([FeatureLayer, GraphicsLayer, Graphic, Extent, geometryEngine, SketchViewModel, reactiveUtils]) => {
      setEsri({ FeatureLayer, GraphicsLayer, Graphic, Extent, geometryEngine, SketchViewModel, reactiveUtils })
    })
  }, [])

  useEffect(() => {
    const session = SessionManager.getInstance().getMainSession()
    if (!session) { setCanEdit(null); return }
    session.getUser().then((u: any) => {
      setUserObj(u)
      setCanEdit((u?.privileges || []).includes('features:user:edit'))
    }).catch(() => setCanEdit(null))
  }, [])

  /* ------------------------------ Aides couches ------------------------------ */

  const showError = (err: any) => {
    console.error(err)
    setMsg({ text: err?.message || String(err), type: 'error' })
  }

  const ensureLayer = async (url: string) => {
    let l = layerCache.current.get(url)
    if (!l) {
      l = new esri.FeatureLayer({ url, outFields: ['*'] })
      await l.load()
      layerCache.current.set(url, l)
    }
    return l
  }

  const currentLcs = (): LayerCfg[] =>
    mode === 'add' || mode === 'modify'
      ? layersCfg.filter(l => l.key === singleKey)
      : layersCfg.filter(l => activeKeys.includes(l.key))

  const refreshMap = (url: string) => {
    const map = jmv?.view?.map
    if (!map || !url) return
    const doRefresh = () => {
      map.allLayers.forEach((l: any) => {
        try {
          if (l.type === 'feature' && sameLayerUrl(l, url)) l.refresh()
          else if (l.type === 'map-image' && l.url && url.startsWith(String(l.url).replace(/\/+$/, ''))) l.refresh()
        } catch (e) { /* ignoré */ }
      })
    }
    doRefresh()
    // Second rafraîchissement différé: certains services mettent un instant à exposer l'édition
    setTimeout(doRefresh, 1500)
    scheduleWorkRefresh()
  }

  const run = async (fn: () => Promise<void>) => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    try { await fn() } catch (err) { showError(err) } finally { busyRef.current = false; setBusy(false) }
  }

  /* ------------------------- Symbologie de travail ------------------------- */

  /**
   * La couche d'origine est-elle affichée en ce moment dans la carte ?
   * Reprend sa visibilité (case cochée, y compris celle des groupes parents) et sa plage d'échelles.
   * Une couche absente de la carte n'a pas d'équivalent à suivre: pas de symbologie de travail.
   */
  const baseVisible = (lc: LayerCfg): boolean => {
    const view: any = jmv?.view
    const map = view?.map
    if (!view || !map) return false
    const scale = view.scale
    let node: any = null
    map.allLayers.forEach((l: any) => {
      if (node) return
      if (l.type === 'feature' && sameLayerUrl(l, lc.url)) {
        node = l
      } else if (l.type === 'map-image' && l.allSublayers) {
        const base = String(l.url).replace(/\/+$/, '')
        l.allSublayers.forEach((sub: any) => { if (!node && `${base}/${sub.id}` === lc.url) node = sub })
      }
    })
    if (!node) return false
    // On remonte la hiérarchie: sous-couche, service, groupe… chacun peut être masqué ou limité en échelle
    for (let n: any = node; n; n = n.parent) {
      if (n.visible === false) return false
      if (n.minScale && scale > n.minScale) return false // trop dézoomé
      if (n.maxScale && scale < n.maxScale) return false // trop zoomé
    }
    return true
  }

  const visibilityKey = () => layersCfg.map(lc => (baseVisible(lc) ? '1' : '0')).join('')

  /** Entités DOUBLON = OUI et vérifiées terrain, uniquement pour les couches affichées et dans l'étendue visible (avec une marge) */
  const loadWorkData = async () => {
    const view: any = jmv.view
    const seq = ++workSeqRef.current
    const ext = view.extent.clone().expand(2)
    const vis = visibilityKey()
    const del: any[] = []
    const ver: any[] = []
    const add: any[] = []
    let visibleCount = 0
    const MAX = 5000 // garde-fou par couche et par catégorie
    for (const lc of layersCfg) {
      if (!baseVisible(lc)) continue
      visibleCount++
      try {
        const layer = await ensureLayer(lc.url)
        const fd = findField(layer, cfg.doublonField)
        const fv = findField(layer, verifField)
        const fa = findField(layer, addedField)
        const collect = async (where: string, bucket: any[]) => {
          let ids: number[] = await layer.queryObjectIds({ where, geometry: ext, spatialRelationship: 'intersects' }, NOCACHE)
          if (ids.length > MAX) {
            console.warn(`[gestion-reseau] symbologie de travail: ${ids.length} entités dans « ${lc.title} », seules ${MAX} sont dessinées. Zoomez pour tout voir.`)
            ids = ids.slice(0, MAX)
          }
          for (const part of chunk(ids, 500)) {
            const q = await layer.queryFeatures({
              objectIds: part,
              outFields: [layer.objectIdField],
              returnGeometry: true,
              outSpatialReference: view.spatialReference
            }, NOCACHE)
            q.features.forEach((ft: any) => { if (ft.geometry) bucket.push(ft.geometry) })
          }
        }
        if (fd) await collect(`${fd.name} = ${sqlLit(fd, cfg.doublonYes)}`, del)
        const notDoublon = fd ? ` AND (${fd.name} IS NULL OR ${fd.name} <> ${sqlLit(fd, cfg.doublonYes)})` : ''
        if (fv) {
          // Un doublon reste « À supprimer » même s'il est vérifié
          // Une entité « ajoutée » garde son symbole « + » même si elle est vérifiée
          const notAjout = fa ? ` AND (${fa.name} IS NULL OR ${fa.name} <> ${sqlLit(fa, addedYes)})` : ''
          await collect(`${fv.name} = ${sqlLit(fv, verifYes)}${notDoublon}${notAjout}`, ver)
        }
        if (fa) {
          await collect(`${fa.name} = ${sqlLit(fa, addedYes)}${notDoublon}`, add)
        }
      } catch (err) { console.error('[gestion-reseau] symbologie de travail', lc.title, err) }
    }
    if (seq !== workSeqRef.current) return // un chargement plus récent a pris le relais
    workDataRef.current = { del, ver, add, extent: { xmin: ext.xmin, ymin: ext.ymin, xmax: ext.xmax, ymax: ext.ymax }, vis }
    setWorkInRange(visibleCount > 0)
  }

  /** Dessine la symbologie de travail par-dessus la carte (les repères sont répartis selon le zoom) */
  const renderWork = () => {
    const wl = workLayerRef.current
    const view: any = jmv?.view
    if (!wl || !view) return
    wl.removeAll()
    if (!workSymRef.current) return
    const res = view.resolution || 1
    lastResRef.current = res
    const lines: any[] = []
    const marks: any[] = []
    const addGroup = (geoms: any[], lineSym: any, markSym: any, backSym: any, spacingPx: number) => {
      geoms.forEach(geometry => {
        if (geometry.type === 'point') {
          if (backSym) marks.push(new esri.Graphic({ geometry, symbol: backSym }))
          marks.push(new esri.Graphic({ geometry, symbol: markSym }))
          return
        }
        lines.push(new esri.Graphic({ geometry, symbol: lineSym }))
        samplePoints(geometry, spacingPx * res).forEach(pt => {
          marks.push(new esri.Graphic({
            geometry: { type: 'point', x: pt.x, y: pt.y, spatialReference: geometry.spatialReference },
            symbol: markSym
          }))
        })
      })
    }
    addGroup(workDataRef.current.ver, WORK_SYMBOLS.verLine, WORK_SYMBOLS.badge, null, 150)
    addGroup(workDataRef.current.add || [], WORK_SYMBOLS.addLine, WORK_SYMBOLS.plus, null, 150)
    addGroup(workDataRef.current.del, WORK_SYMBOLS.delLine, WORK_SYMBOLS.cross, WORK_SYMBOLS.delPointBack, 24)
    wl.addMany([...lines, ...marks]) // lignes d'abord, repères par-dessus
  }

  /** Recharge la symbologie de travail après une édition (regroupe les appels rapprochés) */
  const scheduleWorkRefresh = () => {
    if (!workSymRef.current) return
    clearTimeout(workTimer.current)
    workTimer.current = setTimeout(() => {
      loadWorkData().then(() => renderWork()).catch((err: any) => console.error('[gestion-reseau] symbologie de travail', err))
    }, 250)
  }

  /* ---------------------------- Édition d'attributs ---------------------------- */

  const buildAudit = (layer: any, extra: Record<string, any> = {}) => {
    const out: Record<string, any> = {}
    const maj = findField(layer, cfg.majField)
    if (maj) {
      if (maj.type === 'date') out[maj.name] = Date.now()
      else if (maj.type === 'string') out[maj.name] = new Date().toISOString().slice(0, 10)
    }
    const le = findField(layer, cfg.lastEditField)
    if (le && userName) out[le.name] = userName
    return { ...out, ...extra }
  }

  /** Renvoie { champ: valeur } si le champ est configuré (erreur s'il n'existe pas dans la couche) */
  const optionalAttr = (layer: any, fieldName: string, value: string) => {
    if (!fieldName) return {}
    const f = needField(layer, fieldName)
    return { [f.name]: coerce(f, value) }
  }

  const applyAttrs = async (layer: any, oids: number[], attrs: Record<string, any>) => {
    const oidField = layer.objectIdField
    let ok = 0
    let ko = 0
    for (const part of chunk(oids, 500)) {
      const updates = part.map(oid => new esri.Graphic({ attributes: { [oidField]: oid, ...attrs } }))
      const res = await layer.applyEdits({ updateFeatures: updates })
      const errs = (res.updateFeatureResults || []).filter((r: any) => r.error)
      if (errs.length) console.error('Erreurs applyEdits', errs)
      ok += part.length - errs.length
      ko += errs.length
    }
    return { ok, ko }
  }

  /* ------------------------------ Sélection au clic ------------------------------ */

  const clickGeometry = (e: any) => {
    const view = jmv.view
    const tol = cfg.clickTolerance || 6
    const a = view.toMap({ x: e.x - tol, y: e.y - tol })
    const b = view.toMap({ x: e.x + tol, y: e.y + tol })
    if (!a || !b) return e.mapPoint
    return new esri.Extent({
      xmin: Math.min(a.x, b.x),
      ymin: Math.min(a.y, b.y),
      xmax: Math.max(a.x, b.x),
      ymax: Math.max(a.y, b.y),
      spatialReference: view.spatialReference
    })
  }

  /** Entité la plus proche du clic (et non la première renvoyée par le serveur) */
  const queryNearest = async (layer: any, e: any, outFields: string[]) => {
    const r = await layer.queryFeatures({
      geometry: clickGeometry(e),
      spatialRelationship: 'intersects',
      outFields,
      returnGeometry: true,
      outSpatialReference: jmv.view.spatialReference,
      num: 25
    }, NOCACHE)
    let best: any
    let bestD = Infinity
    r.features.forEach((ft: any) => {
      const d = esri.geometryEngine.distance(e.mapPoint, ft.geometry) ?? 0
      if (d < bestD) { best = ft; bestD = d }
    })
    return best
  }

  const nothingFound = () => {
    console.debug('[gestion-reseau] aucune entité sous le clic (couches actives:', currentLcs().map(l => l.url), ')')
    setMsg({ text: 'Aucune entité sous le clic. Zoomez davantage ou augmentez la tolérance de clic dans les paramètres.', type: 'info' })
  }

  /** Surligne brièvement une entité, quelle que soit sa symbologie */
  const flash = (geom: any) => {
    const hl = highlightRef.current
    if (!hl || !geom) return
    const g = new esri.Graphic({ geometry: geom, symbol: hlSymbol(geom) })
    hl.add(g)
    setTimeout(() => { try { hl.remove(g) } catch (e) { /* ignoré */ } }, 1500)
  }

  /* --------------------------------- SUPPRIMER --------------------------------- */

  const markDoublon = async (layer: any, oids: number[], yes: boolean) => {
    const f = needField(layer, cfg.doublonField)
    return applyAttrs(layer, oids, buildAudit(layer, { [f.name]: coerce(f, yes ? cfg.doublonYes : cfg.doublonNo) }))
  }

  const refreshCount = async () => {
    if (mode !== 'delete') return
    try {
      let n = 0
      for (const lc of currentLcs()) {
        const layer = await ensureLayer(lc.url)
        const f = findField(layer, cfg.doublonField)
        if (!f) continue
        n += await layer.queryFeatureCount({ where: `${f.name} = ${sqlLit(f, cfg.doublonYes)}` }, NOCACHE)
      }
      setDoublonCount(n)
    } catch (err) { console.error(err) }
  }

  const clickDelete = async (e: any) => {
    for (const lc of currentLcs()) {
      const layer = await ensureLayer(lc.url)
      const f = needField(layer, cfg.doublonField)
      const feat = await queryNearest(layer, e, [layer.objectIdField, f.name])
      if (!feat) continue
      const isYes = sameVal(feat.attributes[f.name], cfg.doublonYes)
      const oid = feat.attributes[layer.objectIdField]
      const res = await markDoublon(layer, [oid], !isYes)
      flash(feat.geometry)
      if (res.ko) {
        setMsg({ text: `« ${lc.title} » n° ${oid} : la mise à jour a échoué (consultez la console).`, type: 'error' })
      } else {
        setMsg({
          text: isYes
            ? `« ${lc.title} » n° ${oid} : doublon annulé.`
            : `« ${lc.title} » n° ${oid} : marquée en doublon.`,
          type: 'info'
        })
      }
      refreshMap(lc.url)
      await refreshCount()
      return
    }
    nothingFound()
  }

  const rectangleDelete = async (geometry: any) => {
    let total = 0
    for (const lc of currentLcs()) {
      const layer = await ensureLayer(lc.url)
      const ids: number[] = await layer.queryObjectIds({ geometry, spatialRelationship: 'intersects' }, NOCACHE)
      if (!ids.length) continue
      const { ok, ko } = await markDoublon(layer, ids, true)
      total += ok
      if (ko) setMsg({ text: `${ko} entité(s) n’ont pas pu être mises à jour.`, type: 'warning' })
      refreshMap(lc.url)
    }
    if (!total) nothingFound()
    else setMsg(m => m ?? { text: `${total} entité(s) marquée(s) en doublon.`, type: 'info' })
    await refreshCount()
  }

  const runDelete = () => run(async () => {
    setConfirmDelete(false)
    setMsg(null)
    let deleted = 0
    let backedUp = 0
    let failed = 0
    for (const lc of currentLcs()) {
      const layer = await ensureLayer(lc.url)
      // La couche de sauvegarde est facultative: sans elle, les doublons sont simplement supprimés
      const backup = lc.backupUrl ? await ensureLayer(lc.backupUrl) : null
      const f = needField(layer, cfg.doublonField)
      const ids: number[] = await layer.queryObjectIds({ where: `${f.name} = ${sqlLit(f, cfg.doublonYes)}` }, NOCACHE)

      for (const part of chunk(ids, 200)) {
        let toDelete: number[] = part

        if (backup) {
          // 1) copie dans la couche de sauvegarde
          const q = await layer.queryFeatures({ objectIds: part, outFields: ['*'], returnGeometry: true }, NOCACHE)
          const feats: any[] = q.features
          const adds = feats.map(ft => {
            const lower: Record<string, string> = {}
            Object.keys(ft.attributes).forEach(k => { lower[k.toLowerCase()] = k })
            const attrs: Record<string, any> = {}
            backup.fields.forEach((bf: any) => {
              if (['oid', 'global-id', 'geometry'].includes(bf.type)) return
              if (bf.editable === false) return
              const k = lower[bf.name.toLowerCase()]
              if (k !== undefined) attrs[bf.name] = ft.attributes[k]
            })
            return new esri.Graphic({ geometry: ft.geometry, attributes: { ...attrs, ...buildAudit(backup) } })
          })
          const addRes = await backup.applyEdits({ addFeatures: adds })

          // 2) on ne supprime de la source que les entités bien copiées
          const copied = feats.filter((_ft, i) => !addRes.addFeatureResults?.[i]?.error)
          failed += feats.length - copied.length
          backedUp += copied.length
          toDelete = copied.map(ft => ft.attributes[layer.objectIdField])
        }

        if (toDelete.length) {
          const delRes = await layer.applyEdits({ deleteFeatures: toDelete.map(objectId => ({ objectId })) })
          const delErr = (delRes.deleteFeatureResults || []).filter((r: any) => r.error).length
          deleted += toDelete.length - delErr
          failed += delErr
        }
      }
      refreshMap(lc.url)
      if (lc.backupUrl) refreshMap(lc.backupUrl)
    }
    const detail = backedUp ? ` (dont ${backedUp} copiée(s) dans la sauvegarde)` : ''
    setMsg(failed
      ? { text: `${deleted} entité(s) supprimée(s)${detail}, ${failed} en échec (consultez la console).`, type: 'warning' }
      : { text: `${deleted} entité(s) supprimée(s)${detail}.`, type: 'success' })
    await refreshCount()
  })

  /* ---------------------------------- VÉRIFIÉ ---------------------------------- */

  const drawHighlight = () => {
    const hl = highlightRef.current
    if (!hl) return
    hl.removeAll()
    let total = 0
    verifRef.current.forEach(m => m.forEach(geom => {
      total++
      hl.add(new esri.Graphic({ geometry: geom, symbol: hlSymbol(geom) }))
    }))
    setVerifCount(total)
  }

  const clickVerify = async (e: any) => {
    for (const lc of currentLcs()) {
      const layer = await ensureLayer(lc.url)
      const feat = await queryNearest(layer, e, [layer.objectIdField])
      if (!feat) continue
      const oid = feat.attributes[layer.objectIdField]
      const m = verifRef.current.get(lc.key) || new Map<number, any>()
      if (m.has(oid)) m.delete(oid); else m.set(oid, feat.geometry)
      verifRef.current.set(lc.key, m)
      drawHighlight()
      return
    }
    nothingFound()
  }

  const rectangleVerify = async (geometry: any) => {
    for (const lc of currentLcs()) {
      const layer = await ensureLayer(lc.url)
      const ids: number[] = await layer.queryObjectIds({ geometry, spatialRelationship: 'intersects' }, NOCACHE)
      const m = verifRef.current.get(lc.key) || new Map<number, any>()
      for (const part of chunk(ids, 500)) {
        const q = await layer.queryFeatures({
          objectIds: part,
          outFields: [layer.objectIdField],
          returnGeometry: true,
          outSpatialReference: jmv.view.spatialReference
        }, NOCACHE)
        q.features.forEach((ft: any) => m.set(ft.attributes[layer.objectIdField], ft.geometry))
      }
      verifRef.current.set(lc.key, m)
    }
    drawHighlight()
  }

  const clearVerif = () => { verifRef.current = new Map(); drawHighlight() }

  const applyStatut = (verified: boolean) => run(async () => {
    setMsg(null)
    let ok = 0
    let ko = 0
    for (const lc of currentLcs()) {
      const oids = Array.from(verifRef.current.get(lc.key)?.keys() || [])
      if (!oids.length) continue
      const layer = await ensureLayer(lc.url)
      const f = needField(layer, verifField)
      const r = await applyAttrs(layer, oids, buildAudit(layer, { [f.name]: coerce(f, verified ? verifYes : verifNo) }))
      ok += r.ok
      ko += r.ko
      refreshMap(lc.url)
    }
    clearVerif()
    setMsg(ko
      ? { text: `${ok} entité(s) mise(s) à jour, ${ko} en échec.`, type: 'warning' }
      : { text: `${ok} entité(s) mise(s) à jour.`, type: 'success' })
  })

  /* ----------------------------- Formulaire d'attributs ----------------------------- */

  /**
   * Champs affichés dans un formulaire, pour une couche donnée.
   * - 'add'  : champs éditables, hors champs remplis automatiquement
   * - 'edit' : tous les champs (les champs non éditables sont en lecture seule)
   * Dans les deux cas, les champs décochés dans l'éditeur (couche par couche) sont masqués.
   */
  const formFieldList = (layer: any, lc: LayerCfg | undefined, kind: 'add' | 'edit'): any[] => {
    const hidden: string[] = ((kind === 'add' ? lc?.hiddenFieldsAdd : lc?.hiddenFieldsEdit) || []).map((n: string) => n.toLowerCase())
    const visible = (f: any) => !hidden.includes(f.name.toLowerCase())
    const fields: any[] = layer.fields || []
    if (kind === 'edit') {
      return fields.filter((f: any) => !['geometry', 'blob', 'raster', 'xml'].includes(f.type) && visible(f))
    }
    const auto = [cfg.doublonField, verifField, addedField, cfg.sourceField, cfg.modifiedField, cfg.majField, cfg.lastEditField]
      .filter(Boolean).map((n: string) => n.toLowerCase())
    return fields.filter((f: any) =>
      f.editable !== false && !SKIP_TYPES.includes(f.type) && !auto.includes(f.name.toLowerCase()) && visible(f))
  }

  const setVal = (name: string, value: string) => setFormVals(v => ({ ...v, [name]: value }))

  const isListField = (lc: LayerCfg | undefined, f: any) =>
    !!lc &&
    (lc.listFields || []).some((n: string) => n.toLowerCase() === f.name.toLowerCase()) &&
    f.domain?.type !== 'coded-value' &&
    !LIST_LOCKED.includes(f.type)

  /** Valeurs proposées, en gardant la valeur actuelle même si elle n'est plus dans la table */
  const listOptions = (lc: LayerCfg | undefined, f: any): string[] => {
    const base = (lc && listValues[`${lc.key}|${f.name}`]) || []
    const cur = formVals[f.name]
    return cur && !base.includes(cur) ? [cur, ...base] : base
  }

  const renderForm = (fields: any[], lc?: LayerCfg) => (
    <div className='gr-form-scroll'>
      {fields.map(f => (
        <div key={f.name} className='gr-field'>
          <label className='gr-label' htmlFor={`gr-f-${f.name}`}>
            {f.alias || f.name}
            {f.nullable === false && <span className='gr-req'>*</span>}
          </label>
          {f.domain?.type === 'coded-value'
            ? (
              <select
                id={`gr-f-${f.name}`}
                className='gr-input'
                value={formVals[f.name] ?? ''}
                disabled={f.editable === false}
                onChange={(e) => setVal(f.name, e.target.value)}
              >
                <option value=''>—</option>
                {f.domain.codedValues.map((c: any) => <option key={String(c.code)} value={String(c.code)}>{c.name}</option>)}
              </select>
              )
            : isListField(lc, f)
              ? (
                <select
                  id={`gr-f-${f.name}`}
                  className='gr-input'
                  value={formVals[f.name] ?? ''}
                  disabled={f.editable === false}
                  onChange={(e) => setVal(f.name, e.target.value)}
                >
                  <option value=''>—</option>
                  {listOptions(lc, f).map(v => <option key={v} value={v}>{v}</option>)}
                </select>
                )
              : (
              <input
                id={`gr-f-${f.name}`}
                className='gr-input'
                type={NUMERIC.includes(f.type) ? 'number' : f.type === 'date' ? 'date' : 'text'}
                step={NUMERIC.includes(f.type) ? 'any' : undefined}
                value={formVals[f.name] ?? ''}
                disabled={f.editable === false}
                onChange={(e) => setVal(f.name, e.target.value)}
              />
              )}
        </div>
      ))}
    </div>
  )

  /* ---------------------------------- AJOUTER ---------------------------------- */

  const startDraw = async () => {
    const lc = layersCfg.find(l => l.key === singleKey)
    if (!lc || !svmRef.current) return
    svmRef.current.cancel()
    sketchLayerRef.current.removeAll()
    setDraft(null)
    setFormVals({})
    setMsg(null)
    setDrawing(true)
    await configureSnapping()
    svmRef.current?.create(lc.geometryType === 'point' ? 'point' : 'polyline')
  }

  const cancelDraft = () => {
    svmRef.current?.cancel()
    sketchLayerRef.current?.removeAll()
    setDraft(null)
    setDrawing(false)
    setFormVals({})
  }

  const saveAdd = () => run(async () => {
    const lc = layersCfg.find(l => l.key === singleKey)
    if (!lc || !draft) return
    const layer = await ensureLayer(lc.url)
    const attrs: Record<string, any> = {}

    for (const f of formFieldList(layer, lc, 'add')) {
      const raw = formVals[f.name]
      if (raw === undefined || raw === '') {
        if (f.nullable === false && (f.defaultValue === null || f.defaultValue === undefined)) {
          throw new Error(`Le champ « ${f.alias || f.name} » est obligatoire.`)
        }
        continue
      }
      attrs[f.name] = convertValue(f, raw)
    }

    Object.assign(
      attrs,
      optionalAttr(layer, cfg.sourceField, cfg.sourceAdd),
      optionalAttr(layer, addedField, addedYes),
      optionalAttr(layer, cfg.modifiedField, cfg.modifiedNo),
      optionalAttr(layer, cfg.doublonField, cfg.doublonNo),
      optionalAttr(layer, verifField, verifNo),
      buildAudit(layer)
    )

    const drawnCenter = draft.geometry.extent?.center
    const res = await layer.applyEdits({
      addFeatures: [new esri.Graphic({ geometry: draft.geometry, attributes: attrs })]
    })
    const r0 = res.addFeatureResults?.[0]
    if (r0?.error) throw new Error(`Échec de l’ajout : ${r0.error.message || r0.error.name}`)

    cancelDraft()
    refreshMap(lc.url)

    // Contrôle: l'entité enregistrée est-elle bien retrouvable, et au bon endroit ?
    let warning = ''
    try {
      const q = await layer.queryFeatures({
        objectIds: [r0.objectId],
        outFields: [layer.objectIdField],
        returnGeometry: true,
        outSpatialReference: jmv.view.spatialReference
      }, NOCACHE)
      const saved = q.features[0]
      if (!saved) {
        warning = ` Elle n’est toutefois pas retrouvée par une requête sur la couche (OBJECTID ${r0.objectId}).`
      } else if (drawnCenter && saved.geometry?.extent) {
        const d = esri.geometryEngine.distance(saved.geometry.extent.center, drawnCenter, 'meters')
        if (d > 5) warning = ` Attention : la géométrie enregistrée est décalée d’environ ${Math.round(d)} m par rapport au dessin (vérifiez le système de coordonnées de la couche).`
      }
    } catch (err) { console.error(err) }

    setMsg(warning
      ? { text: `Entité ajoutée (OBJECTID ${r0.objectId}).${warning}`, type: 'warning' }
      : { text: `Entité ajoutée (OBJECTID ${r0.objectId}).`, type: 'success' })
  })

  /* ----------------------------- MODIFIER : tracé ----------------------------- */

  const startModify = async (e: any) => {
    const lc = layersCfg.find(l => l.key === singleKey)
    if (!lc) { setMsg({ text: 'Choisissez d’abord une couche.', type: 'warning' }); return }
    const layer = await ensureLayer(lc.url)
    const feat = await queryNearest(layer, e, [layer.objectIdField])
    if (!feat) { nothingFound(); return }
    const g = new esri.Graphic({
      geometry: feat.geometry.clone(),
      symbol: feat.geometry.type === 'point'
        ? { type: 'simple-marker', style: 'circle', size: 10, color: [255, 193, 7], outline: { color: 'white', width: 1 } }
        : { type: 'simple-line', color: [255, 193, 7], width: 3 }
    })
    sketchLayerRef.current.removeAll()
    sketchLayerRef.current.add(g)
    editGraphicRef.current = g
    editOrigRef.current = JSON.stringify(g.geometry.toJSON())
    setEditing({ oid: feat.attributes[layer.objectIdField], dirty: false })
    setMsg(null)
    await configureSnapping()
    svmRef.current?.update(g, { tool: lc.geometryType === 'point' ? 'move' : 'reshape', toggleToolOnClick: false })
  }

  const stopModify = () => {
    svmRef.current?.cancel()
    sketchLayerRef.current?.removeAll()
    editGraphicRef.current = null
    setEditing(null)
  }

  const saveModify = () => run(async () => {
    const lc = layersCfg.find(l => l.key === singleKey)
    const g = editGraphicRef.current
    if (!lc || !g || !editing) return
    const layer = await ensureLayer(lc.url)
    const attrs = {
      [layer.objectIdField]: editing.oid,
      ...optionalAttr(layer, cfg.modifiedField, cfg.modifiedYes),
      ...buildAudit(layer)
    }
    const res = await layer.applyEdits({
      updateFeatures: [new esri.Graphic({ geometry: g.geometry, attributes: attrs })]
    })
    const err = res.updateFeatureResults?.[0]?.error
    if (err) throw new Error(`Échec de la modification : ${err.message || err.name}`)
    stopModify()
    refreshMap(lc.url)
    setMsg({ text: 'Tracé enregistré.', type: 'success' })
  })

  /* ------------------------- MODIFIER : table attributaire ------------------------- */

  const startModifyAttrs = async (e: any) => {
    const lc = layersCfg.find(l => l.key === singleKey)
    if (!lc) { setMsg({ text: 'Choisissez d’abord une couche.', type: 'warning' }); return }
    const layer = await ensureLayer(lc.url)
    const feat = await queryNearest(layer, e, ['*'])
    if (!feat) { nothingFound(); return }
    const vals: Record<string, string> = {}
    formFieldList(layer, lc, 'edit').forEach(f => { vals[f.name] = toInputValue(f, feat.attributes[f.name]) })
    attrOrigRef.current = vals
    setFormVals({ ...vals })
    highlightRef.current?.removeAll()
    highlightRef.current?.add(new esri.Graphic({ geometry: feat.geometry, symbol: hlSymbol(feat.geometry) }))
    setEditAttr({ oid: feat.attributes[layer.objectIdField] })
    setMsg(null)
  }

  const stopModifyAttrs = () => {
    highlightRef.current?.removeAll()
    setEditAttr(null)
    setFormVals({})
  }

  const saveModifyAttrs = () => run(async () => {
    const lc = layersCfg.find(l => l.key === singleKey)
    if (!lc || !editAttr) return
    const layer = await ensureLayer(lc.url)
    const changed: Record<string, any> = {}
    for (const f of formFieldList(layer, lc, 'edit')) {
      if (f.editable === false) continue
      const raw = formVals[f.name] ?? ''
      if (raw === (attrOrigRef.current[f.name] ?? '')) continue
      if (raw === '') {
        if (f.nullable === false) throw new Error(`Le champ « ${f.alias || f.name} » est obligatoire.`)
        changed[f.name] = null
      } else {
        changed[f.name] = convertValue(f, raw)
      }
    }
    if (!Object.keys(changed).length) {
      setMsg({ text: 'Aucune modification à enregistrer.', type: 'info' })
      return
    }
    const attrs = {
      [layer.objectIdField]: editAttr.oid,
      ...optionalAttr(layer, cfg.modifiedField, cfg.modifiedYes),
      ...buildAudit(layer),
      ...changed // une valeur saisie à la main l'emporte sur le remplissage automatique
    }
    const res = await layer.applyEdits({ updateFeatures: [new esri.Graphic({ attributes: attrs })] })
    const err = res.updateFeatureResults?.[0]?.error
    if (err) throw new Error(`Échec de la modification : ${err.message || err.name}`)
    stopModifyAttrs()
    refreshMap(lc.url)
    setMsg({ text: 'Attributs enregistrés.', type: 'success' })
  })

  const switchModifyKind = (k: ModifyKind) => {
    stopModify()
    stopModifyAttrs()
    setMsg(null)
    setModifyKind(k)
  }

  /* ------------------------- Événements carte / sketch ------------------------- */

  const onClick = (e: any) => {
    if (!mode || mode === 'add') return
    if (mode === 'modify') {
      e.stopPropagation()
      if (busyRef.current) return
      if (modifyKind === 'geometry') {
        if (editGraphicRef.current) return
        run(() => startModify(e))
      } else {
        if (editAttr) return
        run(() => startModifyAttrs(e))
      }
      return
    }
    if (selTool === 'rectangle' || !currentLcs().length) return
    e.stopPropagation()
    run(() => (mode === 'delete' ? clickDelete(e) : clickVerify(e)))
  }

  const onCreate = (e: any) => {
    if (e.state !== 'complete') return
    if (mode === 'add') {
      setDrawing(false)
      setDraft({ geometry: e.graphic.geometry })
      return
    }
    if (mode === 'delete' || mode === 'verify') {
      const geom = e.graphic.geometry
      sketchLayerRef.current?.remove(e.graphic)
      run(() => (mode === 'delete' ? rectangleDelete(geom) : rectangleVerify(geom)))
      if (selTool === 'rectangle') svmRef.current?.create('rectangle')
    }
  }

  const onUpdate = (e: any) => {
    if (mode !== 'modify' || !editGraphicRef.current) return
    const type: string = e.toolEventInfo?.type || ''
    if (e.state === 'complete') {
      // L'utilisateur a cliqué ailleurs: on relance l'édition tant que l'on n'a pas enregistré ou annulé
      svmRef.current.update(editGraphicRef.current, {
        tool: currentLcs()[0]?.geometryType === 'point' ? 'move' : 'reshape',
        toggleToolOnClick: false
      })
    }
    if (e.state === 'complete' || type.endsWith('stop') || type.startsWith('vertex')) {
      const dirty = JSON.stringify(editGraphicRef.current.geometry.toJSON()) !== editOrigRef.current
      setEditing(prev => (prev ? { ...prev, dirty } : prev))
    }
  }

  /** Clé qui change quand la carte s'immobilise sur une autre vue, ou quand une couche d'origine apparaît / disparaît */
  const settledKey = (): string | null => {
    const view: any = jmv?.view
    if (!view || !view.stationary) return null
    const e = view.extent
    return `${visibilityKey()}|${[e.xmin, e.ymin, e.xmax, e.ymax].map((v: number) => Math.round(v)).join(',')}`
  }

  const onSettled = () => {
    const view: any = jmv?.view
    if (!view || !workSymRef.current) return
    const loaded = workDataRef.current
    const e = view.extent
    const covered = !!loaded.extent &&
      e.xmin >= loaded.extent.xmin && e.ymin >= loaded.extent.ymin &&
      e.xmax <= loaded.extent.xmax && e.ymax <= loaded.extent.ymax
    // Autre visibilité ou vue qui sort de la zone déjà chargée: on recharge
    if (loaded.vis !== visibilityKey() || !covered) { scheduleWorkRefresh(); return }
    // Même données, autre zoom: on répartit simplement les repères autrement
    if (lastResRef.current && Math.abs(view.resolution - lastResRef.current) / lastResRef.current > 0.05) renderWork()
  }

  handlers.current = { onClick, onCreate, onUpdate, onSettled, settledKey }

  /* ------------------------------ Accrochage des sommets ------------------------------ */

  /** Couche de la carte correspondant à l'URL donnée (sinon une couche invisible dédiée, pour les sous-couches de services de carte) */
  const getSnapLayer = (url: string) => {
    const map = jmv?.view?.map
    if (!map) return null
    let found: any = null
    map.allLayers.forEach((l: any) => {
      if (!found && l.type === 'feature' && sameLayerUrl(l, url)) found = l
    })
    if (found) return found
    let helper = snapHelpers.current.get(url)
    if (!helper) {
      helper = new esri.FeatureLayer({ url, opacity: 0.01, listMode: 'hide', popupEnabled: false, title: '__gr_snap__' })
      map.add(helper)
      snapHelpers.current.set(url, helper)
    }
    return helper
  }

  const configureSnapping = async () => {
    const svm = svmRef.current
    const view: any = jmv?.view
    if (!svm || !view) return
    try {
      const lc = layersCfg.find(l => l.key === singleKey)
      const wanted = cfg.snappingEnabled !== false && (mode === 'add' || mode === 'modify') && !!lc
      if (!wanted || !lc) {
        svm.snappingOptions = { enabled: false }
        setSnapIssues([])
        return
      }

      // Couches cochées dans l'éditeur; à défaut, la couche en cours d'édition
      const urls: string[] = cfg.snapLayerUrls ? Array.from(cfg.snapLayerUrls as string[]) : [lc.url]
      const sources: any[] = []
      const issues: string[] = []
      const report: any[] = []

      for (const url of urls) {
        const layer = getSnapLayer(url)
        const title = layersCfg.find(l => l.url === url)?.title || layer?.title || url
        if (!layer) { issues.push(`${title} (couche introuvable)`); continue }
        const info: any = { couche: title, url, helper: snapHelpers.current.has(url), visible: layer.visible }
        try {
          // On attend que la couche soit réellement affichée (sinon l'accrochage l'ignore)
          const lv: any = await Promise.race([
            view.whenLayerView(layer),
            new Promise((_resolve, reject) => setTimeout(() => reject(new Error('délai dépassé')), 8000))
          ])
          info.suspended = lv.suspended
          info.updating = lv.updating
          info.geometrie = layer.geometryType
          if (layer.visible === false) issues.push(`${title} (masquée dans la carte)`)
          else if (lv.suspended) issues.push(`${title} (hors échelle d’affichage)`)
        } catch (err: any) {
          issues.push(`${title} (${err?.message || 'indisponible'})`)
          info.erreur = err?.message
        }
        report.push(info)
        sources.push({ layer, enabled: true })
      }

      svm.snappingOptions = {
        enabled: true,
        selfEnabled: true,
        featureEnabled: true,
        distance: cfg.snappingDistance || 15,
        featureSources: sources
      }
      setSnapIssues(issues)
      console.info('[gestion-reseau] accrochage', report)
    } catch (err) { console.error('[gestion-reseau] accrochage', err) }
  }

  /* --------------------------- Cycle de vie carte / sketch --------------------------- */

  useEffect(() => {
    if (!jmv || !esri) return
    const view: any = jmv.view
    const hl = new esri.GraphicsLayer({ title: '__gr_highlight__', listMode: 'hide' })
    const sk = new esri.GraphicsLayer({ title: '__gr_sketch__', listMode: 'hide' })
    const wl = new esri.GraphicsLayer({ title: '__gr_work__', listMode: 'hide' })
    view.map.addMany([wl, hl, sk]) // symbologie de travail sous la sélection et le dessin
    const svm = new esri.SketchViewModel({
      view,
      layer: sk,
      updateOnGraphicClick: false,
      polylineSymbol: { type: 'simple-line', color: [255, 193, 7], width: 3 },
      pointSymbol: { type: 'simple-marker', style: 'circle', size: 10, color: [255, 193, 7], outline: { color: 'white', width: 1 } },
      polygonSymbol: { type: 'simple-fill', color: [0, 200, 255, 0.15], outline: { color: [0, 200, 255], width: 2 } }
    })
    svm.on('create', (e: any) => handlers.current.onCreate(e))
    svm.on('update', (e: any) => handlers.current.onUpdate(e))
    const h = view.on('click', (e: any) => handlers.current.onClick(e))
    highlightRef.current = hl
    sketchLayerRef.current = sk
    workLayerRef.current = wl
    svmRef.current = svm
    // Suit les déplacements, les zooms et la visibilité des couches d'origine (cases cochées, échelles)
    const watchHandle = esri.reactiveUtils?.watch
      ? esri.reactiveUtils.watch(
        () => handlers.current.settledKey?.(),
        (key: string | null) => { if (key) handlers.current.onSettled?.() }
      )
      : view.watch('stationary', (stationary: boolean) => { if (stationary) handlers.current.onSettled?.() })
    return () => {
      h.remove()
      watchHandle.remove()
      clearTimeout(workTimer.current)
      try { svm.cancel(); svm.destroy() } catch (e) { /* ignoré */ }
      view.map.removeMany([wl, hl, sk])
      snapHelpers.current.forEach(h => { try { view.map.remove(h) } catch (e) { /* ignoré */ } })
      snapHelpers.current.clear()
      highlightRef.current = null
      sketchLayerRef.current = null
      workLayerRef.current = null
      svmRef.current = null
    }
  }, [jmv, esri])

  // Accrochage: uniquement en Ajouter / Modifier, sur les couches cochées dans l'éditeur
  useEffect(() => {
    if (jmv && esri) configureSnapping()
  }, [mode, singleKey, jmv, esri, cfg.snappingEnabled, cfg.snappingDistance, JSON.stringify(cfg.snapLayerUrls ?? null)])

  // Symbologie de travail: affichée ou retirée selon la bascule
  useEffect(() => {
    if (!jmv || !esri) return
    if (workSym) {
      loadWorkData().then(() => renderWork()).catch((err: any) => console.error('[gestion-reseau] symbologie de travail', err))
    } else {
      workLayerRef.current?.removeAll()
    }
  }, [workSym, jmv, esri])

  // Listes déroulantes: valeurs existantes de la table, chargées à l'ouverture d'un formulaire
  useEffect(() => {
    const lc = layersCfg.find(l => l.key === singleKey)
    const layer = lc ? layerCache.current.get(lc.url) : null
    const formOpen = (mode === 'add' && !!draft) || (mode === 'modify' && modifyKind === 'attributes' && !!editAttr)
    if (!formOpen || !lc || !layer) { listLoadedRef.current.clear(); return }
    formFieldList(layer, lc, mode === 'add' ? 'add' : 'edit').forEach((f: any) => {
      if (!isListField(lc, f)) return
      const key = `${lc.key}|${f.name}`
      if (listLoadedRef.current.has(key)) return
      listLoadedRef.current.add(key)
      fetchDistinct(layer, f)
        .then(vals => setListValues(prev => ({ ...prev, [key]: vals })))
        .catch(err => console.error('[gestion-reseau] liste', f.name, err))
    })
  }, [mode, modifyKind, singleKey, !!draft, !!editAttr])

  // Outil rectangle pour Supprimer / Vérifié
  useEffect(() => {
    const svm = svmRef.current
    if (!svm || (mode !== 'delete' && mode !== 'verify')) return
    svm.cancel()
    if (selTool === 'rectangle' && activeKeys.length) svm.create('rectangle')
  }, [mode, selTool, activeKeys.join(','), jmv, esri])

  // Compteur de doublons
  useEffect(() => {
    if (mode === 'delete' && esri) refreshCount()
  }, [mode, activeKeys.join(','), loadedTick, esri])

  /* --------------------------------- Navigation --------------------------------- */

  const chooseSingle = async (key: string) => {
    const lc = layersCfg.find(l => l.key === key)
    if (!lc || !esri) return
    try {
      await ensureLayer(lc.url)
      setSingleKey(key)
      setMsg(null)
    } catch (err) { showError(err) }
  }

  const toggleLayer = async (lc: LayerCfg, on: boolean) => {
    setMsg(null)
    if (on) {
      try {
        await ensureLayer(lc.url)
        setActiveKeys(k => (k.includes(lc.key) ? k : [...k, lc.key]))
        setLoadedTick(t => t + 1)
      } catch (err) { showError(err) }
    } else {
      setActiveKeys(k => k.filter(x => x !== lc.key))
      verifRef.current.delete(lc.key)
      drawHighlight()
    }
  }

  const switchMode = (m: Mode) => {
    svmRef.current?.cancel()
    sketchLayerRef.current?.removeAll()
    highlightRef.current?.removeAll()
    verifRef.current = new Map()
    editGraphicRef.current = null
    setVerifCount(0)
    setEditing(null)
    setEditAttr(null)
    setDraft(null)
    setDrawing(false)
    setFormVals({})
    setConfirmDelete(false)
    setDoublonCount(null)
    setSelTool('point')
    setMsg(null)
    setConfirmQuit(false)
    if (m === 'modify' && !modifyKinds.includes(modifyKind) && modifyKinds.length) setModifyKind(modifyKinds[0])
    // Supprimer et Vérifié terrain: la symbologie de travail s'active toute seule
    if ((m === 'delete' || m === 'verify') && workEnabled) setWorkSym(true)
    setMode(m)
    if ((m === 'add' || m === 'modify') && layersCfg.length === 1) chooseSingle(layersCfg[0].key)
  }

  /** Désactive tout le widget: plus aucun outil actif, la carte retrouve sa navigation classique */
  const doQuit = () => {
    svmRef.current?.cancel()
    sketchLayerRef.current?.removeAll()
    highlightRef.current?.removeAll()
    verifRef.current = new Map()
    editGraphicRef.current = null
    setVerifCount(0)
    setEditing(null)
    setEditAttr(null)
    setDraft(null)
    setDrawing(false)
    setFormVals({})
    setConfirmDelete(false)
    setConfirmQuit(false)
    setDoublonCount(null)
    setSelTool('point')
    setMsg(null)
    setWorkSym(false)
    setMode(null)
  }

  const requestQuit = () => {
    const attrDirty = !!editAttr && Object.keys(formVals).some(k => (formVals[k] ?? '') !== (attrOrigRef.current[k] ?? ''))
    if (draft || editing?.dirty || attrDirty) setConfirmQuit(true)
    else doQuit()
  }

  // Fermeture de la fenêtre du widget (contrôleur de widgets): on désactive tout
  useEffect(() => {
    if (props.state === WidgetState.Closed || props.state === WidgetState.Hidden) doQuit()
  }, [props.state])

  /* ----------------------------------- Rendu ----------------------------------- */

  if (!props.useMapWidgetIds?.length) {
    return <Alert className='m-2' type='warning' withIcon text='Sélectionnez une carte dans les paramètres du widget.' />
  }
  if (canEdit === false) {
    return <Alert className='m-2' type='warning' withIcon text='Votre compte n’a pas le droit de modifier des données.' />
  }

  const mapComponent = (
    <JimuMapViewComponent useMapWidgetId={props.useMapWidgetIds[0]} onActiveViewChange={setJmv} />
  )

  if (!layersCfg.length) {
    return (
      <div css={rootStyle}>
        {mapComponent}
        <Alert type='warning' withIcon text='Aucune couche configurée. Choisissez les couches éditables dans les paramètres du widget.' />
      </div>
    )
  }

  /** Consigne modifiable dans l'éditeur (texte vide = masquée) */
  const hint = (key: TextKey, style?: React.CSSProperties) => {
    const text = (cfg as any)[key] ?? DEFAULT_TEXTS[key]
    return text && String(text).trim() ? <div className='gr-hint' style={style}>{text}</div> : null
  }

  const menu: { value: string, label: any, on: boolean }[] = [
    { value: 'add', label: 'Ajouter', on: !!cfg.enableAdd },
    { value: 'modify', label: 'Modifier', on: !!cfg.enableModify },
    { value: 'delete', label: 'Supprimer', on: !!cfg.enableDelete },
    { value: 'verify', label: <span>Vérifié<br />Terrain</span>, on: !!cfg.enableVerify }
  ]

  const singleSelector = layersCfg.length > 1
    ? (
      <div className='gr-card'>
        <label className='gr-label' htmlFor='gr-single-layer'>Couche</label>
        <select
          id='gr-single-layer'
          className='gr-input'
          value={singleKey}
          onChange={(e) => chooseSingle(e.target.value)}
        >
          <option value='' disabled>Choisir une couche</option>
          {layersCfg.map(l => <option key={l.key} value={l.key}>{l.title}</option>)}
        </select>
      </div>
      )
    : <div className='gr-hint'>Couche : {layersCfg[0].title}</div>

  const multiSelector = (
    <div className='gr-card'>
      <div className='gr-card-title'>Couches</div>
      {layersCfg.map(l => (
        <Label key={l.key} className='gr-layer'>
          <Checkbox checked={activeKeys.includes(l.key)} onChange={(_e, checked) => toggleLayer(l, checked)} />
          {l.title}
        </Label>
      ))}
    </div>
  )

  const toolToggle = (
    <Seg
      items={[{ value: 'point', label: 'Clic' }, { value: 'rectangle', label: 'Rectangle' }]}
      value={selTool}
      onChange={(v) => setSelTool(v as 'point' | 'rectangle')}
    />
  )

  const singleLayerObj = singleKey ? layerCache.current.get(singleKey) : null
  const singleLc = layersCfg.find(l => l.key === singleKey)
  const snapWarning = snapIssues.length > 0 && (mode === 'add' || mode === 'modify')
    ? <div className='gr-hint'>⚠ Accrochage indisponible sur : {snapIssues.join(', ')}.</div>
    : null
  const addFields: any[] = mode === 'add' && singleLayerObj && draft ? formFieldList(singleLayerObj, singleLc, 'add') : []
  const attrFields: any[] = mode === 'modify' && singleLayerObj && editAttr ? formFieldList(singleLayerObj, singleLc, 'edit') : []

  const noBackupLayers = mode === 'delete' ? currentLcs().filter(l => !l.backupUrl) : []

  return (
    <div css={rootStyle}>
      {mapComponent}

      <Seg
        className='gr-tabs'
        items={menu.filter(x => x.on).map(x => ({ value: x.value, label: x.label }))}
        value={mode || ''}
        onChange={(v) => switchMode(v as Mode)}
        variants={{ add: 'add', modify: 'modify', delete: 'delete', verify: 'verify' }}
        icons={{
          add: <ActionIcon kind='add' />,
          modify: <ActionIcon kind='modify' />,
          delete: <ActionIcon kind='delete' />,
          verify: <VerifiedBadge />
        }}
        extra={(
          <button type='button' className='gr-tab gr-tab--quit' disabled={!mode} onClick={requestQuit}>
            <span className='gr-tab-label'>Quitter</span>
            <QuitIcon />
          </button>
        )}
      />

      {confirmQuit && (
        <div className='gr-confirm gr-confirm--warn'>
          <div>Des modifications non enregistrées seront perdues. Quitter quand même ?</div>
          <div className='gr-actions'>
            <Btn variant='danger' onClick={doQuit}>Quitter</Btn>
            <Btn onClick={() => setConfirmQuit(false)}>Rester</Btn>
          </div>
        </div>
      )}

      {workEnabled && (
        <div className='gr-work'>
          <div className='gr-work-head'>
            <span className='gr-work-title'>Symbologie de travail</span>
            <button
              type='button'
              role='switch'
              aria-checked={workSym}
              aria-label='Symbologie de travail'
              className={`gr-switch${workSym ? ' is-on' : ''}`}
              onClick={() => setWorkSym(v => !v)}
            >
              <span className='gr-switch-text'>{workSym ? 'OUI' : 'NON'}</span>
              <span className='gr-switch-knob' />
            </button>
          </div>
          {workSym && !workInRange && (
            <div className='gr-hint'>
              Symbologie masquée à cette échelle, comme les couches d’origine : zoomez pour l’afficher.
            </div>
          )}
          {workSym && (
            <div className='gr-work-legend'>
              <span>
                <svg width='36' height='18' viewBox='0 0 36 18' aria-hidden='true'>
                  <line x1='3' y1='9' x2='33' y2='9' stroke='#facc15' strokeWidth='3' strokeLinecap='round' />
                  <path d='M14 5l8 8M22 5L14 13' fill='none' stroke='#dc2626' strokeWidth='2.4' strokeLinecap='round' />
                </svg>
                À supprimer
              </span>
              <span>
                <svg width='36' height='18' viewBox='0 0 36 18' aria-hidden='true'>
                  <line x1='3' y1='9' x2='33' y2='9' stroke='#43b02a' strokeWidth='2.5' strokeLinecap='round' />
                  <circle cx='18' cy='9' r='6.5' fill='#1d9bf0' stroke='#fff' strokeWidth='1.2' />
                  <path d='M14.9 9.2l2.1 2.1 4-4.4' fill='none' stroke='#fff' strokeWidth='1.7' strokeLinecap='round' strokeLinejoin='round' />
                </svg>
                Certifié terrain
              </span>
              <span>
                <svg width='36' height='18' viewBox='0 0 36 18' aria-hidden='true'>
                  <line x1='3' y1='9' x2='33' y2='9' stroke='#43b02a' strokeWidth='2.5' strokeLinecap='round' />
                  <circle cx='18' cy='9' r='6.5' fill='#1d9bf0' stroke='#fff' strokeWidth='1.2' />
                  <path d='M18 5.8v6.4M14.8 9h6.4' fill='none' stroke='#fff' strokeWidth='1.7' strokeLinecap='round' />
                </svg>
                Ajouté
              </span>
            </div>
          )}
        </div>
      )}

      {!mode && hint('txtMenu')}

      {/* ------------------------------- Ajouter ------------------------------- */}
      {mode === 'add' && (
        <div>
          {singleSelector}
          {snapWarning}
          {!draft && (
            <div>
              {hint('txtAddLayer')}
              <Btn variant='primary' block disabled={!singleKey || busy || drawing} onClick={startDraw}>
                Dessiner sur la carte
              </Btn>
              {drawing && hint(
                layersCfg.find(l => l.key === singleKey)?.geometryType === 'point' ? 'txtAddDrawPoint' : 'txtAddDrawLine',
                { marginTop: 8 }
              )}
            </div>
          )}
          {draft && (
            <div className='gr-card'>
              <div className='gr-card-title'>Nouvelle entité</div>
              {hint('txtAddForm')}
              {renderForm(addFields, singleLc)}
              <div className='gr-actions'>
                <Btn variant='success' disabled={busy} onClick={saveAdd}>Sauvegarder</Btn>
                <Btn disabled={busy} onClick={cancelDraft}>Annuler</Btn>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ------------------------------- Modifier ------------------------------- */}
      {mode === 'modify' && (
        <div>
          {singleSelector}
          {snapWarning}
          {modifyKinds.length > 1 && (
            <Seg
              items={[{ value: 'geometry', label: 'Tracé' }, { value: 'attributes', label: 'Attributs' }]}
              value={modifyKind}
              onChange={(v) => switchModifyKind(v as ModifyKind)}
            />
          )}

          {modifyKind === 'geometry' && (
            <div>
              {!editing && hint('txtModifyGeometryPick')}
              {editing && (
                <div className='gr-card'>
                  <div className='gr-card-title'>Modification du tracé</div>
                  {hint('txtModifyGeometryEdit')}
                  <div className='gr-actions'>
                    <Btn variant='success' disabled={busy || !editing.dirty} onClick={saveModify}>Sauvegarder</Btn>
                    <Btn disabled={busy} onClick={stopModify}>Annuler</Btn>
                  </div>
                </div>
              )}
            </div>
          )}

          {modifyKind === 'attributes' && (
            <div>
              {!editAttr && hint('txtModifyAttrPick')}
              {editAttr && (
                <div className='gr-card'>
                  <div className='gr-card-title'>Attributs (OBJECTID {editAttr.oid})</div>
                  {hint('txtModifyAttrForm')}
                  {renderForm(attrFields, singleLc)}
                  <div className='gr-actions'>
                    <Btn variant='success' disabled={busy} onClick={saveModifyAttrs}>Sauvegarder</Btn>
                    <Btn disabled={busy} onClick={stopModifyAttrs}>Annuler</Btn>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ------------------------------- Supprimer ------------------------------- */}
      {mode === 'delete' && (
        <div>
          {multiSelector}
          {toolToggle}
          {hint('txtDelete')}
          {noBackupLayers.length > 0 && (
            <Alert
              type='info'
              withIcon
              className='mb-2'
              text={`Pas de couche de sauvegarde pour : ${noBackupLayers.map(l => l.title).join(', ')}. Les doublons de ces couches seront supprimés définitivement.`}
            />
          )}
          {doublonCount !== null && (
            <div className='gr-stat gr-stat--danger'>
              <span className='gr-stat-num'>{doublonCount}</span>
              <span>entité(s) en doublon dans les couches sélectionnées</span>
            </div>
          )}
          {!confirmDelete && (
            <Btn variant='danger' block disabled={busy || !doublonCount} onClick={() => setConfirmDelete(true)}>
              Supprimer les doublons
            </Btn>
          )}
          {confirmDelete && (
            <div className='gr-confirm'>
              <div>{(cfg.confirmDeleteMessage || '').replace('{n}', String(doublonCount ?? 0))}</div>
              {noBackupLayers.length > 0 && (
                <div style={{ marginTop: 8, fontWeight: 600 }}>
                  Aucune sauvegarde ne sera créée pour : {noBackupLayers.map(l => l.title).join(', ')}. Suppression définitive.
                </div>
              )}
              <div className='gr-actions'>
                <Btn variant='danger' disabled={busy} onClick={runDelete}>Confirmer</Btn>
                <Btn disabled={busy} onClick={() => setConfirmDelete(false)}>Annuler</Btn>
              </div>
            </div>
          )}
        </div>
      )}

      {/* -------------------------------- Vérifié -------------------------------- */}
      {mode === 'verify' && (
        <div>
          {multiSelector}
          {toolToggle}
          {hint('txtVerify')}
          <div className='gr-stat'>
            <span className='gr-stat-num'>{verifCount}</span>
            <span>entité(s) sélectionnée(s)</span>
          </div>
          <Btn variant='blue' block disabled={busy || !verifCount} onClick={() => applyStatut(true)}>
            Marquer « Vérifié terrain »
          </Btn>
          <div className='gr-actions'>
            <Btn disabled={busy || !verifCount} onClick={() => applyStatut(false)}>Remettre « Non vérifié »</Btn>
            <Btn disabled={busy || !verifCount} onClick={clearVerif}>Vider la sélection</Btn>
          </div>
        </div>
      )}

      {msg && <Alert className='mt-3' type={msg.type} withIcon text={msg.text} closable onClose={() => setMsg(null)} />}
    </div>
  )
}
