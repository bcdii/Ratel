import type { DependencyGraph, ImpactedFile, ImpactResult } from './types.js';

export function reverseAdjacency(graph: DependencyGraph): Map<string, string[]> {
  const rev = new Map<string, string[]>();
  for (const e of graph.edges) {
    const list = rev.get(e.to);
    if (list) {
      if (!list.includes(e.from)) list.push(e.from);
    } else rev.set(e.to, [e.from]);
  }
  return rev;
}

/**
 * Walks the reverse dependency graph from the changed files.
 * Every reached file gets its shortest distance and the chain that reaches it.
 */
export function computeImpact(graph: DependencyGraph, changed: string[], maxDepth = 10): ImpactResult {
  const rev = reverseAdjacency(graph);
  const changedSet = new Set(changed);
  const seen = new Map<string, ImpactedFile>();
  let frontier = changed.map((c) => ({ path: c, via: [c] }));

  for (let depth = 1; depth <= maxDepth && frontier.length; depth++) {
    const next: { path: string; via: string[] }[] = [];
    for (const node of frontier) {
      for (const dependent of rev.get(node.path) ?? []) {
        if (changedSet.has(dependent) || seen.has(dependent)) continue;
        const via = [...node.via, dependent];
        seen.set(dependent, { path: dependent, distance: depth, via });
        next.push({ path: dependent, via });
      }
    }
    frontier = next;
  }

  const all = [...seen.values()].sort((a, b) => a.distance - b.distance || a.path.localeCompare(b.path));
  return {
    changed: [...changedSet].sort(),
    direct: all.filter((f) => f.distance === 1),
    transitive: all.filter((f) => f.distance > 1),
  };
}

/** Number of files that depend on `file`, directly or transitively. */
export function dependentCount(graph: DependencyGraph, file: string, maxDepth = 10): number {
  const r = computeImpact(graph, [file], maxDepth);
  return r.direct.length + r.transitive.length;
}
