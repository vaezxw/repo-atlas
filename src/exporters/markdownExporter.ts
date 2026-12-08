import type {
  EntryPoint,
  GraphEdge,
  GraphNode,
  LayerKind,
  ProjectGraphIR,
} from "../types/graphIr";
import { isExternalMiddlewareNode } from "../types/graphIr";

export type DiagramKind = "architecture" | "callFlow";

export interface DiagramExportOptions {
  /** Prefer Chinese / custom labels keyed by node id. */
  displayNames?: Record<string, string>;
  /** When true (default), strip absolute / home / drive prefixes from path-like labels. */
  redactPaths?: boolean;
  /** Optional project root used to keep only project-relative paths. */
  projectRoot?: string;
  /** Include utility nodes (default false for architecture readability). */
  includeUtilities?: boolean;
  /** Max hop depth for entry call-flow traversal (default 8). */
  maxCallDepth?: number;
}

export interface MarkdownReportSections {
  projectOverview: boolean;
  layeredArchitecture: boolean;
  entryCallFlow: boolean;
  moduleApiAppendix: boolean;
}

export interface MarkdownReportOptions {
  graph: ProjectGraphIR;
  title: string;
  reporter: string;
  date: string;
  sections?: Partial<MarkdownReportSections>;
  /** Path redaction is ON by default (PRD F5.3 privacy). */
  redactPaths?: boolean;
  displayNames?: Record<string, string>;
}

export const DEFAULT_MARKDOWN_SECTIONS: MarkdownReportSections = {
  projectOverview: true,
  layeredArchitecture: true,
  entryCallFlow: true,
  moduleApiAppendix: true,
};

const LAYER_ORDER: LayerKind[] = [
  "presentation",
  "interface",
  "business",
  "infrastructure",
];

const LAYER_FALLBACK_NAME: Record<LayerKind, string> = {
  presentation: "交互接入层",
  interface: "接口与路由层",
  business: "核心业务与引擎层",
  infrastructure: "数据与基础设施层",
};

const DEFAULT_MAX_CALL_DEPTH = 8;

const WIN_ABS_PATH_RE = /[A-Za-z]:(?:\\|\/)[^\s"'`()[\]{}|,;]*/g;
const POSIX_HOME_PATH_RE =
  /\/(?:Users|home|Documents and Settings)\/[^\s"'`()[\]{}|,;]*/gi;
const POSIX_ROOT_PATH_RE =
  /\/(?:var|opt|tmp|usr|etc|private|Volumes)\/[^\s"'`()[\]{}|,;]*/g;

/** Escape text for Mermaid quoted node / subgraph labels. */
export function escapeMermaidLabel(raw: string): string {
  // Placeholder pass keeps HTML entities from being re-escaped.
  const held: string[] = [];
  const hold = (entity: string): string => {
    held.push(entity);
    return `\u0000${held.length - 1}\u0000`;
  };

  const entityMap: Record<string, string> = {
    "#": "#35;",
    '"': "#quot;",
    ";": "#59;",
    "{": "#123;",
    "}": "#125;",
    "|": "#124;",
    "<": "#60;",
    ">": "#62;",
    "[": "#91;",
    "]": "#93;",
    "(": "#40;",
    ")": "#41;",
    "`": "#96;",
  };

  const escaped = raw
    .replace(/\r\n|\r|\n/g, " ")
    .replace(/[#";{}|<>[\]()`]/g, (ch) => hold(entityMap[ch] ?? ch));

  return escaped.replace(/\u0000(\d+)\u0000/g, (_, index: string) => {
    return held[Number(index)] ?? "";
  });
}

/** Escape text for PlantUML string literals. */
export function escapePlantUmlLabel(raw: string): string {
  return raw.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r\n|\r|\n/g, " ");
}

/** Escape pipe and newlines so Markdown table cells stay intact. */
export function escapeMarkdownTableCell(raw: string): string {
  return raw.replace(/\r\n|\r|\n/g, " ").replace(/\|/g, "\\|");
}

/**
 * Sanitize a Graph IR id into a Mermaid-safe identifier (letters, digits, underscore).
 * Deterministic and stable for the same input.
 */
export function toMermaidSafeId(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_]/g, "_");
  if (!cleaned) return "n_empty";
  return /^[A-Za-z_]/.test(cleaned) ? cleaned : `n_${cleaned}`;
}

function redactOneAbsolute(
  absolute: string,
  projectRoot?: string
): string {
  let value = absolute.replace(/\\/g, "/");

  if (projectRoot) {
    const rootNorm = projectRoot.replace(/\\/g, "/").replace(/\/+$/, "");
    const lower = value.toLowerCase();
    const rootLower = rootNorm.toLowerCase();
    if (lower === rootLower) return ".";
    if (lower.startsWith(`${rootLower}/`)) {
      return value.slice(rootNorm.length + 1);
    }
  }

  // Windows / POSIX user-home prefixes → keep project-relative trail
  const homeMatch = value.match(
    /^(?:[A-Za-z]:)?\/?(?:Users|home|Documents and Settings)\/[^/]+\/(.*)$/i
  );
  if (homeMatch) {
    return homeMatch[1] || ".";
  }

  // Non-Users Windows drive: do not keep full hierarchy after stripping the drive
  const winMatch = value.match(/^[A-Za-z]:\/(.+)$/);
  if (winMatch) {
    const parts = winMatch[1].split("/").filter(Boolean);
    const base = parts[parts.length - 1] || "path";
    return `[redacted]/${base}`;
  }

  // Other absolute POSIX roots (/var, /opt, …)
  if (value.startsWith("/")) {
    const parts = value.split("/").filter(Boolean);
    const base = parts[parts.length - 1] || "path";
    return `[redacted]/${base}`;
  }

  return value;
}

/**
 * Strip drive letters / user-home absolute prefixes; keep project-relative paths only.
 * Also scrubs embedded Windows / POSIX absolute paths inside free-form strings.
 * Does not mangle HTTP-style routes such as `/api/orders` or multi-segment routes.
 * Enabled by default for all Markdown / diagram exports.
 */
export function redactPath(
  input: string,
  options?: { projectRoot?: string; enabled?: boolean }
): string {
  const enabled = options?.enabled ?? true;
  if (!enabled || !input) return input;

  const root = options?.projectRoot?.replace(/\\/g, "/")?.replace(/\/+$/, "");
  const normalized = input.replace(/\\/g, "/");

  const isWinAbs = /^[A-Za-z]:\//.test(normalized);
  const isPosixHome = /^\/(?:Users|home|Documents and Settings)\//i.test(
    normalized
  );
  const isPosixKnownRoot =
    /^\/(?:var|opt|tmp|usr|etc|private|Volumes)\//i.test(normalized);

  if (isWinAbs || isPosixHome || isPosixKnownRoot) {
    return redactOneAbsolute(normalized, root);
  }

  // Scrub embedded absolute paths inside comments / mixed strings; leave HTTP routes alone.
  let value = input;
  value = value.replace(WIN_ABS_PATH_RE, (match) =>
    redactOneAbsolute(match, root)
  );
  value = value.replace(POSIX_HOME_PATH_RE, (match) =>
    redactOneAbsolute(match, root)
  );
  value = value.replace(POSIX_ROOT_PATH_RE, (match) =>
    redactOneAbsolute(match, root)
  );
  return value;
}

function maybeRedactLabel(
  label: string,
  options?: DiagramExportOptions
): string {
  if (options?.redactPaths === false) return label;
  if (!/[\\/]/.test(label) && !/^[A-Za-z]:/.test(label)) return label;
  return redactPath(label, {
    projectRoot: options?.projectRoot,
    enabled: true,
  });
}

function resolveDisplayName(
  node: GraphNode,
  options?: DiagramExportOptions
): string {
  const override = options?.displayNames?.[node.id];
  const base = override ?? node.label;
  return maybeRedactLabel(base, options);
}

function selectNodes(
  graph: ProjectGraphIR,
  options?: DiagramExportOptions
): GraphNode[] {
  const includeUtilities = options?.includeUtilities ?? false;
  return [...graph.nodes]
    .filter((n) => includeUtilities || !n.isUtility)
    .sort((a, b) => a.id.localeCompare(b.id));
}

function selectEdges(
  graph: ProjectGraphIR,
  nodeIds: Set<string>
): GraphEdge[] {
  return [...graph.edges]
    .filter((e) => nodeIds.has(e.source) && nodeIds.has(e.target))
    .sort((a, b) => a.id.localeCompare(b.id));
}

function layerTitle(graph: ProjectGraphIR, kind: LayerKind): string {
  const found = graph.layers.find((l) => l.kind === kind);
  return found?.name ?? LAYER_FALLBACK_NAME[kind];
}

function chineseLayerName(graph: ProjectGraphIR, kind: LayerKind): string {
  return layerTitle(graph, kind);
}

function redactLocationPath(
  relativePath: string | null | undefined,
  options?: DiagramExportOptions
): string {
  if (!relativePath) return "-";
  return redactPath(relativePath, {
    projectRoot: options?.projectRoot,
    enabled: options?.redactPaths ?? true,
  });
}

/**
 * Deterministic layered architecture Mermaid flowchart.
 * Escapes special characters so output is Mermaid-syntax-safe; supports Chinese labels.
 */
export function graphToMermaid(
  graph: ProjectGraphIR,
  options: DiagramExportOptions = {}
): string {
  const redact = options.redactPaths ?? true;
  const opts: DiagramExportOptions = {
    ...options,
    redactPaths: redact,
    projectRoot: options.projectRoot ?? graph.rootPath,
  };

  const nodes = selectNodes(graph, opts);
  const nodeIds = new Set(nodes.map((n) => n.id));
  const edges = selectEdges(graph, nodeIds);

  const lines: string[] = ["flowchart TB"];

  for (const kind of LAYER_ORDER) {
    const layerNodes = nodes.filter((n) => n.layer === kind);
    if (layerNodes.length === 0) continue;
    const subId = toMermaidSafeId(`layer_${kind}`);
    const subLabel = escapeMermaidLabel(layerTitle(graph, kind));
    lines.push(`  subgraph ${subId}["${subLabel}"]`);
    for (const node of layerNodes) {
      const id = toMermaidSafeId(node.id);
      const label = escapeMermaidLabel(resolveDisplayName(node, opts));
      lines.push(`    ${id}["${label}"]`);
    }
    lines.push("  end");
  }

  for (const edge of edges) {
    const from = toMermaidSafeId(edge.source);
    const to = toMermaidSafeId(edge.target);
    if (edge.label) {
      const edgeLabel = escapeMermaidLabel(maybeRedactLabel(edge.label, opts));
      lines.push(`  ${from} -->|"${edgeLabel}"| ${to}`);
    } else {
      lines.push(`  ${from} --> ${to}`);
    }
  }

  return `${lines.join("\n")}\n`;
}

/**
 * Deterministic PlantUML component diagram for the same layered graph.
 */
export function graphToPlantUml(
  graph: ProjectGraphIR,
  options: DiagramExportOptions = {}
): string {
  const redact = options.redactPaths ?? true;
  const opts: DiagramExportOptions = {
    ...options,
    redactPaths: redact,
    projectRoot: options.projectRoot ?? graph.rootPath,
  };

  const nodes = selectNodes(graph, opts);
  const nodeIds = new Set(nodes.map((n) => n.id));
  const edges = selectEdges(graph, nodeIds);

  const lines: string[] = ["@startuml", "skinparam packageStyle rectangle"];

  for (const kind of LAYER_ORDER) {
    const layerNodes = nodes.filter((n) => n.layer === kind);
    if (layerNodes.length === 0) continue;
    const pkg = escapePlantUmlLabel(layerTitle(graph, kind));
    lines.push(`package "${pkg}" {`);
    for (const node of layerNodes) {
      const id = toMermaidSafeId(node.id);
      const label = escapePlantUmlLabel(resolveDisplayName(node, opts));
      lines.push(`  component "${label}" as ${id}`);
    }
    lines.push("}");
  }

  for (const edge of edges) {
    const from = toMermaidSafeId(edge.source);
    const to = toMermaidSafeId(edge.target);
    if (edge.label) {
      const edgeLabel = escapePlantUmlLabel(maybeRedactLabel(edge.label, opts));
      lines.push(`${from} --> ${to} : ${edgeLabel}`);
    } else {
      lines.push(`${from} --> ${to}`);
    }
  }

  lines.push("@enduml");
  return `${lines.join("\n")}\n`;
}

function isCallFlowEdge(edge: GraphEdge): boolean {
  return (
    edge.kind === "call" ||
    edge.kind === "httpRequest" ||
    edge.kind === "dataAccess"
  );
}

/** Multi-hop BFS from entry nodes with depth limit and cycle dedupe. */
function collectCallFlowReachable(
  graph: ProjectGraphIR,
  options: DiagramExportOptions
): { nodeIds: Set<string>; edges: GraphEdge[] } {
  const includeUtilities = options.includeUtilities ?? false;
  const maxDepth = options.maxCallDepth ?? DEFAULT_MAX_CALL_DEPTH;
  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));

  const isAllowed = (id: string, asEntry = false): boolean => {
    const node = nodeById.get(id);
    if (!node) return false;
    if (asEntry) return true;
    if (!includeUtilities && node.isUtility) return false;
    return true;
  };

  const callEdges = [...graph.edges]
    .filter(isCallFlowEdge)
    .sort((a, b) => a.id.localeCompare(b.id));

  const outgoing = new Map<string, GraphEdge[]>();
  for (const edge of callEdges) {
    const list = outgoing.get(edge.source);
    if (list) list.push(edge);
    else outgoing.set(edge.source, [edge]);
  }

  const entryNodeIds = [...new Set(graph.entryPoints.map((e) => e.nodeId))];
  const reachable = new Set<string>();
  const usedEdgeIds = new Set<string>();

  const walkFrom = (startId: string) => {
    if (!nodeById.has(startId)) return;
    const queue: Array<{ id: string; depth: number }> = [
      { id: startId, depth: 0 },
    ];
    const visited = new Set<string>();

    while (queue.length > 0) {
      const current = queue.shift()!;
      if (visited.has(current.id)) continue;
      visited.add(current.id);

      const asEntry = current.depth === 0 && entryNodeIds.includes(current.id);
      if (!isAllowed(current.id, asEntry)) continue;
      reachable.add(current.id);

      if (current.depth >= maxDepth) continue;

      for (const edge of outgoing.get(current.id) ?? []) {
        if (visited.has(edge.target)) {
          // Cycle edge back to an already-seen node: keep the edge if both ends stay
          if (reachable.has(edge.target) || isAllowed(edge.target)) {
            usedEdgeIds.add(edge.id);
          }
          continue;
        }
        if (!isAllowed(edge.target)) continue;
        usedEdgeIds.add(edge.id);
        queue.push({ id: edge.target, depth: current.depth + 1 });
      }
    }
  };

  for (const entryId of entryNodeIds.sort((a, b) => a.localeCompare(b))) {
    walkFrom(entryId);
  }

  // If no entry points, fall back to all call-graph participants (respect utilities filter)
  if (reachable.size === 0) {
    for (const edge of callEdges) {
      if (isAllowed(edge.source)) reachable.add(edge.source);
      if (isAllowed(edge.target)) reachable.add(edge.target);
      if (reachable.has(edge.source) && reachable.has(edge.target)) {
        usedEdgeIds.add(edge.id);
      }
    }
  }

  const edges = callEdges.filter(
    (e) =>
      usedEdgeIds.has(e.id) &&
      reachable.has(e.source) &&
      reachable.has(e.target)
  );

  return { nodeIds: reachable, edges };
}

/** Key entry / call-flow Mermaid focused on entryPoints and call/http edges. */
export function graphToEntryCallFlowMermaid(
  graph: ProjectGraphIR,
  options: DiagramExportOptions = {}
): string {
  const redact = options.redactPaths ?? true;
  const opts: DiagramExportOptions = {
    ...options,
    redactPaths: redact,
    projectRoot: options.projectRoot ?? graph.rootPath,
    includeUtilities: options.includeUtilities ?? false,
  };

  const { nodeIds, edges } = collectCallFlowReachable(graph, opts);

  const nodes = [...graph.nodes]
    .filter((n) => nodeIds.has(n.id))
    .sort((a, b) => a.id.localeCompare(b.id));

  const lines: string[] = ["flowchart LR"];

  const entries = [...graph.entryPoints].sort((a, b) =>
    a.id.localeCompare(b.id)
  );
  for (const entry of entries) {
    const entryId = toMermaidSafeId(`entry_${entry.id}`);
    const label = escapeMermaidLabel(formatEntryLabel(entry, opts));
    lines.push(`  ${entryId}(["${label}"])`);
    if (nodeIds.has(entry.nodeId)) {
      lines.push(`  ${entryId} --> ${toMermaidSafeId(entry.nodeId)}`);
    }
  }

  for (const node of nodes) {
    const id = toMermaidSafeId(node.id);
    const label = escapeMermaidLabel(resolveDisplayName(node, opts));
    lines.push(`  ${id}["${label}"]`);
  }

  for (const edge of edges) {
    const from = toMermaidSafeId(edge.source);
    const to = toMermaidSafeId(edge.target);
    if (edge.label) {
      const edgeLabel = escapeMermaidLabel(maybeRedactLabel(edge.label, opts));
      lines.push(`  ${from} -->|"${edgeLabel}"| ${to}`);
    } else {
      lines.push(`  ${from} --> ${to}`);
    }
  }

  return `${lines.join("\n")}\n`;
}

function entryDisplayName(
  entry: EntryPoint,
  options: DiagramExportOptions
): string {
  const fromMap =
    options.displayNames?.[entry.id] ?? options.displayNames?.[entry.nodeId];
  if (fromMap) return fromMap;
  const sep = entry.name.indexOf("·");
  if (sep >= 0) return entry.name.slice(sep + 1).trim();
  return entry.name;
}

function formatEntryLabel(
  entry: EntryPoint,
  options: DiagramExportOptions
): string {
  const display = entryDisplayName(entry, options);
  const routeRaw = entry.routeOrTarget ?? "";
  const route = routeRaw
    ? redactPath(routeRaw, {
        projectRoot: options.projectRoot,
        enabled: options.redactPaths ?? true,
      })
    : "";
  const method = entry.method?.trim() ?? "";

  if (method || route) {
    const head = [method, route].filter(Boolean).join(" ");
    return display ? `${head}（${display}）` : head;
  }
  return display;
}

function resolveSections(
  partial?: Partial<MarkdownReportSections>
): MarkdownReportSections {
  return { ...DEFAULT_MARKDOWN_SECTIONS, ...partial };
}

function formatLanguagesSummary(
  languages: ProjectGraphIR["summary"]["languages"]
): string {
  const total = languages.reduce((sum, item) => sum + item.fileCount, 0);
  if (total <= 0 || languages.length === 0) return "—";
  return languages
    .map((item) => {
      const pct = Math.round((item.fileCount / total) * 100);
      return `${item.language} ${pct}%`;
    })
    .join(" · ");
}

function buildOverviewSection(graph: ProjectGraphIR): string {
  const languagesSummary = formatLanguagesSummary(graph.summary.languages);
  const techBadges = [
    ...graph.summary.frameworks,
    ...graph.summary.infrastructure,
  ]
    .filter(Boolean)
    .join(" · ");

  const moduleCount = graph.nodes.filter(
    (n) => !n.isUtility && !isExternalMiddlewareNode(n)
  ).length;
  const entryCount =
    graph.summary.entryPointCount ?? graph.entryPoints.length;
  const infraCount =
    graph.summary.infrastructureNodeCount ??
    graph.nodes.filter((n) => isExternalMiddlewareNode(n)).length;
  const isolatedCount = graph.summary.isolatedModuleCount ?? 0;
  const dirs = graph.summary.totalDirectories ?? "—";

  return [
    "## 1. 项目概览",
    "",
    `| 属性 | 数值/内容 |`,
    `| :--- | :--- |`,
    `| **项目名称** | ${escapeMarkdownTableCell(graph.projectName)} |`,
    `| **代码规模** | ${graph.summary.analyzedFiles} 个有效文件 / ${graph.summary.totalLines} 行代码 / ${dirs} 个目录 |`,
    `| **主要语言构成** | ${escapeMarkdownTableCell(languagesSummary)} |`,
    `| **识别技术栈** | ${escapeMarkdownTableCell(techBadges || "—")} |`,
    `| **架构资产统计** | 核心模块 ${moduleCount} 个 · 对外入口 ${entryCount} 个 · 基础设施 ${infraCount} 项 |`,
    `| **静态健康提示** | 跨模块循环依赖 ${graph.summary.circularDependencyCount} 处 · 孤立模块 ${isolatedCount} 个 |`,
    "",
  ].join("\n");
}

function buildAppendixTable(
  graph: ProjectGraphIR,
  options: DiagramExportOptions
): string {
  const rows = [...graph.nodes]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((n) => {
      const name = escapeMarkdownTableCell(resolveDisplayName(n, options));
      const layer = escapeMarkdownTableCell(chineseLayerName(graph, n.layer));
      const path = escapeMarkdownTableCell(
        redactLocationPath(n.relativePath, options)
      );
      return `| ${layer} | ${name} | \`${path}\` | ${n.fileCount} |`;
    });

  return [
    "## 4. 模块与接口清单附录",
    "",
    `| 所属层级 | 业务名称（含自定义） | 源码相对路径 | 文件数 |`,
    `| :--- | :--- | :--- | :--- |`,
    ...rows,
    "",
  ].join("\n");
}

/**
 * Export a Markdown architecture report with optional section toggles.
 * Path redaction is ON by default.
 */
export function exportMarkdownReport(options: MarkdownReportOptions): string {
  const sections = resolveSections(options.sections);
  const redactPaths = options.redactPaths ?? true;
  const graph = options.graph;
  const diagramOpts: DiagramExportOptions = {
    displayNames: options.displayNames,
    redactPaths,
    projectRoot: graph.rootPath,
  };

  const reporter = options.reporter?.trim() ? options.reporter.trim() : "未填写";

  const parts: string[] = [
    `# ${options.title}`,
    "",
    `> **汇报人**：${reporter} ｜ **生成日期**：${options.date} ｜ **分析工具**：RepoAtlas（零 AI 静态分析）`,
    "",
  ];

  if (sections.projectOverview) {
    parts.push(buildOverviewSection(graph));
  }

  if (sections.layeredArchitecture) {
    parts.push(
      "## 2. 分层技术架构图",
      "",
      "```mermaid",
      graphToMermaid(graph, diagramOpts).trimEnd(),
      "```",
      ""
    );
  }

  if (sections.entryCallFlow) {
    parts.push(
      "## 3. 核心入口调用流程图",
      "",
      "```mermaid",
      graphToEntryCallFlowMermaid(graph, diagramOpts).trimEnd(),
      "```",
      ""
    );
  }

  if (sections.moduleApiAppendix) {
    parts.push(buildAppendixTable(graph, diagramOpts));
  }

  return parts.join("\n").replace(/\n{3,}/g, "\n\n");
}
