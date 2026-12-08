export type LayerKind =
  | "presentation"
  | "interface"
  | "business"
  | "infrastructure";

export type NodeKind =
  | "module"
  | "file"
  | "service"
  | "controller"
  | "component"
  | "database"
  | "cache"
  | "queue"
  | "external";

export type EdgeKind =
  | "import"
  | "call"
  | "dataAccess"
  | "httpRequest"
  | "dependsOn";

export type EntryPointKind =
  | "httpApi"
  | "frontendPage"
  | "cliCommand"
  | "cronJob"
  | "main";

export interface SourceLocation {
  relativePath: string;
  startLine: number;
  endLine: number;
  symbolName?: string | null;
}

export interface LanguageStat {
  language: string;
  fileCount: number;
  lineCount: number;
}

export interface DirectoryHotspot {
  relativePath: string;
  fileCount: number;
  lineCount: number;
}

export interface DegradedLanguageNotice {
  language: string;
  extensions: string[];
  fileCount: number;
  message: string;
}

export interface ProjectSummary {
  totalFiles: number;
  totalDirectories?: number;
  analyzedFiles: number;
  ignoredFiles: number;
  totalLines: number;
  languages: LanguageStat[];
  frameworks: string[];
  infrastructure: string[];
  circularDependencyCount: number;
  isolatedModuleCount?: number;
  hotspotDirectories?: DirectoryHotspot[];
  entryPointCount?: number;
  infrastructureNodeCount?: number;
  externalEndpointCount?: number;
  degradedLanguages?: DegradedLanguageNotice[];
}

export interface ArchitectureLayer {
  id: string;
  kind: LayerKind;
  name: string;
  description: string;
  order: number;
}

export interface GraphNode {
  id: string;
  label: string;
  qualifiedName: string;
  kind: NodeKind;
  layer: LayerKind;
  language?: string | null;
  relativePath?: string | null;
  fileCount: number;
  lineCount: number;
  summary?: string | null;
  sourceLocations: SourceLocation[];
  tags: string[];
  isUtility: boolean;
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  kind: EdgeKind;
  label?: string | null;
  weight: number;
  isCircular: boolean;
  sourceLocations: SourceLocation[];
}

export interface CompactGraphView {
  nodes: GraphNode[];
  edges: GraphEdge[];
  collapsedToTopLevel?: boolean;
  aggregationNote?: string | null;
}

export interface EntryPoint {
  id: string;
  name: string;
  kind: EntryPointKind;
  method?: string | null;
  routeOrTarget?: string | null;
  nodeId: string;
  location: SourceLocation;
}

export interface StateTransition {
  from: string;
  to: string;
  trigger: string;
  location?: SourceLocation | null;
}

export interface StateMachine {
  id: string;
  name: string;
  states: string[];
  transitions: StateTransition[];
  sourceLocation: SourceLocation;
}

export interface ProjectGraphIR {
  schemaVersion: string;
  projectId: string;
  projectName: string;
  rootPath: string;
  generatedAt: string;
  summary: ProjectSummary;
  layers: ArchitectureLayer[];
  nodes: GraphNode[];
  edges: GraphEdge[];
  compactGraph?: CompactGraphView | null;
  entryPoints: EntryPoint[];
  stateMachines: StateMachine[];
  warnings: string[];
}

export interface EngineInfo {
  name: string;
  version: string;
  offlineZeroAi: boolean;
  supportedLanguages: string[];
}

export interface LanguageShare {
  language: string;
  fileCount: number;
  percentage: number;
}

export interface DiscoveredProject {
  id: string;
  name: string;
  rootPath: string;
  canonicalPath: string;
  relativePath: string;
  markers: string[];
  isMonorepo: boolean;
  isMonorepoChild: boolean;
  gitBranch?: string | null;
  gitRemoteUrl?: string | null;
  isDuplicateCopy: boolean;
  duplicateGroupKey?: string | null;
  fileCount: number;
  languages: LanguageShare[];
  frameworks: string[];
  infrastructure: string[];
  hasCache?: boolean;
  lastAnalyzedAt?: string | null;
}

export interface DiscoveryResult {
  parentPath: string;
  projects: DiscoveredProject[];
  elapsedMs: number;
  deduplicatedJunctions: number;
  cancelled: boolean;
  warnings: string[];
}

export type ArchitectureViewMode = "compact" | "detailed";

export function isExternalMiddlewareNode(node: Pick<GraphNode, "kind">): boolean {
  return (
    node.kind === "database" ||
    node.kind === "cache" ||
    node.kind === "queue" ||
    node.kind === "external"
  );
}
