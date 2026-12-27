import {
  Atom,
  ChevronDown,
  ChevronsDownUp,
  ChevronsUpDown,
  ChevronUp,
  Code2,
  Crosshair,
  Database,
  ExternalLink,
  FileDiff,
  FlaskConical,
  Folder,
  GripHorizontal,
  Layers,
  GitBranch,
  LayoutDashboard,
  Maximize2,
  Minimize2,
  PanelRightClose,
  PanelRightOpen,
  Scan,
  Minus,
  Package,
  Plus,
  Server,
  Settings,
  ShieldAlert,
  X,
  type IconComponent,
} from '../icons';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { api, type AnalysisReport, type ImpactGraphEdge, type ImpactGraphNode } from '../api';
import { layerOf, type Layer } from '@ratel-dev/core/layers';
import { baseName, STATUS_TITLE } from '../format';
import { perLocale, plural, t, tr } from '../i18n';
import { riskTitle } from '../risk-text';

/* ═════════════ what each icon means ═════════════ */

export type Category = Layer;

export const CATEGORY = perLocale<Record<Category, { label: string; meaning: string; icon: IconComponent }>>(() => ({
  code: { label: t('Code'), meaning: t('Source file'), icon: Code2 },
  module: { label: t('Modules'), meaning: t('Module or context'), icon: Atom },
  data: { label: t('Data'), meaning: t('Data and data services'), icon: Database },
  server: { label: t('Services'), meaning: t('Routes, services and infrastructure'), icon: Server },
  ui: { label: t('Interface'), meaning: t('UI component'), icon: LayoutDashboard },
  test: { label: t('Tests'), meaning: t('Tests'), icon: FlaskConical },
  config: { label: t('Config'), meaning: t('Configuration'), icon: Settings },
  package: { label: t('Packages'), meaning: t('External dependency'), icon: Package },
}));

/** Same classification as the architecture view: it lives in the core. */
export function categoryOf(n: Pick<ImpactGraphNode, 'path' | 'isTest' | 'kind'>): Category {
  return layerOf(n.path, n);
}

export const displayName = (n: { path: string; kind?: ImpactGraphNode['kind'] }) => (n.kind === 'package' || n.path.startsWith('npm:') ? n.path.slice(4) : baseName(n.path));

/* ═════════════ states and relations ═════════════ */

type State = ImpactGraphNode['state'];
type Relation = ImpactGraphEdge['relation'];

export const STATE_LABEL = perLocale<Record<State, string>>(() => ({
  changed: t('Changed'),
  related: t('Dependency'),
  ok: t('No impact'),
  attention: t('Potential impact'),
  broken: t('Broken'),
}));

const STATE_LONG = perLocale<Record<State, string>>(() => ({
  changed: t('Changed'),
  related: t('Dependency'),
  ok: t('Dependent with no impact found'),
  attention: t('Potential impact'),
  broken: t('Breakage found'),
}));

const RELATION_LABEL = perLocale<Record<Relation, string>>(() => ({
  dependency: t('Dependency'),
  dependent: t('Dependent'),
  potential: t('Potential impact'),
  broken: t('Breakage found'),
  unknown: t('Undetermined relation'),
}));

const STATE_RANK: Record<State, number> = { changed: 0, related: 0, ok: 0, attention: 1, broken: 2 };
const REL_RANK: Record<Relation, number> = { dependent: 0, dependency: 0, unknown: 1, potential: 2, broken: 3 };

export function worstState(nodes: ImpactGraphNode[]): State {
  if (nodes.every((n) => n.state === 'related')) return 'related';
  if (nodes.every((n) => n.state === 'changed')) return 'changed';
  return nodes.reduce<State>((w, n) => (STATE_RANK[n.state] > STATE_RANK[w] ? n.state : w), 'ok');
}

function pillText(n: ImpactGraphNode): string {
  if (n.kind === 'package' && n.isNew) return t('New package');
  if (n.role === 'changed') return n.status === 'added' ? t('New') : n.status === 'deleted' ? t('Deleted') : t('Changed');
  return STATE_LABEL()[n.state];
}

/* ═════════════ layout: a mind map around the change ═════════════ */

const W = 206;
const H = 58;
const GAP_X = 92;
const GAP_Y = 16;
const SUB_GAP = 28;
const HEAD = 36;
const FPAD = 10;
const TITLE_H = 34;
/** Above this many changed files they are grouped by area (package / folder). */
const AREA_THRESHOLD = 8;
/** An area larger than this is split one folder deeper. */
const AREA_MAX = 12;

interface Group {
  id: string;
  category: Category;
  /** Set for groups of changed files: the folder they live in. */
  area?: string;
  members: ImpactGraphNode[];
  expanded: boolean;
  state: State;
}

interface Box {
  id: string;
  col: number;
  x: number;
  y: number;
  w: number;
  h: number;
  file?: ImpactGraphNode;
  group?: Group;
}

interface DisplayEdge {
  id: string;
  from: string;
  to: string;
  relation: Relation;
  edges: ImpactGraphEdge[];
  /** Both ends are changed files: shown faintly unless in focus. */
  inner: boolean;
}

/** Dependencies and tests on the left of the change, dependents on the right, farther levels farther out. */
function sideColumn(n: ImpactGraphNode): number {
  if (n.role === 'changed') return 0;
  if (n.role === 'dependency' || n.isTest) return -1;
  return Math.min(n.distance, 3);
}

const COLUMN_TITLE = perLocale<Record<number, string>>(() => ({
  [-1]: t('Used by the change'),
  0: t('Changed'),
  1: t('Direct dependents'),
  2: t('Dependents · level 2'),
  3: t('Level 3 or more'),
}));

const MONOREPO_ROOT = new Set(['packages', 'apps', 'libs', 'services', 'modules']);

function areaLabel(path: string, extra: number): string {
  const segs = path.split('/').slice(0, -1).filter((x) => x !== 'src');
  const base = MONOREPO_ROOT.has(segs[0] ?? '') ? segs.slice(1, 2 + extra) : segs.slice(0, 1 + extra);
  return base.join('/') || 'root';
}

/** Changed file → area, only when there are enough changed files to need grouping. */
function computeAreas(nodes: ImpactGraphNode[]): Map<string, string> {
  const changed = nodes.filter((n) => n.role === 'changed');
  const out = new Map<string, string>();
  if (changed.length <= AREA_THRESHOLD) return out;
  const count = new Map<string, number>();
  for (const n of changed) {
    const a = areaLabel(n.path, 0);
    out.set(n.path, a);
    count.set(a, (count.get(a) ?? 0) + 1);
  }
  for (const n of changed) if ((count.get(out.get(n.path)!) ?? 0) > AREA_MAX) out.set(n.path, areaLabel(n.path, 1));
  return out;
}

const groupIdOf = (n: ImpactGraphNode, areas: Map<string, string>) => {
  const area = areas.get(n.path);
  return area ? `group:0:area:${area}` : `group:${sideColumn(n)}:${categoryOf(n)}`;
};

function mostCommon<T>(list: T[]): T {
  const m = new Map<T, number>();
  for (const x of list) m.set(x, (m.get(x) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1])[0]![0];
}

function buildDisplay(nodes: ImpactGraphNode[], edges: ImpactGraphEdge[], expanded: Set<string>, areas: Map<string, string>) {
  const groups = new Map<string, Group>();
  const displayOf = new Map<string, string>();
  for (const n of nodes) {
    if (n.role === 'changed' && !areas.has(n.path)) {
      displayOf.set(n.path, n.path);
      continue;
    }
    const id = groupIdOf(n, areas);
    const area = areas.get(n.path);
    const g = groups.get(id) ?? { id, category: categoryOf(n), ...(area ? { area } : {}), members: [], expanded: expanded.has(id), state: 'ok' as State };
    g.members.push(n);
    groups.set(id, g);
  }
  for (const g of groups.values()) {
    g.members.sort((a, b) => STATE_RANK[b.state] - STATE_RANK[a.state] || a.path.localeCompare(b.path));
    g.state = worstState(g.members);
    if (g.area) g.category = mostCommon(g.members.map(categoryOf));
    if (g.members.length === 1) g.expanded = true;
    for (const m of g.members) displayOf.set(m.path, g.expanded ? m.path : g.id);
  }
  const roleOf = new Map(nodes.map((n) => [n.path, n.role]));
  const agg = new Map<string, DisplayEdge>();
  for (const e of edges) {
    const from = displayOf.get(e.from);
    const to = displayOf.get(e.to);
    if (!from || !to || from === to) continue;
    const id = `${from}→${to}`;
    const inner = roleOf.get(e.from) === 'changed' && roleOf.get(e.to) === 'changed';
    const cur = agg.get(id) ?? { id, from, to, relation: e.relation, edges: [], inner };
    cur.edges.push(e);
    if (REL_RANK[e.relation] > REL_RANK[cur.relation]) cur.relation = e.relation;
    agg.set(id, cur);
  }
  return { groups, displayOf, edges: [...agg.values()] };
}

/** Members of an open group are laid out in a grid when there are many. */
const groupCols = (n: number) => (n > 6 ? Math.min(3, Math.ceil(n / 6)) : 1);

function layout(nodes: ImpactGraphNode[], display: ReturnType<typeof buildDisplay>) {
  type Item = { ids: string[]; key: string; file?: ImpactGraphNode; group?: Group };
  const cols = new Map<number, Item[]>();
  const push = (c: number, it: Item) => cols.set(c, [...(cols.get(c) ?? []), it]);
  const grouped = new Set([...display.groups.values()].flatMap((g) => g.members.map((m) => m.path)));
  for (const n of nodes) if (n.role === 'changed' && !grouped.has(n.path)) push(0, { ids: [n.path], key: n.path, file: n });
  for (const g of display.groups.values()) {
    const c = sideColumn(g.members[0]!);
    if (g.members.length === 1) push(c, { ids: [g.members[0]!.path], key: g.members[0]!.path, file: g.members[0]! });
    else push(c, { ids: g.expanded ? g.members.map((m) => m.path) : [g.id], key: g.id, group: g });
  }
  const neighbours = new Map<string, string[]>();
  for (const e of display.edges) {
    neighbours.set(e.from, [...(neighbours.get(e.from) ?? []), e.to]);
    neighbours.set(e.to, [...(neighbours.get(e.to) ?? []), e.from]);
  }
  const colIds = [...cols.keys()].sort((a, b) => a - b);
  const row = new Map<string, number>();
  for (const c of [0, 1, 2, 3, -1].filter((c) => cols.has(c))) {
    const list = cols.get(c)!;
    const score = (it: Item) => {
      const rows = it.ids.flatMap((id) => neighbours.get(id) ?? []).map((p) => row.get(p)).filter((r): r is number => r !== undefined);
      return rows.length ? rows.reduce((a, b) => a + b, 0) / rows.length : Number.MAX_SAFE_INTEGER;
    };
    if (c === 0) list.sort((a, b) => (b.ids.length > 1 ? 1 : 0) - (a.ids.length > 1 ? 1 : 0) || a.key.localeCompare(b.key));
    else list.sort((a, b) => score(a) - score(b) || a.key.localeCompare(b.key));
    let r = 0;
    for (const it of list) for (const id of it.ids) row.set(id, r++);
  }

  const sizeOf = (it: Item) => {
    if (!it.group?.expanded) return { w: W, h: H };
    const n = it.group.members.length;
    const gc = groupCols(n);
    return { w: gc * W + (gc - 1) * 16, h: HEAD + Math.ceil(n / gc) * (H + 10) - 10 + FPAD * 2 };
  };

  // A tall column wraps into side-by-side sub-columns instead of growing forever.
  type Sub = { items: Item[]; w: number; h: number };
  const bands = new Map<number, { subs: Sub[]; w: number; h: number }>();
  for (const c of colIds) {
    const list = cols.get(c)!;
    const sizes = list.map(sizeOf);
    const rows = Math.max(5, Math.ceil(Math.sqrt(list.length * 1.5)));
    const target = Math.max(...sizes.map((z) => z.h), rows * H + (rows - 1) * GAP_Y);
    const subs: Sub[] = [];
    let cur: Sub = { items: [], w: 0, h: 0 };
    list.forEach((it, i) => {
      const z = sizes[i]!;
      const nextH = cur.items.length ? cur.h + GAP_Y + z.h : z.h;
      if (cur.items.length && nextH > target) {
        subs.push(cur);
        cur = { items: [], w: 0, h: 0 };
      }
      cur.h = cur.items.length ? cur.h + GAP_Y + z.h : z.h;
      cur.w = Math.max(cur.w, z.w);
      cur.items.push(it);
    });
    if (cur.items.length) subs.push(cur);
    bands.set(c, { subs, w: subs.reduce((a, s) => a + s.w, 0) + (subs.length - 1) * SUB_GAP, h: Math.max(...subs.map((s) => s.h)) });
  }
  const height = Math.max(...[...bands.values()].map((b) => b.h));

  const boxes = new Map<string, Box>();
  const titles: { col: number; x: number; y: number; w: number }[] = [];
  let x = 0;
  for (const c of colIds) {
    const band = bands.get(c)!;
    const top = TITLE_H + (height - band.h) / 2;
    titles.push({ col: c, x, y: top - 14, w: band.w });
    let sx = x;
    for (const sub of band.subs) {
      let y = top + (band.h - sub.h) / 2;
      for (const it of sub.items) {
        const z = sizeOf(it);
        if (it.file) boxes.set(it.file.path, { id: it.file.path, col: c, x: sx, y, w: W, h: H, file: it.file });
        else if (it.group) {
          boxes.set(it.group.id, { id: it.group.id, col: c, x: sx, y, w: z.w, h: z.h, group: it.group });
          if (it.group.expanded) {
            const gc = groupCols(it.group.members.length);
            it.group.members.forEach((m, i) =>
              boxes.set(m.path, { id: m.path, col: c, x: sx + (i % gc) * (W + 16), y: y + FPAD + HEAD + Math.floor(i / gc) * (H + 10), w: W, h: H, file: m }),
            );
          }
        }
        y += z.h + GAP_Y;
      }
      sx += sub.w + SUB_GAP;
    }
    x += band.w + GAP_X;
  }
  return { boxes, titles, width: Math.max(W, x - GAP_X), height: height + TITLE_H };
}

function edgePath(a: Box, b: Box): { d: string; p1: [number, number]; p2: [number, number] } {
  const ya = a.y + H / 2;
  const yb = b.y + H / 2;
  if (Math.abs(a.x - b.x) < W) {
    const left = a.col < 0;
    const x = left ? Math.min(a.x, b.x) : Math.max(a.x, b.x) + W;
    const bulge = (left ? -1 : 1) * (34 + Math.min(40, Math.abs(yb - ya) / 4));
    return { d: `M${x},${ya} C${x + bulge},${ya} ${x + bulge},${yb} ${x},${yb}`, p1: [x, ya], p2: [x, yb] };
  }
  const [l, yl, r, yr] = a.x < b.x ? [a, ya, b, yb] : [b, yb, a, ya];
  const x1 = l.x + W;
  const x2 = r.x;
  const mx = (x1 + x2) / 2;
  return { d: `M${x1},${yl} C${mx},${yl} ${mx},${yr} ${x2},${yr}`, p1: [x1, yl], p2: [x2, yr] };
}

const pillWidth = (text: string) => Math.round(text.length * 6 + 18);

function Tile({ category, x, y, size = 36, icon: Override }: { category: Category; x: number; y: number; size?: number; icon?: IconComponent }) {
  const Icon = Override ?? CATEGORY()[category].icon;
  const icon = Math.round(size / 2);
  return (
    <g transform={`translate(${x},${y})`}>
      <rect className="tile" width={size} height={size} rx={size / 4} />
      <Icon x={(size - icon) / 2} y={(size - icon) / 2} width={icon} height={icon} className="tile-ic" />
    </g>
  );
}

const PILL_MAX = W - 57 - 30;

function Pill({ x, y, text: raw }: { x: number; y: number; text: string }) {
  const text = pillWidth(raw) > PILL_MAX ? truncate(raw, Math.floor((PILL_MAX - 18) / 6)) : raw;
  const w = pillWidth(text);
  return (
    <g transform={`translate(${x},${y})`} className="pill">
      <rect width={w} height={18} rx={9} />
      <text x={w / 2} y={12.6} textAnchor="middle">
        {text}
      </text>
    </g>
  );
}

const PANEL_KEY = 'ratel-map-panel';
const PANEL_W = 380;
const PANEL_GAP = 12;

const truncate = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/* ═════════════ component ═════════════ */

export type MapSelection = { kind: 'node'; path: string } | { kind: 'edge'; from: string; to: string } | { kind: 'group'; id: string; members: string[] } | undefined;

interface Props {
  report: AnalysisReport;
  selection: MapSelection;
  onSelect(s: MapSelection): void;
  /** Opens the file's diff inside Ratel. */
  onOpenDiff(file: string, line?: number): void;
  large?: boolean;
}

export function ImpactMap({ report, selection, onSelect, onOpenDiff, large = false }: Props) {
  const graph = report.graph;
  const total = graph?.nodes.length ?? 0;
  const [depth, setDepth] = useState<number>(() => (large || total <= 30 ? 99 : 2));
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const seenPaths = useRef<Set<string> | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 600, h: 360 });
  const [tf, setT] = useState({ x: 0, y: 0, k: 1 });
  const [panning, setPanning] = useState(false);
  const [showIcons, setShowIcons] = useState(false);
  const [full, setFull] = useState(false);
  /** The details panel on the right: shown when something is selected, unless the user hid it. */
  const [panelOpen, setPanelOpen] = useState(() => {
    try {
      return localStorage.getItem(PANEL_KEY) !== 'hidden';
    } catch {
      return true;
    }
  });
  const togglePanel = (open: boolean) => {
    setPanelOpen(open);
    try {
      localStorage.setItem(PANEL_KEY, open ? 'shown' : 'hidden');
    } catch {
      /* preference only */
    }
  };

  // Full screen: Esc leaves it; the page behind does not scroll.
  useEffect(() => {
    if (!full) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setFull(false);
    window.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
    };
  }, [full]);
  const drag = useRef<{ x: number; y: number; tx: number; ty: number; moved: boolean } | null>(null);

  // Progressive monitoring: files that just appeared on the map are highlighted for a few seconds.
  useEffect(() => {
    if (!graph) return;
    const now = new Set(graph.nodes.map((n) => n.path));
    const prev = seenPaths.current;
    seenPaths.current = now;
    if (!prev) return;
    const added = [...now].filter((p) => !prev.has(p));
    if (!added.length) return;
    setFresh(new Set(added));
    const timer = setTimeout(() => setFresh(new Set()), 6000);
    return () => clearTimeout(timer);
  }, [report.fingerprint]);

  const visible = useMemo(() => {
    if (!graph) return { nodes: [], edges: [] };
    const nodes = graph.nodes.filter((n) => {
      if (n.role !== 'dependent') return true;
      if (n.distance > depth) return false;
      return !(n.via ?? []).slice(0, -1).some((p) => collapsed.has(p));
    });
    const keep = new Set(nodes.map((n) => n.path));
    return { nodes, edges: graph.edges.filter((e) => keep.has(e.from) && keep.has(e.to)) };
  }, [graph, depth, collapsed]);

  const areas = useMemo(() => computeAreas(visible.nodes), [visible.nodes]);

  // Selecting a file inside a closed group opens the group.
  useEffect(() => {
    if (selection?.kind !== 'node' || !graph) return;
    const n = graph.nodes.find((x) => x.path === selection.path);
    if (!n || (n.role === 'changed' && !areas.has(n.path))) return;
    const id = groupIdOf(n, areas);
    if (!expanded.has(id)) setExpanded((cur) => new Set(cur).add(id));
  }, [selection]);

  const display = useMemo(() => buildDisplay(visible.nodes, visible.edges, expanded, areas), [visible, expanded, areas]);
  const lay = useMemo(() => layout(visible.nodes, display), [visible.nodes, display]);
  const groupCount = [...display.groups.values()].filter((g) => g.members.length > 1).length;
  const anyClosed = [...display.groups.values()].some((g) => g.members.length > 1 && !g.expanded);

  const risky = useMemo(
    () => new Set(report.risks.filter((r) => r.severity === 'critical' || r.severity === 'high' || r.severity === 'medium').flatMap((r) => [...r.files, ...r.evidence.flatMap((e) => (e.file ? [e.file] : []))])),
    [report.risks],
  );

  const hiddenUnder = useMemo(() => {
    const m = new Map<string, number>();
    if (!graph) return m;
    for (const p of collapsed) m.set(p, graph.nodes.filter((n) => n.role === 'dependent' && (n.via ?? []).slice(0, -1).includes(p)).length);
    return m;
  }, [graph, collapsed]);

  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => entry && setSize({ w: entry.contentRect.width, h: entry.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [full, !graph?.nodes.length]);

  const fit = () => {
    const bw = lay.width + 80;
    const bh = lay.height + 80;
    const k = Math.min(1.1, Math.max(0.3, Math.min(size.w / bw, size.h / bh)));
    setT({ k, x: (size.w - lay.width * k) / 2, y: (size.h - lay.height * k) / 2 });
  };
  const layoutKey = `${[...lay.boxes.keys()].join('|')}`;
  useEffect(fit, [layoutKey, size.w, size.h]);

  const sideShown = !!selection && panelOpen;
  const panelW = Math.min(PANEL_W, Math.max(300, Math.round(size.w * 0.42)));
  // The floating panel can be dragged by its header; the offset is from its home in the top-right corner.
  const [pos, setPos] = useState({ dx: 0, dy: 0 });
  const panelDrag = useRef<{ x: number; y: number; dx: number; dy: number } | null>(null);
  const clampPos = (dx: number, dy: number) => ({
    dx: Math.min(0, Math.max(-(size.w - panelW - PANEL_GAP * 2), dx)),
    dy: Math.max(0, Math.min(size.h - 160, dy)),
  });
  const panelLeft = size.w - PANEL_GAP - panelW + pos.dx;
  /** Width of the map not covered by the details panel (only when it sits on the right half). */
  const visibleW = sideShown && panelLeft > size.w / 2 ? Math.max(200, panelLeft - 8) : size.w;

  const centreOn = (id: string) => {
    const b = lay.boxes.get(id);
    if (!b) return;
    setT((cur) => {
      const k = Math.max(cur.k, 0.9);
      return { k, x: visibleW / 2 - (b.x + b.w / 2) * k, y: size.h / 2 - (b.y + b.h / 2) * k };
    });
  };

  // Keep the selected item in view when the panel opens over the right side of the map.
  const selectedId = !selection ? undefined : selection.kind === 'group' ? selection.id : selection.kind === 'node' ? (display.displayOf.get(selection.path) ?? selection.path) : (display.displayOf.get(selection.from) ?? selection.from);
  useEffect(() => {
    if (!selectedId) return;
    const b = lay.boxes.get(selectedId);
    if (!b) return;
    setT((cur) => {
      const left = b.x * cur.k + cur.x;
      const right = (b.x + b.w) * cur.k + cur.x;
      if (right > visibleW - 24) return { ...cur, x: cur.x - (right - (visibleW - 40)) };
      if (left < 16) return { ...cur, x: cur.x + (24 - left) };
      return cur;
    });
  }, [selectedId, visibleW]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const px = e.clientX - r.left;
      const py = e.clientY - r.top;
      setT((cur) => {
        const k = Math.min(2.5, Math.max(0.25, cur.k * Math.exp(-e.deltaY * 0.01)));
        return { k, x: px - ((px - cur.x) * k) / cur.k, y: py - ((py - cur.y) * k) / cur.k };
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [full, !graph?.nodes.length]);

  const zoom = (f: number) =>
    setT((cur) => {
      const k = Math.min(2.5, Math.max(0.25, cur.k * f));
      const cx = size.w / 2;
      const cy = size.h / 2;
      return { k, x: cx - ((cx - cur.x) * k) / cur.k, y: cy - ((cy - cur.y) * k) / cur.k };
    });

  const onPointerDown = (e: ReactPointerEvent) => {
    if ((e.target as Element).closest('[data-hit], .mm-side, .mm-side-tab, .map-tools')) return;
    drag.current = { x: e.clientX, y: e.clientY, tx: tf.x, ty: tf.y, moved: false };
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.abs(dx) + Math.abs(dy) > 3) {
      d.moved = true;
      setPanning(true);
    }
    if (d.moved) setT((cur) => ({ ...cur, x: d.tx + dx, y: d.ty + dy }));
  };
  const onPointerUp = () => {
    if (drag.current && !drag.current.moved) onSelect(undefined);
    drag.current = null;
    setPanning(false);
  };

  const toggleGroup = (g: Group) => {
    setExpanded((cur) => {
      const next = new Set(cur);
      if (next.has(g.id)) next.delete(g.id);
      else next.add(g.id);
      return next;
    });
    onSelect(g.expanded ? undefined : { kind: 'group', id: g.id, members: g.members.map((m) => m.path) });
  };

  const toggleBranch = (path: string) =>
    setCollapsed((cur) => {
      const next = new Set(cur);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  const focus = useMemo(() => {
    if (!selection) return undefined;
    const nodes = new Set<string>();
    const edges = new Set<string>();
    const d = (p: string) => display.displayOf.get(p) ?? p;
    if (selection.kind === 'edge') {
      nodes.add(d(selection.from)).add(d(selection.to));
      edges.add(`${d(selection.from)}→${d(selection.to)}`);
      return { nodes, edges };
    }
    const starts = new Set(selection.kind === 'group' ? [selection.id, ...selection.members.map(d)] : [d(selection.path)]);
    for (const id of starts) nodes.add(id);
    for (const e of display.edges) {
      if (starts.has(e.from) || starts.has(e.to)) {
        nodes.add(e.from).add(e.to);
        edges.add(e.id);
      }
    }
    if (selection.kind === 'node') {
      const chain = (graph?.nodes.find((x) => x.path === selection.path)?.via ?? []).map(d);
      chain.forEach((p, i) => {
        nodes.add(p);
        const next = chain[i + 1];
        if (next) edges.add(`${next}→${p}`).add(`${p}→${next}`);
      });
    }
    return { nodes, edges };
  }, [selection, display, graph]);

  if (!graph) return <div className="map-empty t2 sm">{t('This analysis came from an earlier version without the map. Re-analyse to see it.')}</div>;
  if (!graph.nodes.length) return <div className="map-empty t2 sm">{t('No source file changed: there are no dependencies to map.')}</div>;

  const maxDistance = Math.max(0, ...graph.nodes.map((n) => (n.role === 'dependent' ? n.distance : 0)));
  const boxes = [...lay.boxes.values()];
  const present = new Set(graph.nodes.map((n) => categoryOf(n)));

  const fileCard = (b: Box, n: ImpactGraphNode) => {
    const dim = focus && !focus.nodes.has(b.id);
    const sel = selection?.kind === 'node' && selection.path === n.path;
    const hidden = hiddenUnder.get(n.path);
    const pill = pillText(n);
    const isRisky = risky.has(n.path);
    return (
      <g
        key={b.id}
        className={`mm-node s-${n.state}${dim ? ' dim' : ''}${sel ? ' sel' : ''}${fresh.has(n.path) ? ' fresh' : ''}`}
        style={{ transform: `translate(${b.x}px,${b.y}px)` }}
        data-hit
        role="button"
        tabIndex={0}
        aria-label={`${n.path}: ${STATE_LONG()[n.state]}`}
        onClick={(ev) => {
          ev.stopPropagation();
          onSelect(sel ? undefined : { kind: 'node', path: n.path });
        }}
        onKeyDown={(ev) => (ev.key === 'Enter' || ev.key === ' ') && onSelect({ kind: 'node', path: n.path })}
      >
        <title>{n.path}</title>
        <rect className="card" width={W} height={H} rx={12} />
        <Tile category={categoryOf(n)} x={11} y={(H - 36) / 2} />
        <text className="name" x={57} y={24}>
          {truncate(displayName(n), 18)}
        </text>
        <Pill x={57} y={31} text={pill} />
        {hidden ? (
          <g transform={`translate(${W - 40},${H / 2 - 10})`}>
            <rect className="more" width={30} height={20} rx={10} />
            <text className="more-t" x={15} y={14} textAnchor="middle">
              +{hidden}
            </text>
          </g>
        ) : null}
        {isRisky ? (
          <g transform={`translate(${W - 13},-9)`} className="risk-badge">
            <title>{t('Risk found')}</title>
            <circle cx={9} cy={9} r={11} />
            <ShieldAlert x={2} y={2} width={14} height={14} />
          </g>
        ) : null}
      </g>
    );
  };

  const groupCard = (b: Box, g: Group) => {
    const dim = focus && !focus.nodes.has(b.id) && !(g.expanded && g.members.some((m) => focus.nodes.has(m.path)));
    const sel = selection?.kind === 'group' && selection.id === g.id;
    const label = g.area ?? CATEGORY()[g.category].label;
    const flagged = g.area ? g.members.filter((m) => risky.has(m.path)).length : g.members.filter((m) => m.state === 'broken' || m.state === 'attention').length;
    const icon = g.area ? Folder : undefined;
    const Chevron = g.expanded ? ChevronUp : ChevronDown;
    const isFresh = g.members.some((m) => fresh.has(m.path));
    const onClick = (ev: { stopPropagation(): void }) => {
      ev.stopPropagation();
      toggleGroup(g);
    };
    if (g.expanded) {
      return (
        <g key={b.id} className={`mm-group open s-${g.state}${dim ? ' dim' : ''}${sel ? ' sel' : ''}`} style={{ transform: `translate(${b.x}px,${b.y}px)` }}>
          <rect className="frame" x={-FPAD} y={0} width={b.w + FPAD * 2} height={b.h} rx={14} />
          <g className="head" data-hit role="button" tabIndex={0} aria-expanded aria-label={t('{name}: collapse', { name: label })} onClick={onClick} onKeyDown={(ev) => (ev.key === 'Enter' || ev.key === ' ') && onClick(ev)}>
            <rect className="head-hit" x={-FPAD} y={0} width={b.w + FPAD * 2} height={HEAD + FPAD} rx={14} />
            <Tile category={g.category} x={2} y={FPAD + 2} size={24} icon={icon} />
            <text className="head-t" x={34} y={FPAD + 18}>
              {label} · {g.members.length}
            </text>
            <Chevron x={b.w - 18} y={FPAD + 7} width={14} height={14} className="chev" />
          </g>
        </g>
      );
    }
    const count = g.area ? t('{n} changed', { n: g.members.length }) : plural(g.members.length, '{n} file', '{n} files');
    const pill = flagged && !g.area ? `${count} · ${plural(flagged, '{n} alert', '{n} alerts')}` : count;
    return (
      <g
        key={b.id}
        className={`mm-node mm-group s-${g.state}${dim ? ' dim' : ''}${sel ? ' sel' : ''}${isFresh ? ' fresh' : ''}`}
        style={{ transform: `translate(${b.x}px,${b.y}px)` }}
        data-hit
        role="button"
        tabIndex={0}
        aria-expanded={false}
        aria-label={t('{name}: {n} files. Expand', { name: label, n: g.members.length })}
        onClick={onClick}
        onKeyDown={(ev) => (ev.key === 'Enter' || ev.key === ' ') && onClick(ev)}
      >
        <title>{g.members.map((m) => displayName(m)).join('\n')}</title>
        <rect className="card stack" x={4} y={4} width={W} height={H} rx={12} />
        <rect className="card" width={W} height={H} rx={12} />
        <Tile category={g.category} x={11} y={(H - 36) / 2} icon={icon} />
        <text className="name" x={57} y={24}>
          {truncate(label, 17)}
        </text>
        <Pill x={57} y={31} text={pill} />
        <Chevron x={W - 24} y={H / 2 - 7} width={14} height={14} className="chev" />
        {g.area && flagged ? (
          <g transform={`translate(${W - 22},-10)`} className="risk-badge">
            <title>{plural(flagged, '{n} file with a risk found', '{n} files with a risk found')}</title>
            <rect width={flagged > 9 ? 34 : 28} height={20} rx={10} />
            <ShieldAlert x={5} y={4} width={12} height={12} />
            <text x={19} y={14}>
              {flagged}
            </text>
          </g>
        ) : null}
      </g>
    );
  };

  const view = (
    <div className={`map mm${large ? ' map-large' : ''}${full ? ' map-full' : ''}${sideShown ? ' has-side' : ''}`} role={full ? 'dialog' : undefined} aria-modal={full || undefined} aria-label={full ? t('Full-screen dependency map') : undefined}>
      <div className={`map-canvas${panning ? ' panning' : ''}`} ref={wrapRef} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={() => (drag.current = null)}>
        <svg width={size.w} height={size.h} role="img" aria-label={t('Dependency and impact map')}>
          <defs>
            <pattern id="map-grid" width="24" height="24" patternUnits="userSpaceOnUse" patternTransform={`translate(${tf.x % 24},${tf.y % 24})`}>
              <path d="M24 0H0V24" className="map-gridline" />
            </pattern>
          </defs>
          <rect width="100%" height="100%" fill="url(#map-grid)" />
          <g transform={`translate(${tf.x},${tf.y}) scale(${tf.k})`}>
            {lay.titles.map((ti) => (
              <text key={ti.col} className="mm-col-title" x={ti.x} y={ti.y}>
                {COLUMN_TITLE()[ti.col]}
              </text>
            ))}
            {boxes.filter((b) => b.group?.expanded && b.group.members.length > 1).map((b) => groupCard(b, b.group!))}

            {display.edges.map((e) => {
              const a = lay.boxes.get(e.from);
              const b = lay.boxes.get(e.to);
              if (!a || !b) return null;
              const dim = focus && !focus.edges.has(e.id);
              const single = e.edges.length === 1 ? e.edges[0]! : undefined;
              const sel = selection?.kind === 'edge' && single && selection.from === single.from && selection.to === single.to;
              const { d, p1, p2 } = edgePath(a, b);
              return (
                <g key={e.id} className={`mm-edge r-${e.relation}${e.inner ? ' inner' : ''}${dim ? ' dim' : ''}${focus && !dim ? ' hot' : ''}${sel ? ' sel' : ''}`}>
                  <path d={d} className="line" />
                  {focus && !dim ? <path d={d} className="flow" /> : null}
                  <circle cx={p1[0]} cy={p1[1]} r={3.2} className="end" />
                  <circle cx={p2[0]} cy={p2[1]} r={3.2} className="end" />
                  <path
                    d={d}
                    className="hit"
                    data-hit
                    onClick={(ev) => {
                      ev.stopPropagation();
                      if (single) onSelect({ kind: 'edge', from: single.from, to: single.to });
                      else {
                        const g = a.group ?? b.group;
                        if (g) onSelect({ kind: 'group', id: g.id, members: g.members.map((m) => m.path) });
                      }
                    }}
                  >
                    <title>{single ? `${displayName({ path: single.from })} → ${displayName({ path: single.to })}: ${RELATION_LABEL()[single.relation]}` : plural(e.edges.length, '{n} link', '{n} links')}</title>
                  </path>
                </g>
              );
            })}

            {boxes.map((b) => (b.file ? fileCard(b, b.file) : b.group && !(b.group.expanded && b.group.members.length > 1) ? groupCard(b, b.group) : null))}
          </g>
        </svg>

        <div className="map-tools">
          {maxDistance > 1 ? (
            <div className="segmented seg-xs" role="group" aria-label={t('Dependency levels')}>
              {[1, 2, 99].filter((d) => d === 99 || d < maxDistance).map((d) => (
                <button key={d} type="button" aria-pressed={depth === d} onClick={() => setDepth(d)} title={d === 99 ? t('All levels') : t('Up to level {n}', { n: d })}>
                  {d === 99 ? t('All') : t('Level {n}', { n: d })}
                </button>
              ))}
            </div>
          ) : null}
          {groupCount ? (
            <button type="button" className="map-btn" title={anyClosed ? t('Open all groups') : t('Group again')} onClick={() => (setExpanded(anyClosed ? new Set([...display.groups.keys()]) : new Set()), onSelect(undefined))}>
              {anyClosed ? <ChevronsUpDown size={13} /> : <ChevronsDownUp size={13} />}
              <span className="lbl">{anyClosed ? t('Open groups') : t('Group')}</span>
            </button>
          ) : null}
          <div className="map-zoom">
            <button type="button" onClick={() => zoom(1 / 1.2)} aria-label={t('Zoom out')}>
              <Minus size={14} />
            </button>
            <span className="tnum">{Math.round(tf.k * 100)}%</span>
            <button type="button" onClick={() => zoom(1.2)} aria-label={t('Zoom in')}>
              <Plus size={14} />
            </button>
          </div>
          <button type="button" className="map-btn icon" onClick={fit} aria-label={t('Fit the map to the visible area')} title={t('Fit the map to the visible area')}>
            <Scan size={14} />
          </button>
          <button type="button" className={`map-btn${full ? ' on' : ''}`} onClick={() => setFull((v) => !v)} title={full ? t('Exit full screen (Esc)') : t('View the map full screen')}>
            {full ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            <span className="lbl">{full ? t('Exit') : t('Full screen')}</span>
          </button>
        </div>

        {graph.truncated ? <div className="map-note xs">{plural(graph.truncated, '{n} more distant item hidden', '{n} more distant items hidden')}</div> : null}

        {selection && panelOpen ? (
          <aside
            className="mm-side"
            style={{ width: panelW, top: PANEL_GAP + pos.dy, right: PANEL_GAP - pos.dx, maxHeight: size.h - PANEL_GAP * 2 - pos.dy }}
            onPointerDown={(e) => e.stopPropagation()}
            aria-label={t('Selection details')}
          >
            <div
              className="mm-side-bar"
              title={t('Drag to move · double-click to dock it back')}
              onDoubleClick={() => setPos({ dx: 0, dy: 0 })}
              onPointerDown={(e) => {
                if ((e.target as Element).closest('button')) return;
                panelDrag.current = { x: e.clientX, y: e.clientY, dx: pos.dx, dy: pos.dy };
                (e.currentTarget as Element).setPointerCapture(e.pointerId);
              }}
              onPointerMove={(e) => {
                const d = panelDrag.current;
                if (d) setPos(clampPos(d.dx + e.clientX - d.x, d.dy + e.clientY - d.y));
              }}
              onPointerUp={() => (panelDrag.current = null)}
              onPointerCancel={() => (panelDrag.current = null)}
            >
              <span className="mm-side-title">
                <GripHorizontal size={14} /> {t('Details')}
              </span>
              <button type="button" className="btn btn-ghost btn-icon btn-sm" onClick={() => togglePanel(false)} title={t('Hide panel')} aria-label={t('Hide panel')}>
                <PanelRightClose size={15} />
              </button>
            </div>
            <div className="mm-side-body">
              <MapDetail
                report={report}
                selection={selection}
                onClose={() => onSelect(undefined)}
                onSelect={onSelect}
                onOpenDiff={onOpenDiff}
                onCentre={() => selectedId && centreOn(selectedId)}
                branch={
                  selection.kind === 'node' && graph.nodes.some((n) => n.role === 'dependent' && (n.via ?? []).slice(0, -1).includes(selection.path))
                    ? { collapsed: collapsed.has(selection.path), toggle: () => toggleBranch(selection.path) }
                    : undefined
                }
              />
            </div>
          </aside>
        ) : null}
        {selection && !panelOpen ? (
          <button type="button" className="mm-side-tab" onClick={() => togglePanel(true)} onPointerDown={(e) => e.stopPropagation()} title={t('Show details')}>
            <PanelRightOpen size={15} />
            <span>{t('Details')}</span>
          </button>
        ) : null}
      </div>

      <div className="map-legend">
        {(['changed', 'related', 'ok', 'attention', 'broken'] as State[]).filter((s) => graph.nodes.some((n) => n.state === s)).map((s) => (
          <span key={s}>
            <i className={`sw s-${s}`} />
            {STATE_LONG()[s]}
          </span>
        ))}
        {risky.size ? (
          <span className="map-legend-ic risk">
            <ShieldAlert size={13} />
            {t('Risk')}
          </span>
        ) : null}
        <button type="button" className={`map-legend-toggle${showIcons ? ' on' : ''}`} onClick={() => setShowIcons((v) => !v)} aria-expanded={showIcons}>
          <Layers size={13} /> {showIcons ? t('Hide icons') : t('What the icons mean')}
        </button>
        {collapsed.size ? (
          <button type="button" className="btn btn-ghost btn-sm map-collapse" onClick={() => setCollapsed(new Set())}>
            <ChevronsUpDown size={14} /> {t('Expand branches')}
          </button>
        ) : null}
        {showIcons ? (
          <div className="map-legend-icons">
        {(Object.keys(CATEGORY()) as Category[]).filter((c) => present.has(c)).map((c) => {
          const Icon = CATEGORY()[c].icon;
          return (
            <span key={c} className="map-legend-ic">
              <Icon size={13} />
              {CATEGORY()[c].meaning}
            </span>
          );
        })}
        {areas.size ? (
          <span className="map-legend-ic">
            <Folder size={13} />
            {t('Folder with changed files')}
          </span>
        ) : null}
        <span className="map-legend-ic risk">
          <ShieldAlert size={13} />
          {t('Risk found')}
        </span>
        <span className="map-legend-ic">
          <GitBranch size={13} />
          {t('Relation between components')}
        </span>
          </div>
        ) : null}
      </div>
    </div>
  );
  return full ? createPortal(view, document.body) : view;
}

/* ═════════════ contextual panel ═════════════ */

const KIND_LABEL = perLocale<Record<string, string>>(() => ({
  import: 'import',
  're-export': 're-export',
  require: 'require',
  dynamic: t('dynamic import'),
  'side-effect': t('import without symbols'),
  manifest: t('declaration in package.json'),
  unknown: 'import',
}));

const shownSig = (sig: string | undefined) => (sig && !/^[A-Z][A-Za-z]+$/.test(sig) ? sig : undefined);

function symbolList(symbols: string[]): string {
  if (!symbols.length) return t('the module (side effect)');
  if (symbols.includes('*')) return t('the whole module');
  return symbols.map((s) => (s === 'default' ? 'export default' : s)).join(', ');
}

function Evidence({ file, edge, onOpen }: { file: string; edge: ImpactGraphEdge; onOpen(file: string, line: number): void }) {
  const lines = [...(edge.line ? [{ line: edge.line, text: `import … '${edge.specifier}'`, symbol: '' }] : []), ...(edge.uses ?? [])];
  if (!lines.length) return <span className="t3">{t('No locations found (dynamic import or require).')}</span>;
  return (
    <ul className="mm-ev">
      {lines.map((u) => (
        <li key={`${u.line}:${u.symbol}`}>
          <button type="button" onClick={() => onOpen(file, u.line)} title={t('Open in the editor at this line')}>
            <span className="ln">
              {baseName(file)}:{u.line}
            </span>
            <code>{u.text}</code>
          </button>
        </li>
      ))}
    </ul>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </>
  );
}

interface DetailProps {
  report: AnalysisReport;
  selection: Exclude<MapSelection, undefined>;
  onClose(): void;
  onSelect(s: MapSelection): void;
  onOpenDiff(file: string, line?: number): void;
  onCentre(): void;
  branch: { collapsed: boolean; toggle(): void } | undefined;
}

export function MapDetail({ report, selection, onClose, onSelect, onOpenDiff, onCentre, branch }: DetailProps) {
  const graph = report.graph!;
  const [editorMsg, setEditorMsg] = useState<string>();
  const nodeOf = (p: string) => graph.nodes.find((n) => n.path === p);
  const nameOf = (p: string) => {
    const n = nodeOf(p);
    return n ? displayName(n) : baseName(p);
  };

  const openEditor = (file: string, line?: number) => {
    setEditorMsg(t('Opening…'));
    api
      .openFile(file, line)
      .then((r) => setEditorMsg(t('Opened in {editor}', { editor: r.opened })))
      .catch((e: unknown) => setEditorMsg(e instanceof Error ? e.message : String(e)));
  };

  const close = (
    <button type="button" className="btn btn-ghost btn-icon btn-sm" onClick={onClose} aria-label={t('Close')}>
      <X size={15} />
    </button>
  );

  /* ── group ── */
  if (selection.kind === 'group') {
    const members = selection.members.map(nodeOf).filter((n): n is ImpactGraphNode => !!n);
    const first = members[0];
    if (!first) return null;
    const cat = categoryOf(first);
    const area = selection.id.split(':area:')[1];
    const GroupIcon = area ? Folder : CATEGORY()[cat].icon;
    const state = worstState(members);
    return (
      <div className="mm-detail">
        <header className={`mm-dh s-${state}`}>
          <span className="mm-dtile">
            <GroupIcon size={18} />
          </span>
          <div className="mm-dtitle">
            <div className="mm-dname">{area ? t('Changed in {folder}', { folder: area }) : CATEGORY()[cat].meaning}</div>
            <div className="mm-dsub">
              {plural(members.length, '{n} item', '{n} items')} ·{' '}
              {first.role === 'changed'
                ? t('changed in this change')
                : first.role === 'dependency'
                  ? t('used by the change')
                  : first.isTest
                    ? t('tests that depend on the change')
                    : first.distance === 1
                      ? t('depend directly on the change')
                      : t('level {n} dependents', { n: first.distance })}
            </div>
          </div>
          {close}
        </header>
        <ul className="mm-members">
          {members.map((m) => (
            <li key={m.path}>
              <button type="button" onClick={() => onSelect({ kind: 'node', path: m.path })} title={m.path}>
                <i className={`sw s-${m.state}`} />
                <span className="nm">{displayName(m)}</span>
                <span className={`mm-pill s-${m.state}`}>{pillText(m)}</span>
              </button>
            </li>
          ))}
        </ul>
        <div className="mm-actions">
          <button type="button" className="btn btn-sm" onClick={onCentre}>
            <Crosshair size={14} /> {t('Center')}
          </button>
        </div>
      </div>
    );
  }

  /* ── connection ── */
  if (selection.kind === 'edge') {
    const e = graph.edges.find((x) => x.from === selection.from && x.to === selection.to);
    if (!e) return null;
    const affected = e.affected ?? [];
    return (
      <div className="mm-detail">
        <header className={`mm-dh r-${e.relation}`}>
          <span className="mm-dtile">
            <GitBranch size={18} />
          </span>
          <div className="mm-dtitle">
            <div className="mm-dname">{RELATION_LABEL()[e.relation]}</div>
            <div className="mm-dsub">
              {tr('{from} depends on {to}', {
                from: (
                  <button type="button" className="mm-link" onClick={() => onSelect({ kind: 'node', path: e.from })}>
                    {nameOf(e.from)}
                  </button>
                ),
                to: (
                  <button type="button" className="mm-link" onClick={() => onSelect({ kind: 'node', path: e.to })}>
                    {nameOf(e.to)}
                  </button>
                ),
              })}
            </div>
          </div>
          {close}
        </header>
        <dl className="mm-dl">
          <Row label={t('Why this link exists')}>
            {tr('{from} uses {symbols} from {to}, via {kind}', {
              from: <code>{nameOf(e.from)}</code>,
              symbols: <strong>{symbolList(e.symbols)}</strong>,
              to: <code>{nameOf(e.to)}</code>,
              kind: KIND_LABEL()[e.kind],
            })}
            {e.kind !== 'manifest' ? (
              <>
                {' '}
                <code>'{e.specifier}'</code>
              </>
            ) : null}
            .
          </Row>
          {e.symbols.length && !e.symbols.includes('*') ? (
            <Row label={t('Functions and interfaces involved')}>
              <span className="mm-chips">
                {e.symbols.map((s) => (
                  <code key={s} className={affected.some((a) => a.symbol === s) ? 'hit' : ''}>
                    {s}
                  </code>
                ))}
              </span>
            </Row>
          ) : null}
          <Row label={t('What can happen')}>
            {e.targetDeleted ? (
              <span className="tone-bad">{t('The imported file was deleted: this import will fail.')}</span>
            ) : affected.length ? (
              <ul className="mm-aff">
                {affected.map((a) => {
                  const c = report.contracts.find((x) => x.file === (a.file ?? e.to) && x.symbol === (a.declaredAs ?? a.symbol));
                  return (
                    <li key={a.symbol} className={a.change === 'removed' ? 'tone-bad' : 'tone-warn'}>
                      <code>{a.symbol}</code> {a.change === 'removed' ? t('was removed: this use will fail.') : t('changed signature: calls may break.')}
                      {shownSig(c?.before) ? <code className="sig-before">{c!.before}</code> : null}
                      {shownSig(c?.after) ? <code className="sig-after">{c!.after}</code> : null}
                    </li>
                  );
                })}
              </ul>
            ) : e.relation === 'unknown' ? (
              <span className="t2">{t('Could not determine what is used: treat it as a possible impact.')}</span>
            ) : (
              <span className="tone-ok">{t('Nothing confirmed: no symbol used here changed its contract.')}</span>
            )}
          </Row>
          {e.kind !== 'manifest' ? (
            <Row label={t('Evidence in code')}>
              <Evidence file={e.from} edge={e} onOpen={openEditor} />
            </Row>
          ) : null}
        </dl>
        <div className="mm-actions">
          {e.kind !== 'manifest' ? (
            <button type="button" className="btn btn-sm btn-primary" onClick={() => openEditor(e.from, e.line)}>
              <ExternalLink size={14} /> {t('Open in editor')}
            </button>
          ) : null}
          <button type="button" className="btn btn-sm" onClick={onCentre}>
            <Crosshair size={14} /> {t('Center')}
          </button>
        </div>
        {editorMsg ? <div className="mm-msg t3 xs">{editorMsg}</div> : null}
      </div>
    );
  }

  /* ── file / package ── */
  const n = nodeOf(selection.path);
  if (!n) return null;
  const cat = categoryOf(n);
  const Icon = CATEGORY()[cat].icon;
  const change = report.changes.find((c) => c.path === n.path || c.oldPath === n.path);
  const contracts = report.contracts.filter((c) => c.file === n.path && c.change !== 'added');
  const incoming = graph.edges.filter((e) => e.to === n.path);
  const risks = report.risks.filter((r) => r.severity !== 'info' && (r.files.includes(n.path) || r.evidence.some((ev) => ev.file === n.path)));
  const parent = n.via && n.via.length > 1 ? n.via[n.via.length - 2] : undefined;
  // The edge that explains why this file is on the map.
  const why: ImpactGraphEdge | undefined =
    n.role === 'dependent'
      ? (graph.edges.find((e) => e.from === n.path && e.to === parent) ?? graph.edges.find((e) => e.from === n.path))
      : n.role === 'dependency'
        ? incoming.find((e) => nodeOf(e.from)?.role === 'changed')
        : undefined;
  const isPackage = n.kind === 'package';

  let relation: ReactNode;
  let reason: ReactNode;
  let consequence: ReactNode;
  if (n.role === 'changed') {
    relation = (
      <>
        {t('Changed in this change')}
        {change ? (
          <>
            {' '}
            · {STATUS_TITLE()[change.status]} · <span className="add">+{change.additions}</span> <span className="del">−{change.deletions}</span>
          </>
        ) : null}
      </>
    );
    reason = incoming.length
      ? plural(incoming.length, 'This is the starting point: {n} file depends on it directly.', 'This is the starting point: {n} files depend on it directly.')
      : t('This is the starting point. No other file imports it.');
    const breaking = contracts.filter((c) => !c.compatible);
    consequence = breaking.length ? (
      <span className="tone-warn">
        {plural(breaking.length, '{n} public contract changed ({symbols}): code using these symbols may break.', '{n} public contracts changed ({symbols}): code using these symbols may break.', {
          symbols: breaking.map((c) => c.symbol).join(', '),
        })}
      </span>
    ) : n.kind === 'config' ? (
      t('Configuration changes affect the project at build or run time. Review the diff.')
    ) : (
      <span className="tone-ok">{t('No public export changed: dependents should not break by contract.')}</span>
    );
  } else if (n.role === 'dependency') {
    const users = incoming.filter((e) => nodeOf(e.from)?.role === 'changed').map((e) => nameOf(e.from));
    relation = isPackage ? (
      <>
        {t('External dependency')}
        {n.isNew ? (
          <>
            {' '}
            · <strong>{t('added in this change')}</strong>
          </>
        ) : null}
      </>
    ) : (
      t('Dependency of the changed file')
    );
    reason = (
      <>
        {tr(users.length === 1 ? '{users} uses {what} from here.' : '{users} use {what} from here.', {
          users: users.join(', '),
          what: why ? <strong>{symbolList(why.symbols)}</strong> : t('this module'),
        })}
      </>
    );
    consequence = n.isNew ? (
      <span className="tone-warn">{t('New package in the project: confirm it is needed, trustworthy and at a suitable version.')}</span>
    ) : (
      t('Not affected by this change. It appears because the changed file depends on it: a dependency is not a problem.')
    );
  } else {
    relation = n.distance === 1 ? t('Direct dependent of the changed file') : t('Indirect dependent (level {n})', { n: n.distance });
    reason = why ? (
      tr(n.distance > 1 ? 'Uses {symbols} from {file}, which in turn depends on the change.' : 'Uses {symbols} from {file}.', {
        symbols: <strong>{symbolList(why.symbols)}</strong>,
        file: <code>{nameOf(why.to)}</code>,
      })
    ) : (
      t('Imports a changed file.')
    );
    const aff = graph.edges.filter((e) => e.from === n.path).flatMap((e) => (e.affected ?? []).map((a) => ({ ...a, file: a.file ?? e.to })));
    const deleted = graph.edges.find((e) => e.from === n.path && e.targetDeleted);
    consequence =
      n.state === 'broken' ? (
        <span className="tone-bad">
          {t('Will break:')}{' '}
          {deleted
            ? t('imports {file}, which was deleted.', { file: nameOf(deleted.to) })
            : `${aff
                .filter((a) => a.change === 'removed')
                .map((a) => t('{symbol} was removed from {file}', { symbol: a.symbol, file: nameOf(a.file) }))
                .join('; ')}.`}
        </span>
      ) : n.state === 'attention' ? (
        <span className="tone-warn">
          {t('May break or change behaviour: {list}. Check the uses below.', {
            list: aff.map((a) => (a.change === 'removed' ? t('{symbol} was removed', { symbol: a.symbol }) : t('{symbol} changed signature', { symbol: a.symbol }))).join('; '),
          })}
        </span>
      ) : n.distance > 1 ? (
        <span className="tone-ok">{t('Indirect impact: no broken contract along the path. It would only be affected by a change in internal behaviour.')}</span>
      ) : (
        <span className="tone-ok">{t('Nothing confirmed: it uses no symbol whose contract changed. Internal behaviour changes do not show up in static analysis; a test will confirm.')}</span>
      );
  }

  const involved = n.role === 'changed' ? contracts.map((c) => c.symbol) : why && !why.symbols.includes('*') ? why.symbols : [];
  const evidenceEdge = n.role === 'changed' ? undefined : why;

  return (
    <div className="mm-detail">
      <header className={`mm-dh s-${n.state}`}>
        <span className="mm-dtile">
          <Icon size={18} />
        </span>
        <div className="mm-dtitle">
          <div className="mm-dname">{displayName(n)}</div>
          <div className="mm-dsub mono">{isPackage ? `node_modules/${displayName(n)}` : n.path}</div>
        </div>
        <span className={`mm-pill s-${n.state}`}>{pillText(n)}</span>
        {close}
      </header>

      <dl className="mm-dl">
        <Row label={t('Type')}>
          {CATEGORY()[cat].meaning}
          {n.isTest && cat !== 'test' ? ` · ${t('test')}` : ''}
        </Row>
        <Row label={t('Relation to the change')}>{relation}</Row>
        {involved.length ? (
          <Row label={t('Functions and interfaces involved')}>
            <span className="mm-chips">
              {involved.map((s) => (
                <code key={s}>{s === 'default' ? 'export default' : s}</code>
              ))}
            </span>
          </Row>
        ) : null}
        <Row label={t('Why it is related')}>{reason}</Row>
        {n.via && n.via.length > 2 ? (
          <Row label={t('Dependency path')}>
            <span className="mm-chain">
              {n.via.map((p, i) => (
                <span key={p}>
                  {i ? <span className="arrow">→</span> : null}
                  <button type="button" className="mm-link" onClick={() => onSelect({ kind: 'node', path: p })}>
                    {nameOf(p)}
                  </button>
                </span>
              ))}
            </span>
          </Row>
        ) : null}
        <Row label={t('What can happen')}>{consequence}</Row>
        {risks.length ? (
          <Row label={t('Risks in this file')}>
            <ul className="mm-aff">
              {risks.slice(0, 3).map((r) => (
                <li key={r.id} className={r.severity === 'critical' || r.severity === 'high' ? 'tone-bad' : 'tone-warn'}>
                  {riskTitle(r)}
                </li>
              ))}
            </ul>
          </Row>
        ) : null}
        {evidenceEdge ? (
          <Row label={t('Evidence in code')}>
            <Evidence file={evidenceEdge.from} edge={evidenceEdge} onOpen={openEditor} />
          </Row>
        ) : null}
      </dl>

      <div className="mm-actions">
        {change && change.status !== 'deleted' ? (
          <button type="button" className="btn btn-sm btn-primary" onClick={() => onOpenDiff(change.path)}>
            <FileDiff size={14} /> {t('View diff')}
          </button>
        ) : null}
        {!isPackage && change?.status !== 'deleted' ? (
          <button type="button" className={`btn btn-sm${change ? '' : ' btn-primary'}`} onClick={() => openEditor(n.path, evidenceEdge?.from === n.path ? evidenceEdge.line : undefined)}>
            <ExternalLink size={14} /> {t('Open in editor')}
          </button>
        ) : null}
        <button type="button" className="btn btn-sm btn-ghost" onClick={onCentre}>
          <Crosshair size={14} /> {t('Center')}
        </button>
        {branch ? (
          <button type="button" className="btn btn-sm btn-ghost" onClick={branch.toggle}>
            {branch.collapsed ? <ChevronsUpDown size={14} /> : <ChevronsDownUp size={14} />}
            {branch.collapsed ? t('Expand branch') : t('Collapse branch')}
          </button>
        ) : null}
      </div>
      {editorMsg ? <div className="mm-msg t3 xs">{editorMsg}</div> : null}
    </div>
  );
}
