import type { GraphLayoutResult, Point2D } from "../layout/elkTypes";
import { GRAPH_THEMES, type ThemeId } from "../themes/tokens";
import type { ProjectGraphIR } from "../types/graphIr";

export interface SvgRenderOptions {
  themeId: ThemeId;
  selectedNodeId?: string | null;
  selectedEdgeId?: string | null;
  searchMatchedNodeIds?: string[] | null;
  transparentBackground?: boolean;
  includeHeader?: boolean;
}

/** XML 文本严格转义，防止节点名或路径字符破坏纯矢量 SVG 结构。 */
export function escapeXml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** 估算中英文混排文本视觉宽度（无 DOM 依赖，用于标签截断与胶囊宽度计算）。 */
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

function pointsToRoundedPath(points: Point2D[], radius = 8): string {
  if (points.length === 0) return "";
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
  if (points.length === 2) {
    return `M ${points[0].x} ${points[0].y} L ${points[1].x} ${points[1].y}`;
  }

  let d = `M ${points[0].x} ${points[0].y}`;
  for (let i = 1; i < points.length - 1; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    const next = points[i + 1];

    const v1x = curr.x - prev.x;
    const v1y = curr.y - prev.y;
    const len1 = Math.hypot(v1x, v1y);

    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;
    const len2 = Math.hypot(v2x, v2y);

    if (len1 < 1 || len2 < 1) {
      d += ` L ${curr.x} ${curr.y}`;
      continue;
    }

    const r = Math.min(radius, len1 / 2, len2 / 2);
    const p1x = curr.x - (v1x / len1) * r;
    const p1y = curr.y - (v1y / len1) * r;
    const p2x = curr.x + (v2x / len2) * r;
    const p2y = curr.y + (v2y / len2) * r;

    d += ` L ${p1x.toFixed(1)} ${p1y.toFixed(1)} Q ${curr.x} ${curr.y} ${p2x.toFixed(1)} ${p2y.toFixed(1)}`;
  }

  const last = points[points.length - 1];
  d += ` L ${last.x} ${last.y}`;
  return d;
}

/**
 * 零 DOM 依赖纯矢量 SVG 渲染内核：
 * - 严格仅输出标准 `<svg>`、`<defs>`、`<g>`、`<rect>`、`<path>`、`<line>`、`<text>`、`<tspan>`、`<title>`；
 * - 严禁使用 `<foreignObject>`，确保画布预览、SVG 静态导出（Figma/PPT 可编辑解组）、2x PNG 与离线 HTML 三端 100% 同源一致。
 */
export function renderGraphToSvg(
  layout: GraphLayoutResult,
  ir: ProjectGraphIR,
  options: SvgRenderOptions
): string {
  const theme = GRAPH_THEMES[options.themeId];
  const includeHeader = options.includeHeader ?? true;
  const width = layout.width;
  const height = layout.height;
  const selectedId = options.selectedNodeId ?? null;
  const selectedEdgeId = options.selectedEdgeId ?? null;
  const searchSet =
    options.searchMatchedNodeIds && options.searchMatchedNodeIds.length > 0
      ? new Set(options.searchMatchedNodeIds)
      : null;

  const lines: string[] = [];
  lines.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" data-repoatlas-theme="${escapeXml(theme.id)}" data-schema-version="${escapeXml(ir.schemaVersion)}">`
  );
  lines.push(
    `  <title>${escapeXml(ir.projectName)} — RepoAtlas 分层架构图 (${escapeXml(theme.name)})</title>`
  );

  // Defs：工程网格、矢量箭头、轻阴影滤镜
  lines.push("  <defs>");
  lines.push(
    `    <pattern id="ra-grid-${theme.id}" width="24" height="24" patternUnits="userSpaceOnUse">`
  );
  lines.push(
    `      <path d="M 24 0 L 0 0 0 24" fill="none" stroke="${theme.gridColor}" stroke-opacity="${theme.gridOpacity}" stroke-width="0.8"/>`
  );
  lines.push("    </pattern>");

  lines.push(
    `    <marker id="ra-arrow-default" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">`
  );
  lines.push(
    `      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="${theme.edgeColor}"/>`
  );
  lines.push("    </marker>");

  lines.push(
    `    <marker id="ra-arrow-circular" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">`
  );
  lines.push(
    `      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="${theme.edgeCircularColor}"/>`
  );
  lines.push("    </marker>");

  lines.push(
    `    <filter id="ra-node-shadow" x="-6%" y="-10%" width="112%" height="128%">`
  );
  lines.push(
    `      <feDropShadow dx="0" dy="2" stdDeviation="3" flood-color="${theme.nodeShadowColor}" flood-opacity="${theme.nodeShadowOpacity}"/>`
  );
  lines.push("    </filter>");
  lines.push("  </defs>");

  // 背景层
  if (!options.transparentBackground) {
    lines.push(
      `  <rect x="0" y="0" width="${width}" height="${height}" fill="${theme.canvasBg}"/>`
    );
    lines.push(
      `  <rect x="0" y="0" width="${width}" height="${height}" fill="url(#ra-grid-${theme.id})"/>`
    );
  }

  // 汇报标题头
  if (includeHeader) {
    const h = layout.headerHeight;
    lines.push(`  <g data-layer="report-header">`);
    lines.push(
      `    <rect x="0" y="0" width="${width}" height="${h}" fill="${theme.headerBg}"/>`
    );
    lines.push(
      `    <line x1="0" y1="${h}" x2="${width}" y2="${h}" stroke="${theme.headerBorder}" stroke-width="1"/>`
    );
    lines.push(
      `    <rect x="36" y="19" width="6" height="34" rx="3" fill="${theme.layers.presentation.accent}"/>`
    );
    lines.push(
      `    <text x="52" y="34" font-family="${escapeXml(theme.fontFamily)}" font-size="18" font-weight="700" fill="${theme.titleColor}">${escapeXml(ir.projectName)} · 分层技术架构图</text>`
    );

    const metaText = `节点 ${layout.nodes.length} · 依赖边 ${layout.edges.length} · 代码文件 ${ir.summary.analyzedFiles} · 零 AI 本地静态分析`;
    lines.push(
      `    <text x="52" y="54" font-family="${escapeXml(theme.fontFamily)}" font-size="11.5" fill="${theme.subtitleColor}">${escapeXml(metaText)}</text>`
    );

    // 右侧皮肤标识徽章
    const badgeLabel = `主题: ${theme.name}`;
    const badgeW = Math.max(108, Math.round(estimateTextUnits(badgeLabel) * 6.8 + 24));
    const badgeX = width - 36 - badgeW;
    lines.push(
      `    <rect x="${badgeX}" y="22" width="${badgeW}" height="28" rx="14" fill="${theme.pillBg}" stroke="${theme.nodeBorder}" stroke-width="1"/>`
    );
    lines.push(
      `    <text x="${badgeX + badgeW / 2}" y="40" text-anchor="middle" font-family="${escapeXml(theme.fontFamily)}" font-size="11.5" font-weight="600" fill="${theme.pillText}">${escapeXml(badgeLabel)}</text>`
    );
    lines.push("  </g>");
  }

  // 分层泳道
  lines.push(`  <g data-layer="architecture-lanes">`);
  for (const lane of layout.lanes) {
    const laneToken = theme.layers[lane.kind];
    lines.push(`    <g data-lane-id="${escapeXml(lane.id)}">`);
    lines.push(
      `      <rect x="${lane.x}" y="${lane.y}" width="${lane.width}" height="${lane.height}" rx="12" fill="${laneToken.laneFill}" stroke="${laneToken.laneBorder}" stroke-width="1.25"/>`
    );
    lines.push(
      `      <rect x="${lane.x + 12}" y="${lane.y + 10}" width="4" height="18" rx="2" fill="${laneToken.accent}"/>`
    );
    lines.push(
      `      <text x="${lane.x + 24}" y="${lane.y + 24}" font-family="${escapeXml(theme.fontFamily)}" font-size="13" font-weight="700" fill="${theme.titleColor}">${escapeXml(lane.name)}</text>`
    );

    const descX = lane.x + 24 + Math.round(estimateTextUnits(lane.name) * 7.6) + 12;
    if (lane.width > 420) {
      lines.push(
        `      <text x="${descX}" y="${lane.y + 24}" font-family="${escapeXml(theme.fontFamily)}" font-size="11" fill="${theme.subtitleColor}">${escapeXml(truncateLabel(lane.description, 44))}</text>`
      );
    }

    const countText = `${lane.nodeCount} 模块`;
    const countW = 60;
    const countX = lane.x + lane.width - countW - 14;
    lines.push(
      `      <rect x="${countX}" y="${lane.y + 10}" width="${countW}" height="20" rx="10" fill="${laneToken.badgeFill}"/>`
    );
    lines.push(
      `      <text x="${countX + countW / 2}" y="${lane.y + 23.5}" text-anchor="middle" font-family="${escapeXml(theme.fontFamily)}" font-size="10.5" font-weight="600" fill="${laneToken.badgeText}">${escapeXml(countText)}</text>`
    );
    lines.push("    </g>");
  }
  lines.push("  </g>");

  // 依赖连线（置于节点之上便于清晰追踪跨层关系，但采用克制透明度与圆角折线；透明热区支持点击边溯源）
  lines.push(`  <g data-layer="dependency-edges">`);
  for (const edge of layout.edges) {
    const pathD = pointsToRoundedPath(edge.points, 8);
    if (!pathD) continue;
    const isEdgeSelected = selectedEdgeId === edge.id;
    const stroke = isEdgeSelected
      ? theme.nodeSelectedBorder
      : edge.isCircular
        ? theme.edgeCircularColor
        : theme.edgeColor;
    const marker = edge.isCircular
      ? "url(#ra-arrow-circular)"
      : "url(#ra-arrow-default)";
    const dash = edge.isCircular ? ` stroke-dasharray="5 3.5"` : "";
    const strokeWidth = isEdgeSelected ? 2.5 : edge.isCircular ? 1.85 : 1.4;
    const edgeOpacity =
      searchSet &&
      !searchSet.has(edge.source) &&
      !searchSet.has(edge.target)
        ? ` opacity="0.28"`
        : "";

    lines.push(
      `    <g class="ra-edge" data-edge-id="${escapeXml(edge.id)}" data-circular="${edge.isCircular}"${edgeOpacity} style="cursor:pointer">`
    );
    lines.push(
      `      <path d="${pathD}" fill="none" stroke="transparent" stroke-width="12"/>`
    );
    lines.push(
      `      <path d="${pathD}" fill="none" stroke="${stroke}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round"${dash} marker-end="${marker}"/>`
    );

    if (edge.label && edge.labelPosition) {
      const labelText = truncateLabel(
        edge.isCircular ? `${edge.label} (环)` : edge.label,
        18
      );
      const pillW = Math.max(
        48,
        Math.round(estimateTextUnits(labelText) * 5.8 + 14)
      );
      const pillH = 18;
      const px = Math.round(edge.labelPosition.x - pillW / 2);
      const py = Math.round(edge.labelPosition.y - pillH / 2);

      lines.push(
        `      <rect x="${px}" y="${py}" width="${pillW}" height="${pillH}" rx="9" fill="${theme.edgeLabelBg}" stroke="${isEdgeSelected ? theme.nodeSelectedBorder : edge.isCircular ? theme.edgeCircularColor : theme.edgeLabelBorder}" stroke-width="${isEdgeSelected ? 1.4 : 0.9}"/>`
      );
      lines.push(
        `      <text x="${edge.labelPosition.x}" y="${py + 12.5}" text-anchor="middle" font-family="${escapeXml(theme.fontFamily)}" font-size="10" font-weight="${isEdgeSelected ? 700 : 500}" fill="${isEdgeSelected ? theme.nodeSelectedBorder : edge.isCircular ? theme.edgeCircularColor : theme.edgeLabelText}">${escapeXml(labelText)}</text>`
      );
    }
    lines.push("    </g>");
  }
  lines.push("  </g>");

  // 节点卡片
  lines.push(`  <g data-layer="architecture-nodes">`);
  for (const node of layout.nodes) {
    const laneToken = theme.layers[node.layer];
    const isSelected = selectedId === node.id;
    const isHighlighted = Boolean(node.highlighted);
    const isSearchMatched = searchSet ? searchSet.has(node.id) : false;
    const dimmed = searchSet ? !isSearchMatched : false;

    const highlightAccent = theme.isDark ? "#F59E0B" : "#D97706";
    const borderColor = isSelected
      ? theme.nodeSelectedBorder
      : isSearchMatched
        ? "#10B981"
        : isHighlighted
          ? highlightAccent
          : theme.nodeBorder;
    const borderWidth = isSelected
      ? 2.4
      : isSearchMatched || isHighlighted
        ? 2.2
        : 1.2;

    const titleText = truncateLabel(node.label, 21);
    const subSource =
      node.customName &&
      node.originalLabel &&
      node.originalLabel !== node.customName
        ? `${node.originalLabel} · ${node.qualifiedName}`
        : node.qualifiedName;
    const subtitleText = truncateLabel(subSource, 28);
    const metaRight =
      node.fileCount > 1
        ? `${node.fileCount} files · ${node.lineCount}L`
        : `${node.lineCount} lines`;

    lines.push(
      `    <g class="ra-node" data-node-id="${escapeXml(node.id)}" data-highlighted="${isHighlighted}"${dimmed ? ` opacity="0.32"` : ""} style="cursor:pointer">`
    );
    lines.push(
      `      <title>${escapeXml(node.label)} (${escapeXml(node.qualifiedName)})</title>`
    );
    if (isHighlighted || isSearchMatched) {
      lines.push(
        `      <rect x="${node.x - 3}" y="${node.y - 3}" width="${node.width + 6}" height="${node.height + 6}" rx="12" fill="none" stroke="${isSearchMatched ? "#10B981" : highlightAccent}" stroke-opacity="0.35" stroke-width="3"/>`
      );
    }
    lines.push(
      `      <rect x="${node.x}" y="${node.y}" width="${node.width}" height="${node.height}" rx="10" fill="${theme.nodeBg}" stroke="${borderColor}" stroke-width="${borderWidth}" filter="url(#ra-node-shadow)"/>`
    );
    // 左侧分层强调色条
    lines.push(
      `      <rect x="${node.x}" y="${node.y + 8}" width="4" height="${node.height - 16}" rx="2" fill="${isHighlighted ? highlightAccent : laneToken.accent}"/>`
    );

    // 右上角微调状态徽标（重点高亮 / 折叠子节点计数）
    let rightBadgeCursor = node.x + node.width - 10;
    if (node.collapsed && (node.collapsedChildCount ?? 0) > 0) {
      const cText = `+${node.collapsedChildCount} 折叠`;
      const cW = Math.max(44, Math.round(estimateTextUnits(cText) * 5.2 + 12));
      const cx = rightBadgeCursor - cW;
      lines.push(
        `      <rect x="${cx}" y="${node.y + 6}" width="${cW}" height="15" rx="7.5" fill="${laneToken.badgeFill}" stroke="${laneToken.accent}" stroke-width="0.7"/>`
      );
      lines.push(
        `      <text x="${cx + cW / 2}" y="${node.y + 16.5}" text-anchor="middle" font-family="${escapeXml(theme.fontFamily)}" font-size="8.8" font-weight="700" fill="${laneToken.badgeText}">${escapeXml(cText)}</text>`
      );
      rightBadgeCursor = cx - 4;
    }
    if (isHighlighted) {
      const hW = 34;
      const hx = rightBadgeCursor - hW;
      lines.push(
        `      <rect x="${hx}" y="${node.y + 6}" width="${hW}" height="15" rx="7.5" fill="${theme.isDark ? "#78350F" : "#FEF3C7"}" stroke="${highlightAccent}" stroke-width="0.7"/>`
      );
      lines.push(
        `      <text x="${hx + hW / 2}" y="${node.y + 16.5}" text-anchor="middle" font-family="${escapeXml(theme.fontFamily)}" font-size="8.8" font-weight="700" fill="${theme.isDark ? "#FDE68A" : "#B45309"}">重点</text>`
      );
    }

    // 主标题（中文业务名）+ 英文符号名副标题（使用标准 <text> + <tspan>）
    lines.push(
      `      <text x="${node.x + 14}" y="${node.y + 26}" font-family="${escapeXml(theme.fontFamily)}" font-size="13" font-weight="700" fill="${theme.nodeTitleColor}">${escapeXml(titleText)}`
    );
    lines.push(
      `        <tspan x="${node.x + 14}" dy="16" font-family="${escapeXml(theme.monoFontFamily)}" font-size="10" font-weight="400" fill="${theme.nodeMetaColor}">${escapeXml(subtitleText)}</tspan>`
    );
    lines.push("      </text>");

    // 底部语言徽章与代码量统计
    const langText = node.language ?? node.kind.toUpperCase();
    const langW = Math.max(46, Math.round(estimateTextUnits(langText) * 5.6 + 14));
    lines.push(
      `      <rect x="${node.x + 14}" y="${node.y + node.height - 23}" width="${langW}" height="16" rx="8" fill="${theme.pillBg}"/>`
    );
    lines.push(
      `      <text x="${node.x + 14 + langW / 2}" y="${node.y + node.height - 11.5}" text-anchor="middle" font-family="${escapeXml(theme.fontFamily)}" font-size="9.5" font-weight="600" fill="${theme.pillText}">${escapeXml(langText)}</text>`
    );
    lines.push(
      `      <text x="${node.x + node.width - 12}" y="${node.y + node.height - 11.5}" text-anchor="end" font-family="${escapeXml(theme.monoFontFamily)}" font-size="9.5" fill="${theme.nodeMetaColor}">${escapeXml(metaRight)}</text>`
    );
    lines.push("    </g>");
  }
  lines.push("  </g>");

  // 底部溯源落款水印
  lines.push(
    `  <text x="${width - 36}" y="${height - 12}" text-anchor="end" font-family="${escapeXml(theme.fontFamily)}" font-size="10" fill="${theme.subtitleColor}">Generated offline by RepoAtlas · Pure Vector SVG</text>`
  );
  lines.push("</svg>");

  return lines.join("\n");
}
