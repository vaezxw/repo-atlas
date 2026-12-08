import {
  AlertTriangle,
  Code2,
  Cpu,
  Database,
  FileCode,
  FolderTree,
  GitFork,
  Globe,
  Info,
  Route,
  Unlink2,
} from "lucide-react";
import { GRAPH_THEMES, type ThemeId } from "../themes/tokens";
import type { ProjectGraphIR } from "../types/graphIr";
import { getLanguageColor } from "../utils/discoveryFilter";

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
  const hotspots = ir.summary.hotspotDirectories ?? [];
  const maxHotspotLines = Math.max(
    1,
    ...hotspots.map((item) => item.lineCount)
  );
  const degraded = ir.summary.degradedLanguages ?? [];
  const compactCount = ir.compactGraph?.nodes.length ?? ir.nodes.length;

  return (
    <div
      className="flex-1 overflow-y-auto p-6"
      style={{
        backgroundColor: theme.ui.pageBg,
        color: theme.ui.textPrimary,
      }}
    >
      <div className="mx-auto max-w-5xl space-y-5">
        {/* 顶部项目档案 */}
        <div
          className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border p-5"
          style={{
            backgroundColor: theme.ui.surfaceBg,
            borderColor: theme.ui.border,
          }}
        >
          <div className="min-w-0">
            <h2 className="text-lg font-bold">{ir.projectName} · 项目概览报告</h2>
            <p
              className="mt-1 truncate font-mono text-xs"
              style={{ color: theme.ui.textSecondary }}
              title={ir.rootPath}
            >
              路径: {ir.rootPath} · Hash: {ir.projectId} · Schema v
              {ir.schemaVersion} · {ir.generatedAt}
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

        {/* 未知语言降级友好提示（F2.3） */}
        {degraded.length > 0 && (
          <div className="rounded-2xl border border-amber-300 bg-amber-50/90 p-4 text-xs text-amber-900">
            <div className="flex items-center gap-2 font-semibold">
              <Info className="h-4 w-4 shrink-0 text-amber-600" />
              多语言降级解析说明（已保留目录拓扑、包依赖与基础设施视图）
            </div>
            <ul className="mt-2 space-y-1 pl-6 list-disc">
              {degraded.map((item) => (
                <li key={item.language}>{item.message}</li>
              ))}
            </ul>
          </div>
        )}

        {/* 资产与基础规模计数（PRD F3.1） */}
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {[
            {
              label: "有效代码文件 / 目录",
              value: `${ir.summary.analyzedFiles}`,
              sub: `目录 ${ir.summary.totalDirectories ?? "-"} · 忽略 ${ir.summary.ignoredFiles}`,
              Icon: FileCode,
            },
            {
              label: "代码总行数",
              value: ir.summary.totalLines.toLocaleString(),
              sub: `扫描文件总计 ${ir.summary.totalFiles}`,
              Icon: Code2,
            },
            {
              label: "核心模块 / 详细节点",
              value: `${compactCount}`,
              sub: `详细节点 ${ir.nodes.length} · 边 ${ir.edges.length}`,
              Icon: Cpu,
            },
            {
              label: "对外入口 / 基建 / 外部端点",
              value: `${ir.summary.entryPointCount ?? ir.entryPoints.length}`,
              sub: `基建 ${ir.summary.infrastructureNodeCount ?? 0} · 外部调用 ${ir.summary.externalEndpointCount ?? 0}`,
              Icon: Route,
            },
          ].map(({ label, value, sub, Icon }) => (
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
                <Icon className="h-4 w-4 shrink-0" />
              </div>
              <div className="mt-2 text-2xl font-bold tabular-nums">{value}</div>
              <div
                className="mt-1 text-[11px]"
                style={{ color: theme.ui.textSecondary }}
              >
                {sub}
              </div>
            </div>
          ))}
        </div>

        {/* 工程健康客观指标（循环依赖 + 孤立模块 + 超大目录热点 Top 5） */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div
            className="space-y-3 rounded-xl border p-5"
            style={{
              backgroundColor: theme.ui.surfaceBg,
              borderColor: theme.ui.border,
            }}
          >
            <div className="text-sm font-semibold">工程健康静态指标</div>
            <div
              className="flex items-center justify-between rounded-xl p-3"
              style={{ backgroundColor: theme.ui.surfaceMuted }}
            >
              <div className="flex items-center gap-2 text-xs">
                <AlertTriangle className="h-4 w-4 text-amber-500" />
                跨模块循环依赖边
              </div>
              <span className="text-lg font-bold tabular-nums">
                {ir.summary.circularDependencyCount}
              </span>
            </div>
            <div
              className="flex items-center justify-between rounded-xl p-3"
              style={{ backgroundColor: theme.ui.surfaceMuted }}
            >
              <div className="flex items-center gap-2 text-xs">
                <Unlink2 className="h-4 w-4 text-slate-500" />
                孤立模块数（零出入边）
              </div>
              <span className="text-lg font-bold tabular-nums">
                {ir.summary.isolatedModuleCount ?? 0}
              </span>
            </div>
            <div
              className="flex items-center justify-between rounded-xl p-3"
              style={{ backgroundColor: theme.ui.surfaceMuted }}
            >
              <div className="flex items-center gap-2 text-xs">
                <Database className="h-4 w-4 text-emerald-600" />
                基础设施组件 / 外部端点
              </div>
              <span className="text-sm font-bold tabular-nums">
                {ir.summary.infrastructureNodeCount ?? 0} /{" "}
                {ir.summary.externalEndpointCount ?? 0}
              </span>
            </div>
          </div>

          {/* 超大目录热点 Top 5 */}
          <div
            className="rounded-xl border p-5 md:col-span-2"
            style={{
              backgroundColor: theme.ui.surfaceBg,
              borderColor: theme.ui.border,
            }}
          >
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold">
                <FolderTree className="h-4 w-4" />
                超大目录热点 Top 5（按有效代码行数）
              </div>
              <span
                className="text-[11px]"
                style={{ color: theme.ui.textSecondary }}
              >
                纯客观统计 · 不做臆测评分
              </span>
            </div>
            <div className="space-y-3">
              {hotspots.map((spot, idx) => {
                const widthPct = Math.max(
                  6,
                  Math.round((spot.lineCount / maxHotspotLines) * 100)
                );
                return (
                  <div key={spot.relativePath}>
                    <div className="mb-1 flex items-center justify-between gap-2 text-xs">
                      <span className="truncate font-mono font-medium">
                        #{idx + 1} {spot.relativePath}
                      </span>
                      <span
                        className="shrink-0 tabular-nums"
                        style={{ color: theme.ui.textSecondary }}
                      >
                        {spot.fileCount} 文件 · {spot.lineCount.toLocaleString()}{" "}
                        行
                      </span>
                    </div>
                    <div
                      className="h-2 overflow-hidden rounded-full"
                      style={{ backgroundColor: theme.ui.surfaceMuted }}
                    >
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${widthPct}%`,
                          backgroundColor: theme.layers.business.accent,
                        }}
                      />
                    </div>
                  </div>
                );
              })}
              {hotspots.length === 0 && (
                <div
                  className="text-xs"
                  style={{ color: theme.ui.textSecondary }}
                >
                  暂无目录代码行热点统计。
                </div>
              )}
            </div>
          </div>
        </div>

        {/* 语言分布与技术栈名片 */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div
            className="rounded-xl border p-5"
            style={{
              backgroundColor: theme.ui.surfaceBg,
              borderColor: theme.ui.border,
            }}
          >
            <div className="mb-3 flex items-center gap-2 text-sm font-semibold">
              <GitFork className="h-4 w-4" />
              语言代码占比
            </div>
            <div className="space-y-3">
              {ir.summary.languages.map((lang) => {
                const pct = Math.round((lang.lineCount / totalLangLines) * 100);
                return (
                  <div key={lang.language}>
                    <div className="mb-1 flex justify-between text-xs">
                      <span className="inline-flex items-center gap-1.5 font-medium">
                        <span
                          className="h-2.5 w-2.5 rounded-full"
                          style={{
                            backgroundColor: getLanguageColor(lang.language),
                          }}
                        />
                        {lang.language}
                      </span>
                      <span
                        className="tabular-nums"
                        style={{ color: theme.ui.textSecondary }}
                      >
                        {lang.fileCount} 文件 · {lang.lineCount.toLocaleString()}{" "}
                        行 ({pct}%)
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
                          backgroundColor: getLanguageColor(lang.language),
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
            <div className="mb-3 flex items-center gap-2 text-sm font-semibold">
              <Globe className="h-4 w-4" />
              识别到的技术栈与基础设施名片
            </div>
            <div className="space-y-3">
              <div>
                <div
                  className="mb-1.5 text-[11px] font-medium"
                  style={{ color: theme.ui.textSecondary }}
                >
                  框架与工程生态
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {ir.summary.frameworks.map((item) => (
                    <span
                      key={item}
                      className="rounded-full px-3 py-1 text-xs font-semibold"
                      style={{
                        backgroundColor: theme.layers.presentation.badgeFill,
                        color: theme.layers.presentation.badgeText,
                      }}
                    >
                      {item}
                    </span>
                  ))}
                  {ir.summary.frameworks.length === 0 && (
                    <span
                      className="text-xs"
                      style={{ color: theme.ui.textSecondary }}
                    >
                      未识别到显式声明框架
                    </span>
                  )}
                </div>
              </div>

              <div>
                <div
                  className="mb-1.5 text-[11px] font-medium"
                  style={{ color: theme.ui.textSecondary }}
                >
                  数据库 / 缓存 / 队列 / 网关
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {ir.summary.infrastructure.map((item) => (
                    <span
                      key={item}
                      className="rounded-full px-3 py-1 text-xs font-semibold"
                      style={{
                        backgroundColor: theme.layers.infrastructure.badgeFill,
                        color: theme.layers.infrastructure.badgeText,
                      }}
                    >
                      {item}
                    </span>
                  ))}
                  {ir.summary.infrastructure.length === 0 && (
                    <span
                      className="text-xs"
                      style={{ color: theme.ui.textSecondary }}
                    >
                      未检测到 Docker / 数据库 / 中间件配置
                    </span>
                  )}
                </div>
              </div>
            </div>

            {ir.warnings.length > 0 && (
              <div className="mt-4 space-y-1 border-t pt-3" style={{ borderColor: theme.ui.border }}>
                <div className="text-xs font-semibold text-amber-600">
                  扫描提示与边界日志 ({ir.warnings.length})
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
