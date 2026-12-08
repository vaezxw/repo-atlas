use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use crate::ir::{
    CompactGraphView, DirectoryHotspot, EdgeKind, GraphEdge, GraphNode, LayerKind, NodeKind,
    SourceLocation,
};
use crate::stable_id::{stable_edge_id, stable_node_id};

/// 汇报精简视图目标上限（遵循 PRD 1.4 与 F3.2 8~20 节点约束）。
const COMPACT_TARGET_MAX_BUSINESS_MODULES: usize = 16;
const LARGE_PROJECT_COLLAPSE_THRESHOLD: usize = 40;

/// 计算孤立模块数（非基础设施、非工具节点中入度=0且出度=0的模块数量）。
pub fn compute_isolated_module_count(nodes: &[GraphNode], edges: &[GraphEdge]) -> usize {
    let mut connected = HashSet::<&str>::new();
    for edge in edges {
        connected.insert(edge.source.as_str());
        connected.insert(edge.target.as_str());
    }

    nodes
        .iter()
        .filter(|n| !n.kind.is_external_middleware() && !n.is_utility)
        .filter(|n| !connected.contains(n.id.as_str()))
        .count()
}

/// 计算超大目录热点 Top 5（按代码总行数降序，其次按文件数降序）。
pub fn compute_hotspot_directories(
    dir_stats: &BTreeMap<String, (usize, usize)>,
) -> Vec<DirectoryHotspot> {
    let mut list: Vec<DirectoryHotspot> = dir_stats
        .iter()
        .map(|(relative_path, (file_count, line_count))| DirectoryHotspot {
            relative_path: relative_path.clone(),
            file_count: *file_count,
            line_count: *line_count,
        })
        .collect();

    list.sort_by(|a, b| {
        b.line_count
            .cmp(&a.line_count)
            .then_with(|| b.file_count.cmp(&a.file_count))
            .then_with(|| a.relative_path.cmp(&b.relative_path))
    });
    list.truncate(5);
    list
}

/// 构建「汇报精简视图」（F3.2 & PRD 5.2 第 5 条）：
/// - 小项目（非基础设施节点 <= 14）保留细粒度清晰结构，仅返回同构视图；
/// - 中大型项目按二级业务目录（如 `src/modules/auth`、`crates/repoatlas-core`）聚合；
/// - 若聚合后模块数仍超过 20（或 > 40 触发超大项目兜底），自动按一级业务目录收敛，确保主画布严格收敛在 <= 20 节点内。
pub fn build_compact_graph_view(
    project_hash: &str,
    detailed_nodes: &[GraphNode],
    detailed_edges: &[GraphEdge],
) -> CompactGraphView {
    let code_nodes: Vec<&GraphNode> = detailed_nodes
        .iter()
        .filter(|n| !n.kind.is_external_middleware())
        .collect();
    let infra_nodes: Vec<&GraphNode> = detailed_nodes
        .iter()
        .filter(|n| n.kind.is_external_middleware())
        .collect();

    // 项目本来就已经很精简，不需要过度折叠导致只剩 1~2 个大盒子（仍确保过滤悬空边、自环边及重复边 ID）
    if code_nodes.len() <= 14 {
        let valid_node_ids: HashSet<&str> =
            detailed_nodes.iter().map(|n| n.id.as_str()).collect();
        let mut seen_edge_ids = HashSet::<&str>::new();
        let clean_edges: Vec<GraphEdge> = detailed_edges
            .iter()
            .filter(|e| {
                e.source != e.target
                    && valid_node_ids.contains(e.source.as_str())
                    && valid_node_ids.contains(e.target.as_str())
                    && seen_edge_ids.insert(e.id.as_str())
            })
            .cloned()
            .collect();
        return CompactGraphView {
            nodes: detailed_nodes.to_vec(),
            edges: clean_edges,
            collapsed_to_top_level: false,
            aggregation_note: None,
        };
    }

    // 第一阶段：按二级业务目录分组
    let mut groups_level2 = group_nodes_by_dir_depth(&code_nodes, 2);
    let raw_group_count = groups_level2.len();

    let mut collapsed_to_top_level = false;
    let note: Option<String>;

    if raw_group_count > COMPACT_TARGET_MAX_BUSINESS_MODULES {
        let groups_level1 = group_nodes_by_dir_depth(&code_nodes, 1);
        if raw_group_count > LARGE_PROJECT_COLLAPSE_THRESHOLD {
            collapsed_to_top_level = true;
            note = Some(format!(
                "检测到大型项目（{raw_group_count} 个二级业务目录），已自动按一级业务域收敛为 {} 个核心模块，便于汇报一屏看清",
                groups_level1.len().min(COMPACT_TARGET_MAX_BUSINESS_MODULES)
            ));
        } else {
            note = Some(format!(
                "已将 {} 个源码模块按业务目录聚合收敛为 {} 个核心架构节点（可切换「工程详细模式」下钻）",
                code_nodes.len(),
                groups_level1.len().min(COMPACT_TARGET_MAX_BUSINESS_MODULES)
            ));
        }
        groups_level2 = groups_level1;
    } else {
        note = Some(format!(
            "已将 {} 个源码文件按二级业务目录聚合为 {} 个核心模块（汇报精简模式）",
            code_nodes.len(),
            groups_level2.len()
        ));
    }

    // 若一级目录依然超过 16 个核心模块，按代码量与文件数合并尾部小目录为 `other`
    let final_groups = cap_group_count(groups_level2, COMPACT_TARGET_MAX_BUSINESS_MODULES);

    let mut compact_nodes = Vec::<GraphNode>::new();
    let mut old_to_new_id = HashMap::<String, String>::new();

    for (dir_key, members) in &final_groups {
        let qualified = format!("module.{}", dir_key.replace('/', "."));
        let new_id = stable_node_id(project_hash, dir_key, &qualified);

        for m in members {
            old_to_new_id.insert(m.id.clone(), new_id.clone());
        }

        // 按成员多数表决 + 优先级确定聚合模块所属分层
        let layer = pick_dominant_layer(members);
        let all_utility = members.iter().all(|m| m.is_utility) || is_utility_group_key(dir_key);
        let kind = if all_utility {
            NodeKind::Module
        } else {
            match layer {
                LayerKind::Presentation => NodeKind::Component,
                LayerKind::Interface => NodeKind::Controller,
                LayerKind::Business => NodeKind::Service,
                LayerKind::Infrastructure => NodeKind::Module,
            }
        };

        let total_files: usize = members.iter().map(|m| m.file_count.max(1)).sum();
        let total_lines: usize = members.iter().map(|m| m.line_count).sum();
        let dominant_lang = pick_dominant_language(members);
        let tags: Vec<String> = members
            .iter()
            .filter_map(|m| m.language.clone())
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();

        let mut source_locations = Vec::<SourceLocation>::new();
        for m in members.iter().take(10) {
            if let Some(first_loc) = m.source_locations.first() {
                source_locations.push(first_loc.clone());
            }
        }

        let summary = build_group_summary(dir_key, members);

        let group_label = format_group_label(dir_key);
        compact_nodes.push(GraphNode {
            id: new_id,
            label: group_label.clone(),
            original_label: Some(group_label),
            custom_name: None,
            qualified_name: qualified,
            kind,
            layer,
            language: dominant_lang,
            relative_path: Some(dir_key.clone()),
            file_count: total_files,
            line_count: total_lines,
            summary: Some(summary),
            source_locations,
            tags,
            is_utility: all_utility,
            hidden: false,
            collapsed: false,
            highlighted: false,
        });
    }

    // 保留所有基础设施/外部服务节点
    for infra in infra_nodes {
        old_to_new_id.insert(infra.id.clone(), infra.id.clone());
        compact_nodes.push(infra.clone());
    }

    // 聚合边
    let mut edge_groups = BTreeMap::<
        (String, String),
        (EdgeKind, usize, bool, BTreeSet<String>, Vec<SourceLocation>),
    >::new();

    for edge in detailed_edges {
        let Some(new_src) = old_to_new_id.get(&edge.source) else {
            continue;
        };
        let Some(new_dst) = old_to_new_id.get(&edge.target) else {
            continue;
        };
        if new_src == new_dst {
            continue;
        }

        let entry = edge_groups
            .entry((new_src.clone(), new_dst.clone()))
            .or_insert_with(|| (edge.kind, 0, false, BTreeSet::new(), Vec::new()));

        // 优先保留更具语义的边类型：HttpRequest > DataAccess > Call > Import > DependsOn
        if edge_priority(edge.kind) > edge_priority(entry.0) {
            entry.0 = edge.kind;
        }
        entry.1 += edge.weight.max(1);
        entry.2 |= edge.is_circular;
        if let Some(lbl) = &edge.label {
            if entry.3.len() < 3 && lbl != "import" {
                entry.3.insert(lbl.clone());
            }
        }
        if entry.4.len() < 6 {
            for loc in &edge.source_locations {
                if entry.4.len() < 6 {
                    entry.4.push(loc.clone());
                }
            }
        }
    }

    let mut compact_edges: Vec<GraphEdge> = edge_groups
        .into_iter()
        .map(|((src, dst), (kind, weight, _old_circ, labels, locs))| {
            let label = if !labels.is_empty() {
                Some(labels.into_iter().take(2).collect::<Vec<_>>().join(" / "))
            } else {
                Some(match kind {
                    EdgeKind::Import => format!("import ({weight})"),
                    EdgeKind::Call => format!("call ({weight})"),
                    EdgeKind::DataAccess => "数据访问".to_string(),
                    EdgeKind::HttpRequest => "HTTP 调用".to_string(),
                    EdgeKind::DependsOn => "依赖".to_string(),
                })
            };
            GraphEdge {
                id: stable_edge_id(&src, &dst, kind),
                source: src,
                target: dst,
                kind,
                label,
                weight,
                is_circular: false,
                source_locations: locs,
            }
        })
        .collect();

    mark_circular_edges_in_place(&mut compact_edges);

    CompactGraphView {
        nodes: compact_nodes,
        edges: compact_edges,
        collapsed_to_top_level,
        aggregation_note: note,
    }
}

fn edge_priority(kind: EdgeKind) -> u8 {
    match kind {
        EdgeKind::HttpRequest => 5,
        EdgeKind::DataAccess => 4,
        EdgeKind::Call => 3,
        EdgeKind::Import => 2,
        EdgeKind::DependsOn => 1,
    }
}

fn derive_business_dir_key(rel_path: &str, max_depth: usize) -> String {
    let parts: Vec<&str> = rel_path.split('/').filter(|s| !s.is_empty()).collect();
    if parts.len() <= 1 {
        return "root".to_string();
    }
    // 去掉文件名，仅保留目录层级
    let dir_parts = &parts[..parts.len() - 1];
    if dir_parts.is_empty() {
        return "root".to_string();
    }

    // 如果第一层是常见源码容器前缀（src/app/lib/packages/crates/services），在 max_depth=2 时尽量保留其下有效业务目录
    let first = dir_parts[0];
    let take_len = if max_depth >= 2
        && matches!(
            first,
            "src" | "app" | "apps" | "packages" | "crates" | "services" | "modules" | "internal" | "pkg"
        )
    {
        dir_parts.len().min(3).min(max_depth + 1)
    } else {
        dir_parts.len().min(max_depth)
    };

    dir_parts[..take_len].join("/")
}

fn group_nodes_by_dir_depth<'a>(
    nodes: &[&'a GraphNode],
    depth: usize,
) -> BTreeMap<String, Vec<&'a GraphNode>> {
    let mut map = BTreeMap::<String, Vec<&'a GraphNode>>::new();
    for node in nodes {
        let rel = node.relative_path.as_deref().unwrap_or(&node.qualified_name);
        let key = derive_business_dir_key(rel, depth);
        map.entry(key).or_default().push(*node);
    }
    map
}

fn cap_group_count<'a>(
    groups: BTreeMap<String, Vec<&'a GraphNode>>,
    limit: usize,
) -> BTreeMap<String, Vec<&'a GraphNode>> {
    if groups.len() <= limit {
        return groups;
    }

    let mut ranked: Vec<(String, Vec<&'a GraphNode>, usize)> = groups
        .into_iter()
        .map(|(k, v)| {
            let score = v.iter().map(|n| n.line_count + n.file_count * 20).sum();
            (k, v, score)
        })
        .collect();
    ranked.sort_by(|a, b| b.2.cmp(&a.2).then_with(|| a.0.cmp(&b.0)));

    let mut result = BTreeMap::<String, Vec<&'a GraphNode>>::new();
    let keep = limit.saturating_sub(1);
    for (idx, (k, v, _)) in ranked.into_iter().enumerate() {
        if idx < keep {
            result.insert(k, v);
        } else {
            result.entry("other-modules".to_string()).or_default().extend(v);
        }
    }
    result
}

fn pick_dominant_layer(members: &[&GraphNode]) -> LayerKind {
    let mut counts = BTreeMap::<LayerKind, usize>::new();
    for m in members {
        *counts.entry(m.layer).or_insert(0) += m.line_count.max(1);
    }
    counts
        .into_iter()
        .max_by_key(|(_, weight)| *weight)
        .map(|(layer, _)| layer)
        .unwrap_or(LayerKind::Business)
}

fn pick_dominant_language(members: &[&GraphNode]) -> Option<String> {
    let mut counts = BTreeMap::<String, usize>::new();
    for m in members {
        if let Some(lang) = &m.language {
            *counts.entry(lang.clone()).or_insert(0) += m.line_count.max(1);
        }
    }
    counts
        .into_iter()
        .max_by_key(|(_, w)| *w)
        .map(|(lang, _)| lang)
}

fn is_utility_group_key(dir_key: &str) -> bool {
    let lower = dir_key.to_ascii_lowercase();
    lower.split('/').any(|seg| {
        matches!(
            seg,
            "utils"
                | "util"
                | "common"
                | "shared"
                | "types"
                | "constants"
                | "helpers"
                | "assets"
                | "tests"
                | "__tests__"
        )
    })
}

fn format_group_label(dir_key: &str) -> String {
    if dir_key == "root" {
        return "根目录核心模块".to_string();
    }
    if dir_key == "other-modules" {
        return "其他辅助模块".to_string();
    }
    dir_key.to_string()
}

fn build_group_summary(dir_key: &str, members: &[&GraphNode]) -> String {
    let top_docs: Vec<&str> = members
        .iter()
        .filter_map(|m| m.summary.as_deref())
        .take(2)
        .collect();
    if !top_docs.is_empty() {
        return top_docs.join("；");
    }
    let sample_names: Vec<&str> = members.iter().map(|m| m.label.as_str()).take(4).collect();
    format!(
        "目录 `{dir_key}` 聚合模块（共 {} 个文件：{}）",
        members.len(),
        sample_names.join("、")
    )
}

pub fn mark_circular_edges_in_place(edges: &mut [GraphEdge]) -> usize {
    let mut adj = HashMap::<String, Vec<String>>::new();
    for edge in edges.iter() {
        adj.entry(edge.source.clone())
            .or_default()
            .push(edge.target.clone());
    }

    let mut count = 0usize;
    for edge in edges.iter_mut() {
        if can_reach(&adj, &edge.target, &edge.source) {
            edge.is_circular = true;
            count += 1;
        }
    }
    count
}

fn can_reach(adj: &HashMap<String, Vec<String>>, start: &str, goal: &str) -> bool {
    let mut visited = HashSet::<&str>::new();
    let mut stack = vec![start];
    while let Some(curr) = stack.pop() {
        if curr == goal {
            return true;
        }
        if !visited.insert(curr) {
            continue;
        }
        if let Some(neighbors) = adj.get(curr) {
            for next in neighbors {
                stack.push(next.as_str());
            }
        }
    }
    false
}
