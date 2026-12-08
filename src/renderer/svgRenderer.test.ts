import { describe, expect, it } from "vitest";
import { FALLBACK_DEMO_GRAPH_IR } from "../data/demoGraphIr";
import {
  buildOfflineHtmlReport,
  sanitizePathForReport,
} from "../exporters/exportArtifacts";
import { computeLayeredLayout } from "../layout/elkEngine";
import { GRAPH_THEMES, type ThemeId } from "../themes/tokens";
import { renderGraphToSvg } from "./svgRenderer";

describe("纯矢量 SVG 渲染内核与多皮肤/离线导出闭环", () => {
  const themeIds: ThemeId[] = [
    "executive-white",
    "tech-blueprint",
    "deep-space",
  ];

  it("ELKjs 分层排版可输出非空泳道、节点坐标与连线路径", async () => {
    const layout = await computeLayeredLayout({
      requestId: 1,
      direction: "DOWN",
      hideUtilities: true,
      layers: FALLBACK_DEMO_GRAPH_IR.layers,
      nodes: FALLBACK_DEMO_GRAPH_IR.nodes,
      edges: FALLBACK_DEMO_GRAPH_IR.edges,
    });

    expect(layout.lanes.length).toBe(4);
    expect(layout.hiddenUtilityCount).toBe(1);
    expect(layout.nodes.length).toBe(FALLBACK_DEMO_GRAPH_IR.nodes.length - 1);
    expect(layout.edges.length).toBeGreaterThan(0);
    expect(layout.width).toBeGreaterThan(700);
    expect(layout.height).toBeGreaterThan(400);
  });

  it.each(themeIds)(
    "主题 %s 渲染纯矢量 SVG：严禁包含 <foreignObject> 且完整注入皮肤 token",
    async (themeId) => {
      const layout = await computeLayeredLayout({
        requestId: 2,
        direction: "DOWN",
        hideUtilities: false,
        layers: FALLBACK_DEMO_GRAPH_IR.layers,
        nodes: FALLBACK_DEMO_GRAPH_IR.nodes,
        edges: FALLBACK_DEMO_GRAPH_IR.edges,
      });

      const svg = renderGraphToSvg(layout, FALLBACK_DEMO_GRAPH_IR, {
        themeId,
        includeHeader: true,
      });
      const theme = GRAPH_THEMES[themeId];

      // 红线校验：绝对不允许出现 foreignObject
      expect(svg.toLowerCase()).not.toContain("<foreignobject");
      expect(svg).toContain("<svg ");
      expect(svg).toContain("</svg>");
      expect(svg).toContain("<rect ");
      expect(svg).toContain("<path ");
      expect(svg).toContain("<text ");
      expect(svg).toContain("<tspan ");

      // 校验皮肤 token 与标识
      expect(svg).toContain(`data-repoatlas-theme="${themeId}"`);
      expect(svg).toContain(theme.canvasBg);
      expect(svg).toContain(theme.nodeBg);
      expect(svg).toContain(theme.titleColor);
      expect(svg).toContain(theme.name);
    }
  );

  it("对节点名称中的 XML 特殊字符执行安全转义", async () => {
    const specialIr = {
      ...FALLBACK_DEMO_GRAPH_IR,
      projectName: 'demo<&>"repo',
      nodes: FALLBACK_DEMO_GRAPH_IR.nodes.map((n, i) =>
        i === 0 ? { ...n, label: "Order <Core> & Pay" } : n
      ),
    };

    const layout = await computeLayeredLayout({
      requestId: 3,
      direction: "RIGHT",
      hideUtilities: true,
      layers: specialIr.layers,
      nodes: specialIr.nodes,
      edges: specialIr.edges,
    });

    const svg = renderGraphToSvg(layout, specialIr, {
      themeId: "executive-white",
    });

    expect(svg).toContain("Order &lt;Core&gt; &amp; Pay");
    expect(svg).toContain("demo&lt;&amp;&gt;&quot;repo");
    expect(svg.toLowerCase()).not.toContain("<foreignobject");
  });

  it("单文件离线 HTML 零外部 CDN 依赖且默认脱敏本机绝对路径", async () => {
    const privateIr = {
      ...FALLBACK_DEMO_GRAPH_IR,
      rootPath: "C:\\Users\\alice\\secret-company\\order-platform-demo",
    };
    const layout = await computeLayeredLayout({
      requestId: 4,
      direction: "DOWN",
      hideUtilities: true,
      layers: privateIr.layers,
      nodes: privateIr.nodes,
      edges: privateIr.edges,
    });
    const svg = renderGraphToSvg(layout, privateIr, {
      themeId: "tech-blueprint",
    });
    const html = buildOfflineHtmlReport(svg, privateIr, {
      themeId: "tech-blueprint",
      anonymizeLocalPath: true,
    });

    expect(html).toContain("<!doctype html>");
    expect(html).toContain("<svg ");
    expect(html.toLowerCase()).not.toContain("<foreignobject");
    // 禁止外网脚本或样式链接（除了标准 xmlns 命名空间）
    expect(html).not.toMatch(/<(script|link|img)[^>]+https?:\/\//i);
    // 禁止泄露本机绝对路径
    expect(html).not.toContain("C:\\Users\\alice");
    expect(html).toContain(
      sanitizePathForReport(privateIr.rootPath, privateIr.projectName, true)
    );
  });

  it("离线 HTML 支持 ExportReportModal 透传的汇报人、自定义中文名、调用流 SVG 与章节过滤", () => {
    const firstNode = FALLBACK_DEMO_GRAPH_IR.nodes[0];
    const hiddenNode = FALLBACK_DEMO_GRAPH_IR.nodes[1];
    const irWithCustom = {
      ...FALLBACK_DEMO_GRAPH_IR,
      rootPath: "C:\\Users\\secret-user\\code\\demo",
      nodes: FALLBACK_DEMO_GRAPH_IR.nodes.map((n) =>
        n.id === hiddenNode.id ? { ...n, hidden: true } : n
      ),
    };
    const html = buildOfflineHtmlReport(
      '<svg width="400" height="200"><rect width="10" height="10"/></svg>',
      irWithCustom,
      {
        themeId: "deep-space",
        anonymizeLocalPath: true,
        reportTitle: "Q4 架构评审汇报",
        reporter: "架构组张三",
        reportDate: "2026-12-08",
        sections: {
          projectOverview: true,
          layeredArchitecture: true,
          entryCallFlow: true,
          moduleApiAppendix: true,
        },
        callFlowSvgMarkup:
          '<svg width="400" height="200"><text>核心下单链路</text></svg>',
        displayNames: {
          [firstNode.id]: "前端统一工作台",
        },
      }
    );

    expect(html).toContain("Q4 架构评审汇报");
    expect(html).toContain("架构组张三");
    expect(html).toContain("2026-12-08");
    expect(html).toContain("核心入口调用流程图（纯矢量 SVG）");
    expect(html).toContain("核心下单链路");
    expect(html).toContain("前端统一工作台");
    expect(html).not.toContain("C:\\Users\\secret-user");
    expect(html).not.toContain(hiddenNode.qualifiedName);
  });
});
