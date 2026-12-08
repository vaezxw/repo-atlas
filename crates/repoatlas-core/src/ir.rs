use serde::{Deserialize, Serialize};

/// Graph IR 架构版本，便于前后端与离线导出协议演进。
pub const GRAPH_IR_SCHEMA_VERSION: &str = "1.0.0";

/// 统一图谱中间模型（Project Graph IR），完全与具体源语言及桌面端框架解耦。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectGraphIR {
    pub schema_version: String,
    pub project_id: String,
    pub project_name: String,
    pub root_path: String,
    pub generated_at: String,
    pub summary: ProjectSummary,
    pub layers: Vec<ArchitectureLayer>,
    pub nodes: Vec<GraphNode>,
    pub edges: Vec<GraphEdge>,
    pub entry_points: Vec<EntryPoint>,
    /// V1.5 业务状态流转图预留扩展位
    pub state_machines: Vec<StateMachine>,
    pub warnings: Vec<String>,
}

/// 项目静态分析概览摘要。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSummary {
    pub total_files: usize,
    pub analyzed_files: usize,
    pub ignored_files: usize,
    pub total_lines: usize,
    pub languages: Vec<LanguageStat>,
    pub frameworks: Vec<String>,
    pub infrastructure: Vec<String>,
    pub circular_dependency_count: usize,
}

/// 语言文件与代码行统计。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LanguageStat {
    pub language: String,
    pub file_count: usize,
    pub line_count: usize,
}

/// RepoAtlas 标准 4 层架构泳道枚举。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
pub enum LayerKind {
    /// 交互接入层（UI 页面、组件、CLI）
    Presentation,
    /// 接口与路由层（Controller、Router、API Gateway、Handler）
    Interface,
    /// 核心业务与引擎层（Service、Domain、Engine、Store）
    Business,
    /// 数据与基础设施层（Repository、DAO/ORM、DB、Redis、MQ、外部服务）
    Infrastructure,
}

impl LayerKind {
    pub fn id(self) -> &'static str {
        match self {
            LayerKind::Presentation => "layer_presentation",
            LayerKind::Interface => "layer_interface",
            LayerKind::Business => "layer_business",
            LayerKind::Infrastructure => "layer_infrastructure",
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            LayerKind::Presentation => "交互接入层",
            LayerKind::Interface => "接口与路由层",
            LayerKind::Business => "核心业务与引擎层",
            LayerKind::Infrastructure => "数据与基础设施层",
        }
    }

    pub fn description(self) -> &'static str {
        match self {
            LayerKind::Presentation => "页面视图、交互组件与终端入口",
            LayerKind::Interface => "HTTP 路由、控制器、网关与协议适配",
            LayerKind::Business => "核心领域逻辑、编排引擎与状态服务",
            LayerKind::Infrastructure => "持久化仓储、数据库、缓存、队列与外部集成",
        }
    }

    pub fn order(self) -> u8 {
        match self {
            LayerKind::Presentation => 0,
            LayerKind::Interface => 1,
            LayerKind::Business => 2,
            LayerKind::Infrastructure => 3,
        }
    }

    pub fn all() -> [LayerKind; 4] {
        [
            LayerKind::Presentation,
            LayerKind::Interface,
            LayerKind::Business,
            LayerKind::Infrastructure,
        ]
    }
}

/// 标准架构分层定义。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ArchitectureLayer {
    pub id: String,
    pub kind: LayerKind,
    pub name: String,
    pub description: String,
    pub order: u8,
}

impl ArchitectureLayer {
    pub fn defaults() -> Vec<Self> {
        LayerKind::all()
            .into_iter()
            .map(|kind| Self {
                id: kind.id().to_string(),
                kind,
                name: kind.display_name().to_string(),
                description: kind.description().to_string(),
                order: kind.order(),
            })
            .collect()
    }
}

/// 节点语义类型。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub enum NodeKind {
    Module,
    File,
    Service,
    Controller,
    Component,
    Database,
    Cache,
    Queue,
    External,
}

/// 图谱节点，ID 严格遵循基于 `projectHash + relativePath + symbolQualifiedName` 的稳定语义 ID。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GraphNode {
    pub id: String,
    pub label: String,
    pub qualified_name: String,
    pub kind: NodeKind,
    pub layer: LayerKind,
    pub language: Option<String>,
    pub relative_path: Option<String>,
    pub file_count: usize,
    pub line_count: usize,
    pub summary: Option<String>,
    pub source_locations: Vec<SourceLocation>,
    pub tags: Vec<String>,
    pub is_utility: bool,
}

/// 依赖边语义类型。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub enum EdgeKind {
    Import,
    Call,
    DataAccess,
    HttpRequest,
    DependsOn,
}

impl EdgeKind {
    pub fn as_token(self) -> &'static str {
        match self {
            EdgeKind::Import => "import",
            EdgeKind::Call => "call",
            EdgeKind::DataAccess => "data_access",
            EdgeKind::HttpRequest => "http_request",
            EdgeKind::DependsOn => "depends_on",
        }
    }
}

/// 图谱有向边。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GraphEdge {
    pub id: String,
    pub source: String,
    pub target: String,
    pub kind: EdgeKind,
    pub label: Option<String>,
    pub weight: usize,
    pub is_circular: bool,
    pub source_locations: Vec<SourceLocation>,
}

/// 入口点类型。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub enum EntryPointKind {
    HttpApi,
    FrontendPage,
    CliCommand,
    CronJob,
    Main,
}

/// 对外暴露入口点（HTTP 接口、前端页面、CLI、定时任务等）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EntryPoint {
    pub id: String,
    pub name: String,
    pub kind: EntryPointKind,
    pub method: Option<String>,
    pub route_or_target: Option<String>,
    pub node_id: String,
    pub location: SourceLocation,
}

/// V1.5 预留：业务状态机模型。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StateMachine {
    pub id: String,
    pub name: String,
    pub states: Vec<String>,
    pub transitions: Vec<StateTransition>,
    pub source_location: SourceLocation,
}

/// V1.5 预留：状态迁移边。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StateTransition {
    pub from: String,
    pub to: String,
    pub trigger: String,
    pub location: Option<SourceLocation>,
}

/// 源码可溯源锚点（仅用于跳转定位，绝不参与稳定节点 ID 计算）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SourceLocation {
    pub relative_path: String,
    pub start_line: usize,
    pub end_line: usize,
    pub symbol_name: Option<String>,
}
