import { describe, expect, it } from "vitest";
import {
  FALLBACK_DEMO_GRAPH_IR,
  FALLBACK_DISCOVERY_RESULT,
} from "../data/demoGraphIr";
import { buildOfflineHtmlReport } from "../exporters/exportArtifacts";
import { computeLayeredLayout } from "../layout/elkEngine";
import { selectGraphForViewMode } from "../layout/elkWorkerClient";
import { renderGraphToSvg } from "../renderer/svgRenderer";
import {
  discoverLocalProjects,
  inspectLocalProject,
  scanLocalProject,
} from "../services/bridge";
import type { ProjectGraphIR } from "../types/graphIr";
import {
  collectLanguageFacets,
  filterDiscoveredProjects,
} from "./discoveryFilter";

describe("M1 项目发现台筛选与真实分析工作台视图切换", () => {
  it("汇总发现项目的语言筛选胶囊并支持按语言与关键字组合过滤（含分支与多副本）", () => {
    const facets = collectLanguageFacets(FALLBACK_DISCOVERY_RESULT.projects);
    expect(facets.some((f) => f.language === "Python" && f.count === 3)).toBe(
      true
    );
    expect(
      facets.some((f) => f.language === "TypeScript" && f.count === 2)
    ).toBe(true);
    expect(facets.some((f) => f.language === "Go" && f.count === 1)).toBe(true);

    // 按语言过滤 Go
    const goOnly = filterDiscoveredProjects(
      FALLBACK_DISCOVERY_RESULT.projects,
      "Go",
      ""
    );
    expect(goOnly).toHaveLength(1);
    expect(goOnly[0].name).toBe("payment-gateway-go");

    // 按分支名搜索同源多副本
    const hotfix = filterDiscoveredProjects(
      FALLBACK_DISCOVERY_RESULT.projects,
      null,
      "hotfix/payment-retry"
    );
    expect(hotfix).toHaveLength(1);
    expect(hotfix[0].isDuplicateCopy).toBe(true);
    expect(hotfix[0].relativePath).toBe("worktrees/order-platform-hotfix");

    // 语言 + 框架关键字组合搜索
    const pyFastApi = filterDiscoveredProjects(
      FALLBACK_DISCOVERY_RESULT.projects,
      "Python",
      "FastAPI"
    );
    expect(pyFastApi.length).toBe(3);
  });

  it("支持汇报精简视图与工程详细视图切换，以及外部中间件显隐控制", async () => {
    const realisticIr: ProjectGraphIR = {
      ...FALLBACK_DEMO_GRAPH_IR,
      summary: {
        ...FALLBACK_DEMO_GRAPH_IR.summary,
        degradedLanguages: [
          {
            language: "Go",
            extensions: [".go"],
            fileCount: 12,
            message: "部分 Go 文件（.go，共 12 个）采用通用目录结构与包依赖模式解析",
          },
        ],
      },
      compactGraph: {
        nodes: FALLBACK_DEMO_GRAPH_IR.nodes.slice(0, 6),
        edges: FALLBACK_DEMO_GRAPH_IR.edges.slice(0, 4),
        collapsedToTopLevel: false,
        aggregationNote: "已将 10 个详细节点按二级业务目录收敛为 6 个核心模块",
      },
    };

    const compactSelection = selectGraphForViewMode(realisticIr, "compact");
    const detailedSelection = selectGraphForViewMode(realisticIr, "detailed");
    expect(compactSelection.nodes.length).toBe(6);
    expect(compactSelection.aggregationNote).toContain("收敛为 6 个核心模块");
    expect(detailedSelection.nodes.length).toBe(
      FALLBACK_DEMO_GRAPH_IR.nodes.length
    );

    // 验证 showMiddleware = false 时隐藏 database/cache/queue/external 节点
    const withMiddleware = await computeLayeredLayout({
      requestId: 10,
      direction: "DOWN",
      hideUtilities: true,
      showMiddleware: true,
      layers: realisticIr.layers,
      nodes: realisticIr.nodes,
      edges: realisticIr.edges,
    });
    const withoutMiddleware = await computeLayeredLayout({
      requestId: 11,
      direction: "DOWN",
      hideUtilities: true,
      showMiddleware: false,
      layers: realisticIr.layers,
      nodes: realisticIr.nodes,
      edges: realisticIr.edges,
    });

    expect(withoutMiddleware.hiddenMiddlewareCount).toBeGreaterThan(0);
    expect(withoutMiddleware.nodes.length).toBeLessThan(
      withMiddleware.nodes.length
    );

    // 真实 IR 通过统一纯矢量 SVG 渲染内核渲染与离线 HTML 导出，零 foreignObject
    const svg = renderGraphToSvg(withoutMiddleware, realisticIr, {
      themeId: "executive-white",
      includeHeader: true,
    });
    expect(svg.toLowerCase()).not.toContain("<foreignobject");
    expect(svg).toContain("<svg ");

    const html = buildOfflineHtmlReport(svg, realisticIr, {
      themeId: "executive-white",
      anonymizeLocalPath: true,
    });
    expect(html).toContain("[workspace]/order-platform-demo");
    expect(html.toLowerCase()).not.toContain("<foreignobject");
  });

  it("纯浏览器预览模式下 bridge 提供优雅回退与目录错误校验", async () => {
    const discovered = await discoverLocalProjects("E:\\code", 3);
    expect(discovered.projects.length).toBeGreaterThanOrEqual(4);
    expect(discovered.parentPath).toBe("E:\\code");

    await expect(inspectLocalProject("E:\\code\\readme.txt")).rejects.toThrow(
      "请选择项目目录"
    );

    const inspected = await inspectLocalProject("E:\\code\\my-service");
    expect(inspected.name).toBe("my-service");

    const scanned = await scanLocalProject("E:\\code\\my-service");
    expect(scanned.projectName).toBe("my-service");
    expect(scanned.nodes.length).toBeGreaterThan(0);
  });
});
