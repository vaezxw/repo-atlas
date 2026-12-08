import { describe, expect, it } from "vitest";
import { FALLBACK_DEMO_GRAPH_IR } from "../data/demoGraphIr";
import { buildOfflineHtmlReport } from "../exporters/exportArtifacts";
import { computeLayeredLayout } from "../layout/elkEngine";
import {
  renderCallFlowToSvg,
  renderSequenceDiagramToSvg,
} from "../renderer/callFlowRenderer";
import { renderGraphToSvg } from "../renderer/svgRenderer";
import {
  fetchSourceTrace,
  openSourceInEditor,
  revealSourceInExplorer,
} from "../services/bridge";
import { GRAPH_THEMES, type ThemeId } from "../themes/tokens";
import {
  applyAnnotationsToGraphIr,
  computeCollapsedDescendants,
  createEmptyAnnotations,
  patchAnnotationsInMemory,
  restoreHiddenInMemory,
} from "./annotationsStore";
import { buildCallFlowLocal } from "./callFlowBuilder";

describe("M2 调用流程图/时序图、30 秒微调持久化与源码溯源测试", () => {
  const themeIds: ThemeId[] = [
    "executive-white",
    "tech-blueprint",
    "deep-space",
  ];

  it("按入口追踪 1~4 层调用链：支持噪声过滤、环路截断 (递归/循环)、未解析虚线边界与多选入口", () => {
    const orderEntry = FALLBACK_DEMO_GRAPH_IR.entryPoints[0];
    const webhookEntry = FALLBACK_DEMO_GRAPH_IR.entryPoints[1];

    // 1 层深度仅展示入口 -> 处理器
    const depth1 = buildCallFlowLocal(FALLBACK_DEMO_GRAPH_IR, {
      entryIds: [orderEntry.id],
      maxDepth: 1,
      filterNoise: true,
    });
    expect(depth1.nodes.every((n) => n.depth <= 1)).toBe(true);
    expect(depth1.edges.length).toBe(1);

    // 4 层深度 + 开启去噪：触发循环截断、过滤 logger.info、暴露动态未解析边界
    const startedAt = performance.now();
    const depth4 = buildCallFlowLocal(FALLBACK_DEMO_GRAPH_IR, {
      entryIds: [orderEntry.id],
      maxDepth: 4,
      filterNoise: true,
    });
    const elapsedMs = performance.now() - startedAt;

    expect(elapsedMs).toBeLessThan(300);
    expect(depth4.filteredNoiseCount).toBeGreaterThanOrEqual(1);
    expect(depth4.truncatedCycleCount).toBeGreaterThanOrEqual(1);
    expect(depth4.unresolvedCount).toBeGreaterThanOrEqual(1);
    expect(
      depth4.edges.some((e) => e.isRecursive && e.label.includes("(递归/循环)"))
    ).toBe(true);
    expect(
      depth4.nodes.some((n) => n.kind === "unresolved" && n.isUnresolved)
    ).toBe(true);

    // 关闭噪声过滤后 logger.info 进入图谱
    const unfiltered = buildCallFlowLocal(FALLBACK_DEMO_GRAPH_IR, {
      entryIds: [orderEntry.id],
      maxDepth: 4,
      filterNoise: false,
    });
    expect(unfiltered.filteredNoiseCount).toBe(0);
    expect(unfiltered.nodes.length).toBeGreaterThan(depth4.nodes.length);

    // 多选入口合并追踪
    const multi = buildCallFlowLocal(FALLBACK_DEMO_GRAPH_IR, {
      entryIds: [orderEntry.id, webhookEntry.id],
      maxDepth: 3,
      filterNoise: true,
    });
    expect(multi.selectedEntryIds).toHaveLength(2);
    expect(multi.nodes.filter((n) => n.kind === "entry")).toHaveLength(2);
  });

  it.each(themeIds)(
    "主题 %s 下纯矢量调用流程图与时序图零 foreignObject、包含虚线边界与循环标注并可导出离线 HTML",
    (themeId) => {
      const flow = buildCallFlowLocal(FALLBACK_DEMO_GRAPH_IR, {
        entryIds: [FALLBACK_DEMO_GRAPH_IR.entryPoints[0].id],
        maxDepth: 4,
        filterNoise: true,
      });

      const flowchart = renderCallFlowToSvg(flow, FALLBACK_DEMO_GRAPH_IR, {
        themeId,
        includeHeader: true,
      });
      const sequence = renderSequenceDiagramToSvg(flow, FALLBACK_DEMO_GRAPH_IR, {
        themeId,
        includeHeader: true,
      });
      const theme = GRAPH_THEMES[themeId];

      for (const art of [flowchart, sequence]) {
        expect(art.width).toBeGreaterThanOrEqual(860);
        expect(art.height).toBeGreaterThanOrEqual(420);
        expect(art.svg.toLowerCase()).not.toContain("<foreignobject");
        expect(art.svg).toContain(`data-repoatlas-theme="${themeId}"`);
        expect(art.svg).toContain(theme.canvasBg);
        expect(art.svg).toContain("(递归/循环)");
        expect(art.svg).toContain("stroke-dasharray");
      }
      expect(flowchart.svg).toContain('data-diagram-mode="call-flowchart"');
      expect(sequence.svg).toContain('data-diagram-mode="call-sequence"');

      // 离线 HTML 封装校验（零外网 CDN）
      const html = buildOfflineHtmlReport(sequence.svg, FALLBACK_DEMO_GRAPH_IR, {
        themeId,
        anonymizeLocalPath: true,
      });
      expect(html).toContain("<svg ");
      expect(html.toLowerCase()).not.toContain("<foreignobject");
      expect(html).not.toMatch(/<(script|link|img)[^>]+https?:\/\//i);
    }
  );

  it("30 秒微调持久化状态（改名/隐藏/折叠/高亮）按稳定 ID 自动合并并同步至布局与纯矢量 SVG", async () => {
    const gatewayNode = FALLBACK_DEMO_GRAPH_IR.nodes[2];
    const adminNode = FALLBACK_DEMO_GRAPH_IR.nodes[1];
    const repoNode = FALLBACK_DEMO_GRAPH_IR.nodes[7];

    let anns = createEmptyAnnotations(FALLBACK_DEMO_GRAPH_IR.projectId);
    anns = patchAnnotationsInMemory(anns, gatewayNode.id, {
      customName: "交易接入统一网关",
      highlighted: true,
    });
    anns = patchAnnotationsInMemory(anns, adminNode.id, {
      hidden: true,
    });
    anns = patchAnnotationsInMemory(anns, repoNode.id, {
      collapsed: true,
    });

    const mergedIr = applyAnnotationsToGraphIr(FALLBACK_DEMO_GRAPH_IR, anns);
    const mergedGateway = mergedIr.nodes.find((n) => n.id === gatewayNode.id)!;
    const mergedAdmin = mergedIr.nodes.find((n) => n.id === adminNode.id)!;

    expect(mergedGateway.label).toBe("交易接入统一网关");
    expect(mergedGateway.originalLabel).toBe(gatewayNode.label);
    expect(mergedGateway.highlighted).toBe(true);
    expect(mergedAdmin.hidden).toBe(true);

    // 验证折叠子节点计算：repoNode 独占指向 PostgreSQL 主库，折叠后应隐藏该下游节点
    const collapseInfo = computeCollapsedDescendants(
      mergedIr.nodes,
      mergedIr.edges
    );
    expect(collapseInfo.collapsedChildCounts[repoNode.id]).toBe(1);

    // 验证排版与纯矢量 SVG 同步生效
    const layout = await computeLayeredLayout({
      requestId: 99,
      direction: "DOWN",
      hideUtilities: true,
      showMiddleware: true,
      layers: mergedIr.layers,
      nodes: mergedIr.nodes,
      edges: mergedIr.edges,
    });
    expect(layout.hiddenByUserCount).toBe(1);
    expect(layout.collapsedChildCount).toBe(1);
    expect(layout.nodes.some((n) => n.id === adminNode.id)).toBe(false);

    const svg = renderGraphToSvg(layout, mergedIr, {
      themeId: "executive-white",
      searchMatchedNodeIds: [gatewayNode.id],
    });
    expect(svg).toContain("交易接入统一网关");
    expect(svg).toContain(gatewayNode.label); // 保留原英文/原始名称作副标签
    expect(svg).toContain("重点");
    expect(svg).toContain("+1 折叠");
    expect(svg.toLowerCase()).not.toContain("<foreignobject");

    // 恢复隐藏节点 & 还原原始名称
    const restored = restoreHiddenInMemory(anns, [adminNode.id]);
    const clearedName = patchAnnotationsInMemory(restored, gatewayNode.id, {
      customName: null,
    });
    const afterRestore = applyAnnotationsToGraphIr(
      FALLBACK_DEMO_GRAPH_IR,
      clearedName
    );
    expect(afterRestore.nodes.find((n) => n.id === adminNode.id)!.hidden).toBe(
      false
    );
    expect(afterRestore.nodes.find((n) => n.id === gatewayNode.id)!.label).toBe(
      gatewayNode.label
    );
  });

  it("源码溯源抽屉支持节点与连线双模式查询，并优雅回退外部打开提示", async () => {
    const gatewayNode = FALLBACK_DEMO_GRAPH_IR.nodes[2];
    const edge = FALLBACK_DEMO_GRAPH_IR.edges[0];

    const nodeTrace = await fetchSourceTrace(
      FALLBACK_DEMO_GRAPH_IR,
      gatewayNode.id,
      "node"
    );
    expect(nodeTrace).not.toBeNull();
    expect(nodeTrace!.targetKind).toBe("node");
    expect(nodeTrace!.locations.length).toBeGreaterThan(0);
    expect(nodeTrace!.outgoingEdges.length).toBeGreaterThan(0);
    expect(nodeTrace!.incomingEdges.length).toBeGreaterThan(0);

    const edgeTrace = await fetchSourceTrace(
      FALLBACK_DEMO_GRAPH_IR,
      edge.id,
      "edge"
    );
    expect(edgeTrace).not.toBeNull();
    expect(edgeTrace!.targetKind).toBe("edge");
    expect(edgeTrace!.title).toContain("→");

    const revealRes = await revealSourceInExplorer(
      FALLBACK_DEMO_GRAPH_IR.rootPath,
      "services/gateway/src/routes/api.ts"
    );
    expect(revealRes.fallbackUsed).toBe(true);
    expect(revealRes.message).toContain("api.ts");

    const openRes = await openSourceInEditor(
      FALLBACK_DEMO_GRAPH_IR.rootPath,
      "services/gateway/src/routes/api.ts",
      42
    );
    expect(openRes.fallbackUsed).toBe(true);
    expect(openRes.message).toContain("api.ts:42");
  });
});
