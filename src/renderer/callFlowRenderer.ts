import { GRAPH_THEMES, type ThemeId } from "../themes/tokens";
import type {
  CallFlowGraph,
  CallFlowNode,
  ProjectGraphIR,
} from "../types/graphIr";
import { escapeXml } from "./svgRenderer";

export type CallFlowDiagramMode = "flowchart" | "sequence";

export interface CallFlowSvgOptions {
  themeId: ThemeId;
  selectedNodeId?: string | null;
  selectedEdgeId?: string | null;
  includeHeader?: boolean;
  transparentBackground?: boolean;
}

export interface RenderedSvgArtifact {
  svg: string;
  width: number;
  height: number;
}

function estimateTextUnits(text: string): number {
  let units = 0;
  for (const ch of text) {
    units += ch.charCodeAt(0) > 0x7f ? 1.85 : 1.0;
  }
  return units;
}

function truncateLabel(text: string, maxUnits: number): string {
  if (estimateTextUnits(text) <= maxUnits) return text;
  let units = 0;
  let result = "";
  for (const ch of text) {
    const step = ch.charCodeAt(0) > 0x7f ? 1.85 : 1.0;
    if (units + step > maxUnits - 2) {
      return `${result}…`;
    }
    result += ch;
    units += step;
  }
  return result;
}

const DEPTH_STAGE_TITLES = [
  "触发入口",
  "接口 / 视图接入",
  "核心业务处理",
  "服务协作 / 数据读写",
  "深层依赖 / 外部边界",
];

function getMethodBadgeColors(
  method: string | null | undefined,
  isDark: boolean
): { fill: string; text: string } {
  const m = (method ?? "").toUpperCase();
  if (m === "GET") {
    return isDark
      ? { fill: "#064E3B", text: "#6EE7B7" }
      : { fill: "#ECFDF5", text: "#047857" };
  }
  if (m === "POST") {
    return isDark
      ? { fill: "#1E3A8A", text: "#93C5FD" }
      : { fill: "#EFF6FF", text: "#1D4ED8" };
  }
  if (m === "PUT" || m === "PATCH") {
    return isDark
      ? { fill: "#78350F", text: "#FCD34D" }
      : { fill: "#FFFBEB", text: "#B45309" };
  }
  if (m === "DELETE") {
    return isDark
      ? { fill: "#7F1D1D", text: "#FCA5A5" }
      : { fill: "#FEF2F2", text: "#B91C1C" };
  }
  if (m === "CRON") {
    return isDark
      ? { fill: "#4C1D95", text: "#DDD6FE" }
      : { fill: "#F5F3FF", text: "#6D28D9" };
  }
  if (m === "PAGE") {
    return isDark
      ? { fill: "#164E63", text: "#67E8F9" }
      : { fill: "#ECFEFF", text: "#0E7490" };
  }
  return isDark
    ? { fill: "#1E293B", text: "#CBD5E1" }
    : { fill: "#F1F5F9", text: "#334155" };
}

/**
 * 纯矢量调用流程图 SVG 渲染器（F3.3）：
 * - 按调用深度（0 = 入口，1..4 = 下游层级）横向分列布局，清晰呈现 `入口 → 控制器/视图 → 业务方法 → 数据/外部调用`
 * - 零 `<foreignObject>`，严格复用 3 套皮肤 Token，可无损导出 SVG / 2x PNG / 离线 HTML
 * - 递归/循环边红色虚线标注 `(递归/循环)`；动态/未解析调用采用虚线节点诚实展示边界
 */
export function renderCallFlowToSvg(
  flow: CallFlowGraph,
  ir: ProjectGraphIR,
  options: CallFlowSvgOptions
): RenderedSvgArtifact {
  const theme = GRAPH_THEMES[options.themeId];
  const includeHeader = options.includeHeader ?? true;
  const headerH = includeHeader ? 72 : 0;
  const padX = 36;
  const padY = 28;
  const colW = 248;
  const colGap = 96;
  const nodeW = 224;
  const nodeH = 82;
  const rowGap = 32;
  const stageHeaderH = 34;

  // 按 depth 分列
  const columns = new Map<number, CallFlowNode[]>();
  for (const node of flow.nodes) {
    const bucket = columns.get(node.depth) ?? [];
    bucket.push(node);
    columns.set(node.depth, bucket);
  }
  const sortedDepths = [...columns.keys()].sort((a, b) => a - b);
  if (sortedDepths.length === 0) {
    const emptyW = 860;
    const emptyH = 380;
    const emptySvg = [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${emptyW} ${emptyH}" width="${emptyW}" height="${emptyH}" data-repoatlas-theme="${escapeXml(theme.id)}" data-diagram-mode="call-flowchart">`,
      `  <rect x="0" y="0" width="${emptyW}" height="${emptyH}" fill="${theme.canvasBg}"/>`,
      `  <text x="${emptyW / 2}" y="${emptyH / 2}" text-anchor="middle" font-family="${escapeXml(theme.fontFamily)}" font-size="14" fill="${theme.subtitleColor}">请在左侧选择至少一个入口点以生成调用流程图</text>`,
      `</svg>`,
    ].join("\n");
    return { svg: emptySvg, width: emptyW, height: emptyH };
  }

  const maxRows = Math.max(
    1,
    ...sortedDepths.map((d) => columns.get(d)?.length ?? 0)
  );
  const contentHeight =
    stageHeaderH + maxRows * nodeH + Math.max(0, maxRows - 1) * rowGap + 24;
  const width = Math.max(
    880,
    padX * 2 + sortedDepths.length * colW + Math.max(0, sortedDepths.length - 1) * colGap
  );
  const height = Math.max(420, headerH + padY * 2 + contentHeight + 24);

  const posMap = new Map<
    string,
    { x: number; y: number; w: number; h: number; node: CallFlowNode }
  >();
  const colPositions: Array<{ depth: number; x: number; y: number; h: number }> =
    [];

  sortedDepths.forEach((depth, colIdx) => {
    const items = columns.get(depth) ?? [];
    const colX = padX + colIdx * (colW + colGap);
    const colY = headerH + padY;
    const colStackH =
      items.length * nodeH + Math.max(0, items.length - 1) * rowGap;
    const startY =
      colY +
      stageHeaderH +
      Math.max(10, Math.round((contentHeight - stageHeaderH - colStackH) / 2));

    colPositions.push({ depth, x: colX, y: colY, h: contentHeight });

    items.forEach((node, rowIdx) => {
      const nx = colX + Math.round((colW - nodeW) / 2);
      const ny = startY + rowIdx * (nodeH + rowGap);
      posMap.set(node.id, { x: nx, y: ny, w: nodeW, h: nodeH, node });
    });
  });

  const lines: string[] = [];
  lines.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" data-repoatlas-theme="${escapeXml(theme.id)}" data-diagram-mode="call-flowchart">`
  );
  lines.push(
    `  <title>${escapeXml(ir.projectName)} — 调用流程图 (${escapeXml(theme.name)})</title>`
  );

  // Defs
  lines.push("  <defs>");
  lines.push(
    `    <pattern id="ra-cf-grid-${theme.id}" width="24" height="24" patternUnits="userSpaceOnUse">`
  );
  lines.push(
    `      <path d="M 24 0 L 0 0 0 24" fill="none" stroke="${theme.gridColor}" stroke-opacity="${theme.gridOpacity}" stroke-width="0.8"/>`
  );
  lines.push("    </pattern>");
  lines.push(
    `    <marker id="ra-cf-arrow" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">`
  );
  lines.push(
    `      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="${theme.edgeColor}"/>`
  );
  lines.push("    </marker>");
  lines.push(
    `    <marker id="ra-cf-arrow-cycle" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">`
  );
  lines.push(
    `      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="${theme.edgeCircularColor}"/>`
  );
  lines.push("    </marker>");
  lines.push(
    `    <marker id="ra-cf-arrow-unresolved" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">`
  );
  lines.push(
    `      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="${theme.subtitleColor}"/>`
  );
  lines.push("    </marker>");
  lines.push(
    `    <filter id="ra-cf-shadow" x="-6%" y="-10%" width="112%" height="128%">`
  );
  lines.push(
    `      <feDropShadow dx="0" dy="2" stdDeviation="3" flood-color="${theme.nodeShadowColor}" flood-opacity="${theme.nodeShadowOpacity}"/>`
  );
  lines.push("    </filter>");
  lines.push("  </defs>");

  if (!options.transparentBackground) {
    lines.push(
      `  <rect x="0" y="0" width="${width}" height="${height}" fill="${theme.canvasBg}"/>`
    );
    lines.push(
      `  <rect x="0" y="0" width="${width}" height="${height}" fill="url(#ra-cf-grid-${theme.id})"/>`
    );
  }

  // 汇报标题头
  if (includeHeader) {
    const titleSummary =
      flow.entryTitles.length > 1
        ? `${flow.entryTitles[0]} 等 ${flow.entryTitles.length} 个入口`
        : (flow.entryTitles[0] ?? "入口调用追踪");
    const metaText = `调用深度 ${flow.maxDepth} 层 · 节点 ${flow.nodes.length} · 步骤 ${flow.edges.length} · 去噪 ${flow.filteredNoiseCount} · 环路截断 ${flow.truncatedCycleCount}`;

    lines.push(`  <g data-layer="report-header">`);
    lines.push(
      `    <rect x="0" y="0" width="${width}" height="${headerH}" fill="${theme.headerBg}"/>`
    );
    lines.push(
      `    <line x1="0" y1="${headerH}" x2="${width}" y2="${headerH}" stroke="${theme.headerBorder}" stroke-width="1"/>`
    );
    lines.push(
      `    <rect x="36" y="19" width="6" height="34" rx="3" fill="${theme.layers.interface.accent}"/>`
    );
    lines.push(
      `    <text x="52" y="34" font-family="${escapeXml(theme.fontFamily)}" font-size="17" font-weight="700" fill="${theme.titleColor}">${escapeXml(truncateLabel(`${ir.projectName} · 调用流程图 — ${titleSummary}`, 64))}</text>`
    );
    lines.push(
      `    <text x="52" y="54" font-family="${escapeXml(theme.fontFamily)}" font-size="11.5" fill="${theme.subtitleColor}">${escapeXml(metaText)}</text>`
    );
    lines.push("  </g>");
  }

  // 深度阶段列背景
  lines.push(`  <g data-layer="flow-columns">`);
  for (const col of colPositions) {
    const stageTitle =
      DEPTH_STAGE_TITLES[col.depth] ?? `第 ${col.depth} 层调用`;
    lines.push(
      `    <rect x="${col.x}" y="${col.y}" width="${colW}" height="${col.h}" rx="12" fill="${theme.layers.business.laneFill}" fill-opacity="0.65" stroke="${theme.layers.business.laneBorder}" stroke-width="1" stroke-dasharray="4 3"/>`
    );
    lines.push(
      `    <text x="${col.x + 14}" y="${col.y + 22}" font-family="${escapeXml(theme.fontFamily)}" font-size="11.5" font-weight="700" fill="${theme.subtitleColor}">${escapeXml(col.depth === 0 ? "L0 · 触发入口" : `L${col.depth} · ${stageTitle}`)}</text>`
    );
  }
  lines.push("  </g>");

  // 调用连线
  lines.push(`  <g data-layer="flow-edges">`);
  flow.edges.forEach((edge, idx) => {
    const src = posMap.get(edge.source);
    const dst = posMap.get(edge.target);
    if (!src || !dst) return;

    const isSelected = options.selectedEdgeId === edge.id;
    const stroke = edge.isRecursive
      ? theme.edgeCircularColor
      : edge.isUnresolved
        ? theme.subtitleColor
        : isSelected
          ? theme.nodeSelectedBorder
          : theme.edgeColor;
    const marker = edge.isRecursive
      ? "url(#ra-cf-arrow-cycle)"
      : edge.isUnresolved
        ? "url(#ra-cf-arrow-unresolved)"
        : "url(#ra-cf-arrow)";
    const dash =
      edge.isRecursive || edge.isUnresolved
        ? ` stroke-dasharray="6 4"`
        : "";
    const strokeWidth = isSelected ? 2.4 : edge.isRecursive ? 1.9 : 1.5;

    let pathD = "";
    let labelX = 0;
    let labelY = 0;

    if (edge.source === edge.target) {
      // 自递归小环
      const sx = src.x + src.w - 20;
      const sy = src.y;
      pathD = `M ${sx} ${sy} C ${sx + 36} ${sy - 42}, ${src.x + 20} ${sy - 42}, ${src.x + 30} ${sy}`;
      labelX = src.x + src.w / 2;
      labelY = sy - 34;
    } else if (dst.x >= src.x + src.w - 10) {
      // 正常从左向右推进：平滑三次贝塞尔或折线
      const sx = src.x + src.w;
      const sy = src.y + src.h / 2 + ((idx % 3) - 1) * 5;
      const dx = dst.x;
      const dy = dst.y + dst.h / 2 + ((idx % 3) - 1) * 5;
      const midX = Math.round((sx + dx) / 2);
      pathD = `M ${sx} ${sy} C ${midX} ${sy}, ${midX} ${dy}, ${dx} ${dy}`;
      labelX = midX;
      labelY = Math.round((sy + dy) / 2) - 8;
    } else {
      // 回边（递归/循环指向上游列）：从节点下方绕回目标节点下方
      const sx = src.x + src.w / 2;
      const sy = src.y + src.h;
      const dx = dst.x + dst.w / 2;
      const dy = dst.y + dst.h;
      const arcY = Math.max(sy, dy) + 34 + (idx % 3) * 14;
      pathD = `M ${sx} ${sy} L ${sx} ${arcY} L ${dx} ${arcY} L ${dx} ${dy}`;
      labelX = Math.round((sx + dx) / 2);
      labelY = arcY - 6;
    }

    lines.push(
      `    <g class="ra-flow-edge" data-flow-edge-id="${escapeXml(edge.id)}" data-edge-id="${escapeXml(edge.id)}" data-recursive="${edge.isRecursive}" style="cursor:pointer">`
    );
    lines.push(
      `      <path d="${pathD}" fill="none" stroke="${stroke}" stroke-width="${strokeWidth}" stroke-linecap="round"${dash} marker-end="${marker}"/>`
    );

    const lblText = edge.isRecursive
      ? `${truncateLabel(`#${edge.stepOrder} ${edge.label.replace(/\s*\(递归\/循环\)\s*$/, "")}`, 18)} (递归/循环)`
      : truncateLabel(`#${edge.stepOrder} ${edge.label}`, 24);
    const pillW = Math.max(64, Math.round(estimateTextUnits(lblText) * 5.7 + 16));
    const pillH = 19;
    const px = Math.round(labelX - pillW / 2);
    const py = Math.round(labelY - pillH / 2);

    lines.push(
      `      <rect x="${px}" y="${py}" width="${pillW}" height="${pillH}" rx="9.5" fill="${theme.edgeLabelBg}" stroke="${edge.isRecursive ? theme.edgeCircularColor : theme.edgeLabelBorder}" stroke-width="0.95"/>`
    );
    lines.push(
      `      <text x="${labelX}" y="${py + 13}" text-anchor="middle" font-family="${escapeXml(theme.fontFamily)}" font-size="10" font-weight="600" fill="${edge.isRecursive ? theme.edgeCircularColor : theme.edgeLabelText}">${escapeXml(lblText)}</text>`
    );
    lines.push("    </g>");
  });
  lines.push("  </g>");

  // 节点卡片
  lines.push(`  <g data-layer="flow-nodes">`);
  for (const node of flow.nodes) {
    const pos = posMap.get(node.id);
    if (!pos) continue;

    const laneToken = theme.layers[node.layer];
    const isSelected =
      options.selectedNodeId === node.id ||
      (node.sourceNodeId != null && options.selectedNodeId === node.sourceNodeId);
    const borderColor = isSelected
      ? theme.nodeSelectedBorder
      : node.isUnresolved
        ? theme.subtitleColor
        : node.kind === "entry"
          ? theme.layers.presentation.accent
          : theme.nodeBorder;
    const borderWidth = isSelected ? 2.4 : node.kind === "entry" ? 1.8 : 1.25;
    const borderDash = node.isUnresolved ? ` stroke-dasharray="6 4"` : "";

    const titleText = truncateLabel(node.label, 22);
    const subText = truncateLabel(
      node.originalLabel && node.originalLabel !== node.label
        ? node.originalLabel
        : node.qualifiedName,
      27
    );

    const nodeDataAttr = node.sourceNodeId
      ? `data-node-id="${escapeXml(node.sourceNodeId)}"`
      : "";
    lines.push(
      `    <g class="ra-flow-node" data-flow-node-id="${escapeXml(node.id)}" ${nodeDataAttr} data-unresolved="${node.isUnresolved}" style="cursor:pointer">`
    );
    lines.push(
      `      <title>${escapeXml(node.label)} (${escapeXml(node.qualifiedName)})</title>`
    );
    lines.push(
      `      <rect x="${pos.x}" y="${pos.y}" width="${pos.w}" height="${pos.h}" rx="10" fill="${theme.nodeBg}" stroke="${borderColor}" stroke-width="${borderWidth}"${borderDash} filter="url(#ra-cf-shadow)"/>`
    );

    if (!node.isUnresolved) {
      lines.push(
        `      <rect x="${pos.x}" y="${pos.y + 8}" width="4.5" height="${pos.h - 16}" rx="2.2" fill="${laneToken.accent}"/>`
      );
    }

    lines.push(
      `      <text x="${pos.x + 14}" y="${pos.y + 27}" font-family="${escapeXml(theme.fontFamily)}" font-size="12.5" font-weight="700" fill="${theme.nodeTitleColor}">${escapeXml(titleText)}`
    );
    lines.push(
      `        <tspan x="${pos.x + 14}" dy="16" font-family="${escapeXml(theme.monoFontFamily)}" font-size="9.8" font-weight="400" fill="${theme.nodeMetaColor}">${escapeXml(subText)}</tspan>`
    );
    lines.push("      </text>");

    // 底部语义徽标
    const badgeText =
      node.kind === "entry"
        ? (node.entryMethod ?? "ENTRY")
        : node.isUnresolved
          ? "未解析边界"
          : node.kind === "infrastructure"
            ? "基础设施"
            : `L${node.depth}`;
    const badgeColor =
      node.kind === "entry"
        ? getMethodBadgeColors(node.entryMethod, theme.isDark)
        : node.isUnresolved
          ? { fill: theme.ui.surfaceMuted, text: theme.subtitleColor }
          : { fill: laneToken.badgeFill, text: laneToken.badgeText };
    const badgeW = Math.max(46, Math.round(estimateTextUnits(badgeText) * 5.8 + 14));

    lines.push(
      `      <rect x="${pos.x + 14}" y="${pos.y + pos.h - 24}" width="${badgeW}" height="17" rx="8.5" fill="${badgeColor.fill}"/>`
    );
    lines.push(
      `      <text x="${pos.x + 14 + badgeW / 2}" y="${pos.y + pos.h - 12}" text-anchor="middle" font-family="${escapeXml(theme.fontFamily)}" font-size="9.5" font-weight="700" fill="${badgeColor.text}">${escapeXml(badgeText)}</text>`
    );

    if (node.location) {
      const lineHint = `L${node.location.startLine}`;
      lines.push(
        `      <text x="${pos.x + pos.w - 12}" y="${pos.y + pos.h - 12}" text-anchor="end" font-family="${escapeXml(theme.monoFontFamily)}" font-size="9.5" fill="${theme.nodeMetaColor}">${escapeXml(lineHint)}</text>`
      );
    }
    lines.push("    </g>");
  }
  lines.push("  </g>");

  lines.push(
    `  <text x="${width - 36}" y="${height - 12}" text-anchor="end" font-family="${escapeXml(theme.fontFamily)}" font-size="10" fill="${theme.subtitleColor}">Generated offline by RepoAtlas · Pure Vector Call Flow SVG</text>`
  );
  lines.push("</svg>");

  return { svg: lines.join("\n"), width, height };
}

/**
 * 纯矢量 UML 时序图 SVG 渲染器（F3.3）：
 * - 顶部参与者卡片 + 垂直虚线生命线 + 有序消息箭头（支持虚线未解析边界与红色递归/循环自环或回指）
 * - 零 `<foreignObject>`，100% 复用 3 套主题，支持导出 SVG / 2x PNG / 离线 HTML
 */
export function renderSequenceDiagramToSvg(
  flow: CallFlowGraph,
  ir: ProjectGraphIR,
  options: CallFlowSvgOptions
): RenderedSvgArtifact {
  const theme = GRAPH_THEMES[options.themeId];
  const includeHeader = options.includeHeader ?? true;
  const headerH = includeHeader ? 72 : 0;

  if (flow.participants.length === 0) {
    const emptyW = 860;
    const emptyH = 380;
    const emptySvg = [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${emptyW} ${emptyH}" width="${emptyW}" height="${emptyH}" data-repoatlas-theme="${escapeXml(theme.id)}" data-diagram-mode="call-sequence">`,
      `  <rect x="0" y="0" width="${emptyW}" height="${emptyH}" fill="${theme.canvasBg}"/>`,
      `  <text x="${emptyW / 2}" y="${emptyH / 2}" text-anchor="middle" font-family="${escapeXml(theme.fontFamily)}" font-size="14" fill="${theme.subtitleColor}">暂无可展示的调用时序参与者</text>`,
      `</svg>`,
    ].join("\n");
    return { svg: emptySvg, width: emptyW, height: emptyH };
  }

  const padX = 42;
  const topBoxY = headerH + 28;
  const boxW = 190;
  const boxH = 58;
  const colGap = 44;
  const rowStepH = 56;
  const firstMsgY = topBoxY + boxH + 44;
  const lifelineBottomY =
    firstMsgY + Math.max(2, flow.messages.length) * rowStepH + 30;

  const width = Math.max(
    900,
    padX * 2 +
      flow.participants.length * boxW +
      Math.max(0, flow.participants.length - 1) * colGap
  );
  const height = Math.max(460, lifelineBottomY + 46);

  const centerXMap = new Map<string, number>();
  flow.participants.forEach((p, idx) => {
    const bx = padX + idx * (boxW + colGap);
    centerXMap.set(p.id, bx + Math.round(boxW / 2));
  });

  const lines: string[] = [];
  lines.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" data-repoatlas-theme="${escapeXml(theme.id)}" data-diagram-mode="call-sequence">`
  );
  lines.push(
    `  <title>${escapeXml(ir.projectName)} — 调用时序图 (${escapeXml(theme.name)})</title>`
  );

  lines.push("  <defs>");
  lines.push(
    `    <pattern id="ra-seq-grid-${theme.id}" width="24" height="24" patternUnits="userSpaceOnUse">`
  );
  lines.push(
    `      <path d="M 24 0 L 0 0 0 24" fill="none" stroke="${theme.gridColor}" stroke-opacity="${theme.gridOpacity}" stroke-width="0.8"/>`
  );
  lines.push("    </pattern>");
  lines.push(
    `    <marker id="ra-seq-arrow" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">`
  );
  lines.push(
    `      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="${theme.edgeColor}"/>`
  );
  lines.push("    </marker>");
  lines.push(
    `    <marker id="ra-seq-arrow-cycle" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">`
  );
  lines.push(
    `      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="${theme.edgeCircularColor}"/>`
  );
  lines.push("    </marker>");
  lines.push(
    `    <marker id="ra-seq-arrow-unresolved" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">`
  );
  lines.push(
    `      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="${theme.subtitleColor}"/>`
  );
  lines.push("    </marker>");
  lines.push("  </defs>");

  if (!options.transparentBackground) {
    lines.push(
      `  <rect x="0" y="0" width="${width}" height="${height}" fill="${theme.canvasBg}"/>`
    );
    lines.push(
      `  <rect x="0" y="0" width="${width}" height="${height}" fill="url(#ra-seq-grid-${theme.id})"/>`
    );
  }

  if (includeHeader) {
    const titleSummary =
      flow.entryTitles.length > 1
        ? `${flow.entryTitles[0]} 等 ${flow.entryTitles.length} 个入口`
        : (flow.entryTitles[0] ?? "入口调用时序");
    const metaText = `参与者 ${flow.participants.length} · 调用步骤 ${flow.messages.length} · 深度上限 ${flow.maxDepth} 层 · 噪声已过滤 ${flow.filteredNoiseCount}`;

    lines.push(`  <g data-layer="report-header">`);
    lines.push(
      `    <rect x="0" y="0" width="${width}" height="${headerH}" fill="${theme.headerBg}"/>`
    );
    lines.push(
      `    <line x1="0" y1="${headerH}" x2="${width}" y2="${headerH}" stroke="${theme.headerBorder}" stroke-width="1"/>`
    );
    lines.push(
      `    <rect x="36" y="19" width="6" height="34" rx="3" fill="${theme.layers.business.accent}"/>`
    );
    lines.push(
      `    <text x="52" y="34" font-family="${escapeXml(theme.fontFamily)}" font-size="17" font-weight="700" fill="${theme.titleColor}">${escapeXml(truncateLabel(`${ir.projectName} · 调用时序图 — ${titleSummary}`, 64))}</text>`
    );
    lines.push(
      `    <text x="52" y="54" font-family="${escapeXml(theme.fontFamily)}" font-size="11.5" fill="${theme.subtitleColor}">${escapeXml(metaText)}</text>`
    );
    lines.push("  </g>");
  }

  // 生命线
  lines.push(`  <g data-layer="sequence-lifelines">`);
  for (const p of flow.participants) {
    const cx = centerXMap.get(p.id)!;
    lines.push(
      `    <line x1="${cx}" y1="${topBoxY + boxH}" x2="${cx}" y2="${lifelineBottomY}" stroke="${p.isUnresolved ? theme.subtitleColor : theme.nodeBorder}" stroke-width="1.4" stroke-dasharray="6 4"/>`
    );
  }
  lines.push("  </g>");

  // 参与者顶部卡片
  lines.push(`  <g data-layer="sequence-participants">`);
  flow.participants.forEach((p, idx) => {
    const bx = padX + idx * (boxW + colGap);
    const laneToken = theme.layers[p.layer];
    const isSelected =
      options.selectedNodeId === p.id ||
      (p.sourceNodeId != null && options.selectedNodeId === p.sourceNodeId);
    const stroke = isSelected
      ? theme.nodeSelectedBorder
      : p.isUnresolved
        ? theme.subtitleColor
        : theme.nodeBorder;
    const dash = p.isUnresolved ? ` stroke-dasharray="6 4"` : "";
    const nodeDataAttr = p.sourceNodeId
      ? `data-node-id="${escapeXml(p.sourceNodeId)}"`
      : "";

    lines.push(
      `    <g class="ra-seq-participant" data-flow-node-id="${escapeXml(p.id)}" ${nodeDataAttr} data-unresolved="${p.isUnresolved}" style="cursor:pointer">`
    );
    lines.push(
      `      <rect x="${bx}" y="${topBoxY}" width="${boxW}" height="${boxH}" rx="10" fill="${theme.nodeBg}" stroke="${stroke}" stroke-width="${isSelected ? 2.2 : 1.3}"${dash}/>`
    );
    lines.push(
      `      <rect x="${bx + 10}" y="${topBoxY}" width="${boxW - 20}" height="3.5" rx="1.75" fill="${p.isUnresolved ? theme.subtitleColor : laneToken.accent}"/>`
    );
    lines.push(
      `      <text x="${bx + boxW / 2}" y="${topBoxY + 26}" text-anchor="middle" font-family="${escapeXml(theme.fontFamily)}" font-size="12" font-weight="700" fill="${theme.nodeTitleColor}">${escapeXml(truncateLabel(p.label, 19))}`
    );
    lines.push(
      `        <tspan x="${bx + boxW / 2}" dy="16" font-family="${escapeXml(theme.monoFontFamily)}" font-size="9.5" font-weight="400" fill="${theme.nodeMetaColor}">${escapeXml(truncateLabel(p.originalLabel && p.originalLabel !== p.label ? p.originalLabel : p.qualifiedName, 22))}</tspan>`
    );
    lines.push("      </text>");
    lines.push("    </g>");
  });
  lines.push("  </g>");

  // 有序消息箭头 + 激活条
  lines.push(`  <g data-layer="sequence-messages">`);
  flow.messages.forEach((msg, idx) => {
    const fromX = centerXMap.get(msg.fromParticipantId);
    const toX = centerXMap.get(msg.toParticipantId);
    if (fromX === undefined || toX === undefined) return;

    const y = firstMsgY + idx * rowStepH;
    const isSelected = options.selectedEdgeId === msg.id;
    const stroke = msg.isRecursive
      ? theme.edgeCircularColor
      : msg.isUnresolved
        ? theme.subtitleColor
        : isSelected
          ? theme.nodeSelectedBorder
          : theme.edgeColor;
    const marker = msg.isRecursive
      ? "url(#ra-seq-arrow-cycle)"
      : msg.isUnresolved
        ? "url(#ra-seq-arrow-unresolved)"
        : "url(#ra-seq-arrow)";
    const dash =
      msg.isRecursive || msg.isUnresolved ? ` stroke-dasharray="6 4"` : "";

    lines.push(
      `    <g class="ra-seq-message" data-flow-edge-id="${escapeXml(msg.id)}" data-edge-id="${escapeXml(msg.id)}" data-recursive="${msg.isRecursive}" style="cursor:pointer">`
    );
    // 目标生命线激活条
    lines.push(
      `      <rect x="${toX - 5}" y="${y - 8}" width="10" height="26" rx="3" fill="${theme.layers.business.badgeFill}" stroke="${stroke}" stroke-width="1"/>`
    );

    const lbl = msg.isRecursive
      ? `${truncateLabel(`${msg.stepOrder}. ${msg.label.replace(/\s*\(递归\/循环\)\s*$/, "")}`, 24)} (递归/循环)`
      : truncateLabel(`${msg.stepOrder}. ${msg.label}`, 34);
    const pillW = Math.max(76, Math.round(estimateTextUnits(lbl) * 5.8 + 16));
    const pillH = 20;

    if (fromX === toX) {
      // 自调用/递归环
      const loopW = 54;
      const d = `M ${fromX + 5} ${y - 4} L ${fromX + loopW} ${y - 4} L ${fromX + loopW} ${y + 18} L ${fromX + 6} ${y + 18}`;
      lines.push(
        `      <path d="${d}" fill="none" stroke="${stroke}" stroke-width="${isSelected ? 2.3 : 1.6}"${dash} marker-end="${marker}"/>`
      );
      const px = fromX + loopW + 6;
      const py = y - 4;
      lines.push(
        `      <rect x="${px}" y="${py}" width="${pillW}" height="${pillH}" rx="10" fill="${theme.edgeLabelBg}" stroke="${msg.isRecursive ? theme.edgeCircularColor : theme.edgeLabelBorder}" stroke-width="0.95"/>`
      );
      lines.push(
        `      <text x="${px + pillW / 2}" y="${py + 13.5}" text-anchor="middle" font-family="${escapeXml(theme.fontFamily)}" font-size="10.2" font-weight="600" fill="${msg.isRecursive ? theme.edgeCircularColor : theme.edgeLabelText}">${escapeXml(lbl)}</text>`
      );
    } else {
      const dir = toX > fromX ? 1 : -1;
      const sx = fromX + dir * 5;
      const ex = toX - dir * 6;
      lines.push(
        `      <path d="M ${sx} ${y} L ${ex} ${y}" fill="none" stroke="${stroke}" stroke-width="${isSelected ? 2.3 : 1.6}"${dash} marker-end="${marker}"/>`
      );
      const midX = Math.round((sx + ex) / 2);
      const px = Math.round(midX - pillW / 2);
      const py = y - 24;
      lines.push(
        `      <rect x="${px}" y="${py}" width="${pillW}" height="${pillH}" rx="10" fill="${theme.edgeLabelBg}" stroke="${msg.isRecursive ? theme.edgeCircularColor : theme.edgeLabelBorder}" stroke-width="0.95"/>`
      );
      lines.push(
        `      <text x="${midX}" y="${py + 13.5}" text-anchor="middle" font-family="${escapeXml(theme.fontFamily)}" font-size="10.2" font-weight="600" fill="${msg.isRecursive ? theme.edgeCircularColor : theme.edgeLabelText}">${escapeXml(lbl)}</text>`
      );
    }
    lines.push("    </g>");
  });
  lines.push("  </g>");

  lines.push(
    `  <text x="${width - 36}" y="${height - 12}" text-anchor="end" font-family="${escapeXml(theme.fontFamily)}" font-size="10" fill="${theme.subtitleColor}">Generated offline by RepoAtlas · Pure Vector Sequence Diagram SVG</text>`
  );
  lines.push("</svg>");

  return { svg: lines.join("\n"), width, height };
}
