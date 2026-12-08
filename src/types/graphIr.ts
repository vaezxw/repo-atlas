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

export interface ProjectSummary {
  totalFiles: number;
  analyzedFiles: number;
  ignoredFiles: number;
  totalLines: number;
  languages: LanguageStat[];
  frameworks: string[];
  infrastructure: string[];
  circularDependencyCount: number;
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
