import { useState } from "react";
import {
  Cpu,
  FolderOpen,
  FolderSearch,
  Layers,
  Play,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { GRAPH_THEMES, type ThemeId } from "../themes/tokens";
import type { EngineInfo } from "../types/graphIr";

interface ProjectDiscoveryViewProps {
  themeId: ThemeId;
  engineInfo: EngineInfo | null;
  scanning: boolean;
  errorMessage: string | null;
  isDesktop: boolean;
  onScanPath: (path: string) => void;
  onPickFolder: () => void;
  onOpenDemo: () => void;
}

export function ProjectDiscoveryView({
  themeId,
  engineInfo,
  scanning,
  errorMessage,
  isDesktop,
  onScanPath,
  onPickFolder,
  onOpenDemo,
}: ProjectDiscoveryViewProps) {
  const theme = GRAPH_THEMES[themeId];
  const [pathInput, setPathInput] = useState("");

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (pathInput.trim()) {
      onScanPath(pathInput.trim());
    }
  };

  return (
    <div
      className="flex flex-1 flex-col items-center justify-center overflow-y-auto px-6 py-10"
      style={{
        backgroundColor: theme.ui.pageBg,
        color: theme.ui.textPrimary,
      }}
    >
      <div className="w-full max-w-3xl space-y-6">
        {/* 居中导入与扫描主卡片 */}
        <div
          className="rounded-2xl border-2 border-dashed p-8 text-center transition"
          style={{
            backgroundColor: theme.ui.surfaceBg,
            borderColor: theme.ui.border,
          }}
        >
          <div
            className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-xl"
            style={{
              backgroundColor: theme.ui.surfaceMuted,
              color: theme.layers.presentation.accent,
            }}
          >
            <FolderSearch className="h-6 w-6" />
          </div>
          <h1 className="text-xl font-bold tracking-tight">
            导入本地代码仓库，秒级生成汇报级分层架构图
          </h1>
          <p
            className="mx-auto mt-2 max-w-xl text-sm"
            style={{ color: theme.ui.textSecondary }}
          >
            100% 离线静态分析（Tree-sitter AST + ELKjs Web Worker + 纯矢量 SVG
            渲染内核），不上传任何源码、不写入脏文件、导出即上台面。
          </p>

          <form
            onSubmit={handleSubmit}
            className="mx-auto mt-6 flex max-w-xl items-center gap-2"
          >
            <input
              type="text"
              value={pathInput}
              onChange={(e) => setPathInput(e.target.value)}
              placeholder="输入本地项目路径，例如 E:\projects\my-service"
              className="flex-1 rounded-xl border px-3.5 py-2.5 text-sm outline-none transition"
              style={{
                backgroundColor: theme.ui.pageBg,
                borderColor: theme.ui.border,
                color: theme.ui.textPrimary,
              }}
            />
            <button
              type="submit"
              disabled={scanning || !pathInput.trim()}
              className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2.5 text-sm font-semibold transition hover:opacity-90 disabled:opacity-50"
              style={{
                backgroundColor: theme.ui.accentBg,
                color: theme.ui.accentText,
              }}
            >
              <Play className="h-4 w-4" />
              {scanning ? "扫描中..." : "扫描目录"}
            </button>
          </form>

          <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              disabled={scanning}
              onClick={onPickFolder}
              className="inline-flex items-center gap-1.5 rounded-xl border px-4 py-2 text-xs font-semibold transition hover:opacity-85"
              style={{
                borderColor: theme.ui.border,
                backgroundColor: theme.ui.surfaceMuted,
                color: theme.ui.textPrimary,
              }}
            >
              <FolderOpen className="h-3.5 w-3.5" />
              {isDesktop ? "选择本地文件夹..." : "桌面端原生目录选择"}
            </button>
            <button
              type="button"
              onClick={onOpenDemo}
              className="inline-flex items-center gap-1.5 rounded-xl border px-4 py-2 text-xs font-semibold transition hover:opacity-85"
              style={{
                borderColor: theme.layers.presentation.accent,
                color: theme.layers.presentation.accent,
                backgroundColor: theme.ui.surfaceBg,
              }}
            >
              <Sparkles className="h-3.5 w-3.5" />
              打开演示架构工作台（order-platform-demo）
            </button>
          </div>

          {errorMessage && (
            <div className="mx-auto mt-4 max-w-xl rounded-xl border border-red-300 bg-red-50 px-4 py-2.5 text-left text-xs text-red-700">
              {errorMessage}
            </div>
          )}
        </div>

        {/* 能力卡片 */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          {[
            {
              Icon: ShieldCheck,
              title: "零 AI 纯离线内核",
              desc: `分析内核 ${engineInfo?.name ?? "repoatlas-core"} v${engineInfo?.version ?? "0.1.0"}，基于稳定语义 ID 保证重扫不丢改名。`,
            },
            {
              Icon: Cpu,
              title: "TS/JS & Python AST",
              desc: "自动跳过 .git / node_modules / dist / target，精准提取跨模块 import 依赖与路由入口。",
            },
            {
              Icon: Layers,
              title: "纯矢量 SVG 导出闭环",
              desc: "ELKjs Web Worker 自动分层排版，零 foreignObject 统一驱动 SVG / 2x PNG / 离线 HTML。",
            },
          ].map(({ Icon, title, desc }) => (
            <div
              key={title}
              className="rounded-xl border p-4"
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
      </div>
    </div>
  );
}
