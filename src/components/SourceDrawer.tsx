import { FileCode2, Fingerprint, GitCommitHorizontal, X } from "lucide-react";
import { GRAPH_THEMES, type ThemeId } from "../themes/tokens";
import type { GraphEdge, GraphNode, ProjectGraphIR } from "../types/graphIr";

interface SourceDrawerProps {
  node: GraphNode | null;
  ir: ProjectGraphIR;
  activeNodes?: GraphNode[];
  activeEdges?: GraphEdge[];
  themeId: ThemeId;
  onClose: () => void;
  onJumpNode: (nodeId: string) => void;
}

export function SourceDrawer({
  node,
  ir,
  activeNodes,
  activeEdges,
  themeId,
  onClose,
  onJumpNode,
}: SourceDrawerProps) {
  if (!node) return null;

  const theme = GRAPH_THEMES[themeId];
  const nodes = activeNodes ?? ir.nodes;
  const edges = activeEdges ?? ir.edges;
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const incoming = edges.filter((e) => e.target === node.id);
  const outgoing = edges.filter((e) => e.source === node.id);

  return (
    <aside
      className="flex w-80 shrink-0 flex-col border-l"
      style={{
        backgroundColor: theme.ui.surfaceBg,
        borderColor: theme.ui.border,
        color: theme.ui.textPrimary,
      }}
    >
      <div
        className="flex items-center justify-between border-b px-4 py-3"
        style={{ borderColor: theme.ui.border }}
      >
        <div className="min-w-0">
          <div className="truncate text-sm font-bold">{node.label}</div>
          <div
            className="truncate font-mono text-[11px]"
            style={{ color: theme.ui.textSecondary }}
          >
            {node.qualifiedName}
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg p-1 hover:opacity-75"
          title="关闭溯源抽屉"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto p-4 text-xs">
        {/* 稳定语义节点 ID */}
        <div
          className="rounded-xl border p-3"
          style={{
            backgroundColor: theme.ui.surfaceMuted,
            borderColor: theme.ui.border,
          }}
        >
          <div
            className="mb-1 flex items-center gap-1.5 font-semibold"
            style={{ color: theme.ui.textSecondary }}
          >
            <Fingerprint className="h-3.5 w-3.5" />
            稳定语义节点 ID（行号无关）
          </div>
          <code className="block break-all font-mono text-[11px]">
            {node.id}
          </code>
        </div>

        {/* 职责/注释摘要 */}
        {node.summary && (
          <div>
            <div
              className="mb-1 font-semibold"
              style={{ color: theme.ui.textSecondary }}
            >
              源码注释 / 模块职责
            </div>
            <p className="leading-relaxed">{node.summary}</p>
          </div>
        )}

        {/* 源码锚点列表 */}
        <div>
          <div
            className="mb-1.5 flex items-center gap-1.5 font-semibold"
            style={{ color: theme.ui.textSecondary }}
          >
            <FileCode2 className="h-3.5 w-3.5" />
            真实源码溯源 ({node.sourceLocations.length})
          </div>
          <div className="space-y-1.5">
            {node.sourceLocations.map((loc, idx) => (
              <div
                key={idx}
                className="rounded-lg border px-2.5 py-2 font-mono text-[11px]"
                style={{
                  borderColor: theme.ui.border,
                  backgroundColor: theme.ui.pageBg,
                }}
              >
                <div className="break-all">{loc.relativePath}</div>
                <div style={{ color: theme.ui.textSecondary }}>
                  L{loc.startLine} – L{loc.endLine}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* 出入边明细 */}
        <div>
          <div
            className="mb-1.5 flex items-center gap-1.5 font-semibold"
            style={{ color: theme.ui.textSecondary }}
          >
            <GitCommitHorizontal className="h-3.5 w-3.5" />
            依赖关系（入边 {incoming.length} / 出边 {outgoing.length}）
          </div>
          <div className="space-y-1.5">
            {outgoing.map((edge) => {
              const target = nodeMap.get(edge.target);
              return (
                <button
                  key={edge.id}
                  type="button"
                  onClick={() => target && onJumpNode(target.id)}
                  className="flex w-full items-center justify-between rounded-lg border px-2.5 py-1.5 text-left transition hover:opacity-85"
                  style={{ borderColor: theme.ui.border }}
                >
                  <span className="truncate">
                    → {target?.label ?? edge.target}
                  </span>
                  <span
                    className="ml-2 shrink-0 text-[10px]"
                    style={{ color: theme.ui.textSecondary }}
                  >
                    {edge.label ?? edge.kind}
                  </span>
                </button>
              );
            })}
            {incoming.map((edge) => {
              const source = nodeMap.get(edge.source);
              return (
                <button
                  key={edge.id}
                  type="button"
                  onClick={() => source && onJumpNode(source.id)}
                  className="flex w-full items-center justify-between rounded-lg border px-2.5 py-1.5 text-left transition hover:opacity-85"
                  style={{ borderColor: theme.ui.border }}
                >
                  <span className="truncate">
                    ← {source?.label ?? edge.source}
                  </span>
                  <span
                    className="ml-2 shrink-0 text-[10px]"
                    style={{ color: theme.ui.textSecondary }}
                  >
                    {edge.label ?? edge.kind}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </aside>
  );
}
