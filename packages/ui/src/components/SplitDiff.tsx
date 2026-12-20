import { ArrowRight, Columns2, FileCode2, Rows3, WrapText } from '../icons';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, type ChangedFile } from '../api';
import { baseName, dirName, STATUS_TITLE } from '../format';
import { t } from '../i18n';

/* ═════════════ parsing ═════════════ */

interface Cell {
  no: number;
  text: string;
  kind: 'ctx' | 'add' | 'del';
  /** Changed character ranges when this line is paired with its counterpart. */
  marks?: [number, number][];
}
interface Hunk {
  hunk: string;
  oldStart: number;
  newStart: number;
  newLines: number;
}
type Row = Hunk | { left?: Cell; right?: Cell };
type Line = Hunk | { cell: Cell; oldNo?: number; newNo?: number };

const isHunk = (r: Row | Line): r is Hunk => 'hunk' in r;

/** Splits text into words, spaces and single punctuation so changes are marked on whole words. */
const tokens = (s: string) => s.match(/\w+|\s+|[^\w\s]/g) ?? [];

/** Marks the differing middle of two versions of a line (common prefix and suffix stay plain). */
function pairMarks(a: string, b: string): [[number, number][], [number, number][]] {
  const ta = tokens(a);
  const tb = tokens(b);
  let p = 0;
  while (p < ta.length && p < tb.length && ta[p] === tb[p]) p++;
  let s = 0;
  while (s < ta.length - p && s < tb.length - p && ta[ta.length - 1 - s] === tb[tb.length - 1 - s]) s++;
  const len = (t: string[], from: number, to: number) => t.slice(from, to).join('').length;
  const ra: [number, number] = [len(ta, 0, p), a.length - len(ta, ta.length - s, ta.length)];
  const rb: [number, number] = [len(tb, 0, p), b.length - len(tb, tb.length - s, tb.length)];
  // Lines that share almost nothing are a rewrite: marking everything adds noise, not information.
  const shared = (a.length - (ra[1] - ra[0]) + b.length - (rb[1] - rb[0])) / Math.max(1, a.length + b.length);
  if (shared < 0.3) return [[], []];
  return [ra[1] > ra[0] ? [ra] : [], rb[1] > rb[0] ? [rb] : []];
}

/** Side-by-side rows: removed lines on the left, added lines on the right, paired in order. */
export function splitRows(patch: string): Row[] {
  const rows: Row[] = [];
  let oldNo = 0;
  let newNo = 0;
  let inHunk = false;
  let dels: Cell[] = [];
  let adds: Cell[] = [];
  const flush = () => {
    for (let i = 0; i < Math.max(dels.length, adds.length); i++) {
      const left = dels[i];
      const right = adds[i];
      if (left && right) [left.marks, right.marks] = pairMarks(left.text, right.text);
      rows.push({ ...(left ? { left } : {}), ...(right ? { right } : {}) });
    }
    dels = [];
    adds = [];
  };
  for (const raw of patch.split('\n')) {
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,(\d+))? @@ ?(.*)$/.exec(raw);
    if (h) {
      flush();
      oldNo = Number(h[1]);
      newNo = Number(h[2]);
      inHunk = true;
      rows.push({ hunk: h[4] ?? '', oldStart: oldNo, newStart: newNo, newLines: h[3] === undefined ? 1 : Number(h[3]) });
      continue;
    }
    if (raw.startsWith('diff --git')) {
      flush();
      inHunk = false;
      continue;
    }
    if (!inHunk || raw.startsWith('\\')) continue;
    if (raw.startsWith('-')) dels.push({ no: oldNo++, text: raw.slice(1), kind: 'del' });
    else if (raw.startsWith('+')) adds.push({ no: newNo++, text: raw.slice(1), kind: 'add' });
    else if (raw.startsWith(' ')) {
      flush();
      rows.push({ left: { no: oldNo++, text: raw.slice(1), kind: 'ctx' }, right: { no: newNo++, text: raw.slice(1), kind: 'ctx' } });
    }
  }
  flush();
  return rows;
}

/** One column, like `git diff`: a changed block shows its removed lines, then its added lines. */
function unifiedLines(rows: Row[]): Line[] {
  const out: Line[] = [];
  let dels: Line[] = [];
  let adds: Line[] = [];
  const flush = () => {
    out.push(...dels, ...adds);
    dels = [];
    adds = [];
  };
  for (const r of rows) {
    if (isHunk(r)) {
      flush();
      out.push(r);
    } else if (r.left?.kind === 'ctx') {
      flush();
      out.push({ cell: r.left, oldNo: r.left.no, newNo: r.right?.no });
    } else {
      if (r.left) dels.push({ cell: r.left, oldNo: r.left.no });
      if (r.right) adds.push({ cell: r.right, newNo: r.right.no });
    }
  }
  flush();
  return out;
}

/* ═════════════ syntax colouring (local, line by line) ═════════════ */

type Lang = 'js' | 'css' | 'hash' | 'plain';

function langOf(path: string): Lang {
  const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
  if (['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'mts', 'cts', 'json', 'jsonc', 'vue', 'svelte', 'java', 'kt', 'go', 'rs', 'c', 'cpp', 'cs', 'swift', 'php', 'dart'].includes(ext)) return 'js';
  if (['css', 'scss', 'less'].includes(ext)) return 'css';
  if (['py', 'rb', 'sh', 'bash', 'zsh', 'yml', 'yaml', 'toml'].includes(ext) || /(^|\/)(\.env[^/]*|Dockerfile|Makefile)$/.test(path)) return 'hash';
  return 'plain';
}

const KEYWORDS = new Set(
  'import export from as default const let var function return if else for while do switch case break continue new class extends implements interface type enum async await try catch finally throw typeof instanceof in of void delete yield public private protected readonly static abstract declare namespace module require package def self None True False lambda pass elif with fn pub use mut impl struct trait func go defer chan select'.split(
    ' ',
  ),
);
const LITERALS = new Set(['true', 'false', 'null', 'undefined', 'this', 'NaN', 'Infinity']);

type Tk = 'com' | 'str' | 'num' | 'kw' | 'lit' | 'fn' | 'type' | 'prop' | undefined;

/** Per-character token class. Line-based on purpose: fast, safe (no HTML), good enough to read. */
function classify(text: string, lang: Lang): Tk[] {
  const cls: Tk[] = new Array(text.length).fill(undefined);
  if (lang === 'plain') return cls;
  const trimmed = text.trimStart();
  if ((lang === 'js' || lang === 'css') && (trimmed.startsWith('*') || trimmed.startsWith('/*'))) return cls.fill('com');
  const re =
    lang === 'css'
      ? /(\/\*.*?(?:\*\/|$))|("(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?)|(#[0-9a-fA-F]{3,8}\b|-?\b\d+(?:\.\d+)?(?:px|rem|em|%|ms|s|deg|fr|vh|vw)?\b)|(--?[a-zA-Z][\w-]*|[a-zA-Z][\w-]*)/g
      : lang === 'hash'
        ? /(#.*$)|("(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_][\w]*)/g
        : /(\/\/.*$|\/\*.*?(?:\*\/|$))|(`(?:\\.|[^`\\])*`?|"(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?)|(\b\d[\d_]*(?:\.\d+)?(?:e\d+)?n?\b|\b0x[\da-fA-F]+\b)|([A-Za-z_$][\w$]*)/g;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    let k: Tk;
    if (m[1]) k = 'com';
    else if (m[2]) k = 'str';
    else if (m[3]) k = 'num';
    else if (m[4]) {
      const w = m[4];
      const after = text.slice(m.index + w.length).trimStart();
      if (lang === 'css') k = after.startsWith(':') && !/^:[a-z-]+\s*[{,(]/.test(after) ? 'prop' : undefined;
      else if (KEYWORDS.has(w)) k = 'kw';
      else if (LITERALS.has(w)) k = 'lit';
      else if (after.startsWith('(')) k = 'fn';
      else if (/^[A-Z]/.test(w)) k = 'type';
      else if (lang === 'js' && after.startsWith(':') && /^\s*["']?$/.test(text.slice(0, m.index).replace(/.*[{,]\s*/, ''))) k = 'prop';
    }
    if (k) cls.fill(k, m.index, m.index + m[0].length);
  }
  return cls;
}

function Code({ text, lang, marks, kind }: { text: string; lang: Lang; marks?: [number, number][]; kind: Cell['kind'] }) {
  if (!text) return <>{' '}</>;
  const cls = classify(text, lang);
  const marked = (i: number) => !!marks?.some(([a, b]) => i >= a && i < b);
  const out: ReactNode[] = [];
  let start = 0;
  for (let i = 1; i <= text.length; i++) {
    if (i < text.length && cls[i] === cls[start] && marked(i) === marked(start)) continue;
    const c = [cls[start] ? `tk-${cls[start]}` : '', marked(start) ? `mk mk-${kind}` : ''].filter(Boolean).join(' ');
    out.push(c ? <span key={start} className={c}>{text.slice(start, i)}</span> : text.slice(start, i));
    start = i;
  }
  return <>{out}</>;
}

/* ═════════════ component ═════════════ */

type Mode = 'split' | 'unified';
const MODE_KEY = 'ratel-diff-mode';
const WRAP_KEY = 'ratel-diff-wrap';
const PAGE = 400;

interface Props {
  change: ChangedFile;
  base: string | null;
  refreshKey: string;
  maxHeight?: number;
  /** Opens the file in the full review screen. */
  onOpen?(): void;
}

export function SplitDiff({ change, base, refreshKey, maxHeight, onOpen }: Props) {
  const [patch, setPatch] = useState<string>();
  const [error, setError] = useState<string>();
  const [pref, setPref] = useState<Mode | undefined>(() => (localStorage.getItem(MODE_KEY) as Mode | null) ?? undefined);
  const [wrap, setWrap] = useState(() => localStorage.getItem(WRAP_KEY) !== 'off');
  const [limit, setLimit] = useState(PAGE);
  const [width, setWidth] = useState(1000);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    setError(undefined);
    setLimit(PAGE);
    api
      .patch(change, base)
      .then((p) => !cancelled && setPatch(p))
      .catch((e: unknown) => !cancelled && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      cancelled = true;
    };
  }, [change.path, change.status, base, refreshKey]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => e && setWidth(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const rows = useMemo(() => (patch ? splitRows(patch) : []), [patch]);
  const lang = langOf(change.path);
  const oneSided = change.status === 'added' || change.status === 'deleted' || change.status === 'copied';
  // A new or deleted file has only one side; a narrow panel cannot fit two columns of code.
  const auto: Mode = oneSided || width < 760 ? 'unified' : 'split';
  const mode: Mode = oneSided ? 'unified' : (pref ?? auto);
  const choose = (m: Mode) => {
    setPref(m);
    localStorage.setItem(MODE_KEY, m);
  };
  const toggleWrap = () => {
    setWrap(!wrap);
    localStorage.setItem(WRAP_KEY, wrap ? 'off' : 'on');
  };

  const total = change.additions + change.deletions;
  const blocks = 5;
  const addBlocks = total ? Math.round((change.additions / total) * blocks) : 0;

  const header = (
    <header className="dv-head">
      <FileCode2 size={16} className="dv-ic" />
      <div className="dv-file" title={change.path}>
        <span className="dv-dir">{dirName(change.path)}</span>
        <span className="dv-name">{baseName(change.path)}</span>
      </div>
      <span className={`dv-status st-${change.status}`}>{STATUS_TITLE()[change.status]}</span>
      {!change.binary ? (
        <span className="dv-stat tnum" title={t('{added} lines added, {deleted} deleted', { added: change.additions, deleted: change.deletions })}>
          <span className="add">+{change.additions}</span>
          <span className="del">−{change.deletions}</span>
          <span className={`dv-bar${width < 560 ? ' hide' : ''}`} aria-hidden>
            {Array.from({ length: blocks }, (_, i) => (
              <i key={i} className={!total ? '' : i < addBlocks ? 'a' : 'd'} />
            ))}
          </span>
        </span>
      ) : null}
      {!oneSided ? (
        <div className="segmented seg-xs dv-seg" role="group" aria-label={t('Diff format')}>
          <button type="button" aria-pressed={mode === 'unified'} onClick={() => choose('unified')} title={t('One column, like git diff')}>
            <Rows3 size={13} />
            {width >= 680 ? ` ${t('Unified')}` : null}
          </button>
          <button type="button" aria-pressed={mode === 'split'} onClick={() => choose('split')} title={t('Before and after side by side')}>
            <Columns2 size={13} />
            {width >= 680 ? ` ${t('Side by side')}` : null}
          </button>
        </div>
      ) : null}
      <button type="button" className={`map-btn icon${wrap ? ' on' : ''}`} onClick={toggleWrap} aria-pressed={wrap} title={wrap ? t('Do not wrap long lines') : t('Wrap long lines')}>
        <WrapText size={14} />
      </button>
      {onOpen ? (
        <button type="button" className="link-btn" onClick={onOpen}>
          {t('Review')} <ArrowRight size={13} />
        </button>
      ) : null}
    </header>
  );

  let body: ReactNode;
  if (change.binary) body = <div className="split-empty t2 sm">{t('Binary file: no text comparison.')}</div>;
  else if (error) body = <div className="split-empty t2 sm">{error}</div>;
  else if (patch === undefined) body = <div className="skeleton" style={{ height: 140, margin: 16 }} />;
  else if (!rows.length) body = <div className="split-empty t2 sm">{t('No text differences.')}</div>;
  else {
    const hunkRow = (h: Hunk, span: number, key: number) => (
      <tr key={key} className="hunk">
        <td colSpan={span}>
          <span className="hk-lines">
            {h.newLines > 1 ? t('Lines {from}–{to}', { from: h.newStart, to: h.newStart + h.newLines - 1 }) : t('Line {n}', { n: h.newStart })}
          </span>
          {h.hunk ? <code className="hk-ctx">{h.hunk.trim()}</code> : null}
        </td>
      </tr>
    );
    const sign = (k: Cell['kind']) => (k === 'add' ? '+' : k === 'del' ? '−' : '');

    if (mode === 'split') {
      const shown = rows.slice(0, limit);
      const side = (c: Cell | undefined) =>
        c ? (
          <>
            <td className={`no ${c.kind}`}>{c.no}</td>
            <td className={`sg ${c.kind}`}>{sign(c.kind)}</td>
            <td className={`txt ${c.kind}`}>
              <Code text={c.text} lang={lang} marks={c.marks} kind={c.kind} />
            </td>
          </>
        ) : (
          <>
            <td className="no void" />
            <td className="sg void" />
            <td className="txt void" />
          </>
        );
      body = (
        <table className="dv-table split-mode">
          <colgroup>
            <col className="c-no" />
            <col className="c-sg" />
            <col />
            <col className="c-no" />
            <col className="c-sg" />
            <col />
          </colgroup>
          <thead>
            <tr>
              <th colSpan={3}>{t('Before')}</th>
              <th colSpan={3}>{t('After')}</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r, i) =>
              isHunk(r) ? (
                hunkRow(r, 6, i)
              ) : (
                <tr key={i}>
                  {side(r.left)}
                  {side(r.right)}
                </tr>
              ),
            )}
          </tbody>
        </table>
      );
    } else {
      const lines = unifiedLines(rows);
      const shown = lines.slice(0, limit);
      body = (
        <table className="dv-table unified-mode">
          <colgroup>
            <col className="c-no" />
            <col className="c-no" />
            <col className="c-sg" />
            <col />
          </colgroup>
          <tbody>
            {shown.map((l, i) =>
              isHunk(l) ? (
                hunkRow(l, 4, i)
              ) : (
                <tr key={i} className={l.cell.kind}>
                  <td className={`no ${l.cell.kind}`}>{l.oldNo ?? ''}</td>
                  <td className={`no ${l.cell.kind}`}>{l.newNo ?? ''}</td>
                  <td className={`sg ${l.cell.kind}`}>{sign(l.cell.kind)}</td>
                  <td className={`txt ${l.cell.kind}`}>
                    <Code text={l.cell.text} lang={lang} marks={l.cell.marks} kind={l.cell.kind} />
                  </td>
                </tr>
              ),
            )}
          </tbody>
        </table>
      );
    }
    const count = mode === 'split' ? rows.length : unifiedLines(rows).length;
    if (count > limit)
      body = (
        <>
          {body}
          <button type="button" className="dv-more" onClick={() => setLimit((l) => l + PAGE * 2)}>
            {t('Show {n} more of {remaining} remaining lines', { n: Math.min(PAGE * 2, count - limit), remaining: count - limit })}
          </button>
        </>
      );
  }

  return (
    <div className={`dv${wrap ? ' wrap' : ''}`} ref={ref}>
      {header}
      <div className="dv-scroll" style={maxHeight ? { maxHeight } : undefined}>
        {body}
      </div>
    </div>
  );
}
