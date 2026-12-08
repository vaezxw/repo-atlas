use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::ir::{GraphNode, ProjectGraphIR};

/// 单节点的本地用户微调记录（F4.3：30 秒汇报微调持久化）。
///
/// 绝对红线：该结构仅允许保存在应用本地数据目录（如 `%LOCALAPPDATA%/.../annotations/<projectHash>.json`），
/// 严禁写入被扫描的目标代码项目目录！
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NodeAnnotation {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom_name: Option<String>,
    #[serde(default)]
    pub hidden: bool,
    #[serde(default)]
    pub collapsed: bool,
    #[serde(default)]
    pub highlighted: bool,
}

impl NodeAnnotation {
    pub fn is_empty(&self) -> bool {
        self.custom_name
            .as_deref()
            .map(|s| s.trim().is_empty())
            .unwrap_or(true)
            && !self.hidden
            && !self.collapsed
            && !self.highlighted
    }
}

/// 单节点局部增量补丁（用于双击改名、右键菜单隐藏/折叠/高亮等原子更新）。
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NodeAnnotationPatch {
    /// `Some("新中文名")` 设置自定义名；`Some("")`（空白字符串）恢复原英文名；`None` 保持不变。
    #[serde(default)]
    pub custom_name: Option<String>,
    #[serde(default)]
    pub hidden: Option<bool>,
    #[serde(default)]
    pub collapsed: Option<bool>,
    #[serde(default)]
    pub highlighted: Option<bool>,
}

/// 按项目稳定哈希索引的本地微调集合。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectAnnotations {
    pub project_id: String,
    pub updated_at: String,
    #[serde(default)]
    pub nodes: BTreeMap<String, NodeAnnotation>,
}

impl ProjectAnnotations {
    pub fn empty(project_id: impl Into<String>) -> Self {
        Self {
            project_id: project_id.into(),
            updated_at: current_timestamp(),
            nodes: BTreeMap::new(),
        }
    }
}

/// 计算单个项目的本地微调文件路径（位于应用本地数据目录 `storage_dir/annotations/<project_id>.json`）。
pub fn annotation_file_path(storage_dir: &Path, project_id: &str) -> PathBuf {
    let safe_id: String = project_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .collect();
    let file_stem = if safe_id.is_empty() {
        "unknown_project".to_string()
    } else {
        safe_id
    };
    storage_dir
        .join("annotations")
        .join(format!("{file_stem}.json"))
}

/// 从应用本地数据目录加载项目微调记录；不存在或损坏时安全回退为空集合。
pub fn load_project_annotations(storage_dir: &Path, project_id: &str) -> ProjectAnnotations {
    let path = annotation_file_path(storage_dir, project_id);
    let Ok(raw) = fs::read_to_string(&path) else {
        return ProjectAnnotations::empty(project_id);
    };
    serde_json::from_str::<ProjectAnnotations>(&raw)
        .unwrap_or_else(|_| ProjectAnnotations::empty(project_id))
}

/// 将项目微调记录原子持久化至应用本地数据目录。
pub fn save_project_annotations(
    storage_dir: &Path,
    annotations: &ProjectAnnotations,
) -> io::Result<PathBuf> {
    let path = annotation_file_path(storage_dir, &annotations.project_id);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let json = serde_json::to_string_pretty(annotations)
        .map_err(|err| io::Error::new(io::ErrorKind::InvalidData, err))?;
    fs::write(&path, json)?;
    Ok(path)
}

/// 增量更新单个稳定 Node ID 的微调状态并写回应用本地数据目录。
pub fn upsert_node_annotation(
    storage_dir: &Path,
    project_id: &str,
    node_id: &str,
    patch: &NodeAnnotationPatch,
) -> io::Result<ProjectAnnotations> {
    let mut annotations = load_project_annotations(storage_dir, project_id);
    let mut current = annotations
        .nodes
        .get(node_id)
        .cloned()
        .unwrap_or_default();

    if let Some(next_name) = &patch.custom_name {
        let trimmed = next_name.trim();
        current.custom_name = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        };
    }
    if let Some(hidden) = patch.hidden {
        current.hidden = hidden;
    }
    if let Some(collapsed) = patch.collapsed {
        current.collapsed = collapsed;
    }
    if let Some(highlighted) = patch.highlighted {
        current.highlighted = highlighted;
    }

    if current.is_empty() {
        annotations.nodes.remove(node_id);
    } else {
        annotations.nodes.insert(node_id.to_string(), current);
    }
    annotations.updated_at = current_timestamp();
    save_project_annotations(storage_dir, &annotations)?;
    Ok(annotations)
}

/// 恢复指定或全部已隐藏节点（同步持久化）。
pub fn restore_hidden_annotations(
    storage_dir: &Path,
    project_id: &str,
    node_ids: Option<&[String]>,
) -> io::Result<ProjectAnnotations> {
    let mut annotations = load_project_annotations(storage_dir, project_id);
    let mut to_remove = Vec::<String>::new();

    for (id, ann) in annotations.nodes.iter_mut() {
        let should_restore = match node_ids {
            Some(list) => list.iter().any(|target| target == id),
            None => true,
        };
        if should_restore {
            ann.hidden = false;
            if ann.is_empty() {
                to_remove.push(id.clone());
            }
        }
    }
    for id in to_remove {
        annotations.nodes.remove(&id);
    }

    annotations.updated_at = current_timestamp();
    save_project_annotations(storage_dir, &annotations)?;
    Ok(annotations)
}

/// 将应用本地持久化微调按稳定语义 Node ID 自动合并到 `ProjectGraphIR`（覆盖详细视图与精简视图）。
pub fn apply_annotations_to_ir(ir: &mut ProjectGraphIR, annotations: &ProjectAnnotations) {
    for node in &mut ir.nodes {
        apply_node_annotation(node, annotations.nodes.get(&node.id));
    }
    if let Some(compact) = ir.compact_graph.as_mut() {
        for node in &mut compact.nodes {
            apply_node_annotation(node, annotations.nodes.get(&node.id));
        }
    }
}

fn apply_node_annotation(node: &mut GraphNode, ann: Option<&NodeAnnotation>) {
    let base_label = node
        .original_label
        .clone()
        .unwrap_or_else(|| node.label.clone());
    node.original_label = Some(base_label.clone());

    match ann {
        Some(a) => {
            let trimmed = a
                .custom_name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string);
            node.custom_name = trimmed.clone();
            node.label = trimmed.unwrap_or(base_label);
            node.hidden = a.hidden;
            node.collapsed = a.collapsed;
            node.highlighted = a.highlighted;
        }
        None => {
            node.custom_name = None;
            node.label = base_label;
            node.hidden = false;
            node.collapsed = false;
            node.highlighted = false;
        }
    }
}

fn current_timestamp() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format!("unix:{secs}")
}
