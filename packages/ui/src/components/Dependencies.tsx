import { CornerDownRight, FileCode, Network } from '../icons';
import type { AnalysisReport } from '../api';
import { Empty, Path } from './common';
import { plural, t } from '../i18n';

interface TreeNode {
  path: string;
  children: Map<string, TreeNode>;
}

function insert(root: TreeNode, chain: string[]): void {
  let node = root;
  for (const p of chain) {
    let next = node.children.get(p);
    if (!next) {
      next = { path: p, children: new Map() };
      node.children.set(p, next);
    }
    node = next;
  }
}

function count(node: TreeNode): number {
  let n = 0;
  for (const c of node.children.values()) n += 1 + count(c);
  return n;
}

function Branch({ node, depth }: { node: TreeNode; depth: number }) {
  const kids = [...node.children.values()].sort((a, b) => a.path.localeCompare(b.path));
  return (
    <ul className="tree">
      {kids.map((k) => (
        <li key={k.path}>
          <div className="tree-node">
            <CornerDownRight size={14} />
            <Path path={k.path} />
            <span className="t3">{depth === 0 ? t('imports directly') : t('level {n}', { n: depth + 1 })}</span>
          </div>
          {k.children.size ? <Branch node={k} depth={depth + 1} /> : null}
        </li>
      ))}
    </ul>
  );
}

export function Dependencies({ report, onOpenFile }: { report: AnalysisReport; onOpenFile(file: string): void }) {
  if (!report.changes.length) return <Empty icon={Network} title={t('No changes')} />;

  const roots = new Map<string, TreeNode>();
  for (const f of [...report.impact.direct, ...report.impact.transitive]) {
    const [origin, ...rest] = f.via;
    if (!origin) continue;
    let root = roots.get(origin);
    if (!root) {
      root = { path: origin, children: new Map() };
      roots.set(origin, root);
    }
    insert(root, rest);
  }
  const isolated = report.changes.filter((c) => !roots.has(c.path) && !roots.has(c.oldPath ?? ''));
  const changed = new Set(report.changes.map((c) => c.path));

  if (!roots.size) {
    return (
      <Empty icon={Network} title={t('No impact beyond the changes')}>
        {t('No unchanged file imports the modified files.')}
      </Empty>
    );
  }

  return (
    <>
      <p className="t2" style={{ margin: '0 0 16px', maxWidth: 760 }}>
        {t('Files that were not changed but import a changed file, directly or indirectly. This is how a change spreads.')}
      </p>
      {[...roots.values()]
        .sort((a, b) => count(b) - count(a))
        .map((root) => {
          const contracts = report.contracts.filter((c) => c.file === root.path && c.change !== 'added' && !c.compatible).length;
          return (
            <section key={root.path} className="card">
              <header className="card-head">
                <span className="file" style={{ minWidth: 0 }}>
                  <FileCode size={15} />
                  {changed.has(root.path) ? (
                    <button type="button" className="link" onClick={() => onOpenFile(root.path)}>
                      <Path path={root.path} />
                    </button>
                  ) : (
                    <Path path={root.path} />
                  )}
                  {contracts ? <span className="chip chip-warn">{plural(contracts, '{n} contract changed', '{n} contracts changed')}</span> : null}
                </span>
                <span className="t2 sm" style={{ whiteSpace: 'nowrap' }}>
                  {t('{n} affected', { n: count(root) })}
                </span>
              </header>
              <div className="card-body">
                <Branch node={root} depth={0} />
              </div>
            </section>
          );
        })}
      {isolated.length ? (
        <section className="card">
          <header className="card-head">
            <div>
              <h2>{t('No unchanged dependents')}</h2>
              <div className="desc">{t('May be imported by other files in this same change')}</div>
            </div>
          </header>
          <div className="card-body" style={{ display: 'grid', gap: 8 }}>
            {isolated.map((c) => (
              <button key={c.path} type="button" className="link file" onClick={() => onOpenFile(c.path)}>
                <FileCode size={15} />
                <Path path={c.path} />
              </button>
            ))}
          </div>
        </section>
      ) : null}
    </>
  );
}
