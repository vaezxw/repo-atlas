import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { FALLBACK_DEMO_GRAPH_IR } from "../data/demoGraphIr";
import { DEFAULT_MARKDOWN_SECTIONS } from "../exporters/markdownExporter";
import {
  buildDefaultExportMeta,
  buildExportPayload,
  ExportReportModal,
} from "./ExportReportModal";

describe("ExportReportModal helpers", () => {
  it("builds default meta with project title and ISO date", () => {
    const meta = buildDefaultExportMeta(FALLBACK_DEMO_GRAPH_IR);
    expect(meta.title).toContain(FALLBACK_DEMO_GRAPH_IR.projectName);
    expect(meta.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(meta.reporter).toBe("");
  });

  it("assembles markdown payload with path redaction on by default", () => {
    const payload = buildExportPayload({
      graph: FALLBACK_DEMO_GRAPH_IR,
      meta: {
        title: "测试汇报",
        reporter: "Alice",
        date: "2026-12-08",
      },
      sections: { ...DEFAULT_MARKDOWN_SECTIONS, entryCallFlow: false },
      themeId: "tech-blueprint",
      redactPaths: true,
    });

    expect(payload.themeId).toBe("tech-blueprint");
    expect(payload.redactPaths).toBe(true);
    expect(payload.sections.entryCallFlow).toBe(false);
    expect(payload.markdown).toContain("# 测试汇报");
    expect(payload.markdown).toContain("汇报人**：Alice");
    expect(payload.markdown).not.toContain("E:/demo/order-platform-demo");
    expect(payload.mermaidArchitecture.startsWith("flowchart TB")).toBe(true);
  });

  it("passes displayNames through to markdown and mermaid exports", () => {
    const target = FALLBACK_DEMO_GRAPH_IR.nodes[0];
    const payload = buildExportPayload({
      graph: FALLBACK_DEMO_GRAPH_IR,
      meta: {
        title: "改名导出",
        reporter: "Renamer",
        date: "2026-12-08",
      },
      sections: { ...DEFAULT_MARKDOWN_SECTIONS },
      themeId: "executive-white",
      redactPaths: true,
      displayNames: { [target.id]: "画布中文改名" },
    });

    expect(payload.markdown).toContain("画布中文改名");
    expect(payload.mermaidArchitecture).toContain("画布中文改名");
  });

  it("honors redactPaths=false in payload markdown", () => {
    const payload = buildExportPayload({
      graph: FALLBACK_DEMO_GRAPH_IR,
      meta: {
        title: "内部稿",
        reporter: "Bob",
        date: "2026-12-08",
      },
      sections: {
        projectOverview: true,
        layeredArchitecture: false,
        entryCallFlow: false,
        moduleApiAppendix: false,
      },
      themeId: "deep-space",
      redactPaths: false,
    });
    expect(payload.markdown).toContain("汇报人**：Bob");
    expect(payload.redactPaths).toBe(false);
  });
});

describe("ExportReportModal render", () => {
  it("renders report meta, section checkboxes, 3 skins, redaction toggle and export actions", () => {
    const html = renderToStaticMarkup(
      createElement(ExportReportModal, {
        projectOverview: FALLBACK_DEMO_GRAPH_IR,
        architectureGraph: FALLBACK_DEMO_GRAPH_IR,
        themeId: "executive-white",
        onClose: vi.fn(),
        onExportMarkdown: vi.fn(),
        onExportHtml: vi.fn(),
        onExportSvg: vi.fn(),
        onExportPng: vi.fn(),
        onCopyMermaid: vi.fn(),
      })
    );

    expect(html).toContain("导出架构汇报");
    expect(html).toContain('data-testid="export-title"');
    expect(html).toContain('data-testid="export-reporter"');
    expect(html).toContain('data-testid="export-date"');
    expect(html).toContain('data-testid="section-projectOverview"');
    expect(html).toContain('data-testid="section-layeredArchitecture"');
    expect(html).toContain('data-testid="section-entryCallFlow"');
    expect(html).toContain('data-testid="section-moduleApiAppendix"');
    expect(html).toContain('data-testid="skin-executive-white"');
    expect(html).toContain('data-testid="skin-tech-blueprint"');
    expect(html).toContain('data-testid="skin-deep-space"');
    expect(html).toContain('data-testid="redact-paths"');
    expect(html).toContain("路径脱敏（默认开启）");
    expect(html).toContain("导出 .md");
    expect(html).toContain("离线 .html");
    expect(html).toContain("导出 .svg");
    expect(html).toContain("导出 .png");
    expect(html).toContain("复制 Mermaid");
    expect(html).toContain("checked");
  });

  it("returns null markup when closed", () => {
    const html = renderToStaticMarkup(
      createElement(ExportReportModal, {
        open: false,
        projectOverview: FALLBACK_DEMO_GRAPH_IR,
        themeId: "executive-white",
        onClose: vi.fn(),
        onExportMarkdown: vi.fn(),
        onExportHtml: vi.fn(),
        onExportSvg: vi.fn(),
        onExportPng: vi.fn(),
      })
    );
    expect(html).toBe("");
  });
});
