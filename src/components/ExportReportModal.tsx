import { useEffect, useMemo, useState } from "react";
import {
  Copy,
  FileCode2,
  FileImage,
  FileText,
  Globe,
  X,
} from "lucide-react";
import { GRAPH_THEMES, THEME_LIST, type ThemeId } from "../themes/tokens";
import type { ProjectGraphIR } from "../types/graphIr";
import {
  DEFAULT_MARKDOWN_SECTIONS,
  exportMarkdownReport,
  graphToMermaid,
  type MarkdownReportSections,
} from "../exporters/markdownExporter";

export interface ExportReportMeta {
  title: string;
  reporter: string;
  date: string;
}

export interface ExportReportPayload {
  meta: ExportReportMeta;
  sections: MarkdownReportSections;
  themeId: ThemeId;
  redactPaths: boolean;
  markdown: string;
  mermaidArchitecture: string;
}

export interface ExportReportModalProps {
  open?: boolean;
  projectOverview: ProjectGraphIR;
  /** Optional architecture / call-graph IR; defaults to projectOverview. */
  architectureGraph?: ProjectGraphIR | null;
  themeId: ThemeId;
  /** Double-click rename map (node id → Chinese / custom display name). */
  displayNames?: Record<string, string>;
  onClose: () => void;
  onExportMarkdown: (payload: ExportReportPayload) => void;
  onExportHtml: (payload: ExportReportPayload) => void;
  onExportSvg: (payload: ExportReportPayload) => void;
  onExportPng: (payload: ExportReportPayload) => void;
  onCopyMermaid?: (mermaid: string) => void;
}

function todayIsoDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** Pure helper: build default form meta from current IR. */
export function buildDefaultExportMeta(graph: ProjectGraphIR): ExportReportMeta {
  return {
    title: `${graph.projectName} — 架构分析汇报`,
    reporter: "",
    date: todayIsoDate(),
  };
}

/** Pure helper: assemble export payload from modal form state. */
export function buildExportPayload(input: {
  graph: ProjectGraphIR;
  architectureGraph?: ProjectGraphIR | null;
  meta: ExportReportMeta;
  sections: MarkdownReportSections;
  themeId: ThemeId;
  redactPaths: boolean;
  displayNames?: Record<string, string>;
}): ExportReportPayload {
  const architecture = input.architectureGraph ?? input.graph;
  const markdown = exportMarkdownReport({
    graph: architecture,
    title: input.meta.title,
    reporter: input.meta.reporter || "未填写",
    date: input.meta.date,
    sections: input.sections,
    redactPaths: input.redactPaths,
    displayNames: input.displayNames,
  });
  const mermaidArchitecture = graphToMermaid(architecture, {
    redactPaths: input.redactPaths,
    projectRoot: architecture.rootPath,
    displayNames: input.displayNames,
  });

  return {
    meta: input.meta,
    sections: input.sections,
    themeId: input.themeId,
    redactPaths: input.redactPaths,
    markdown,
    mermaidArchitecture,
  };
}

const SECTION_OPTIONS: Array<{
  key: keyof MarkdownReportSections;
  label: string;
}> = [
  { key: "projectOverview", label: "项目概览" },
  { key: "layeredArchitecture", label: "分层技术架构图" },
  { key: "entryCallFlow", label: "核心入口调用流程图" },
  { key: "moduleApiAppendix", label: "模块与接口清单附录" },
];

export function ExportReportModal({
  open = true,
  projectOverview,
  architectureGraph = null,
  themeId: initialThemeId,
  displayNames,
  onClose,
  onExportMarkdown,
  onExportHtml,
  onExportSvg,
  onExportPng,
  onCopyMermaid,
}: ExportReportModalProps) {
  const themeTokens = GRAPH_THEMES[initialThemeId];
  const [meta, setMeta] = useState<ExportReportMeta>(() =>
    buildDefaultExportMeta(projectOverview)
  );
  const [sections, setSections] = useState<MarkdownReportSections>({
    ...DEFAULT_MARKDOWN_SECTIONS,
  });
  const [themeId, setThemeId] = useState<ThemeId>(initialThemeId);
  const [redactPaths, setRedactPaths] = useState(true);
  const [copyHint, setCopyHint] = useState<string | null>(null);

  // When reopening, sync latest overview / theme and clear copy hint.
  useEffect(() => {
    if (!open) return;
    setMeta(buildDefaultExportMeta(projectOverview));
    setThemeId(initialThemeId);
    setCopyHint(null);
  }, [open, projectOverview, initialThemeId]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const skinTheme = GRAPH_THEMES[themeId];

  const payload = useMemo(() => {
    if (!open) return null;
    return buildExportPayload({
      graph: projectOverview,
      architectureGraph,
      meta,
      sections,
      themeId,
      redactPaths,
      displayNames,
    });
  }, [
    open,
    projectOverview,
    architectureGraph,
    meta,
    sections,
    themeId,
    redactPaths,
    displayNames,
  ]);

  if (!open || !payload) return null;

  const toggleSection = (key: keyof MarkdownReportSections) => {
    setSections((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleCopyMermaid = async () => {
    const text = payload.mermaidArchitecture;
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      }
      onCopyMermaid?.(text);
      setCopyHint("已复制 Mermaid");
    } catch {
      onCopyMermaid?.(text);
      setCopyHint("已生成 Mermaid（剪贴板不可用）");
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: "rgba(15, 23, 42, 0.45)" }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="export-report-title"
      data-testid="export-report-modal"
    >
      <div
        className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border shadow-xl"
        style={{
          backgroundColor: skinTheme.ui.surfaceBg,
          borderColor: skinTheme.ui.border,
          color: skinTheme.ui.textPrimary,
          fontFamily: skinTheme.fontFamily,
        }}
      >
        <div
          className="flex items-center justify-between border-b px-5 py-4"
          style={{ borderColor: skinTheme.ui.border }}
        >
          <div>
            <h2 id="export-report-title" className="text-base font-bold">
              导出架构汇报
            </h2>
            <p
              className="mt-0.5 text-xs"
              style={{ color: skinTheme.ui.textSecondary }}
            >
              {projectOverview.projectName} · 当前皮肤参考：{themeTokens.name}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="rounded-lg border p-1.5 transition hover:opacity-80"
            style={{
              borderColor: skinTheme.ui.border,
              backgroundColor: skinTheme.ui.surfaceMuted,
            }}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-5 overflow-y-auto px-5 py-4">
          {/* Meta form */}
          <section className="space-y-3">
            <h3 className="text-sm font-semibold">汇报元信息</h3>
            <label className="block text-xs" style={{ color: skinTheme.ui.textSecondary }}>
              标题
              <input
                type="text"
                value={meta.title}
                onChange={(e) => setMeta((m) => ({ ...m, title: e.target.value }))}
                className="mt-1 w-full rounded-lg border px-3 py-2 text-sm"
                style={{
                  borderColor: skinTheme.ui.border,
                  backgroundColor: skinTheme.ui.pageBg,
                  color: skinTheme.ui.textPrimary,
                }}
                data-testid="export-title"
              />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-xs" style={{ color: skinTheme.ui.textSecondary }}>
                汇报人
                <input
                  type="text"
                  value={meta.reporter}
                  onChange={(e) =>
                    setMeta((m) => ({ ...m, reporter: e.target.value }))
                  }
                  className="mt-1 w-full rounded-lg border px-3 py-2 text-sm"
                  style={{
                    borderColor: skinTheme.ui.border,
                    backgroundColor: skinTheme.ui.pageBg,
                    color: skinTheme.ui.textPrimary,
                  }}
                  data-testid="export-reporter"
                />
              </label>
              <label className="block text-xs" style={{ color: skinTheme.ui.textSecondary }}>
                日期
                <input
                  type="date"
                  value={meta.date}
                  onChange={(e) => setMeta((m) => ({ ...m, date: e.target.value }))}
                  className="mt-1 w-full rounded-lg border px-3 py-2 text-sm"
                  style={{
                    borderColor: skinTheme.ui.border,
                    backgroundColor: skinTheme.ui.pageBg,
                    color: skinTheme.ui.textPrimary,
                  }}
                  data-testid="export-date"
                />
              </label>
            </div>
          </section>

          {/* Sections */}
          <section className="space-y-2">
            <h3 className="text-sm font-semibold">导出章节</h3>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {SECTION_OPTIONS.map((item) => (
                <label
                  key={item.key}
                  className="flex items-center gap-2 rounded-lg border px-3 py-2 text-xs"
                  style={{
                    borderColor: skinTheme.ui.border,
                    backgroundColor: skinTheme.ui.surfaceMuted,
                  }}
                >
                  <input
                    type="checkbox"
                    checked={sections[item.key]}
                    onChange={() => toggleSection(item.key)}
                    data-testid={`section-${item.key}`}
                  />
                  {item.label}
                </label>
              ))}
            </div>
          </section>

          {/* Skins */}
          <section className="space-y-2">
            <h3 className="text-sm font-semibold">汇报皮肤（3 选 1）</h3>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {THEME_LIST.map((theme) => {
                const selected = theme.id === themeId;
                return (
                  <button
                    key={theme.id}
                    type="button"
                    onClick={() => setThemeId(theme.id)}
                    className="rounded-xl border px-3 py-3 text-left transition"
                    style={{
                      borderColor: selected
                        ? theme.ui.accentBg
                        : skinTheme.ui.border,
                      backgroundColor: selected
                        ? theme.ui.surfaceMuted
                        : skinTheme.ui.pageBg,
                      boxShadow: selected
                        ? `0 0 0 1px ${theme.ui.accentBg}`
                        : undefined,
                    }}
                    data-testid={`skin-${theme.id}`}
                    aria-pressed={selected}
                  >
                    <div className="text-xs font-semibold">{theme.name}</div>
                    <div
                      className="mt-1 text-[11px] leading-snug"
                      style={{ color: skinTheme.ui.textSecondary }}
                    >
                      {theme.subtitle}
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Privacy */}
          <section>
            <label
              className="flex items-start gap-2 rounded-lg border px-3 py-2 text-xs"
              style={{
                borderColor: skinTheme.ui.border,
                backgroundColor: skinTheme.ui.surfaceMuted,
              }}
            >
              <input
                type="checkbox"
                checked={redactPaths}
                onChange={() => setRedactPaths((v) => !v)}
                className="mt-0.5"
                data-testid="redact-paths"
              />
              <span>
                <span className="font-semibold">路径脱敏（默认开启）</span>
                <span
                  className="mt-0.5 block"
                  style={{ color: skinTheme.ui.textSecondary }}
                >
                  导出产物中剥离盘符与用户主目录绝对前缀，仅保留项目相对路径。
                </span>
              </span>
            </label>
          </section>
        </div>

        <div
          className="flex flex-wrap items-center gap-2 border-t px-5 py-4"
          style={{ borderColor: skinTheme.ui.border }}
        >
          <button
            type="button"
            onClick={() => onExportMarkdown(payload)}
            className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold"
            style={{
              backgroundColor: skinTheme.ui.accentBg,
              color: skinTheme.ui.accentText,
            }}
            data-testid="export-md"
          >
            <FileText className="h-3.5 w-3.5" />
            导出 .md
          </button>
          <button
            type="button"
            onClick={() => onExportHtml(payload)}
            className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold"
            style={{
              borderColor: skinTheme.ui.border,
              backgroundColor: skinTheme.ui.surfaceMuted,
            }}
            data-testid="export-html"
          >
            <Globe className="h-3.5 w-3.5" />
            离线 .html
          </button>
          <button
            type="button"
            onClick={() => onExportSvg(payload)}
            className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold"
            style={{
              borderColor: skinTheme.ui.border,
              backgroundColor: skinTheme.ui.surfaceMuted,
            }}
            data-testid="export-svg"
          >
            <FileCode2 className="h-3.5 w-3.5" />
            导出 .svg
          </button>
          <button
            type="button"
            onClick={() => onExportPng(payload)}
            className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold"
            style={{
              borderColor: skinTheme.ui.border,
              backgroundColor: skinTheme.ui.surfaceMuted,
            }}
            data-testid="export-png"
          >
            <FileImage className="h-3.5 w-3.5" />
            导出 .png
          </button>
          <button
            type="button"
            onClick={() => void handleCopyMermaid()}
            className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold"
            style={{
              borderColor: skinTheme.ui.border,
              backgroundColor: skinTheme.ui.surfaceMuted,
            }}
            data-testid="copy-mermaid"
          >
            <Copy className="h-3.5 w-3.5" />
            复制 Mermaid
          </button>
          {copyHint && (
            <span
              className="text-[11px]"
              style={{ color: skinTheme.ui.textSecondary }}
              data-testid="copy-hint"
            >
              {copyHint}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
