use std::collections::HashMap;
use std::fs;
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::ir::{EdgeKind, GraphEdge, GraphNode, ProjectGraphIR, SourceLocation};
use crate::stable_id::clean_display_path;

/// 带源码片段与绝对路径的溯源位置明细（F4.2）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SourceLocationDetail {
    pub relative_path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub absolute_path: Option<String>,
    pub exists_on_disk: bool,
    pub start_line: usize,
    pub end_line: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub symbol_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code_snippet: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub comment_excerpt: Option<String>,
}

/// 溯源抽屉内的入边 / 出边依赖摘要。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TraceEdgeSummary {
    pub edge_id: String,
    pub peer_node_id: String,
    pub peer_label: String,
    pub kind: EdgeKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    pub weight: usize,
    pub is_circular: bool,
    #[serde(default)]
    pub source_locations: Vec<SourceLocation>,
}

/// F4.2 源码溯源详情返回值（同时支持 Node ID 与 Edge ID）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SourceTraceDetail {
    pub target_id: String,
    /// `"node"` 或 `"edge"`
    pub target_kind: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub original_title: Option<String>,
    pub qualified_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    pub locations: Vec<SourceLocationDetail>,
    pub incoming_edges: Vec<TraceEdgeSummary>,
    pub outgoing_edges: Vec<TraceEdgeSummary>,
}

/// 将 `root_path` 与 `relative_path` 安全拼接为项目内绝对路径（防御路径穿越与 `#anchor` 后缀）。
pub fn resolve_safe_source_path(root_path: &str, relative_path: &str) -> Option<PathBuf> {
    let cleaned_rel = relative_path
        .split('#')
        .next()
        .unwrap_or(relative_path)
        .trim()
        .replace('\\', "/");
    if cleaned_rel.is_empty() {
        return None;
    }

    let rel_p = Path::new(&cleaned_rel);
    if rel_p.is_absolute() {
        return None;
    }
    for comp in rel_p.components() {
        if matches!(comp, Component::ParentDir | Component::RootDir | Component::Prefix(_)) {
            return None;
        }
    }

    let root = Path::new(root_path);
    if !root.exists() {
        return None;
    }
    let joined = root.join(rel_p);
    if joined.exists() {
        fs::canonicalize(&joined).ok().or(Some(joined))
    } else {
        None
    }
}

/// 根据 Node ID 或 Edge ID 提取真实源码文件列表、符号名、行号、原始注释/代码片段及入出边依赖明细。
pub fn build_source_trace_detail(
    ir: &ProjectGraphIR,
    target_id: &str,
    preferred_kind: Option<&str>,
) -> Option<SourceTraceDetail> {
    // 合并详细视图与精简视图的节点/边查找表，确保精简模式和详细模式节点均可溯源
    let mut all_nodes = HashMap::<&str, &GraphNode>::new();
    for n in &ir.nodes {
        all_nodes.insert(n.id.as_str(), n);
    }
    if let Some(compact) = &ir.compact_graph {
        for n in &compact.nodes {
            all_nodes.entry(n.id.as_str()).or_insert(n);
        }
    }

    let mut all_edges = Vec::<&GraphEdge>::new();
    let mut edge_map = HashMap::<&str, &GraphEdge>::new();
    for e in &ir.edges {
        edge_map.insert(e.id.as_str(), e);
        all_edges.push(e);
    }
    if let Some(compact) = &ir.compact_graph {
        for e in &compact.edges {
            if !edge_map.contains_key(e.id.as_str()) {
                edge_map.insert(e.id.as_str(), e);
                all_edges.push(e);
            }
        }
    }

    let try_edge = preferred_kind == Some("edge") || (!all_nodes.contains_key(target_id) && edge_map.contains_key(target_id));

    if try_edge {
        if let Some(edge) = edge_map.get(target_id).copied() {
            let src_label = all_nodes
                .get(edge.source.as_str())
                .map(|n| n.label.clone())
                .unwrap_or_else(|| edge.source.clone());
            let dst_label = all_nodes
                .get(edge.target.as_str())
                .map(|n| n.label.clone())
                .unwrap_or_else(|| edge.target.clone());

            let locations = edge
                .source_locations
                .iter()
                .take(12)
                .map(|loc| enrich_location(&ir.root_path, loc))
                .collect();

            return Some(SourceTraceDetail {
                target_id: edge.id.clone(),
                target_kind: "edge".to_string(),
                title: format!("{src_label} → {dst_label}"),
                original_title: edge.label.clone(),
                qualified_name: format!("{} ({} 处引用)", edge.kind.as_token(), edge.weight),
                summary: Some(format!(
                    "依赖类型：{:?} · 标签：{} · 循环依赖：{}",
                    edge.kind,
                    edge.label.as_deref().unwrap_or("-"),
                    if edge.is_circular { "是" } else { "否" }
                )),
                locations,
                incoming_edges: vec![TraceEdgeSummary {
                    edge_id: edge.id.clone(),
                    peer_node_id: edge.source.clone(),
                    peer_label: src_label,
                    kind: edge.kind,
                    label: edge.label.clone(),
                    weight: edge.weight,
                    is_circular: edge.is_circular,
                    source_locations: edge.source_locations.clone(),
                }],
                outgoing_edges: vec![TraceEdgeSummary {
                    edge_id: edge.id.clone(),
                    peer_node_id: edge.target.clone(),
                    peer_label: dst_label,
                    kind: edge.kind,
                    label: edge.label.clone(),
                    weight: edge.weight,
                    is_circular: edge.is_circular,
                    source_locations: edge.source_locations.clone(),
                }],
            });
        }
    }

    let node = all_nodes.get(target_id).copied()?;
    let locations: Vec<SourceLocationDetail> = node
        .source_locations
        .iter()
        .take(15)
        .map(|loc| enrich_location(&ir.root_path, loc))
        .collect();

    // 优先使用同图谱集合（精简或详细）下的入出边，避免重复边
    let edges_scope: &[GraphEdge] = if ir
        .compact_graph
        .as_ref()
        .map(|c| c.nodes.iter().any(|n| n.id == node.id) && !ir.nodes.iter().any(|n| n.id == node.id))
        .unwrap_or(false)
    {
        &ir.compact_graph.as_ref().unwrap().edges
    } else {
        &ir.edges
    };

    let incoming_edges = edges_scope
        .iter()
        .filter(|e| e.target == node.id)
        .map(|e| TraceEdgeSummary {
            edge_id: e.id.clone(),
            peer_node_id: e.source.clone(),
            peer_label: all_nodes
                .get(e.source.as_str())
                .map(|n| n.label.clone())
                .unwrap_or_else(|| e.source.clone()),
            kind: e.kind,
            label: e.label.clone(),
            weight: e.weight,
            is_circular: e.is_circular,
            source_locations: e.source_locations.clone(),
        })
        .collect();

    let outgoing_edges = edges_scope
        .iter()
        .filter(|e| e.source == node.id)
        .map(|e| TraceEdgeSummary {
            edge_id: e.id.clone(),
            peer_node_id: e.target.clone(),
            peer_label: all_nodes
                .get(e.target.as_str())
                .map(|n| n.label.clone())
                .unwrap_or_else(|| e.target.clone()),
            kind: e.kind,
            label: e.label.clone(),
            weight: e.weight,
            is_circular: e.is_circular,
            source_locations: e.source_locations.clone(),
        })
        .collect();

    let fallback_comment = locations
        .iter()
        .find_map(|l| l.comment_excerpt.clone());

    Some(SourceTraceDetail {
        target_id: node.id.clone(),
        target_kind: "node".to_string(),
        title: node.label.clone(),
        original_title: node.original_label.clone(),
        qualified_name: node.qualified_name.clone(),
        summary: node.summary.clone().or(fallback_comment),
        locations,
        incoming_edges,
        outgoing_edges,
    })
}

fn enrich_location(root_path: &str, loc: &SourceLocation) -> SourceLocationDetail {
    let resolved = resolve_safe_source_path(root_path, &loc.relative_path);
    let exists_on_disk = resolved.as_ref().map(|p| p.is_file()).unwrap_or(false);
    let absolute_path = resolved.as_ref().map(|p| clean_display_path(p));

    let (code_snippet, comment_excerpt) = if let Some(abs) = resolved.as_ref().filter(|p| p.is_file()) {
        read_snippet_and_comment(abs, loc.start_line)
    } else {
        (None, None)
    };

    SourceLocationDetail {
        relative_path: loc.relative_path.clone(),
        absolute_path,
        exists_on_disk,
        start_line: loc.start_line.max(1),
        end_line: loc.end_line.max(loc.start_line.max(1)),
        symbol_name: loc.symbol_name.clone(),
        code_snippet,
        comment_excerpt,
    }
}

fn read_snippet_and_comment(path: &Path, start_line: usize) -> (Option<String>, Option<String>) {
    let Ok(raw) = fs::read(path) else {
        return (None, None);
    };
    // 防止读取超大文件
    if raw.len() > 512 * 1024 {
        return (None, None);
    }
    let Ok(text) = String::from_utf8(raw) else {
        return (None, None);
    };
    let lines: Vec<&str> = text.lines().collect();
    if lines.is_empty() {
        return (None, None);
    }

    let anchor_idx = start_line.saturating_sub(1).min(lines.len() - 1);
    let from = anchor_idx.saturating_sub(2);
    let to = (anchor_idx + 6).min(lines.len());

    let snippet = lines[from..to]
        .iter()
        .enumerate()
        .map(|(offset, line)| format!("{:>4} | {}", from + offset + 1, line))
        .collect::<Vec<_>>()
        .join("\n");

    // 提取顶部或锚点前后的注释片段
    let comment_lines: Vec<String> = lines[from..to]
        .iter()
        .map(|l| l.trim())
        .filter(|l| {
            l.starts_with("//")
                || l.starts_with("/*")
                || l.starts_with('*')
                || l.starts_with('#')
                || l.starts_with("\"\"\"")
                || l.starts_with("'''")
        })
        .take(3)
        .map(|l| {
            l.trim_start_matches("/**")
                .trim_start_matches("/*")
                .trim_start_matches("//")
                .trim_start_matches('*')
                .trim_start_matches('#')
                .trim_start_matches("\"\"\"")
                .trim_start_matches("'''")
                .trim_end_matches("*/")
                .trim_end_matches("\"\"\"")
                .trim_end_matches("'''")
                .trim()
                .to_string()
        })
        .filter(|s| !s.is_empty())
        .collect();

    let comment_excerpt = if comment_lines.is_empty() {
        None
    } else {
        Some(comment_lines.join(" "))
    };

    (Some(snippet), comment_excerpt)
}
