import {
  ArrowLeft,
  FileCode2,
  FileDown,
  FileImage,
  FolderOpen,
  Layers,
  LayoutDashboard,
  Palette,
  RefreshCw,
  Route,
  ShieldCheck,
} from "lucide-react";
import { GRAPH_THEMES, THEME_LIST, type ThemeId } from "../themes/tokens";
import {
  canonicalizeProjectPath,
  type WorkspaceProjectEntry,
} from "../utils/workspaceProjects";

export type WorkbenchTab = "overview" | "architecture" | "flows";

interface HeaderBarProps {
  mode: "discovery" | "workbench";
  projectName?: string;
  workspaceProjects?: WorkspaceProjectEntry[];
  activeProjectPath?: string | null;
  activeTab: WorkbenchTab;
  themeId: ThemeId;
  exportBusy: boolean;
  canRescan?: boolean;
  rescanning?: boolean;
  onBackToDiscovery: () => void;
  onSelectTab: (tab: WorkbenchTab) => void;
  onChangeTheme: (themeId: ThemeId) => void;
  onSelectWorkspaceProject?: (pathOrCanonical: string) => void;
  onRescan?: () => void;
  onExportSvg: () => void;
  onExportPng: () => void;
  onOpenExportModal: () => void;
  onOpenFolder?: () => void;
}

export function HeaderBar({
  mode,
  projectName,
  workspaceProjects = [],
  activeProjectPath = null,
  activeTab,
  themeId,
  exportBusy,
  canRescan,
  rescanning,
  onBackToDiscovery,
  onSelectTab,
  onChangeTheme,
  onSelectWorkspaceProject,
  onRescan,
  onExportSvg,
  onExportPng,
  onOpenExportModal,
  onOpenFolder,
}: HeaderBarProps) {
  const theme = GRAPH_THEMES[themeId];
  const activeCanonical = activeProjectPath
    ? canonicalizeProjectPath(activeProjectPath)
    : "";
  const showWorkspaceSwitcher =
    mode === "workbench" &&
    workspaceProjects.length > 1 &&
    Boolean(onSelectWorkspaceProject);
  return (
    <header
      className="flex h-14 shrink-0 items-center justify-between border-b px-4 transition-colors"
      style={{
        backgroundColor: theme.ui.surfaceBg,
        borderColor: theme.ui.border,
        color: theme.ui.textPrimary,
      }}
    >
      {/* 左侧品牌 / 返回与项目名 */}
      <div className="flex items-center gap-3">
        {mode === "workbench" ? (
          <>
            <button
              type="button"
              onClick={onBackToDiscovery}
              className="inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition hover:opacity-85"
              style={{
                borderColor: theme.ui.border,
                backgroundColor: theme.ui.surfaceMuted,
                color: theme.ui.textPrimary,
              }}
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              项目台
            </button>
            <div className="flex items-center gap-2">
              {showWorkspaceSwitcher ? (
                <label className="flex items-center gap-1.5">
                  <span className="sr-only">切换已导入项目</span>
                  <select
                    value={activeCanonical}
                    onChange={(event) =>
                      onSelectWorkspaceProject?.(event.target.value)
                    }
                    className="max-w-[220px] truncate rounded-lg border px-2 py-1 text-xs font-semibold outline-none"
                    style={{
                      borderColor: theme.ui.border,
                      backgroundColor: theme.ui.surfaceMuted,
                      color: theme.ui.textPrimary,
                    }}
                    title="在已导入工作区项目之间切换（不会丢弃其它项目）"
                  >
                    {workspaceProjects.map((entry) => (
                      <option
                        key={entry.canonicalPath}
                        value={entry.canonicalPath}
                      >
                        {entry.projectName}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <span className="max-w-[200px] truncate text-sm font-bold tracking-tight">
                  {projectName}
                </span>
              )}
              {canRescan && onRescan && (
                <button
                  type="button"
                  disabled={rescanning}
                  onClick={onRescan}
                  className="inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition hover:opacity-85 disabled:opacity-50"
                  style={{
                    borderColor: theme.ui.border,
                    backgroundColor: theme.ui.surfaceMuted,
                    color: theme.ui.textSecondary,
                  }}
                  title="重新扫描当前项目目录并刷新架构图"
                >
                  <RefreshCw
                    className={`h-3 w-3 ${rescanning ? "animate-spin" : ""}`}
                  />
                  {rescanning ? "重扫中" : "重扫"}
                </button>
              )}
              <span
                className="hidden items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium lg:inline-flex"
                style={{
                  backgroundColor: theme.ui.surfaceMuted,
                  color: theme.ui.textSecondary,
                }}
              >
                <ShieldCheck className="h-3 w-3" />
                零 AI 纯离线
              </span>
            </div>
          </>
        ) : (
          <div className="flex items-center gap-2.5">
            <div
              className="flex h-8 w-8 items-center justify-center rounded-lg text-xs font-bold"
              style={{
                backgroundColor: theme.ui.accentBg,
                color: theme.ui.accentText,
              }}
            >
              RA
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-sm font-bold tracking-tight">
                  RepoAtlas
                </span>
                <span
                  className="rounded-full px-2 py-0.5 text-[10px] font-semibold"
                  style={{
                    backgroundColor: theme.ui.surfaceMuted,
                    color: theme.ui.textSecondary,
                  }}
                >
                  离线静态分析引擎
                </span>
              </div>
              <div
                className="text-[11px]"
                style={{ color: theme.ui.textSecondary }}
              >
                零 AI 纯离线 · 多语言代码架构与汇报工具
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 中间 3 大核心视图 Tab（工作台模式） */}
      {mode === "workbench" && (
        <nav
          className="flex items-center gap-1 rounded-xl border p-1"
          style={{
            backgroundColor: theme.ui.surfaceMuted,
            borderColor: theme.ui.border,
          }}
        >
          {(
            [
              {
                id: "overview",
                label: "项目概览",
                Icon: LayoutDashboard,
              },
              {
                id: "architecture",
                label: "技术架构图",
                Icon: Layers,
              },
              {
                id: "flows",
                label: "调用流程图",
                Icon: Route,
              },
            ] as const
          ).map(({ id, label, Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => onSelectTab(id)}
                className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition"
                style={{
                  backgroundColor: active ? theme.ui.surfaceBg : "transparent",
                  color: active ? theme.ui.textPrimary : theme.ui.textSecondary,
                  boxShadow: active
                    ? "0 1px 2px rgba(15, 23, 42, 0.08)"
                    : "none",
                }}
              >
                <Icon className="h-3.5 w-3.5" />
                {label}
              </button>
            );
          })}
        </nav>
      )}

      {/* 右侧：皮肤切换 + 导出操作 */}
      <div className="flex items-center gap-2">
        {/* 3 套皮肤切换器 */}
        <div
          className="flex items-center gap-1 rounded-lg border px-1.5 py-1"
          style={{
            backgroundColor: theme.ui.surfaceMuted,
            borderColor: theme.ui.border,
          }}
          title="切换画布与导出统一汇报皮肤"
        >
          <Palette
            className="ml-1 h-3.5 w-3.5"
            style={{ color: theme.ui.textSecondary }}
          />
          {THEME_LIST.map((item) => {
            const selected = item.id === themeId;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onChangeTheme(item.id)}
                className="rounded-md px-2 py-1 text-[11px] font-medium transition"
                style={{
                  backgroundColor: selected
                    ? theme.ui.surfaceBg
                    : "transparent",
                  color: selected
                    ? theme.ui.textPrimary
                    : theme.ui.textSecondary,
                }}
              >
                {item.name}
              </button>
            );
          })}
        </div>

        {mode === "workbench" ? (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={exportBusy}
              onClick={onExportSvg}
              className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition hover:opacity-85 disabled:opacity-50"
              style={{
                borderColor: theme.ui.border,
                backgroundColor: theme.ui.surfaceBg,
                color: theme.ui.textPrimary,
              }}
              title="导出零 foreignObject 纯矢量 SVG（可拖入 Figma/PPT 解组编辑）"
            >
              <FileCode2 className="h-3.5 w-3.5" />
              SVG
            </button>
            <button
              type="button"
              disabled={exportBusy}
              onClick={onExportPng}
              className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition hover:opacity-85 disabled:opacity-50"
              style={{
                borderColor: theme.ui.border,
                backgroundColor: theme.ui.surfaceBg,
                color: theme.ui.textPrimary,
              }}
              title="导出 2x 高清 PNG"
            >
              <FileImage className="h-3.5 w-3.5" />
              PNG 2x
            </button>
            <button
              type="button"
              disabled={exportBusy}
              onClick={onOpenExportModal}
              className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition hover:opacity-90 disabled:opacity-50"
              style={{
                backgroundColor: theme.ui.accentBg,
                color: theme.ui.accentText,
              }}
              title="打开汇报导出弹窗：支持 Markdown / 离线 HTML / 纯矢量 SVG / 2x PNG / 复制 Mermaid"
              data-testid="header-export-report-cta"
            >
              <FileDown className="h-3.5 w-3.5" />
              导出汇报文档
            </button>
          </div>
        ) : (
          onOpenFolder && (
            <button
              type="button"
              onClick={onOpenFolder}
              className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition hover:opacity-90"
              style={{
                backgroundColor: theme.ui.accentBg,
                color: theme.ui.accentText,
              }}
            >
              <FolderOpen className="h-3.5 w-3.5" />
              导入单个项目
            </button>
          )
        )}
      </div>
    </header>
  );
}
