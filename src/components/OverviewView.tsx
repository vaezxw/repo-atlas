import { AlertTriangle, Code2, Cpu, FileCode, GitFork } from "lucide-react";
import { GRAPH_THEMES, type ThemeId } from "../themes/tokens";
import type { ProjectGraphIR } from "../types/graphIr";

interface OverviewViewProps {
  ir: ProjectGraphIR;
  themeId: ThemeId;
  onJumpToArchitecture: () => void;
}

export function OverviewView({
  ir,
  themeId,
  onJumpToArchitecture,
}: OverviewViewProps) {
  const theme = GRAPH_THEMES[themeId];
  const totalLangLines = Math.max(
    1,
    ir.summary.languages.reduce((acc, item) => acc + item.lineCount, 0)
  );

  return (
    <div
      className="flex-1 overflow-y-auto p-6"
      style={{
        backgroundColor: theme.ui.pageBg,
        color: theme.ui.textPrimary,
      }}
    >
      <div className="mx-auto max-w-5xl space-y-5">
        <div
          className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border p-5"
          style={{
            backgroundColor: theme.ui.surfaceBg,
            borderColor: theme.ui.border,
          }}
        >
          <div>
            <h2 className="text-lg font-bold">{ir.projectName} · 项目概览</h2>
            <p
              className="mt-1 font-mono text-xs"
              style={{ color: theme.ui.textSecondary }}
            >
              Project Hash: {ir.projectId} · Schema v{ir.schemaVersion} ·{" "}
              {ir.generatedAt}
            </p>
          </div>
          <button
            type="button"
            onClick={onJumpToArchitecture}
            className="rounded-xl px-4 py-2 text-xs font-semibold transition hover:opacity-90"
            style={{
              backgroundColor: theme.ui.accentBg,
              color: theme.ui.accentText,
            }}
          >
            查看分层技术架构图 →
          </button>
        </div>

        {/* 核心指标卡片 */}
        <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
          {[
            {
              label: "核心架构节点",
              value: ir.nodes.length,
              Icon: Cpu,
            },
            {
              label: "依赖关系边",
              value: ir.edges.length,
              Icon: GitFork,
            },
            {
              label: "有效源码文件",
              value: ir.summary.analyzedFiles,
              Icon: FileCode,
            },
            {
              label: "循环依赖边数",
              value: ir.summary.circularDependencyCount,
              Icon: AlertTriangle,
            },
          ].map(({ label, value, Icon }) => (
            <div
              key={label}
              className="rounded-xl border p-4"
              style={{
                backgroundColor: theme.ui.surfaceBg,
                borderColor: theme.ui.border,
              }}
            >
              <div
                className="flex items-center justify-between text-xs"
                style={{ color: theme.ui.textSecondary }}
              >
                {label}
                <Icon className="h-4 w-4" />
              </div>
              <div className="mt-2 text-2xl font-bold tabular-nums">{value}</div>
            </div>
          ))}
        </div>

        {/* 语言分布与技术栈 */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div
            className="rounded-xl border p-5"
            style={{
              backgroundColor: theme.ui.surfaceBg,
              borderColor: theme.ui.border,
            }}
          >
            <div className="mb-3 flex items-center gap-2 text-sm font-semibold">
              <Code2 className="h-4 w-4" />
              语言代码占比
            </div>
            <div className="space-y-3">
              {ir.summary.languages.map((lang) => {
                const pct = Math.round((lang.lineCount / totalLangLines) * 100);
                return (
                  <div key={lang.language}>
                    <div className="mb-1 flex justify-between text-xs">
                      <span className="font-medium">{lang.language}</span>
                      <span style={{ color: theme.ui.textSecondary }}>
                        {lang.fileCount} 文件 · {lang.lineCount} 行 ({pct}%)
                      </span>
                    </div>
                    <div
                      className="h-2 overflow-hidden rounded-full"
                      style={{ backgroundColor: theme.ui.surfaceMuted }}
                    >
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${Math.max(4, pct)}%`,
                          backgroundColor: theme.layers.presentation.accent,
                        }}
                      />
                    </div>
                  </div>
                );
              })}
              {ir.summary.languages.length === 0 && (
                <div
                  className="text-xs"
                  style={{ color: theme.ui.textSecondary }}
                >
                  暂无语言统计数据
                </div>
              )}
            </div>
          </div>

          <div
            className="rounded-xl border p-5"
            style={{
              backgroundColor: theme.ui.surfaceBg,
              borderColor: theme.ui.border,
            }}
          >
            <div className="mb-3 text-sm font-semibold">
              识别到的框架与基础设施
            </div>
            <div className="flex flex-wrap gap-2">
              {[...ir.summary.frameworks, ...ir.summary.infrastructure].map(
                (item) => (
                  <span
                    key={item}
                    className="rounded-full px-3 py-1 text-xs font-semibold"
                    style={{
                      backgroundColor: theme.ui.surfaceMuted,
                      color: theme.ui.textPrimary,
                    }}
                  >
                    {item}
                  </span>
                )
              )}
              {ir.summary.frameworks.length === 0 &&
                ir.summary.infrastructure.length === 0 && (
                  <span
                    className="text-xs"
                    style={{ color: theme.ui.textSecondary }}
                  >
                    暂未匹配到声明式框架特征（将在 M1 接入全量外置规则库）
                  </span>
                )}
            </div>
            {ir.warnings.length > 0 && (
              <div className="mt-4 space-y-1">
                <div className="text-xs font-semibold text-amber-600">
                  扫描提示 ({ir.warnings.length})
                </div>
                {ir.warnings.slice(0, 5).map((w, idx) => (
                  <div
                    key={idx}
                    className="text-xs"
                    style={{ color: theme.ui.textSecondary }}
                  >
                    • {w}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
