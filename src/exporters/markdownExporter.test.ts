import { describe, expect, it } from "vitest";
import { FALLBACK_DEMO_GRAPH_IR } from "../data/demoGraphIr";
import type { ProjectGraphIR } from "../types/graphIr";
import {
  escapeMermaidLabel,
  exportMarkdownReport,
  graphToEntryCallFlowMermaid,
  graphToMermaid,
  graphToPlantUml,
  redactPath,
  toMermaidSafeId,
} from "./markdownExporter";

function withDangerousLabels(base: ProjectGraphIR): ProjectGraphIR {
  return {
    ...base,
    nodes: base.nodes.map((node, index) =>
      index === 0
        ? {
            ...node,
            id: "node#bad;id{x}",
            label: '订单"工作台" <Web> | 主页 #1',
            relativePath: "C:/Users/xiaowang.zhu/demo/apps/web/src/pages/Order.tsx",
          }
        : node
    ),
  };
}

describe("mermaid / plantuml safety helpers", () => {
  it("sanitizes ids and escapes Mermaid-breaking characters", () => {
    expect(toMermaidSafeId("node#bad;id{x}")).toBe("node_bad_id_x_");
    expect(toMermaidSafeId("123abc")).toBe("n_123abc");
    const escaped = escapeMermaidLabel('订单"工作台" <Web> | 主页 #1');
    expect(escaped).not.toContain('"');
    expect(escaped).not.toContain("<");
    expect(escaped).not.toContain(">");
    expect(escaped).not.toContain("|");
    expect(escaped).not.toContain("[");
    expect(escaped).not.toContain("]");
    expect(escaped).toContain("#quot;");
    expect(escaped).toContain("#35;");
    expect(escaped).toContain("#60;");
    expect(escaped).toContain("#124;");
    expect(escaped).toContain("订单");
    expect(escapeMermaidLabel("a;b")).toContain("#59;");
  });

  it("redacts drive letters and user home prefixes by default", () => {
    expect(
      redactPath("C:/Users/xiaowang.zhu/demo/apps/web/src/pages/Order.tsx", {
        projectRoot: "C:/Users/xiaowang.zhu/demo",
      })
    ).toBe("apps/web/src/pages/Order.tsx");

    expect(
      redactPath("E:\\Users\\alice\\proj\\services\\api.ts", {
        projectRoot: "E:/Users/alice/proj",
      })
    ).toBe("services/api.ts");

    expect(redactPath("/home/bob/work/repo/src/main.ts")).toBe("work/repo/src/main.ts");
    expect(
      redactPath("C:/secret/project", { enabled: false })
    ).toBe("C:/secret/project");
  });
});

describe("graphToMermaid / graphToPlantUml", () => {
  it("emits deterministic layered Mermaid that stays syntax-safe with Chinese labels", () => {
    const first = graphToMermaid(FALLBACK_DEMO_GRAPH_IR);
    const second = graphToMermaid(FALLBACK_DEMO_GRAPH_IR);
    expect(first).toBe(second);
    expect(first.startsWith("flowchart TB")).toBe(true);
    expect(first).toContain("订单工作台 Web");
    expect(first).toContain('subgraph layer_presentation["交互接入层"]');
    expect(first).toMatch(/-->/);

    const dangerous = withDangerousLabels(FALLBACK_DEMO_GRAPH_IR);
    const mermaid = graphToMermaid(dangerous, {
      displayNames: { "node#bad;id{x}": "中文自定义名称" },
    });
    expect(mermaid).toContain("中文自定义名称");
    expect(mermaid).toContain(toMermaidSafeId("node#bad;id{x}"));
    expect(mermaid).not.toContain('["订单"工作台"');
    expect(mermaid).not.toMatch(/\[[^\]]*\|[^\]]*\]/);
  });

  it("emits deterministic PlantUML with package lanes", () => {
    const plant = graphToPlantUml(FALLBACK_DEMO_GRAPH_IR);
    expect(plant).toBe(graphToPlantUml(FALLBACK_DEMO_GRAPH_IR));
    expect(plant.startsWith("@startuml")).toBe(true);
    expect(plant).toContain('@enduml');
    expect(plant).toContain('package "交互接入层"');
    expect(plant).toContain("component");
  });

  it("builds entry call-flow Mermaid for key HTTP/call edges", () => {
    const flow = graphToEntryCallFlowMermaid(FALLBACK_DEMO_GRAPH_IR);
    expect(flow.startsWith("flowchart LR")).toBe(true);
    expect(flow).toContain("entry_");
    expect(flow).toMatch(/-->/);
  });
});

describe("exportMarkdownReport", () => {
  it("includes all sections by default and redacts absolute paths", () => {
    const md = exportMarkdownReport({
      graph: FALLBACK_DEMO_GRAPH_IR,
      title: "订单平台架构汇报",
      reporter: "架构组",
      date: "2026-12-08",
    });

    expect(md).toContain("# 订单平台架构汇报");
    expect(md).toContain("汇报人：架构组");
    expect(md).toContain("## 1. 项目概览");
    expect(md).toContain("## 2. 分层技术架构（Mermaid）");
    expect(md).toContain("## 3. 关键入口调用链（Mermaid）");
    expect(md).toContain("## 4. 模块与 API 附录");
    expect(md).toContain("```mermaid");
    expect(md).toContain("[workspace]/order-platform-demo");
    expect(md).not.toContain("E:/demo/order-platform-demo");
    expect(md).toContain("路径脱敏：开启");
  });

  it("trims disabled sections", () => {
    const md = exportMarkdownReport({
      graph: FALLBACK_DEMO_GRAPH_IR,
      title: "精简汇报",
      reporter: "QA",
      date: "2026-12-08",
      sections: {
        projectOverview: true,
        layeredArchitecture: false,
        entryCallFlow: false,
        moduleApiAppendix: false,
      },
    });

    expect(md).toContain("## 1. 项目概览");
    expect(md).not.toContain("## 2. 分层技术架构");
    expect(md).not.toContain("## 3. 关键入口调用链");
    expect(md).not.toContain("## 4. 模块与 API 附录");
    expect(md).not.toContain("```mermaid");
  });

  it("can disable path redaction when explicitly requested", () => {
    const md = exportMarkdownReport({
      graph: FALLBACK_DEMO_GRAPH_IR,
      title: "内部调试稿",
      reporter: "Dev",
      date: "2026-12-08",
      redactPaths: false,
      sections: {
        projectOverview: true,
        layeredArchitecture: false,
        entryCallFlow: false,
        moduleApiAppendix: false,
      },
    });
    expect(md).toContain("E:/demo/order-platform-demo");
    expect(md).toContain("路径脱敏：关闭");
  });
});
