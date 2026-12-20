import { FileX, ScrollText, TriangleExclamationPoint } from '../icons';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type AnalysisReport, type Risk } from '../api';
import { baseName, dirName, relativeTime, SCOPE_LABEL, STATUS_LABEL, STATUS_TITLE } from '../format';
import { DiffStat, Empty, SEVERITY_ICON, SeverityIcon } from './common';
import { byRecency } from './ChangedFiles';
import { t } from '../i18n';
import { evidenceDetail, riskDescription, riskTitle } from '../risk-text';

interface Row {
  kind: 'hunk' | 'add' | 'del' | 'ctx';
  oldNo?: number;
  newNo?: number;
  text: string;
}

function parseRows(patch: string): Row[] {
  const rows: Row[] = [];
  let oldNo = 0;
  let newNo = 0;
  let inHunk = false;
  for (const raw of patch.split('\n')) {
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/.exec(raw);
    if (h) {
      oldNo = Number(h[1]);
      newNo = Number(h[2]);
      inHunk = true;
      rows.push({ kind: 'hunk', text: raw });
      continue;
    }
    if (!inHunk || raw.startsWith('\\')) continue;
    if (raw.startsWith('diff --git')) {
      inHunk = false;
      continue;
    }
    if (raw.startsWith('+')) rows.push({ kind: 'add', newNo: newNo++, text: raw.slice(1) });
    else if (raw.startsWith('-')) rows.push({ kind: 'del', oldNo: oldNo++, text: raw.slice(1) });
    else if (raw.startsWith(' ')) rows.push({ kind: 'ctx', oldNo: oldNo++, newNo: newNo++, text: raw.slice(1) });
  }
  return rows;
}

interface Props {
  report: AnalysisReport;
  base: string | null;
  focus: { file: string; line?: number } | undefined;
  onFocus(file: string): void;
  /** Ended session: the diff is recomputed from the current files. */
  stale: boolean;
}

export function DiffView({ report, base, focus, onFocus, stale }: Props) {
  const ordered = useMemo(() => byRecency(report.changes), [report.changes]);
  const selected = report.changes.find((c) => c.path === focus?.file) ?? ordered[0];
  const [patch, setPatch] = useState<string>();
  const [error, setError] = useState<string>();
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!selected) return;
    let cancelled = false;
    setError(undefined);
    setPatch(undefined);
    api
      .patch(selected, base)
      .then((p) => !cancelled && setPatch(p))
      .catch((e: unknown) => !cancelled && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      cancelled = true;
    };
  }, [selected?.path, selected?.oldPath, selected?.status, base, report.generatedAt]);

  const rows = useMemo(() => (patch ? parseRows(patch) : []), [patch]);

  const notesByLine = useMemo(() => {
    const map = new Map<number, { risk: Risk; detail: string }[]>();
    if (!selected) return map;
    for (const r of report.risks)
      for (const e of r.evidence)
        if (e.file === selected.path && e.line) map.set(e.line, [...(map.get(e.line) ?? []), { risk: r, detail: e.detail }]);
    return map;
  }, [report.risks, selected?.path]);

  const fileRisks = useMemo(
    () =>
      selected
        ? report.risks.filter(
            (r) => r.files[0] === selected.path && r.severity !== 'info' && !r.rule.startsWith('contract.') && !r.evidence.some((e) => e.file === selected.path && e.line),
          )
        : [],
    [report.risks, selected?.path],
  );

  useEffect(() => {
    if (focus?.line === undefined) {
      scrollRef.current?.scrollTo({ top: 0 });
      return;
    }
    scrollRef.current?.querySelector(`[data-new="${focus.line}"]`)?.scrollIntoView({ block: 'center' });
  }, [rows, focus?.line]);

  if (!selected) return <Empty icon={FileX} title={t('No changes')} />;

  const contracts = report.contracts.filter((c) => c.file === selected.path && c.change !== 'added');
  const scope = report.scope?.find((s) => s.file === selected.path);

  return (
    <div className="diff">
      <aside className="diff-side">
        <div className="nav-label">
          {t('Files')} <span className="badge">{report.changes.length}</span>
        </div>
        <ul>
          {ordered.map((c) => {
            const worst = report.risks.find((r) => r.severity !== 'info' && (r.files[0] === c.path || r.evidence.some((e) => e.file === c.path && e.line)));
            return (
              <li key={c.path}>
                <button type="button" className={`diff-item${c.path === selected.path ? ' active' : ''}`} onClick={() => onFocus(c.path)} title={`${STATUS_TITLE()[c.status]}: ${c.path}`}>
                  <span className={`letter letter-${c.status}`}>{STATUS_LABEL[c.status]}</span>
                  <span className="di-body">
                    <span className="di-name">{baseName(c.path)}</span>
                    <span className="di-sub">
                      {dirName(c.path) || '/'}
                      {c.modifiedAt ? ` · ${relativeTime(c.modifiedAt)}` : ''}
                    </span>
                  </span>
                  {worst ? <SeverityIcon severity={worst.severity} size={14} /> : <span />}
                </button>
              </li>
            );
          })}
        </ul>
      </aside>

      <div className="diff-main">
        <header className="diff-head">
          <div style={{ minWidth: 0 }}>
            <div className="path">
              {selected.oldPath ? <span className="dir">{selected.oldPath} → </span> : null}
              {selected.path}
            </div>
            <div className="info">
              <span>{STATUS_TITLE()[selected.status]}</span>
              <DiffStat additions={selected.additions} deletions={selected.deletions} {...(selected.binary ? { binary: true } : {})} />
              {scope ? <span className={`chip${scope.verdict === 'unrelated' ? ' chip-warn' : scope.verdict === 'in-scope' ? ' chip-ok' : ''}`}>{SCOPE_LABEL()[scope.verdict]}</span> : null}
            </div>
          </div>
        </header>

        <div className="diff-scroll" ref={scrollRef}>
          {stale ? (
            <div className="banner">
              <TriangleExclamationPoint size={16} />
              {t('Session ended: this diff is recomputed from the current state of the files and may differ from what was analysed.')}
            </div>
          ) : null}

          {contracts.length || fileRisks.length ? (
            <div className="diff-notes">
              {contracts.map((c) => (
                <div key={c.symbol} className={`callout ${c.compatible ? 'info' : 'warn'}`}>
                  <ScrollText size={16} />
                  <div style={{ minWidth: 0 }}>
                    <div>
                      <code>{c.symbol}</code>{' '}
                      <span className="t2">
                        {c.change === 'removed' ? t('was removed from the public contract') : c.compatible ? t('gained optional parameters (compatible)') : t('had its signature changed')}
                      </span>
                    </div>
                    <div className="sig mono">
                      {c.before ? (
                        <>
                          <span>{t('before')}</span>
                          <code className="sig-before">{c.before}</code>
                        </>
                      ) : null}
                      {c.after ? (
                        <>
                          <span>{t('after')}</span>
                          <code className="sig-after">{c.after}</code>
                        </>
                      ) : null}
                    </div>
                  </div>
                </div>
              ))}
              {fileRisks.map((r) => {
                const Icon = SEVERITY_ICON[r.severity];
                return (
                  <div key={r.id} className="callout">
                    <span className={`sev sev-${r.severity}`}>
                      <Icon size={16} />
                    </span>
                    <div>
                      <div style={{ fontWeight: 500 }}>{riskTitle(r)}</div>
                      <div className="t2 sm">{riskDescription(r)}</div>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}

          {error ? (
            <div className="banner error" style={{ margin: '16px 24px 0' }}>
              <TriangleExclamationPoint size={16} />
              {error}
            </div>
          ) : null}

          {selected.binary ? (
            <Empty icon={FileX} title={t('Binary file')}>{t('There is no text diff for this file.')}</Empty>
          ) : patch !== undefined && !rows.length ? (
            <Empty icon={FileX} title={t('No text diff')} />
          ) : rows.length ? (
            <div className="code-wrap">
              <table className="code">
                <tbody>
                  {rows.map((row, i) => {
                    const notes = row.kind !== 'del' && row.newNo !== undefined ? notesByLine.get(row.newNo) : undefined;
                    const focused = focus?.line !== undefined && row.kind !== 'del' && row.newNo === focus.line;
                    return [
                      <tr key={i} className={`${row.kind}${focused ? ' focus' : ''}`} data-new={row.kind !== 'del' ? row.newNo : undefined}>
                        {row.kind === 'hunk' ? (
                          <td colSpan={4} style={{ paddingLeft: 12 }}>
                            {row.text}
                          </td>
                        ) : (
                          <>
                            <td className="no">{row.oldNo ?? ''}</td>
                            <td className="no">{row.newNo ?? ''}</td>
                            <td className="sign">{row.kind === 'add' ? '+' : row.kind === 'del' ? '−' : ''}</td>
                            <td className="txt">{row.text || ' '}</td>
                          </>
                        )}
                      </tr>,
                      notes ? (
                        <tr key={`${i}-n`} className="note">
                          <td colSpan={3} />
                          <td>
                            {notes.map((n) => {
                              const Icon = SEVERITY_ICON[n.risk.severity];
                              return (
                                <div key={n.risk.id} className="review">
                                  <span className={`sev sev-${n.risk.severity}`}>
                                    <Icon size={16} />
                                  </span>
                                  <div>
                                    <div className="t">{riskTitle(n.risk)}</div>
                                    <div className="d">{evidenceDetail({ kind: 'diff', detail: n.detail })}</div>
                                  </div>
                                </div>
                              );
                            })}
                          </td>
                        </tr>
                      ) : null,
                    ];
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <div style={{ padding: 24 }}>
              <div className="skeleton" style={{ height: 160 }} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
