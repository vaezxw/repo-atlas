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
  originalLabel?: string | null;
  customName?: string | null;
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
  hidden?: boolean;
  collapsed?: boolean;
  highlighted?: boolean;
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
  moduleGroup?: string | null;
  docSummary?: string | null;
  location: SourceLocation;
}

export interface CallRelation {
  id: string;
  sourceNodeId: string;
  targetNodeId?: string | null;
  calleeName: string;
  receiver?: string | null;
  edgeKind: EdgeKind;
  label?: string | null;
  isNoise: boolean;
  isUnresolved: boolean;
  isDynamic: boolean;
  location: SourceLocation;
}

export type CallFlowNodeKind =
  | "entry"
  | "internal"
  | "infrastructure"
  | "unresolved";

export interface CallFlowNode {
  id: string;
  sourceNodeId?: string | null;
  entryId?: string | null;
  entryMethod?: string | null;
  label: string;
  originalLabel?: string | null;
  qualifiedName: string;
  kind: CallFlowNodeKind;
  layer: LayerKind;
  depth: number;
  isUnresolved: boolean;
  isNoise: boolean;
  relativePath?: string | null;
  location?: SourceLocation | null;
}

export interface CallFlowEdge {
  id: string;
  source: string;
  target: string;
  label: string;
  stepOrder: number;
  depth: number;
  kind: EdgeKind;
  isRecursive: boolean;
  isUnresolved: boolean;
  isNoise: boolean;
  location?: SourceLocation | null;
}

export interface SequenceParticipant {
  id: string;
  sourceNodeId?: string | null;
  label: string;
  originalLabel?: string | null;
  qualifiedName: string;
  layer: LayerKind;
  kind: CallFlowNodeKind;
  isUnresolved: boolean;
}

export interface SequenceMessage {
  id: string;
  stepOrder: number;
  fromParticipantId: string;
  toParticipantId: string;
  label: string;
  depth: number;
  kind: EdgeKind;
  isRecursive: boolean;
  isUnresolved: boolean;
  isNoise: boolean;
  location?: SourceLocation | null;
}

export interface CallFlowGraph {
  selectedEntryIds: string[];
  entryTitles: string[];
  maxDepth: number;
  filterNoise: boolean;
  nodes: CallFlowNode[];
  edges: CallFlowEdge[];
  participants: SequenceParticipant[];
  messages: SequenceMessage[];
  filteredNoiseCount: number;
  truncatedCycleCount: number;
  unresolvedCount: number;
}

export interface NodeAnnotation {
  customName?: string | null;
  hidden: boolean;
  collapsed: boolean;
  highlighted: boolean;
}

export interface NodeAnnotationPatch {
  customName?: string | null;
  hidden?: boolean;
  collapsed?: boolean;
  highlighted?: boolean;
}

export interface ProjectAnnotations {
  projectId: string;
  updatedAt: string;
  nodes: Record<string, NodeAnnotation>;
}

export interface SourceLocationDetail {
  relativePath: string;
  absolutePath?: string | null;
  existsOnDisk: boolean;
  startLine: number;
  endLine: number;
  symbolName?: string | null;
  codeSnippet?: string | null;
  commentExcerpt?: string | null;
}

export interface TraceEdgeSummary {
  edgeId: string;
  peerNodeId: string;
  peerLabel: string;
  kind: EdgeKind;
  label?: string | null;
  weight: number;
  isCircular: boolean;
  sourceLocations: SourceLocation[];
}

export interface SourceTraceDetail {
  targetId: string;
  targetKind: "node" | "edge";
  title: string;
  originalTitle?: string | null;
  qualifiedName: string;
  summary?: string | null;
  locations: SourceLocationDetail[];
  incomingEdges: TraceEdgeSummary[];
  outgoingEdges: TraceEdgeSummary[];
}

export interface ExternalOpenResult {
  ok: boolean;
  usedEditor: string;
  fallbackUsed: boolean;
  message: string;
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
  callRelations?: CallRelation[];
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
