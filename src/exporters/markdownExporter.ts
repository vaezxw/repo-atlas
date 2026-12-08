import type {
  EntryPoint,
  GraphEdge,
  GraphNode,
  LayerKind,
  ProjectGraphIR,
} from "../types/graphIr";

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
  };

  const escaped = raw
    .replace(/\\/g, "\\\\")
    .replace(/\n/g, " ")
    .replace(/[#";{}|<>[\]]/g, (ch) => hold(entityMap[ch] ?? ch));

  return escaped.replace(/\u0000(\d+)\u0000/g, (_, index: string) => {
    return held[Number(index)] ?? "";
  });
}

/** Escape text for PlantUML string literals. */
export function escapePlantUmlLabel(raw: string): string {
  return raw.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, " ");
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

/**
 * Strip drive letters / user-home absolute prefixes; keep project-relative paths only.
 * Enabled by default for all Markdown / diagram exports.
 */
export function redactPath(
  input: string,
  options?: { projectRoot?: string; enabled?: boolean }
): string {
  const enabled = options?.enabled ?? true;
  if (!enabled || !input) return input;

  let value = input.replace(/\\/g, "/");
  const root = options?.projectRoot?.replace(/\\/g, "/");

  if (root) {
    const rootNorm = root.replace(/\/+$/, "");
    if (value.toLowerCase().startsWith(rootNorm.toLowerCase() + "/")) {
      return value.slice(rootNorm.length + 1);
    }
    if (value.toLowerCase() === rootNorm.toLowerCase()) {
      return ".";
    }
  }

  // Windows drive + absolute path → drop drive + leading absolute segments that look like homes
  value = value.replace(/^[A-Za-z]:\//, "");

  // POSIX / Windows user home prefixes
  value = value.replace(/^\/?(?:Users|home|Documents and Settings)\/[^/]+\/?/i, "");
  value = value.replace(/^\/?(?:Users|home)\/[^/]+\/?/i, "");

  // Remaining absolute roots (e.g. /var/..., /opt/...)
  if (value.startsWith("/")) {
    const parts = value.split("/").filter(Boolean);
    // Keep last 3 segments as a relative-looking trail when no project root matched
    if (parts.length > 3) {
      return parts.slice(-3).join("/");
    }
    return parts.join("/");
  }

  return value;
}

function resolveDisplayName(
  node: GraphNode,
  options?: DiagramExportOptions
): string {
  const override = options?.displayNames?.[node.id];
  const base = override ?? node.label;
  if (options?.redactPaths === false) return base;
  // Only redact when the label looks path-like
  if (/[\\/]/.test(base) || /^[A-Za-z]:/.test(base)) {
    return redactPath(base, {
      projectRoot: options?.projectRoot,
      enabled: true,
    });
  }
  return base;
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
      const edgeLabel = escapeMermaidLabel(
        redact && /[\\/]/.test(edge.label)
          ? redactPath(edge.label, {
              projectRoot: opts.projectRoot,
              enabled: true,
            })
          : edge.label
      );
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
      const edgeLabel = escapePlantUmlLabel(edge.label);
      lines.push(`${from} --> ${to} : ${edgeLabel}`);
    } else {
      lines.push(`${from} --> ${to}`);
    }
  }

  lines.push("@enduml");
  return `${lines.join("\n")}\n`;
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

  const entryNodeIds = new Set(graph.entryPoints.map((e) => e.nodeId));
  const callEdges = [...graph.edges]
    .filter(
      (e) =>
        e.kind === "call" ||
        e.kind === "httpRequest" ||
        e.kind === "dataAccess"
    )
    .sort((a, b) => a.id.localeCompare(b.id));

  const reachable = new Set<string>(entryNodeIds);
  for (const edge of callEdges) {
    if (reachable.has(edge.source)) reachable.add(edge.target);
  }
  // If no entry points, fall back to all call-graph participants
  if (reachable.size === 0) {
    for (const edge of callEdges) {
      reachable.add(edge.source);
      reachable.add(edge.target);
    }
  }

  const nodes = [...graph.nodes]
    .filter((n) => reachable.has(n.id))
    .sort((a, b) => a.id.localeCompare(b.id));
  const nodeIds = new Set(nodes.map((n) => n.id));
  const edges = callEdges.filter(
    (e) => nodeIds.has(e.source) && nodeIds.has(e.target)
  );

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
      lines.push(
        `  ${from} -->|"${escapeMermaidLabel(edge.label)}"| ${to}`
      );
    } else {
      lines.push(`  ${from} --> ${to}`);
    }
  }

  return `${lines.join("\n")}\n`;
}

function formatEntryLabel(
  entry: EntryPoint,
  options: DiagramExportOptions
): string {
  const route = entry.routeOrTarget
    ? redactPath(entry.routeOrTarget, {
        projectRoot: options.projectRoot,
        enabled: options.redactPaths ?? true,
      })
    : "";
  const method = entry.method ? `${entry.method} ` : "";
  if (route) return `${entry.name} · ${method}${route}`.trim();
  return entry.name;
}

function resolveSections(
  partial?: Partial<MarkdownReportSections>
): MarkdownReportSections {
  return { ...DEFAULT_MARKDOWN_SECTIONS, ...partial };
}

function buildOverviewSection(
  graph: ProjectGraphIR,
  redactPaths: boolean
): string {
  const root = redactPath(graph.rootPath, {
    projectRoot: graph.rootPath,
    enabled: redactPaths,
  });
  const displayRoot = redactPaths
    ? `[workspace]/${graph.projectName}`
    : graph.rootPath;

  const langs = graph.summary.languages
    .map((l) => `${l.language} (${l.fileCount} 文件 / ${l.lineCount} 行)`)
    .join("、");
  const frameworks = graph.summary.frameworks.join("、") || "—";
  const infra = graph.summary.infrastructure.join("、") || "—";

  return [
    "## 1. 项目概览",
    "",
    `| 项 | 值 |`,
    `| --- | --- |`,
    `| 项目名称 | ${graph.projectName} |`,
    `| 项目路径 | \`${displayRoot}\` |`,
    `| 相对根 | \`${root}\` |`,
    `| 分析时间 | ${graph.generatedAt} |`,
    `| 已解析文件 | ${graph.summary.analyzedFiles} / ${graph.summary.totalFiles} |`,
    `| 代码总行数 | ${graph.summary.totalLines} |`,
    `| 语言分布 | ${langs || "—"} |`,
    `| 框架 | ${frameworks} |`,
    `| 基础设施 | ${infra} |`,
    `| 环依赖 | ${graph.summary.circularDependencyCount} |`,
    `| 入口点 | ${graph.summary.entryPointCount ?? graph.entryPoints.length} |`,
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
      const name = resolveDisplayName(n, options);
      const path = redactLocationPath(n.relativePath, options);
      const apis = graph.entryPoints
        .filter((e) => e.nodeId === n.id)
        .map((e) => {
          const route = e.routeOrTarget
            ? redactPath(e.routeOrTarget, {
                projectRoot: options.projectRoot,
                enabled: options.redactPaths ?? true,
              })
            : "";
          return [e.method, route || e.name].filter(Boolean).join(" ");
        })
        .join("<br>");
      return `| ${name} | ${n.layer} | ${n.kind} | \`${path}\` | ${n.lineCount} | ${apis || "—"} |`;
    });

  return [
    "## 4. 模块与 API 附录",
    "",
    `| 模块 | 分层 | 类型 | 路径 | 行数 | 关联 API / 入口 |`,
    `| --- | --- | --- | --- | ---: | --- |`,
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

  const parts: string[] = [
    `# ${options.title}`,
    "",
    `- 汇报人：${options.reporter}`,
    `- 日期：${options.date}`,
    `- 项目：${graph.projectName}`,
    `- 路径脱敏：${redactPaths ? "开启" : "关闭"}`,
    "",
  ];

  if (sections.projectOverview) {
    parts.push(buildOverviewSection(graph, redactPaths));
  }

  if (sections.layeredArchitecture) {
    parts.push(
      "## 2. 分层技术架构（Mermaid）",
      "",
      "```mermaid",
      graphToMermaid(graph, diagramOpts).trimEnd(),
      "```",
      ""
    );
  }

  if (sections.entryCallFlow) {
    parts.push(
      "## 3. 关键入口调用链（Mermaid）",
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
