import { useMemo, useState } from "react";
import { ArrowRight, Route } from "lucide-react";
import { GRAPH_THEMES, type ThemeId } from "../themes/tokens";
import type { ProjectGraphIR } from "../types/graphIr";

interface EntryFlowViewProps {
  ir: ProjectGraphIR;
  themeId: ThemeId;
  onSelectNode: (nodeId: string) => void;
}

export function EntryFlowView({
  ir,
  themeId,
  onSelectNode,
}: EntryFlowViewProps) {
  const theme = GRAPH_THEMES[themeId];
  const [selectedEntryId, setSelectedEntryId] = useState<string | null>(
    ir.entryPoints[0]?.id ?? null
  );

  const activeEntry = useMemo(
    () =>
      ir.entryPoints.find((e) => e.id === selectedEntryId) ??
      ir.entryPoints[0] ??
      null,
    [ir.entryPoints, selectedEntryId]
  );

  const downstreamSteps = useMemo(() => {
    if (!activeEntry) return [];
    const nodeMap = new Map(ir.nodes.map((n) => [n.id, n]));
    const visited = new Set<string>([activeEntry.nodeId]);
    const chain: Array<{
      id: string;
      label: string;
      edgeLabel: string;
      path: string;
      isCircular: boolean;
    }> = [];

    let frontier = [activeEntry.nodeId];
    for (let depth = 0; depth < 3; depth++) {
      const nextFrontier: string[] = [];
      for (const curr of frontier) {
        const outEdges = ir.edges.filter((e) => e.source === curr);
        for (const edge of outEdges) {
          const targetNode = nodeMap.get(edge.target);
          if (!targetNode) continue;
          chain.push({
            id: targetNode.id,
            label: targetNode.label,
            edgeLabel: edge.label ?? edge.kind,
            path: targetNode.relativePath ?? targetNode.qualifiedName,
            isCircular: visited.has(targetNode.id) || edge.isCircular,
          });
          if (!visited.has(targetNode.id)) {
            visited.add(targetNode.id);
            nextFrontier.push(targetNode.id);
          }
        }
      }
      frontier = nextFrontier;
    }
    return chain;
  }, [activeEntry, ir]);

  return (
    <div
      className="flex flex-1 overflow-hidden"
      style={{
        backgroundColor: theme.ui.pageBg,
        color: theme.ui.textPrimary,
      }}
    >
      {/* 左栏入口点清单（PRD 4.2：240~260px） */}
      <aside
        className="w-64 shrink-0 overflow-y-auto border-r p-3"
        style={{
          backgroundColor: theme.ui.surfaceBg,
          borderColor: theme.ui.border,
        }}
      >
        <div
          className="mb-2 px-2 text-xs font-semibold"
          style={{ color: theme.ui.textSecondary }}
        >
          已识别入口点 ({ir.entryPoints.length})
        </div>
        <div className="space-y-1.5">
          {ir.entryPoints.map((ep) => {
            const active = ep.id === activeEntry?.id;
            return (
              <button
                key={ep.id}
                type="button"
                onClick={() => setSelectedEntryId(ep.id)}
                className="w-full rounded-xl border p-2.5 text-left transition"
                style={{
                  backgroundColor: active
                    ? theme.ui.surfaceMuted
                    : "transparent",
                  borderColor: active
                    ? theme.layers.presentation.accent
                    : theme.ui.border,
                }}
              >
                <div className="flex items-center gap-1.5">
                  <span
                    className="rounded px-1.5 py-0.5 font-mono text-[10px] font-bold"
                    style={{
                      backgroundColor: theme.layers.interface.badgeFill,
                      color: theme.layers.interface.badgeText,
                    }}
                  >
                    {ep.method ?? ep.kind}
                  </span>
                  <span className="truncate text-xs font-semibold">
                    {ep.routeOrTarget ?? ep.name}
                  </span>
                </div>
                <div
                  className="mt-1 truncate text-[11px]"
                  style={{ color: theme.ui.textSecondary }}
                >
                  {ep.location.relativePath}:{ep.location.startLine}
                </div>
              </button>
            );
          })}
          {ir.entryPoints.length === 0 && (
            <div
              className="rounded-xl border p-3 text-xs"
              style={{
                borderColor: theme.ui.border,
                color: theme.ui.textSecondary,
              }}
            >
              当前项目未命中路由或页面入口特征（M1 将补充完整多框架入口解析）。
            </div>
          )}
        </div>
      </aside>

      {/* 右侧调用链路预览 */}
      <div className="flex-1 overflow-y-auto p-6">
        {activeEntry ? (
          <div className="mx-auto max-w-3xl space-y-4">
            <div
              className="rounded-2xl border p-5"
              style={{
                backgroundColor: theme.ui.surfaceBg,
                borderColor: theme.ui.border,
              }}
            >
              <div className="flex items-center gap-2 text-sm font-bold">
                <Route
                  className="h-4 w-4"
                  style={{ color: theme.layers.interface.accent }}
                />
                {activeEntry.name}
              </div>
              <div
                className="mt-1 font-mono text-xs"
                style={{ color: theme.ui.textSecondary }}
              >
                源码锚点：{activeEntry.location.relativePath} (L
                {activeEntry.location.startLine}-L{activeEntry.location.endLine}
                )
              </div>
            </div>

            <div className="space-y-2.5">
              {downstreamSteps.map((step, index) => (
                <button
                  key={`${step.id}-${index}`}
                  type="button"
                  onClick={() => onSelectNode(step.id)}
                  className="flex w-full items-center justify-between rounded-xl border p-4 text-left transition hover:opacity-90"
                  style={{
                    backgroundColor: theme.ui.surfaceBg,
                    borderColor: theme.ui.border,
                  }}
                >
                  <div>
                    <div className="flex items-center gap-2 text-xs font-semibold">
                      <span
                        className="rounded-full px-2 py-0.5 text-[10px]"
                        style={{
                          backgroundColor: theme.ui.surfaceMuted,
                          color: theme.ui.textSecondary,
                        }}
                      >
                        Step {index + 1} · {step.edgeLabel}
                      </span>
                      <span>{step.label}</span>
                      {step.isCircular && (
                        <span className="rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-bold text-red-700">
                          循环/递归终止
                        </span>
                      )}
                    </div>
                    <div
                      className="mt-1 font-mono text-[11px]"
                      style={{ color: theme.ui.textSecondary }}
                    >
                      {step.path}
                    </div>
                  </div>
                  <ArrowRight
                    className="h-4 w-4 shrink-0"
                    style={{ color: theme.ui.textSecondary }}
                  />
                </button>
              ))}
              {downstreamSteps.length === 0 && (
                <div
                  className="rounded-xl border p-4 text-xs"
                  style={{
                    backgroundColor: theme.ui.surfaceBg,
                    borderColor: theme.ui.border,
                    color: theme.ui.textSecondary,
                  }}
                >
                  该入口在当前静态依赖图中暂无下游内部模块调用边。
                </div>
              )}
            </div>
          </div>
        ) : (
          <div
            className="flex h-full items-center justify-center text-sm"
            style={{ color: theme.ui.textSecondary }}
          >
            请在左侧选择入口查看调用链路
          </div>
        )}
      </div>
    </div>
  );
}
