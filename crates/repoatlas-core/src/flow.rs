use std::collections::{BTreeMap, HashMap, HashSet};

use serde::{Deserialize, Serialize};

use crate::ir::{
    EdgeKind, EntryPoint, EntryPointKind, GraphNode, LayerKind, ProjectGraphIR, SourceLocation,
};

/// F3.3 调用链构建选项（默认深度 3 层，范围 1~4 层，默认开启噪声过滤）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CallFlowOptions {
    pub entry_ids: Vec<String>,
    #[serde(default = "default_max_depth")]
    pub max_depth: usize,
    #[serde(default = "default_filter_noise")]
    pub filter_noise: bool,
}

fn default_max_depth() -> usize {
    3
}

fn default_filter_noise() -> bool {
    true
}

impl Default for CallFlowOptions {
    fn default() -> Self {
        Self {
            entry_ids: Vec::new(),
            max_depth: 3,
            filter_noise: true,
        }
    }
}

/// 调用流程图节点语义类别。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub enum CallFlowNodeKind {
    Entry,
    Internal,
    Infrastructure,
    Unresolved,
}

/// 调用流程图节点。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CallFlowNode {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_node_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub entry_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub entry_method: Option<String>,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub original_label: Option<String>,
    pub qualified_name: String,
    pub kind: CallFlowNodeKind,
    pub layer: LayerKind,
    pub depth: usize,
    pub is_unresolved: bool,
    pub is_noise: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub relative_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub location: Option<SourceLocation>,
}

/// 调用流程图有向边。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CallFlowEdge {
    pub id: String,
    pub source: String,
    pub target: String,
    pub label: String,
    pub step_order: usize,
    pub depth: usize,
    pub kind: EdgeKind,
    pub is_recursive: bool,
    pub is_unresolved: bool,
    pub is_noise: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub location: Option<SourceLocation>,
}

/// 时序图参与者泳道。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SequenceParticipant {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_node_id: Option<String>,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub original_label: Option<String>,
    pub qualified_name: String,
    pub layer: LayerKind,
    pub kind: CallFlowNodeKind,
    pub is_unresolved: bool,
}

/// 时序图有序消息步骤。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SequenceMessage {
    pub id: String,
    pub step_order: usize,
    pub from_participant_id: String,
    pub to_participant_id: String,
    pub label: String,
    pub depth: usize,
    pub kind: EdgeKind,
    pub is_recursive: bool,
    pub is_unresolved: bool,
    pub is_noise: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub location: Option<SourceLocation>,
}

/// 按入口生成的调用流程图 + 时序图双模式统一结构。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CallFlowGraph {
    pub selected_entry_ids: Vec<String>,
    pub entry_titles: Vec<String>,
    pub max_depth: usize,
    pub filter_noise: bool,
    pub nodes: Vec<CallFlowNode>,
    pub edges: Vec<CallFlowEdge>,
    pub participants: Vec<SequenceParticipant>,
    pub messages: Vec<SequenceMessage>,
    pub filtered_noise_count: usize,
    pub truncated_cycle_count: usize,
    pub unresolved_count: usize,
}

#[derive(Debug, Clone)]
struct OutgoingStep {
    target_node_id: Option<String>,
    label: String,
    callee_name: String,
    kind: EdgeKind,
    is_noise: bool,
    is_unresolved: bool,
    is_dynamic: bool,
    location: Option<SourceLocation>,
}

/// 按选定入口（支持单选或多选 2~3 个入口）从 `ProjectGraphIR` 构建 1~4 层调用流程图与时序图。
///
/// 核心保障：
/// - 噪声过滤：开启 `filter_noise` 时跳过 `logger.*`/`console.*`、简单 getter/setter 与基础格式化调用；
/// - 防死循环：基于当前调用栈检测递归/循环调用，立即终止并标记 `(递归/循环)`；
/// - 诚实边界：动态反射、回调及未解析外部依赖以虚线节点 `Unresolved` 标注，绝不虚构下文。
pub fn build_call_flow(ir: &ProjectGraphIR, options: &CallFlowOptions) -> CallFlowGraph {
    let max_depth = options.max_depth.clamp(1, 4);
    let filter_noise = options.filter_noise;

    let node_map: HashMap<&str, &GraphNode> =
        ir.nodes.iter().map(|n| (n.id.as_str(), n)).collect();
    let entry_map: HashMap<&str, &EntryPoint> =
        ir.entry_points.iter().map(|e| (e.id.as_str(), e)).collect();

    // 选定入口清单（若传入为空且项目有入口，则默认选中第一个）
    let mut selected_entries: Vec<&EntryPoint> = options
        .entry_ids
        .iter()
        .filter_map(|id| entry_map.get(id.as_str()).copied())
        .collect();
    if selected_entries.is_empty() {
        if let Some(first) = ir.entry_points.first() {
            selected_entries.push(first);
        }
    }

    let outgoing_map = build_outgoing_index(ir, &node_map);

    let mut flow_nodes = Vec::<CallFlowNode>::new();
    let mut flow_node_index = HashMap::<String, usize>::new();
    let mut flow_edges = Vec::<CallFlowEdge>::new();
    let mut edge_seen = HashSet::<(String, String, String, bool)>::new();

    let mut participants = Vec::<SequenceParticipant>::new();
    let mut participant_index = HashMap::<String, usize>::new();
    let mut messages = Vec::<SequenceMessage>::new();

    let mut filtered_noise_count = 0usize;
    let mut truncated_cycle_count = 0usize;
    let mut unresolved_count = 0usize;
    let mut step_counter = 0usize;

    let ensure_flow_node = |flow_nodes: &mut Vec<CallFlowNode>,
                            flow_node_index: &mut HashMap<String, usize>,
                            participants: &mut Vec<SequenceParticipant>,
                            participant_index: &mut HashMap<String, usize>,
                            candidate: CallFlowNode| {
        if let Some(&idx) = flow_node_index.get(&candidate.id) {
            // 保留较浅的深度以便从左到右/自上而下排布清晰
            if candidate.depth < flow_nodes[idx].depth {
                flow_nodes[idx].depth = candidate.depth;
            }
        } else {
            let idx = flow_nodes.len();
            flow_node_index.insert(candidate.id.clone(), idx);
            flow_nodes.push(candidate.clone());
        }

        if !participant_index.contains_key(&candidate.id) {
            let p_idx = participants.len();
            participant_index.insert(candidate.id.clone(), p_idx);
            participants.push(SequenceParticipant {
                id: candidate.id,
                source_node_id: candidate.source_node_id,
                label: candidate.label,
                original_label: candidate.original_label,
                qualified_name: candidate.qualified_name,
                layer: candidate.layer,
                kind: candidate.kind,
                is_unresolved: candidate.is_unresolved,
            });
        }
    };

    for entry in &selected_entries {
        let entry_flow_id = format!("flow_entry_{}", entry.id);
        let badge = entry_method_badge(entry);
        let entry_node = CallFlowNode {
            id: entry_flow_id.clone(),
            source_node_id: Some(entry.node_id.clone()),
            entry_id: Some(entry.id.clone()),
            entry_method: Some(badge.clone()),
            label: entry.name.clone(),
            original_label: entry.route_or_target.clone(),
            qualified_name: entry
                .location
                .symbol_name
                .clone()
                .unwrap_or_else(|| entry.name.clone()),
            kind: CallFlowNodeKind::Entry,
            layer: LayerKind::Presentation,
            depth: 0,
            is_unresolved: false,
            is_noise: false,
            relative_path: Some(entry.location.relative_path.clone()),
            location: Some(entry.location.clone()),
        };

        ensure_flow_node(
            &mut flow_nodes,
            &mut flow_node_index,
            &mut participants,
            &mut participant_index,
            entry_node,
        );

        let Some(root_graph_node) = node_map.get(entry.node_id.as_str()).copied() else {
            continue;
        };

        // Depth 1：入口 -> 控制器/视图/定时任务所属模块
        let root_flow_node = graph_node_to_flow_node(root_graph_node, 1);
        let root_flow_id = root_flow_node.id.clone();
        ensure_flow_node(
            &mut flow_nodes,
            &mut flow_node_index,
            &mut participants,
            &mut participant_index,
            root_flow_node,
        );

        step_counter += 1;
        let trigger_label = entry
            .route_or_target
            .as_deref()
            .map(|r| format!("{badge} {r}"))
            .unwrap_or_else(|| format!("触发 {badge}"));
        if edge_seen.insert((
            entry_flow_id.clone(),
            root_flow_id.clone(),
            trigger_label.clone(),
            false,
        )) {
            let edge_id = format!("fedge_{step_counter:04}");
            flow_edges.push(CallFlowEdge {
                id: edge_id.clone(),
                source: entry_flow_id.clone(),
                target: root_flow_id.clone(),
                label: trigger_label.clone(),
                step_order: step_counter,
                depth: 1,
                kind: match entry.kind {
                    EntryPointKind::HttpApi => EdgeKind::HttpRequest,
                    _ => EdgeKind::Call,
                },
                is_recursive: false,
                is_unresolved: false,
                is_noise: false,
                location: Some(entry.location.clone()),
            });
            messages.push(SequenceMessage {
                id: format!("smsg_{step_counter:04}"),
                step_order: step_counter,
                from_participant_id: entry_flow_id.clone(),
                to_participant_id: root_flow_id.clone(),
                label: trigger_label,
                depth: 1,
                kind: match entry.kind {
                    EntryPointKind::HttpApi => EdgeKind::HttpRequest,
                    _ => EdgeKind::Call,
                },
                is_recursive: false,
                is_unresolved: false,
                is_noise: false,
                location: Some(entry.location.clone()),
            });
        }

        // 若 max_depth == 1，仅展示「入口 -> 处理器/视图」这一层
        if max_depth <= 1 {
            continue;
        }

        // 从 root_graph_node 开始进行带调用栈去重与深度限制的 DFS 追踪（最多追踪到 depth == max_depth）
        let mut active_stack = HashSet::<String>::new();
        active_stack.insert(root_graph_node.id.clone());
        let mut expanded_best_depth = HashMap::<String, usize>::new();

        #[allow(clippy::too_many_arguments)]
        fn dfs_trace(
            curr_node_id: &str,
            curr_depth: usize,
            max_depth: usize,
            filter_noise: bool,
            node_map: &HashMap<&str, &GraphNode>,
            outgoing_map: &BTreeMap<String, Vec<OutgoingStep>>,
            active_stack: &mut HashSet<String>,
            expanded_best_depth: &mut HashMap<String, usize>,
            flow_nodes: &mut Vec<CallFlowNode>,
            flow_node_index: &mut HashMap<String, usize>,
            flow_edges: &mut Vec<CallFlowEdge>,
            edge_seen: &mut HashSet<(String, String, String, bool)>,
            participants: &mut Vec<SequenceParticipant>,
            participant_index: &mut HashMap<String, usize>,
            messages: &mut Vec<SequenceMessage>,
            filtered_noise_count: &mut usize,
            truncated_cycle_count: &mut usize,
            unresolved_count: &mut usize,
            step_counter: &mut usize,
        ) {
            if curr_depth >= max_depth {
                return;
            }
            if let Some(&prev_depth) = expanded_best_depth.get(curr_node_id) {
                if prev_depth <= curr_depth {
                    return;
                }
            }
            expanded_best_depth.insert(curr_node_id.to_string(), curr_depth);

            let Some(steps) = outgoing_map.get(curr_node_id) else {
                return;
            };

            let next_depth = curr_depth + 1;
            for step in steps {
                if filter_noise && step.is_noise {
                    *filtered_noise_count += 1;
                    continue;
                }

                // 情况 1：未解析 / 动态反射 / 外部未展开调用 -> 诚实标注虚线节点，绝不虚构下文
                if step.is_unresolved || step.target_node_id.is_none() {
                    let unresolved_id = format!(
                        "flow_unresolved_{}_{}",
                        curr_node_id,
                        sanitize_id_token(&step.callee_name)
                    );
                    let display_label = if step.is_noise {
                        format!("{} (噪声工具)", step.callee_name)
                    } else if step.is_dynamic {
                        format!("{} (动态/回调边界)", step.callee_name)
                    } else {
                        format!("{} (未解析外部调用)", step.callee_name)
                    };

                    if !flow_node_index.contains_key(&unresolved_id) {
                        *unresolved_count += 1;
                        let u_node = CallFlowNode {
                            id: unresolved_id.clone(),
                            source_node_id: None,
                            entry_id: None,
                            entry_method: None,
                            label: display_label,
                            original_label: Some(step.callee_name.clone()),
                            qualified_name: if step.is_dynamic {
                                "dynamic.unresolved.boundary".to_string()
                            } else {
                                "external.unresolved.call".to_string()
                            },
                            kind: CallFlowNodeKind::Unresolved,
                            layer: LayerKind::Infrastructure,
                            depth: next_depth,
                            is_unresolved: true,
                            is_noise: step.is_noise,
                            relative_path: step
                                .location
                                .as_ref()
                                .map(|l| l.relative_path.clone()),
                            location: step.location.clone(),
                        };
                        let idx = flow_nodes.len();
                        flow_node_index.insert(u_node.id.clone(), idx);
                        flow_nodes.push(u_node.clone());

                        if !participant_index.contains_key(&u_node.id) {
                            let p_idx = participants.len();
                            participant_index.insert(u_node.id.clone(), p_idx);
                            participants.push(SequenceParticipant {
                                id: u_node.id,
                                source_node_id: None,
                                label: u_node.label,
                                original_label: u_node.original_label,
                                qualified_name: u_node.qualified_name,
                                layer: u_node.layer,
                                kind: u_node.kind,
                                is_unresolved: true,
                            });
                        }
                    }

                    let edge_lbl = step.label.clone();
                    if edge_seen.insert((
                        curr_node_id.to_string(),
                        unresolved_id.clone(),
                        edge_lbl.clone(),
                        false,
                    )) {
                        *step_counter += 1;
                        flow_edges.push(CallFlowEdge {
                            id: format!("fedge_{:04}", *step_counter),
                            source: curr_node_id.to_string(),
                            target: unresolved_id.clone(),
                            label: edge_lbl.clone(),
                            step_order: *step_counter,
                            depth: next_depth,
                            kind: step.kind,
                            is_recursive: false,
                            is_unresolved: true,
                            is_noise: step.is_noise,
                            location: step.location.clone(),
                        });
                        messages.push(SequenceMessage {
                            id: format!("smsg_{:04}", *step_counter),
                            step_order: *step_counter,
                            from_participant_id: curr_node_id.to_string(),
                            to_participant_id: unresolved_id,
                            label: edge_lbl,
                            depth: next_depth,
                            kind: step.kind,
                            is_recursive: false,
                            is_unresolved: true,
                            is_noise: step.is_noise,
                            location: step.location.clone(),
                        });
                    }
                    continue;
                }

                // 情况 2：已解析的内部模块 / 基础设施目标节点
                let target_id = step.target_node_id.as_deref().unwrap();
                let Some(target_graph_node) = node_map.get(target_id).copied() else {
                    continue;
                };

                // 检测当前调用栈环路 / 递归 -> 立即截断并标注 `(递归/循环)`
                if active_stack.contains(target_id) {
                    *truncated_cycle_count += 1;
                    let cycle_label = if step.label.contains("递归") || step.label.contains("循环") {
                        step.label.clone()
                    } else {
                        format!("{} (递归/循环)", step.label)
                    };
                    if edge_seen.insert((
                        curr_node_id.to_string(),
                        target_id.to_string(),
                        cycle_label.clone(),
                        true,
                    )) {
                        *step_counter += 1;
                        flow_edges.push(CallFlowEdge {
                            id: format!("fedge_{:04}", *step_counter),
                            source: curr_node_id.to_string(),
                            target: target_id.to_string(),
                            label: cycle_label.clone(),
                            step_order: *step_counter,
                            depth: next_depth,
                            kind: step.kind,
                            is_recursive: true,
                            is_unresolved: false,
                            is_noise: step.is_noise,
                            location: step.location.clone(),
                        });
                        messages.push(SequenceMessage {
                            id: format!("smsg_{:04}", *step_counter),
                            step_order: *step_counter,
                            from_participant_id: curr_node_id.to_string(),
                            to_participant_id: target_id.to_string(),
                            label: cycle_label,
                            depth: next_depth,
                            kind: step.kind,
                            is_recursive: true,
                            is_unresolved: false,
                            is_noise: step.is_noise,
                            location: step.location.clone(),
                        });
                    }
                    continue;
                }

                // 正常向下追踪
                let target_flow_node = graph_node_to_flow_node(target_graph_node, next_depth);
                if let Some(&idx) = flow_node_index.get(&target_flow_node.id) {
                    if target_flow_node.depth < flow_nodes[idx].depth {
                        flow_nodes[idx].depth = target_flow_node.depth;
                    }
                } else {
                    let idx = flow_nodes.len();
                    flow_node_index.insert(target_flow_node.id.clone(), idx);
                    flow_nodes.push(target_flow_node.clone());
                }
                if !participant_index.contains_key(&target_flow_node.id) {
                    let p_idx = participants.len();
                    participant_index.insert(target_flow_node.id.clone(), p_idx);
                    participants.push(SequenceParticipant {
                        id: target_flow_node.id.clone(),
                        source_node_id: target_flow_node.source_node_id.clone(),
                        label: target_flow_node.label.clone(),
                        original_label: target_flow_node.original_label.clone(),
                        qualified_name: target_flow_node.qualified_name.clone(),
                        layer: target_flow_node.layer,
                        kind: target_flow_node.kind,
                        is_unresolved: false,
                    });
                }

                if edge_seen.insert((
                    curr_node_id.to_string(),
                    target_id.to_string(),
                    step.label.clone(),
                    false,
                )) {
                    *step_counter += 1;
                    flow_edges.push(CallFlowEdge {
                        id: format!("fedge_{:04}", *step_counter),
                        source: curr_node_id.to_string(),
                        target: target_id.to_string(),
                        label: step.label.clone(),
                        step_order: *step_counter,
                        depth: next_depth,
                        kind: step.kind,
                        is_recursive: false,
                        is_unresolved: false,
                        is_noise: step.is_noise,
                        location: step.location.clone(),
                    });
                    messages.push(SequenceMessage {
                        id: format!("smsg_{:04}", *step_counter),
                        step_order: *step_counter,
                        from_participant_id: curr_node_id.to_string(),
                        to_participant_id: target_id.to_string(),
                        label: step.label.clone(),
                        depth: next_depth,
                        kind: step.kind,
                        is_recursive: false,
                        is_unresolved: false,
                        is_noise: step.is_noise,
                        location: step.location.clone(),
                    });
                }

                // 基础设施节点作为末端存储/中间件不再继续往下追踪
                if target_graph_node.kind.is_external_middleware() {
                    continue;
                }

                active_stack.insert(target_id.to_string());
                dfs_trace(
                    target_id,
                    next_depth,
                    max_depth,
                    filter_noise,
                    node_map,
                    outgoing_map,
                    active_stack,
                    expanded_best_depth,
                    flow_nodes,
                    flow_node_index,
                    flow_edges,
                    edge_seen,
                    participants,
                    participant_index,
                    messages,
                    filtered_noise_count,
                    truncated_cycle_count,
                    unresolved_count,
                    step_counter,
                );
                active_stack.remove(target_id);
            }
        }

        dfs_trace(
            &root_graph_node.id,
            1,
            max_depth,
            filter_noise,
            &node_map,
            &outgoing_map,
            &mut active_stack,
            &mut expanded_best_depth,
            &mut flow_nodes,
            &mut flow_node_index,
            &mut flow_edges,
            &mut edge_seen,
            &mut participants,
            &mut participant_index,
            &mut messages,
            &mut filtered_noise_count,
            &mut truncated_cycle_count,
            &mut unresolved_count,
            &mut step_counter,
        );
    }

    CallFlowGraph {
        selected_entry_ids: selected_entries.iter().map(|e| e.id.clone()).collect(),
        entry_titles: selected_entries.iter().map(|e| e.name.clone()).collect(),
        max_depth,
        filter_noise,
        nodes: flow_nodes,
        edges: flow_edges,
        participants,
        messages,
        filtered_noise_count,
        truncated_cycle_count,
        unresolved_count,
    }
}

fn build_outgoing_index(
    ir: &ProjectGraphIR,
    node_map: &HashMap<&str, &GraphNode>,
) -> BTreeMap<String, Vec<OutgoingStep>> {
    let mut map = BTreeMap::<String, Vec<OutgoingStep>>::new();
    let mut covered_pairs = HashSet::<(String, String)>::new();

    // 1. 优先消费细粒度 `call_relations`（含真实调用方法名、噪声标记、未解析/动态调用）
    for rel in &ir.call_relations {
        if let Some(tid) = &rel.target_node_id {
            covered_pairs.insert((rel.source_node_id.clone(), tid.clone()));
        }
        let target_is_utility = rel
            .target_node_id
            .as_deref()
            .and_then(|tid| node_map.get(tid))
            .map(|n| n.is_utility)
            .unwrap_or(false);
        let label = rel
            .label
            .clone()
            .unwrap_or_else(|| rel.callee_name.clone());
        map.entry(rel.source_node_id.clone())
            .or_default()
            .push(OutgoingStep {
                target_node_id: rel.target_node_id.clone(),
                label,
                callee_name: rel.callee_name.clone(),
                kind: rel.edge_kind,
                is_noise: rel.is_noise || target_is_utility,
                is_unresolved: rel.is_unresolved,
                is_dynamic: rel.is_dynamic,
                location: Some(rel.location.clone()),
            });
    }

    // 2. 补充 `ir.edges` 中尚未被 `call_relations` 覆盖的依赖边（兼容降级语言与历史 IR）
    for edge in &ir.edges {
        if covered_pairs.contains(&(edge.source.clone(), edge.target.clone())) {
            continue;
        }
        let target_is_utility = node_map
            .get(edge.target.as_str())
            .map(|n| n.is_utility)
            .unwrap_or(false);
        let is_noise = target_is_utility
            || (edge.kind == EdgeKind::Import
                && edge
                    .label
                    .as_deref()
                    .map(|l| l.eq_ignore_ascii_case("import"))
                    .unwrap_or(false)
                && target_is_utility);
        let label = edge.label.clone().unwrap_or_else(|| edge.kind.as_token().to_string());
        map.entry(edge.source.clone())
            .or_default()
            .push(OutgoingStep {
                target_node_id: Some(edge.target.clone()),
                label: label.clone(),
                callee_name: label,
                kind: edge.kind,
                is_noise,
                is_unresolved: false,
                is_dynamic: false,
                location: edge.source_locations.first().cloned(),
            });
    }

    // 排序：真实业务调用/数据访问在前，未解析与噪声在后，保证输出完全确定性
    for steps in map.values_mut() {
        steps.sort_by(|a, b| {
            a.is_noise
                .cmp(&b.is_noise)
                .then_with(|| a.is_unresolved.cmp(&b.is_unresolved))
                .then_with(|| step_kind_rank(a.kind).cmp(&step_kind_rank(b.kind)))
                .then_with(|| {
                    a.location
                        .as_ref()
                        .map(|l| l.start_line)
                        .unwrap_or(usize::MAX)
                        .cmp(
                            &b.location
                                .as_ref()
                                .map(|l| l.start_line)
                                .unwrap_or(usize::MAX),
                        )
                })
                .then_with(|| a.label.cmp(&b.label))
        });
    }

    map
}

fn step_kind_rank(kind: EdgeKind) -> u8 {
    match kind {
        EdgeKind::Call => 0,
        EdgeKind::HttpRequest => 1,
        EdgeKind::DataAccess => 2,
        EdgeKind::DependsOn => 3,
        EdgeKind::Import => 4,
    }
}

fn graph_node_to_flow_node(node: &GraphNode, depth: usize) -> CallFlowNode {
    let kind = if node.kind.is_external_middleware() {
        CallFlowNodeKind::Infrastructure
    } else {
        CallFlowNodeKind::Internal
    };
    CallFlowNode {
        id: node.id.clone(),
        source_node_id: Some(node.id.clone()),
        entry_id: None,
        entry_method: None,
        label: node.label.clone(),
        original_label: node
            .original_label
            .clone()
            .or_else(|| Some(node.qualified_name.clone())),
        qualified_name: node.qualified_name.clone(),
        kind,
        layer: node.layer,
        depth,
        is_unresolved: false,
        is_noise: node.is_utility,
        relative_path: node.relative_path.clone(),
        location: node.source_locations.first().cloned(),
    }
}

fn entry_method_badge(entry: &EntryPoint) -> String {
    if let Some(m) = &entry.method {
        if !m.trim().is_empty() {
            return m.to_ascii_uppercase();
        }
    }
    match entry.kind {
        EntryPointKind::HttpApi => "HTTP".to_string(),
        EntryPointKind::FrontendPage => "PAGE".to_string(),
        EntryPointKind::CliCommand => "CLI".to_string(),
        EntryPointKind::CronJob => "CRON".to_string(),
        EntryPointKind::Main => "MAIN".to_string(),
    }
}

fn sanitize_id_token(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' {
            out.push(ch.to_ascii_lowercase());
        } else {
            out.push('_');
        }
    }
    out.chars().take(36).collect()
}
