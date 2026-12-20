import { ArrowDownRight, ArrowUpRight, CircleCheck, CircleX, FileDiff, GitCommitHorizontal, LoaderCircle, Package, Layers, TriangleExclamationPoint, Waypoints, X, type IconComponent } from '../icons';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, type AnalysisReport, type Architecture, type ArchitectureModule, type ImpactGraphNode } from '../api';
import { baseName } from '../format';
import { LayerArt } from './ArchArt';
import { Empty } from './common';
import { CATEGORY, type Category } from './ImpactMap';

/* ═════════════ meaning ═════════════ */

type State = ImpactGraphNode['state'];

/** Most urgent first: a module shows the worst state among its files. */
const PRIORITY: State[] = ['broken', 'attention', 'changed', 'related', 'ok'];

const STATE: Record<State, { label: string; plural: string; icon: IconComponent }> = {
  changed: { label: 'Changed', plural: 'changed', icon: GitCommitHorizontal },
  related: { label: 'Used', plural: 'used by the change', icon: Waypoints },
  attention: { label: 'Attention', plural: 'potentially affected', icon: TriangleExclamationPoint },
  broken: { label: 'Broken', plural: 'broken', icon: CircleX },
  ok: { label: 'Intact', plural: 'intact dependents', icon: CircleCheck },
};

const LEGEND: { state: State; text: string }[] = [
  { state: 'changed', text: 'Changed in this change' },
  { state: 'related', text: 'Used by what changed' },
  { state: 'attention', text: 'Potential impact or outside the request' },
  { state: 'broken', text: 'Confirmed breakage' },
  { state: 'ok', text: 'Depends on the change and is still intact' },
];

const LANE: Record<Category, string> = {
  ui: 'What the user sees: screens and components',
  module: 'State, hooks, contexts and internal libraries',
  server: 'Routes, APIs, handlers and infrastructure',
  data: 'Models, repositories, schemas and data access',
  code: 'Code whose path fits no layer',
  package: 'Most used external dependencies',
  config: 'Manifests, tsconfig, env and build',
  test: 'Tests and what they exercise',
};

const MAIN_LANES: Category[] = ['ui', 'module', 'server', 'data', 'code'];
const SIDE_LANES: Category[] = ['config', 'test'];

const GENERIC = new Set(['src', 'lib', 'source', 'app', 'test', 'tests', '__tests__', 'spec', 'dist', 'packages', 'apps']);

/** "packages/ui/src/components" -> components · ui ; "packages/core/src" -> core */
function moduleTitle(m: ArchitectureModule): { name: string; scope?: string } {
  if (m.dir === '.') return { name: 'project root' };
  const parts = m.dir.split('/');
  const meaningful = parts.filter((p) => !GENERIC.has(p));
  const name = meaningful.at(-1) ?? parts.at(-1)!;
  const scope = meaningful.length > 1 ? meaningful.at(-2) : undefined;
  return scope ? { name, scope } : { name };
}

/* ═════════════ overlay of the current change ═════════════ */

interface ModuleStatus {
  state?: State;
  counts: Partial<Record<State, number>>;
  files: Map<string, State>;
}

function overlay(arch: Architecture, report: AnalysisReport | undefined) {
  const moduleOf = new Map<string, string>();
  for (const m of arch.modules) for (const f of m.files) moduleOf.set(f, m.id);

  const fileState = new Map<string, State>();
  const bump = (file: string, s: State) => {
    const cur = fileState.get(file);
    if (!cur || PRIORITY.indexOf(s) < PRIORITY.indexOf(cur)) fileState.set(file, s);
  };
  for (const n of report?.graph?.nodes ?? []) if (n.kind !== 'package') bump(n.path, n.state);
  for (const c of report?.changes ?? []) bump(c.path, 'changed');
  // States come from the impact graph, where broken means proven: risks are not repainted here.
  // Out of the declared request: the reviewer should look at it.
  for (const s of report?.scope ?? []) if (s.verdict === 'unrelated') bump(s.file, 'attention');

  const status = new Map<string, ModuleStatus>();
  for (const [file, s] of fileState) {
    const id = moduleOf.get(file);
    if (!id) continue;
    const st: ModuleStatus = status.get(id) ?? { counts: {}, files: new Map() };
    st.files.set(file, s);
    st.counts[s] = (st.counts[s] ?? 0) + 1;
    if (!st.state || PRIORITY.indexOf(s) < PRIORITY.indexOf(st.state)) st.state = s;
    status.set(id, st);
  }
  return { status, fileState };
}

/* ═════════════ links drawn over the board ═════════════ */

interface Drawn {
  key: string;
  d: string;
  tone: 'base' | State | 'focus';
  width: number;
}

function curve(a: DOMRect, b: DOMRect, origin: DOMRect): string {
  const ax = a.left + a.width / 2 - origin.left;
  const bx = b.left + b.width / 2 - origin.left;
  const sameRow = Math.abs(a.top - b.top) < 12;
  if (sameRow) {
    // Side by side: an arc under both nodes, from the bottom of one to the bottom of the other.
    // (Edge to edge it fit in the gap between them and only the arrowhead showed.)
    const y = a.bottom - origin.top - 4;
    const dip = 22 + Math.abs(bx - ax) * 0.12;
    return `M${ax},${y} C${ax},${y + dip} ${bx},${y + dip} ${bx},${y}`;
  }
  const down = b.top > a.top;
  const y1 = (down ? a.bottom : a.top) - origin.top;
  const y2 = (down ? b.top : b.bottom) - origin.top;
  const mid = (y1 + y2) / 2;
  return `M${ax},${y1} C${ax},${mid} ${bx},${mid} ${bx},${y2}`;
}

/* ═════════════ view ═════════════ */

interface Props {
  report: AnalysisReport | undefined;
  onOpenFile(file: string): void;
}

export function ArchitectureView({ report, onOpenFile }: Props) {
  const [arch, setArch] = useState<Architecture>();
  const [error, setError] = useState<string>();
  const [selected, setSelected] = useState<string>();
  const [hovered, setHovered] = useState<string>();

  // The structure changes when files are added, removed or start importing others: follow every analysis.
  useEffect(() => {
    let alive = true;
    api
      .architecture()
      .then((a) => alive && (setArch(a), setError(undefined)))
      .catch((e: unknown) => alive && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      alive = false;
    };
  }, [report?.generatedAt]);

  const { status } = useMemo(() => (arch ? overlay(arch, report) : { status: new Map<string, ModuleStatus>() }), [arch, report]);
  const byId = useMemo(() => new Map((arch?.modules ?? []).map((m) => [m.id, m])), [arch]);

  if (error) return <Empty icon={TriangleExclamationPoint} title="Could not build the architecture">{error}</Empty>;
  if (!arch) return <Empty icon={LoaderCircle} title="Drawing the architecture…" />;
  if (!arch.modules.length)
    return (
      <Empty icon={Waypoints} title="Nothing to draw">
        Ratel found no versioned source files in this project.
      </Empty>
    );

  const focus = hovered ?? selected;
  const lanes = (l: Category) => arch.modules.filter((m) => m.layer === l);
  const touchedLayers = [...new Set([...status].filter(([, s]) => s.state).map(([id]) => byId.get(id)!.layer))];
  const totals: Partial<Record<State, number>> = {};
  for (const s of status.values()) for (const [k, v] of Object.entries(s.counts)) totals[k as State] = (totals[k as State] ?? 0) + v;
  const hasChange = !!report?.changes.length;

  const card = (m: ArchitectureModule) => {
    const st = status.get(m.id);
    const t = moduleTitle(m);
    const dim = focus && focus !== m.id && !arch.links.some((l) => (l.from === focus && l.to === m.id) || (l.to === focus && l.from === m.id));
    // With a change on screen, what it does not reach steps back.
    const quiet = hasChange && !st?.state && !focus;
    const StateIcon = st?.state ? STATE[st.state].icon : undefined;
    return (
      <button
        key={m.id}
        type="button"
        data-arch={m.id}
        className={`arch-node l-${m.layer}${st?.state ? ` s-${st.state}` : ''}${selected === m.id ? ' active' : ''}${dim ? ' dim' : ''}${quiet ? ' quiet' : ''}`}
        onClick={() => setSelected(selected === m.id ? undefined : m.id)}
        onMouseEnter={() => setHovered(m.id)}
        onMouseLeave={() => setHovered(undefined)}
        title={`${m.dir === '.' ? '/' : m.dir}\n${m.files.length} file(s)`}
      >
        <span className="arch-stage">
          <LayerArt layer={m.layer} size={m.layer === 'config' || m.layer === 'test' ? 64 : 84} />
          <span className="arch-count tnum">{m.files.length}</span>
          {st?.state && StateIcon ? (
            <span className={`arch-badge s-${st.state}`}>
              <StateIcon size={11} />
              {st.state === 'ok' ? STATE.ok.label : `${st.counts[st.state]} ${STATE[st.state].label.toLowerCase()}`}
            </span>
          ) : null}
        </span>
        <span className="arch-node-name">{t.name}</span>
        <span className="arch-node-meta">{t.scope ?? (m.dir === '.' ? '/' : m.dir)}</span>
      </button>
    );
  };

  const lane = (l: Category, side = false) => {
    const mods = lanes(l);
    const Icon = CATEGORY[l].icon;
    const hot = mods.some((m) => status.get(m.id)?.state);
    return (
      <section key={l} className={`arch-lane l-${l}${side ? ' arch-lane--side' : ''}${hot ? ' arch-lane--hot' : ''}${mods.length ? '' : ' arch-lane--empty'}`}>
        <header className="arch-lane-head">
          <span className={`arch-lane-icon l-${l}`}>
            <Icon size={14} />
          </span>
          <span className="arch-lane-name">{CATEGORY[l].label}</span>
          <span className="t3 xs arch-lane-desc">{LANE[l]}</span>
          <span className="t3 xs tnum">{mods.length || '—'}</span>
        </header>
        {mods.length ? <div className="arch-lane-body">{mods.map(card)}</div> : null}
      </section>
    );
  };

  return (
    <div className="arch">
      <section className="panel arch-summary">
        <div className="arch-summary-main">
          <Layers size={18} className="arch-spark" />
          <div>
            {report?.intent?.request ? (
              <div className="arch-intent">
                Request: <q>{report.intent.request}</q>
              </div>
            ) : null}
            <div className="arch-headline">
              {hasChange ? (
                <>
                  The current change reaches <strong className="tnum">{touchedLayers.length}</strong> of{' '}
                  <strong className="tnum">{new Set(arch.modules.map((m) => m.layer)).size}</strong> layers
                  {touchedLayers.length ? ':' : '.'}
                  {touchedLayers.map((l) => (
                    <span key={l} className="arch-layer-chip">
                      {CATEGORY[l].label}
                    </span>
                  ))}
                </>
              ) : (
                <>No changes right now. This is the shape of the project, ready for the next change.</>
              )}
            </div>
          </div>
        </div>
        {hasChange ? (
          <div className="arch-stats">
            {LEGEND.map((l) => l.state)
              .filter((s) => s !== 'ok' || totals.ok)
              .map((s) => {
                const I = STATE[s].icon;
                return (
                  <div key={s} className={`arch-stat s-${s}${totals[s] ? '' : ' zero'}`}>
                    <I size={14} />
                    <strong className="tnum">{totals[s] ?? 0}</strong>
                    <span>{STATE[s].plural}</span>
                  </div>
                );
              })}
          </div>
        ) : null}
      </section>

      <div className="arch-legend">
        {LEGEND.map((l) => (
          <span key={l.state} className={`arch-legend-item s-${l.state}`}>
            <span className="arch-dot" />
            {l.text}
          </span>
        ))}
        <span className="arch-legend-note t3">
          Layers inferred from file paths{arch.collapsed ? ` · ${arch.collapsed} folders merged into their parent` : ''}
        </span>
      </div>

      <Board arch={arch} status={status} focus={focus} selected={selected}>
        <div className="arch-main">
          {MAIN_LANES.map((l) => lane(l))}
          <section className="arch-lane l-package">
            <header className="arch-lane-head">
              <span className="arch-lane-icon l-package">
                <Package size={14} />
              </span>
              <span className="arch-lane-name">{CATEGORY.package.label}</span>
              <span className="t3 xs arch-lane-desc">{LANE.package}</span>
              <span className="t3 xs tnum">{arch.packages.length || '—'}</span>
            </header>
            <div className="arch-lane-body">
              {arch.packages.length ? (
                arch.packages.map((p) => {
                  const lit = !!focus && p.modules.includes(focus);
                  return (
                    <span key={p.name} data-arch={`pkg:${p.name}`} className={`arch-pkg l-package${lit ? ' lit' : ''}${focus && !lit ? ' dim' : ''}`} title={`Used by ${p.modules.length} module(s)`}>
                      <LayerArt layer="package" size={30} />
                      <span className="mono">{p.name}</span>
                      <span className="t3 tnum">{p.modules.length}</span>
                    </span>
                  );
                })
              ) : (
                <span className="t3 xs">No external packages imported.</span>
              )}
            </div>
          </section>
        </div>
        <div className="arch-side">{SIDE_LANES.map((l) => lane(l, true))}</div>
      </Board>

      {selected && byId.get(selected) ? (
        <Detail
          module={byId.get(selected)!}
          arch={arch}
          status={status.get(selected)}
          changed={new Set(report?.changes.map((c) => c.path))}
          onSelect={setSelected}
          onOpenFile={onOpenFile}
          onClose={() => setSelected(undefined)}
        />
      ) : (
        <p className="t3 xs arch-tip">Hover a module to see what it talks to · click to see its files and dependencies.</p>
      )}
    </div>
  );
}

/* ═════════════ board with the links layer ═════════════ */

function Board({ arch, status, focus, selected, children }: { arch: Architecture; status: Map<string, ModuleStatus>; focus?: string; selected?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [paths, setPaths] = useState<Drawn[]>([]);
  const [size, setSize] = useState({ w: 0, h: 0 });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const draw = () => {
      const origin = el.getBoundingClientRect();
      const rect = (id: string) => el.querySelector<HTMLElement>(`[data-arch="${CSS.escape(id)}"]`)?.getBoundingClientRect();
      const layerOf = new Map(arch.modules.map((m) => [m.id, m.layer]));
      const out: Drawn[] = [];
      const max = Math.max(1, ...arch.links.map((l) => l.imports));
      for (const l of arch.links) {
        const touchesFocus = focus && (l.from === focus || l.to === focus);
        // Tests and config import everything: only their own links, and only when asked.
        const noisy = ['test', 'config'].includes(layerOf.get(l.from)!) || ['test', 'config'].includes(layerOf.get(l.to)!);
        if (focus && !touchesFocus) continue;
        if (noisy && !touchesFocus) continue;
        const sameLayer = layerOf.get(l.from) === layerOf.get(l.to);
        const a = rect(l.from);
        const b = rect(l.to);
        if (!a || !b) continue;
        const target = status.get(l.to)?.state;
        const source = status.get(l.from)?.state;
        // A link matters when it carries the change: the dependent is the one at risk.
        const tone: Drawn['tone'] =
          source === 'broken' || source === 'attention'
            ? source
            : target === 'changed' && source
              ? source
              : source === 'changed' && target === 'related'
                ? 'related'
                : touchesFocus
                  ? 'focus'
                  : 'base';
        // Without a focus, only what crosses layers or carries the change: the rest is noise.
        if (!focus && sameLayer && tone === 'base') continue;
        out.push({ key: `${l.from}>${l.to}`, d: curve(a, b, origin), tone, width: 1.2 + (2.4 * l.imports) / max });
      }
      if (focus)
        for (const p of arch.packages)
          if (p.modules.includes(focus)) {
            const a = rect(focus);
            const b = rect(`pkg:${p.name}`);
            if (a && b) out.push({ key: `${focus}>pkg:${p.name}`, d: curve(a, b, origin), tone: 'focus', width: 1 });
          }
      setPaths(out);
      setSize({ w: el.scrollWidth, h: el.scrollHeight });
    };
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(el);
    return () => ro.disconnect();
  }, [arch, status, focus, selected]);

  return (
    <div className="arch-board" ref={ref}>
      <svg className="arch-links" width={size.w} height={size.h} aria-hidden="true">
        <defs>
          {(['base', 'focus', ...PRIORITY] as const).map((t) => (
            <marker key={t} id={`arch-arrow-${t}`} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M0,0 L8,4 L0,8 z" className={`arch-arrow t-${t}`} />
            </marker>
          ))}
        </defs>
        {paths.map((p) => (
          <path key={p.key} d={p.d} className={`arch-link t-${p.tone}`} strokeWidth={p.width} markerEnd={`url(#arch-arrow-${p.tone})`} />
        ))}
      </svg>
      {children}
    </div>
  );
}

/* ═════════════ selected module ═════════════ */

function Detail({
  module: m,
  arch,
  status,
  changed,
  onSelect,
  onOpenFile,
  onClose,
}: {
  module: ArchitectureModule;
  arch: Architecture;
  status?: ModuleStatus;
  /** Files with a diff to open. */
  changed: Set<string>;
  onSelect(id: string): void;
  onOpenFile(file: string): void;
  onClose(): void;
}) {
  const byId = new Map(arch.modules.map((x) => [x.id, x]));
  const uses = arch.links.filter((l) => l.from === m.id).sort((a, b) => b.imports - a.imports);
  const usedBy = arch.links.filter((l) => l.to === m.id).sort((a, b) => b.imports - a.imports);
  const pkgs = arch.packages.filter((p) => p.modules.includes(m.id));
  const t = moduleTitle(m);
  const files = [...m.files].sort((a, b) => {
    const sa = status?.files.get(a);
    const sb = status?.files.get(b);
    return (sa ? PRIORITY.indexOf(sa) : 9) - (sb ? PRIORITY.indexOf(sb) : 9) || a.localeCompare(b);
  });

  const linkList = (list: typeof uses, pick: 'from' | 'to', Arrow: IconComponent, title: string) => (
    <div className="arch-detail-col">
      <h4>
        <Arrow size={13} /> {title} <span className="t3 tnum">{list.length}</span>
      </h4>
      {list.length ? (
        <ul>
          {list.map((l) => {
            const other = byId.get(l[pick])!;
            const OI = CATEGORY[other.layer].icon;
            return (
              <li key={other.id}>
                <button type="button" onClick={() => onSelect(other.id)} title={other.dir}>
                  <OI size={13} className="t3" />
                  <span>{moduleTitle(other).name}</span>
                  <span className="t3 xs">{CATEGORY[other.layer].label}</span>
                  <span className="t3 xs tnum arch-imports">{l.imports} import{l.imports > 1 ? 's' : ''}</span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="t3 xs">None.</p>
      )}
    </div>
  );

  return (
    <section className={`panel arch-detail${status?.state ? ` s-${status.state}` : ''}`}>
      <header className="panel-head">
        <h3>
          <span className={`arch-detail-art l-${m.layer}`}>
            <LayerArt layer={m.layer} size={40} />
          </span>
          {t.name}
          {t.scope ? <span className="arch-scope">{t.scope}</span> : null}
          <span className="panel-path mono">{m.dir}</span>
        </h3>
        <button type="button" className="btn btn-sm btn-ghost" onClick={onClose} aria-label="Close">
          <X size={14} />
        </button>
      </header>
      <div className="arch-detail-body">
        {linkList(uses, 'to', ArrowDownRight, 'Uses')}
        {linkList(usedBy, 'from', ArrowUpRight, 'Used by')}
        <div className="arch-detail-col">
          <h4>
            <FileDiff size={13} /> Files <span className="t3 tnum">{m.files.length}</span>
          </h4>
          <ul className="arch-files">
            {files.map((f) => {
              const s = status?.files.get(f);
              return (
                <li key={f}>
                  <button type="button" className={s ? `s-${s}` : undefined} onClick={() => onOpenFile(f)} disabled={!changed.has(f)} title={changed.has(f) ? `${f}\nOpen the diff` : f}>
                    <span className="arch-dot" />
                    <span className="mono">{baseName(f)}</span>
                    {s ? <span className="xs arch-file-state">{STATE[s].label}</span> : null}
                  </button>
                </li>
              );
            })}
          </ul>
          {pkgs.length ? (
            <div className="arch-detail-pkgs">
              {pkgs.map((p) => (
                <span key={p.name} className="arch-pkg">
                  <span className="mono">{p.name}</span>
                </span>
              ))}
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
