export type Severity = 'info' | 'low' | 'medium' | 'high' | 'critical';

export interface ProjectInfo {
  root: string;
  name: string;
  isGitRepo: boolean;
  branch?: string;
  head?: string;
  packageManager?: string;
  technologies: string[];
  fileCount: number;
  sourceFileCount: number;
  files: string[];
}

export type ChangeStatus = 'added' | 'modified' | 'deleted' | 'renamed' | 'copied' | 'type-changed';

export interface ChangedFile {
  /** Current path (relative, posix). For deleted files, the path that was removed. */
  path: string;
  /** Previous path for renames/copies. */
  oldPath?: string;
  status: ChangeStatus;
  /** True when the file is not tracked by git yet. */
  untracked?: boolean;
  additions: number;
  deletions: number;
  binary?: boolean;
  /** Last modification time of the file on disk (absent for deleted files). */
  modifiedAt?: string;
}

export type ImportResolution =
  | { kind: 'internal'; path: string }
  | { kind: 'external'; packageName: string }
  | { kind: 'builtin'; name: string }
  | { kind: 'unresolved' };

export interface DependencyEdge {
  from: string;
  to: string;
  specifier: string;
}

export interface UnresolvedImport {
  from: string;
  specifier: string;
}

export interface DependencyGraph {
  nodes: string[];
  edges: DependencyEdge[];
  /** file -> external package names it imports */
  external: Record<string, string[]>;
  unresolved: UnresolvedImport[];
}

export interface ExportSignature {
  name: string;
  kind: string;
  signature: string;
  /** For functions: normalized parameters, return type and type parameters. */
  fn?: { params: string[]; returns: string; typeParams: string };
}

export interface ContractChange {
  file: string;
  symbol: string;
  symbolKind: string;
  change: 'removed' | 'added' | 'changed';
  before?: string;
  after?: string;
  /** True when the change cannot break existing callers (e.g. only optional parameters appended). */
  compatible?: boolean;
}

export interface ImpactedFile {
  path: string;
  /** 1 = imports a changed file directly. */
  distance: number;
  /** Chain from the changed file to this file, e.g. [changed, a, this]. */
  via: string[];
}

export interface ImpactResult {
  changed: string[];
  direct: ImpactedFile[];
  transitive: ImpactedFile[];
}

/** One place where an imported name is used: evidence for a relation. */
export interface SymbolUse {
  symbol: string;
  line: number;
  /** The source line, trimmed. */
  text: string;
}

export interface ImportBinding {
  kind: 'import' | 're-export' | 'require' | 'dynamic' | 'side-effect';
  /** Imported names; 'default' for default imports, '*' when the whole module is used. */
  symbols: string[];
  /** Line of the import statement. */
  line?: number;
  /** Where the imported names are used in the importing file (first few). */
  uses?: SymbolUse[];
}

/** An imported symbol whose public contract changed incompatibly. */
export interface AffectedSymbol {
  /** Name used by the importer. */
  symbol: string;
  change: 'removed' | 'changed';
  /** File that declares it, when the import goes through re-exports. */
  file?: string;
  /** Name in the declaring file, when a re-export renames it. */
  declaredAs?: string;
}

export interface ImpactGraphNode {
  path: string;
  /** changed: altered in this change; dependency: imported by a changed file; dependent: depends on a changed file. */
  role: 'changed' | 'dependency' | 'dependent';
  /** changed / related (dependency) / ok, attention, broken (dependents). */
  state: 'changed' | 'related' | 'ok' | 'attention' | 'broken';
  /** 0 for changed files, -1 for dependencies, 1.. for dependents. */
  distance: number;
  status?: ChangeStatus;
  isTest: boolean;
  /** For dependents: chain from a changed file to this one. */
  via?: string[];
  /** file (default), an external package ("npm:<name>") or a changed configuration file. */
  kind?: 'file' | 'package' | 'config';
  /** Package added to a manifest in this change. */
  isNew?: boolean;
}

export interface ImpactGraphEdge {
  /** Importer. */
  from: string;
  /** Imported file. */
  to: string;
  specifier: string;
  kind: ImportBinding['kind'] | 'manifest' | 'unknown';
  symbols: string[];
  /**
   * dependency: a changed file uses it · dependent: uses a changed file, nothing it uses changed contract ·
   * potential: uses something whose contract changed · broken: uses something removed (proven) ·
   * unknown: the link exists but what is used could not be determined.
   */
  relation: 'dependency' | 'dependent' | 'potential' | 'broken' | 'unknown';
  /** Line of the import in the importing file. */
  line?: number;
  /** Where the imported names are used in the importing file. */
  uses?: SymbolUse[];
  /** Imported symbols whose public contract changed incompatibly in this change. */
  affected?: AffectedSymbol[];
  targetDeleted?: boolean;
}

export interface ImpactGraph {
  nodes: ImpactGraphNode[];
  edges: ImpactGraphEdge[];
  /** Nodes left out to keep the graph readable. */
  truncated: number;
}

export type EvidenceKind = 'diff' | 'dependency' | 'contract' | 'manifest' | 'intent' | 'file';

export interface Evidence {
  kind: EvidenceKind;
  detail: string;
  file?: string;
  line?: number;
}

export interface Risk {
  id: string;
  rule: string;
  severity: Severity;
  title: string;
  description: string;
  files: string[];
  evidence: Evidence[];
  /** The values the title and description are built from, so an interface can word them in another language. */
  params?: Record<string, string | number>;
}

export interface ChangeIntent {
  /** Original request, as written by the user or forwarded by the agent. */
  request: string;
  goals?: string[];
  /** Who provided it: "cli", "mcp:<client>", etc. */
  source?: string;
}

export type ScopeVerdict = 'in-scope' | 'related' | 'unrelated' | 'undetermined';

export interface ScopeAssessment {
  file: string;
  verdict: ScopeVerdict;
  matchedTerms: string[];
  relatedTo?: string;
}

export interface ManifestChange {
  file: string;
  section: string;
  name: string;
  change: 'added' | 'removed' | 'changed';
  before?: string;
  after?: string;
}

export interface AnalysisSummary {
  filesChanged: number;
  additions: number;
  deletions: number;
  contractChanges: number;
  directlyImpacted: number;
  transitivelyImpacted: number;
  risksBySeverity: Record<Severity, number>;
  highestSeverity: Severity | null;
}

export interface AnalysisReport {
  version: 1;
  generatedAt: string;
  durationMs: number;
  project: { root: string; name: string; branch?: string; head?: string };
  /** Revision compared against (sha), or null when the repository has no commits. */
  base: string | null;
  intent?: ChangeIntent;
  summary: AnalysisSummary;
  changes: ChangedFile[];
  contracts: ContractChange[];
  manifests: ManifestChange[];
  impact: ImpactResult;
  risks: Risk[];
  scope?: ScopeAssessment[];
  /** Relevant slice of the dependency graph (absent in reports from older versions). */
  graph?: ImpactGraph;
  /** Stable hash of the change set: same files and same diffs give the same value. */
  fingerprint?: string;
}

export interface ReviewDecision {
  id: string;
  at: string;
  decision: 'approved' | 'rejected';
  fingerprint: string;
  sessionId?: string;
  note?: string;
  filesChanged: number;
  highestSeverity: Severity | null;
}

export type SessionEventType =
  | 'session.started'
  | 'session.stopped'
  | 'intent.set'
  | 'fs.change'
  | 'preexisting.changes'
  | 'analysis.completed'
  | 'analysis.failed'
  | 'agent.event';

export interface SessionEvent {
  at: string;
  type: SessionEventType;
  data?: Record<string, unknown>;
}

export interface ChangeSession {
  id: string;
  projectRoot: string;
  startedAt: string;
  endedAt?: string;
  base: string | null;
  intent?: ChangeIntent;
  events: SessionEvent[];
  latestReport?: AnalysisReport;
}
