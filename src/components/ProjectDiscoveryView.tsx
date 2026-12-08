import { useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  Copy,
  FolderGit2,
  FolderOpen,
  FolderSearch,
  GitBranch,
  Layers,
  LayoutGrid,
  List,
  Loader2,
  Play,
  Search,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Upload,
} from "lucide-react";
import { GRAPH_THEMES, type ThemeId } from "../themes/tokens";
import type {
  DiscoveredProject,
  DiscoveryResult,
  EngineInfo,
} from "../types/graphIr";
import {
  collectLanguageFacets,
  filterDiscoveredProjects,
  getLanguageColor,
} from "../utils/discoveryFilter";
import {
  canonicalizeProjectPath,
  type WorkspaceProjectEntry,
} from "../utils/workspaceProjects";

interface ProjectDiscoveryViewProps {
  themeId: ThemeId;
  engineInfo: EngineInfo | null;
  isDesktop: boolean;
  scanningProjectPath: string | null;
  discovering: boolean;
  discoveryResult: DiscoveryResult | null;
  inspectedProject: DiscoveredProject | null;
  workspaceProjects?: WorkspaceProjectEntry[];
  activeProjectPath?: string | null;
  maxDepth: number;
  errorMessage: string | null;
  onChangeMaxDepth: (depth: number) => void;
  onInspectSinglePath: (path: string) => void;
  onPickSingleProject: () => void;
  onDiscoverParent: (parentPath: string, depth: number) => void;
  onPickParentFolder: () => void;
  onStopDiscovery: () => void;
  onAnalyzeProject: (rootPath: string) => void;
  onSelectWorkspaceProject?: (pathOrCanonical: string) => void;
  onRemoveWorkspaceProject?: (pathOrCanonical: string) => void;
  onOpenDemo: () => void;
}

export function ProjectDiscoveryView({
  themeId,
  engineInfo,
  isDesktop,
  scanningProjectPath,
  discovering,
  discoveryResult,
  inspectedProject,
  workspaceProjects = [],
  activeProjectPath = null,
  maxDepth,
  errorMessage,
  onChangeMaxDepth,
  onInspectSinglePath,
  onPickSingleProject,
  onDiscoverParent,
  onPickParentFolder,
  onStopDiscovery,
  onAnalyzeProject,
  onSelectWorkspaceProject,
  onRemoveWorkspaceProject,
  onOpenDemo,
}: ProjectDiscoveryViewProps) {
  const theme = GRAPH_THEMES[themeId];
  const [singlePathInput, setSinglePathInput] = useState("");
  const [parentPathInput, setParentPathInput] = useState(
    discoveryResult?.parentPath ?? ""
  );
  const [selectedLanguage, setSelectedLanguage] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [layoutView, setLayoutView] = useState<"grid" | "list">("grid");
  const [dragActive, setDragActive] = useState(false);

  useEffect(() => {
    if (discoveryResult?.parentPath) {
      setParentPathInput(discoveryResult.parentPath);
    }
  }, [discoveryResult?.parentPath]);

  // Tauri 桌面端监听原生文件/文件夹拖拽事件（F1.1）
  useEffect(() => {
    if (!isDesktop) return;
    let unlisten: (() => void) | null = null;
    let disposed = false;

    void import("@tauri-apps/api/webview")
      .then(({ getCurrentWebview }) =>
        getCurrentWebview().onDragDropEvent((event) => {
          if (event.payload.type === "over") {
            setDragActive(true);
          } else if (event.payload.type === "leave") {
            setDragActive(false);
          } else if (event.payload.type === "drop") {
            setDragActive(false);
            const firstPath = event.payload.paths?.[0];
            if (firstPath) {
              setSinglePathInput(firstPath);
              onInspectSinglePath(firstPath);
            }
          }
        })
      )
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => {
        // 非桌面或 webview 拖拽不可用时静默忽略
      });

    return () => {
      disposed = true;
      if (unlisten) unlisten();
    };
  }, [isDesktop, onInspectSinglePath]);

  const allProjects = useMemo(() => {
    const list: DiscoveredProject[] = [];
    if (inspectedProject) {
      list.push(inspectedProject);
    }
    if (discoveryResult) {
      for (const p of discoveryResult.projects) {
        if (!inspectedProject || p.id !== inspectedProject.id) {
          list.push(p);
        }
      }
    }
    return list;
  }, [inspectedProject, discoveryResult]);

  const languageFacets = useMemo(
    () => collectLanguageFacets(allProjects),
    [allProjects]
  );

  const filteredProjects = useMemo(
    () =>
      filterDiscoveredProjects(allProjects, selectedLanguage, searchQuery),
    [allProjects, selectedLanguage, searchQuery]
  );

  const handleSingleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (singlePathInput.trim()) {
      onInspectSinglePath(singlePathInput.trim());
    }
  };

  const handleBatchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (parentPathInput.trim() || !isDesktop) {
      onDiscoverParent(parentPathInput.trim() || "E:\\code", maxDepth);
    }
  };

  return (
    <div
      className="flex-1 overflow-y-auto px-6 py-6"
      style={{
        backgroundColor: theme.ui.pageBg,
        color: theme.ui.textPrimary,
      }}
      onDragOver={(e) => {
        e.preventDefault();
        setDragActive(true);
      }}
      onDragLeave={() => setDragActive(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragActive(false);
        if (!isDesktop) {
          const item = e.dataTransfer?.files?.[0];
          if (item?.name) {
            setSinglePathInput(item.name);
            onInspectSinglePath(item.name);
          }
        }
      }}
    >
      <div className="mx-auto max-w-6xl space-y-6">
        {/* 顶部双入口：F1.1 单项目导入/拖放 + F1.2 父目录批量发现 */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {/* 单项目导入与拖放区 */}
          <div
            className="flex flex-col justify-between rounded-2xl border-2 border-dashed p-5 transition"
            style={{
              backgroundColor: theme.ui.surfaceBg,
              borderColor: dragActive
                ? theme.layers.presentation.accent
                : theme.ui.border,
            }}
          >
            <div>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-bold">
                  <Upload
                    className="h-4 w-4"
                    style={{ color: theme.layers.presentation.accent }}
                  />
                  单项目直接导入 / 拖拽文件夹
                </div>
                <span
                  className="rounded-full px-2 py-0.5 text-[10px] font-semibold"
                  style={{
                    backgroundColor: theme.ui.surfaceMuted,
                    color: theme.ui.textSecondary,
                  }}
                >
                  F1.1 秒级识别
                </span>
              </div>
              <p
                className="mt-1.5 text-xs leading-relaxed"
                style={{ color: theme.ui.textSecondary }}
              >
                {dragActive
                  ? "松开鼠标即可识别该项目技术栈摘要（绝不写入 .repoatlas 脏文件）"
                  : "拖入本地项目文件夹，或选择单个仓库目录识别语言、框架与中间件并生成架构汇报。"}
              </p>

              <form
                onSubmit={handleSingleSubmit}
                className="mt-4 flex items-center gap-2"
              >
                <input
                  type="text"
                  value={singlePathInput}
                  onChange={(e) => setSinglePathInput(e.target.value)}
                  placeholder="输入单项目目录，例如 E:\repo-atlas"
                  className="min-w-0 flex-1 rounded-xl border px-3 py-2 text-xs outline-none transition"
                  style={{
                    backgroundColor: theme.ui.pageBg,
                    borderColor: theme.ui.border,
                    color: theme.ui.textPrimary,
                  }}
                />
                <button
                  type="submit"
                  disabled={!singlePathInput.trim() || Boolean(scanningProjectPath)}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition hover:opacity-90 disabled:opacity-50"
                  style={{
                    backgroundColor: theme.ui.accentBg,
                    color: theme.ui.accentText,
                  }}
                >
                  <Play className="h-3.5 w-3.5" />
                  识别项目
                </button>
              </form>
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={Boolean(scanningProjectPath)}
                onClick={onPickSingleProject}
                className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition hover:opacity-85"
                style={{
                  borderColor: theme.ui.border,
                  backgroundColor: theme.ui.surfaceMuted,
                  color: theme.ui.textPrimary,
                }}
              >
                <FolderOpen className="h-3.5 w-3.5" />
                {isDesktop ? "选择项目文件夹..." : "选择文件夹（桌面端原生）"}
              </button>
              <button
                type="button"
                onClick={onOpenDemo}
                className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition hover:opacity-85"
                style={{
                  borderColor: theme.layers.presentation.accent,
                  color: theme.layers.presentation.accent,
                  backgroundColor: theme.ui.surfaceBg,
                }}
              >
                <Sparkles className="h-3.5 w-3.5" />
                演示工作台 (order-platform)
              </button>
            </div>
          </div>

          {/* 父目录批量发现面板 */}
          <div
            className="flex flex-col justify-between rounded-2xl border p-5"
            style={{
              backgroundColor: theme.ui.surfaceBg,
              borderColor: theme.ui.border,
            }}
          >
            <div>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-bold">
                  <FolderSearch
                    className="h-4 w-4"
                    style={{ color: theme.layers.interface.accent }}
                  />
                  父目录批量扫描发现
                </div>
                <span
                  className="rounded-full px-2 py-0.5 text-[10px] font-semibold"
                  style={{
                    backgroundColor: theme.ui.surfaceMuted,
                    color: theme.ui.textSecondary,
                  }}
                >
                  F1.2 并发浅扫 · Monorepo &amp; Junction 去重
                </span>
              </div>
              <p
                className="mt-1.5 text-xs leading-relaxed"
                style={{ color: theme.ui.textSecondary }}
              >
                选择一个代码总目录（如{" "}
                <code className="font-mono">E:\code</code>
                ），毫秒级并发盘点所有子项目技术栈与多副本来源，发现阶段不触发全量 AST。
              </p>

              <form
                onSubmit={handleBatchSubmit}
                className="mt-4 flex flex-wrap items-center gap-2"
              >
                <input
                  type="text"
                  value={parentPathInput}
                  onChange={(e) => setParentPathInput(e.target.value)}
                  placeholder="输入父目录路径，例如 E:\code"
                  className="min-w-[180px] flex-1 rounded-xl border px-3 py-2 text-xs outline-none transition"
                  style={{
                    backgroundColor: theme.ui.pageBg,
                    borderColor: theme.ui.border,
                    color: theme.ui.textPrimary,
                  }}
                />
                <label
                  className="inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-2 text-xs"
                  style={{
                    borderColor: theme.ui.border,
                    backgroundColor: theme.ui.pageBg,
                    color: theme.ui.textSecondary,
                  }}
                  title="最大递归发现深度（1~5 层，默认 3 层）"
                >
                  <span>深度</span>
                  <select
                    value={maxDepth}
                    onChange={(e) => onChangeMaxDepth(Number(e.target.value))}
                    disabled={discovering}
                    className="bg-transparent font-semibold outline-none"
                    style={{ color: theme.ui.textPrimary }}
                  >
                    {[1, 2, 3, 4, 5].map((d) => (
                      <option key={d} value={d}>
                        {d} 层
                      </option>
                    ))}
                  </select>
                </label>

                {discovering ? (
                  <button
                    type="button"
                    onClick={onStopDiscovery}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-red-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-red-700"
                  >
                    <Square className="h-3.5 w-3.5 fill-current" />
                    停止扫描
                  </button>
                ) : (
                  <button
                    type="submit"
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition hover:opacity-90"
                    style={{
                      backgroundColor: theme.ui.accentBg,
                      color: theme.ui.accentText,
                    }}
                  >
                    <FolderSearch className="h-3.5 w-3.5" />
                    {isDesktop ? "扫描父目录" : "加载示例盘点"}
                  </button>
                )}
              </form>
            </div>

            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                disabled={discovering}
                onClick={onPickParentFolder}
                className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition hover:opacity-85"
                style={{
                  borderColor: theme.ui.border,
                  backgroundColor: theme.ui.surfaceMuted,
                  color: theme.ui.textPrimary,
                }}
              >
                <FolderOpen className="h-3.5 w-3.5" />
                {isDesktop ? "选择父目录并扫描..." : "浏览父目录（桌面端）"}
              </button>

              {discoveryResult && (
                <div
                  className="flex flex-wrap items-center gap-2 text-[11px]"
                  style={{ color: theme.ui.textSecondary }}
                >
                  <span>
                    耗时 <strong>{discoveryResult.elapsedMs} ms</strong>
                  </span>
                  {discoveryResult.deduplicatedJunctions > 0 && (
                    <span>
                      · 已去重{" "}
                      <strong>{discoveryResult.deduplicatedJunctions}</strong>{" "}
                      个联接目录
                    </span>
                  )}
                  {discoveryResult.cancelled && (
                    <span className="font-semibold text-amber-600">
                      · 已手动停止
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* 错误提示条 */}
        {errorMessage && (
          <div className="rounded-xl border border-red-300 bg-red-50 px-4 py-2.5 text-xs text-red-700">
            {errorMessage}
          </div>
        )}

        {/* 已导入多项目工作区：追加导入不会丢弃先前项目，删除需显式操作 */}
        {workspaceProjects.length > 0 && (
          <section
            className="space-y-3 rounded-2xl border p-4"
            style={{
              backgroundColor: theme.ui.surfaceBg,
              borderColor: theme.ui.border,
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-bold">
                <FolderGit2
                  className="h-4 w-4"
                  style={{ color: theme.layers.business.accent }}
                />
                已导入工作区（{workspaceProjects.length}）
              </div>
              <span
                className="text-[11px]"
                style={{ color: theme.ui.textSecondary }}
              >
                再次导入同路径会更新而非复制；切换不会清空列表
              </span>
            </div>
            <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
              {workspaceProjects.map((entry) => {
                const isActive =
                  activeProjectPath !== null &&
                  canonicalizeProjectPath(activeProjectPath) ===
                    entry.canonicalPath;
                const isAnalyzing =
                  scanningProjectPath !== null &&
                  canonicalizeProjectPath(scanningProjectPath) ===
                    entry.canonicalPath;
                return (
                  <div
                    key={entry.canonicalPath}
                    className="flex items-start justify-between gap-3 rounded-xl border px-3 py-2.5"
                    style={{
                      borderColor: isActive
                        ? theme.layers.business.accent
                        : theme.ui.border,
                      backgroundColor: theme.ui.pageBg,
                    }}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-xs font-semibold">
                          {entry.projectName}
                        </span>
                        {isActive && (
                          <span
                            className="rounded-full px-1.5 py-0.5 text-[10px] font-semibold"
                            style={{
                              backgroundColor: theme.ui.accentBg,
                              color: theme.ui.accentText,
                            }}
                          >
                            当前
                          </span>
                        )}
                      </div>
                      <div
                        className="mt-0.5 truncate font-mono text-[10px]"
                        style={{ color: theme.ui.textSecondary }}
                        title={entry.rootPath}
                      >
                        {entry.rootPath}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        disabled={isAnalyzing}
                        onClick={() =>
                          onSelectWorkspaceProject?.(entry.canonicalPath)
                        }
                        className="inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition hover:opacity-85 disabled:opacity-50"
                        style={{
                          borderColor: theme.ui.border,
                          backgroundColor: theme.ui.surfaceMuted,
                          color: theme.ui.textPrimary,
                        }}
                      >
                        <Layers className="h-3 w-3" />
                        打开
                      </button>
                      <button
                        type="button"
                        disabled={isAnalyzing}
                        onClick={() =>
                          onRemoveWorkspaceProject?.(entry.canonicalPath)
                        }
                        className="inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition hover:opacity-85 disabled:opacity-50"
                        style={{
                          borderColor: theme.ui.border,
                          backgroundColor: theme.ui.surfaceBg,
                          color: theme.ui.textSecondary,
                        }}
                        title="从工作区显式移除（不会删除磁盘上的代码）"
                      >
                        <Trash2 className="h-3 w-3" />
                        移除
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* 已发现项目工作区（PRD 4.1 顶部统计筛选条 + 资产卡片/列表） */}
        {allProjects.length > 0 ? (
          <section className="space-y-4">
            <div
              className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border p-3.5"
              style={{
                backgroundColor: theme.ui.surfaceBg,
                borderColor: theme.ui.border,
              }}
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-bold">
                  共发现 {allProjects.length} 个项目
                  {filteredProjects.length !== allProjects.length &&
                    `（筛选后 ${filteredProjects.length}）`}
                </span>
                <div
                  className="h-4 w-px"
                  style={{ backgroundColor: theme.ui.border }}
                />
                {/* 语言筛选胶囊 */}
                <button
                  type="button"
                  onClick={() => setSelectedLanguage(null)}
                  className="rounded-full px-2.5 py-1 text-[11px] font-semibold transition"
                  style={{
                    backgroundColor:
                      selectedLanguage === null
                        ? theme.ui.accentBg
                        : theme.ui.surfaceMuted,
                    color:
                      selectedLanguage === null
                        ? theme.ui.accentText
                        : theme.ui.textSecondary,
                  }}
                >
                  全部
                </button>
                {languageFacets.map((facet) => {
                  const active = selectedLanguage === facet.language;
                  return (
                    <button
                      key={facet.language}
                      type="button"
                      onClick={() =>
                        setSelectedLanguage(active ? null : facet.language)
                      }
                      className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium transition"
                      style={{
                        backgroundColor: active
                          ? theme.ui.accentBg
                          : theme.ui.surfaceMuted,
                        color: active
                          ? theme.ui.accentText
                          : theme.ui.textPrimary,
                      }}
                    >
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{
                          backgroundColor: getLanguageColor(facet.language),
                        }}
                      />
                      {facet.language}
                      <span className="opacity-70">{facet.count}</span>
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-2">
                <div
                  className="flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5"
                  style={{
                    backgroundColor: theme.ui.pageBg,
                    borderColor: theme.ui.border,
                  }}
                >
                  <Search
                    className="h-3.5 w-3.5"
                    style={{ color: theme.ui.textSecondary }}
                  />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="搜索项目名、路径、框架..."
                    className="w-44 bg-transparent text-xs outline-none"
                    style={{ color: theme.ui.textPrimary }}
                  />
                </div>

                <div
                  className="flex items-center rounded-xl border p-0.5"
                  style={{
                    borderColor: theme.ui.border,
                    backgroundColor: theme.ui.surfaceMuted,
                  }}
                >
                  <button
                    type="button"
                    onClick={() => setLayoutView("grid")}
                    className="rounded-lg p-1.5 transition"
                    style={{
                      backgroundColor:
                        layoutView === "grid"
                          ? theme.ui.surfaceBg
                          : "transparent",
                    }}
                    title="网格卡片视图"
                  >
                    <LayoutGrid className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setLayoutView("list")}
                    className="rounded-lg p-1.5 transition"
                    style={{
                      backgroundColor:
                        layoutView === "list"
                          ? theme.ui.surfaceBg
                          : "transparent",
                    }}
                    title="紧凑列表视图"
                  >
                    <List className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </div>

            {filteredProjects.length === 0 ? (
              <div
                className="rounded-2xl border p-8 text-center text-xs"
                style={{
                  backgroundColor: theme.ui.surfaceBg,
                  borderColor: theme.ui.border,
                  color: theme.ui.textSecondary,
                }}
              >
                未找到匹配当前筛选条件的项目，请调整语言筛选或搜索关键字。
              </div>
            ) : (
              <div
                className={
                  layoutView === "grid"
                    ? "grid grid-cols-1 gap-4 md:grid-cols-2"
                    : "space-y-3"
                }
              >
                {filteredProjects.map((project) => {
                  const isAnalyzing = scanningProjectPath === project.rootPath;
                  const badges = [
                    ...project.frameworks,
                    ...project.infrastructure,
                  ].slice(0, 7);

                  return (
                    <div
                      key={`${project.id}-${project.relativePath}`}
                      className="flex flex-col justify-between gap-3 rounded-2xl border p-4 transition hover:shadow-sm"
                      style={{
                        backgroundColor: theme.ui.surfaceBg,
                        borderColor: theme.ui.border,
                      }}
                    >
                      <div className="space-y-2.5">
                        {/* 头部：项目名、同源多副本/Monorepo 角标、CTA */}
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <FolderGit2
                                className="h-4 w-4 shrink-0"
                                style={{
                                  color: theme.layers.presentation.accent,
                                }}
                              />
                              <span className="truncate text-sm font-bold">
                                {project.name}
                              </span>
                              {project.isMonorepo && (
                                <span
                                  className="rounded-full px-2 py-0.5 text-[10px] font-semibold"
                                  style={{
                                    backgroundColor:
                                      theme.layers.business.badgeFill,
                                    color: theme.layers.business.badgeText,
                                  }}
                                >
                                  Monorepo
                                </span>
                              )}
                              {project.isMonorepoChild && (
                                <span
                                  className="rounded-full px-2 py-0.5 text-[10px] font-medium"
                                  style={{
                                    backgroundColor: theme.ui.surfaceMuted,
                                    color: theme.ui.textSecondary,
                                  }}
                                >
                                  子包
                                </span>
                              )}
                              {project.isDuplicateCopy && (
                                <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                                  <Copy className="h-2.5 w-2.5" />
                                  同源多副本
                                </span>
                              )}
                              {project.hasCache && (
                                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                                  <CheckCircle2 className="h-2.5 w-2.5" />
                                  已缓存
                                </span>
                              )}
                            </div>

                            <div
                              className="mt-1 flex flex-wrap items-center gap-2 font-mono text-[11px]"
                              style={{ color: theme.ui.textSecondary }}
                              title={project.rootPath}
                            >
                              <span className="truncate">
                                {project.relativePath !== "."
                                  ? project.relativePath
                                  : project.rootPath}
                              </span>
                              {project.gitBranch && (
                                <span
                                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px]"
                                  style={{
                                    backgroundColor: theme.ui.surfaceMuted,
                                    color: theme.ui.textPrimary,
                                  }}
                                >
                                  <GitBranch className="h-2.5 w-2.5" />
                                  {project.gitBranch}
                                </span>
                              )}
                            </div>
                          </div>

                          <button
                            type="button"
                            disabled={Boolean(scanningProjectPath)}
                            onClick={() => onAnalyzeProject(project.rootPath)}
                            className="inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition hover:opacity-90 disabled:opacity-50"
                            style={{
                              backgroundColor: theme.ui.accentBg,
                              color: theme.ui.accentText,
                            }}
                          >
                            {isAnalyzing ? (
                              <>
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                分析中...
                              </>
                            ) : (
                              <>
                                <Layers className="h-3.5 w-3.5" />
                                生成架构汇报
                              </>
                            )}
                          </button>
                        </div>

                        {/* 彩色主语言占比进度条 */}
                        {project.languages.length > 0 && (
                          <div className="space-y-1.5">
                            <div
                              className="flex h-2 w-full overflow-hidden rounded-full"
                              style={{ backgroundColor: theme.ui.surfaceMuted }}
                            >
                              {project.languages.map((lang) => (
                                <div
                                  key={lang.language}
                                  style={{
                                    width: `${Math.max(3, lang.percentage)}%`,
                                    backgroundColor: getLanguageColor(
                                      lang.language
                                    ),
                                  }}
                                  title={`${lang.language} ${lang.percentage}% (${lang.fileCount} 文件)`}
                                />
                              ))}
                            </div>
                            <div
                              className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]"
                              style={{ color: theme.ui.textSecondary }}
                            >
                              {project.languages.map((lang) => (
                                <span
                                  key={lang.language}
                                  className="inline-flex items-center gap-1"
                                >
                                  <span
                                    className="h-2 w-2 rounded-full"
                                    style={{
                                      backgroundColor: getLanguageColor(
                                        lang.language
                                      ),
                                    }}
                                  />
                                  <span style={{ color: theme.ui.textPrimary }}>
                                    {lang.language}
                                  </span>{" "}
                                  {lang.percentage}%
                                </span>
                              ))}
                              <span className="ml-auto tabular-nums">
                                {project.fileCount} 个代码文件
                              </span>
                            </div>
                          </div>
                        )}
                      </div>

                      {/* 底部框架与基础设施徽章 */}
                      <div className="flex flex-wrap items-center gap-1.5 pt-1">
                        {badges.map((badge) => (
                          <span
                            key={badge}
                            className="rounded-md px-2 py-0.5 text-[11px] font-medium"
                            style={{
                              backgroundColor: theme.ui.surfaceMuted,
                              color: theme.ui.textPrimary,
                            }}
                          >
                            {badge}
                          </span>
                        ))}
                        {badges.length === 0 && (
                          <span
                            className="text-[11px]"
                            style={{ color: theme.ui.textSecondary }}
                          >
                            根特征：{project.markers.join(" · ") || "普通目录"}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        ) : (
          /* 空状态能力条（PRD 4.1） */
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            {[
              {
                Icon: ShieldCheck,
                title: "零 AI 纯离线 · 绝不污染目录",
                desc: `分析内核 ${engineInfo?.name ?? "repoatlas-core"} v${engineInfo?.version ?? "0.1.0"}，所有缓存统一写入应用本地数据目录按路径哈希索引。`,
              },
              {
                Icon: FolderSearch,
                title: "TS/JS/Vue & Python 深度 AST",
                desc: "支持 tsconfig paths 别名、NestJS/Express/FastAPI/Flask/Django 路由、跨文件调用边与通用基础设施抽取。",
              },
              {
                Icon: Layers,
                title: "未知语言降级 · 永不空白报错",
                desc: "混合仓库或 Go/Java/C#/Rust/PHP 等语言自动降级为目录拓扑 + 包清单依赖 + 基础设施图谱并附清晰提示。",
              },
            ].map(({ Icon, title, desc }) => (
              <div
                key={title}
                className="rounded-2xl border p-4"
                style={{
                  backgroundColor: theme.ui.surfaceBg,
                  borderColor: theme.ui.border,
                }}
              >
                <div className="mb-2 flex items-center gap-2 text-sm font-semibold">
                  <Icon
                    className="h-4 w-4"
                    style={{ color: theme.layers.presentation.accent }}
                  />
                  {title}
                </div>
                <p
                  className="text-xs leading-relaxed"
                  style={{ color: theme.ui.textSecondary }}
                >
                  {desc}
                </p>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
