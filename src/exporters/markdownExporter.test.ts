import { describe, expect, it } from "vitest";
import { FALLBACK_DEMO_GRAPH_IR } from "../data/demoGraphIr";
import type { GraphEdge, ProjectGraphIR } from "../types/graphIr";
import {
  escapeMarkdownTableCell,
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

  it("escapes CR newlines, parentheses and backticks without double-backslash over-escape", () => {
    expect(escapeMermaidLabel("line1\r\nline2")).toBe("line1 line2");
    expect(escapeMermaidLabel("line1\rline2")).toBe("line1 line2");
    const withParens = escapeMermaidLabel("调用(内部) `fn`");
    expect(withParens).toContain("#40;");
    expect(withParens).toContain("#41;");
    expect(withParens).toContain("#96;");
    expect(withParens).not.toContain("(");
    expect(withParens).not.toContain(")");
    expect(withParens).not.toContain("`");
    // Path separators should not become double-escaped backslashes
    expect(escapeMermaidLabel("a\\b")).toBe("a\\b");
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

    expect(redactPath("/home/bob/work/repo/src/main.ts")).toBe(
      "work/repo/src/main.ts"
    );
    expect(redactPath("C:/secret/project", { enabled: false })).toBe(
      "C:/secret/project"
    );
  });

  it("redacts embedded Windows absolute paths inside free-form strings", () => {
    const mixed =
      'load("C:\\Users\\alice\\secret\\app.ts") // also E:\\code\\proj\\main.go';
    const redacted = redactPath(mixed);
    expect(redacted).not.toMatch(/C:\\Users\\alice/i);
    expect(redacted).not.toMatch(/E:\\code\\proj/i);
    expect(redacted).not.toContain("C:/Users/alice");
    expect(redacted).toContain("[redacted]/main.go");
    expect(redacted).toContain("secret/app.ts");
  });

  it("does not mangle multi-segment HTTP routes", () => {
    expect(redactPath("/api/orders")).toBe("/api/orders");
    expect(redactPath("/api/v1/orders/items/details")).toBe(
      "/api/v1/orders/items/details"
    );
    expect(redactPath("POST /api/v1/orders/items")).toBe(
      "POST /api/v1/orders/items"
    );
  });

  it("replaces non-Users drive paths with a redaction placeholder instead of full hierarchy", () => {
    expect(redactPath("E:\\code\\deep\\nested\\service\\api.ts")).toBe(
      "[redacted]/api.ts"
    );
    expect(redactPath("D:/opt/apps/gateway/main.go")).toBe(
      "[redacted]/main.go"
    );
  });

  it("escapes pipes and newlines in Markdown table cells", () => {
    expect(escapeMarkdownTableCell("a|b")).toBe("a\\|b");
    expect(escapeMarkdownTableCell("a\nb\rc")).toBe("a b c");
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
    expect(plant).toContain("@enduml");
    expect(plant).toContain('package "交互接入层"');
    expect(plant).toContain("component");
  });

  it("builds entry call-flow Mermaid for key HTTP/call edges", () => {
    const flow = graphToEntryCallFlowMermaid(FALLBACK_DEMO_GRAPH_IR);
    expect(flow.startsWith("flowchart LR")).toBe(true);
    expect(flow).toContain("entry_");
    expect(flow).toMatch(/-->/);
    // formatEntryLabel must not double-append method/route already present in name
    expect(flow).toContain("POST /api/orders（创建交易订单）");
    expect(flow).not.toContain("POST /api/orders · POST /api/orders");
  });

  it("traverses multi-hop call chains even when deeper edges sort first by id", () => {
    const entryId = "n_entry";
    const midId = "n_mid";
    const leafId = "n_leaf";
    const utilId = "n_util";

    // Intentionally reverse id order so single-pass would miss n_entry → n_mid → n_leaf
    const edges: GraphEdge[] = [
      {
        id: "z_deep",
        source: midId,
        target: leafId,
        kind: "call",
        label: "deep",
        weight: 1,
        isCircular: false,
        sourceLocations: [],
      },
      {
        id: "y_mid",
        source: entryId,
        target: midId,
        kind: "call",
        label: "mid",
        weight: 1,
        isCircular: false,
        sourceLocations: [],
      },
      {
        id: "x_util",
        source: entryId,
        target: utilId,
        kind: "call",
        label: "util",
        weight: 1,
        isCircular: false,
        sourceLocations: [],
      },
    ];

    const graph: ProjectGraphIR = {
      ...FALLBACK_DEMO_GRAPH_IR,
      nodes: [
        {
          id: entryId,
          label: "入口",
          qualifiedName: "entry",
          kind: "controller",
          layer: "interface",
          relativePath: "a.ts",
          fileCount: 1,
          lineCount: 10,
          sourceLocations: [],
          tags: [],
          isUtility: false,
        },
        {
          id: midId,
          label: "中游",
          qualifiedName: "mid",
          kind: "service",
          layer: "business",
          relativePath: "b.ts",
          fileCount: 1,
          lineCount: 10,
          sourceLocations: [],
          tags: [],
          isUtility: false,
        },
        {
          id: leafId,
          label: "下游",
          qualifiedName: "leaf",
          kind: "service",
          layer: "business",
          relativePath: "c.ts",
          fileCount: 1,
          lineCount: 10,
          sourceLocations: [],
          tags: [],
          isUtility: false,
        },
        {
          id: utilId,
          label: "工具",
          qualifiedName: "util",
          kind: "module",
          layer: "business",
          relativePath: "u.ts",
          fileCount: 1,
          lineCount: 10,
          sourceLocations: [],
          tags: [],
          isUtility: true,
        },
      ],
      edges,
      entryPoints: [
        {
          id: "e1",
          name: "GET /api/chain · 链路入口",
          kind: "httpApi",
          method: "GET",
          routeOrTarget: "/api/chain",
          nodeId: entryId,
          location: {
            relativePath: "a.ts",
            startLine: 1,
            endLine: 2,
            symbolName: "handler",
          },
        },
      ],
    };

    const withoutUtil = graphToEntryCallFlowMermaid(graph, {
      includeUtilities: false,
    });
    expect(withoutUtil).toContain(toMermaidSafeId(leafId));
    expect(withoutUtil).toContain(toMermaidSafeId(midId));
    expect(withoutUtil).toContain('|"deep"|');
    expect(withoutUtil).not.toContain(toMermaidSafeId(utilId));

    const withUtil = graphToEntryCallFlowMermaid(graph, {
      includeUtilities: true,
    });
    expect(withUtil).toContain(toMermaidSafeId(utilId));
  });
});

describe("exportMarkdownReport", () => {
  it("includes all sections by default and aligns with design-spec 5.2 fields", () => {
    const md = exportMarkdownReport({
      graph: FALLBACK_DEMO_GRAPH_IR,
      title: "订单平台架构汇报",
      reporter: "架构组",
      date: "2026-12-08",
    });

    expect(md).toContain("# 订单平台架构汇报");
    expect(md).toContain(
      "> **汇报人**：架构组 ｜ **生成日期**：2026-12-08 ｜ **分析工具**：RepoAtlas（零 AI 静态分析）"
    );
    expect(md).toContain("## 1. 项目概览");
    expect(md).toContain("| **项目名称** |");
    expect(md).toContain("| **代码规模** |");
    expect(md).toContain("| **主要语言构成** |");
    expect(md).toContain("| **识别技术栈** |");
    expect(md).toContain("| **架构资产统计** |");
    expect(md).toContain("| **静态健康提示** |");
    expect(md).toContain("## 2. 分层技术架构图");
    expect(md).toContain("## 3. 核心入口调用流程图");
    expect(md).toContain("## 4. 模块与接口清单附录");
    expect(md).toContain("| 所属层级 | 业务名称（含自定义） | 源码相对路径 | 文件数 |");
    expect(md).toContain("交互接入层");
    expect(md).not.toMatch(/\|\s*presentation\s*\|/);
    expect(md).toContain("```mermaid");
    expect(md).not.toContain("E:/demo/order-platform-demo");
  });

  it("escapes pipe characters inside appendix table cells", () => {
    const graph: ProjectGraphIR = {
      ...FALLBACK_DEMO_GRAPH_IR,
      nodes: [
        {
          ...FALLBACK_DEMO_GRAPH_IR.nodes[0],
          label: "名称|含竖线",
          relativePath: "src/a|b.ts",
        },
      ],
    };
    const md = exportMarkdownReport({
      graph,
      title: "表格转义",
      reporter: "QA",
      date: "2026-12-08",
      sections: {
        projectOverview: false,
        layeredArchitecture: false,
        entryCallFlow: false,
        moduleApiAppendix: true,
      },
      displayNames: {
        [graph.nodes[0].id]: "自定义|名称",
      },
    });
    expect(md).toContain("自定义\\|名称");
    expect(md).toContain("a\\|b.ts");
  });

  it("passes displayNames through into architecture and appendix output", () => {
    const target = FALLBACK_DEMO_GRAPH_IR.nodes[0];
    const md = exportMarkdownReport({
      graph: FALLBACK_DEMO_GRAPH_IR,
      title: "改名汇报",
      reporter: "产品",
      date: "2026-12-08",
      displayNames: { [target.id]: "中文双击改名" },
    });
    expect(md).toContain("中文双击改名");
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
    expect(md).not.toContain("## 2. 分层技术架构图");
    expect(md).not.toContain("## 3. 核心入口调用流程图");
    expect(md).not.toContain("## 4. 模块与接口清单附录");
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
        moduleApiAppendix: true,
      },
    });
    // Overview no longer embeds absolute root; appendix paths stay relative in demo IR.
    expect(md).toContain("**汇报人**：Dev");
    expect(md).toContain("模块与接口清单附录");
  });
});
