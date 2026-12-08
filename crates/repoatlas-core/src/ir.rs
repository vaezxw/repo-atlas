use serde::{Deserialize, Serialize};

/// Graph IR 架构版本，便于前后端与离线导出协议演进。
pub const GRAPH_IR_SCHEMA_VERSION: &str = "1.1.0";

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
    /// 工程详细图谱节点（文件/模块级 + 基础设施节点）。
    pub nodes: Vec<GraphNode>,
    /// 工程详细图谱有向边。
    pub edges: Vec<GraphEdge>,
    /// 汇报精简视图（按二级业务目录聚合收敛为 8~20 核心节点；若项目本身精简可为 None 或同构）。
    #[serde(default)]
    pub compact_graph: Option<CompactGraphView>,
    pub entry_points: Vec<EntryPoint>,
    /// V1.5 业务状态流转图预留扩展位（M1 提取状态枚举与联合类型元数据）。
    pub state_machines: Vec<StateMachine>,
    /// M2 调用链追踪事实明细（含跨文件调用、基础设施/外部调用、噪声调用及动态/未解析边界调用）。
    #[serde(default)]
    pub call_relations: Vec<CallRelation>,
    pub warnings: Vec<String>,
}

/// 汇报精简视图（遵循 PRD 1.4 防“毛线球”与 F3.2 8~20 节点约束）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CompactGraphView {
    pub nodes: Vec<GraphNode>,
    pub edges: Vec<GraphEdge>,
    /// 当二级目录聚合后仍超过 40 个模块而自动按一级目录收敛时为 true。
    #[serde(default)]
    pub collapsed_to_top_level: bool,
    /// 面向汇报用户的可读收敛说明。
    #[serde(default)]
    pub aggregation_note: Option<String>,
}

/// 超大目录热点统计项（PRD F3.1）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryHotspot {
    pub relative_path: String,
    pub file_count: usize,
    pub line_count: usize,
}

/// 未知或未启用深度 AST 解析语言的降级提示项（PRD F2.3）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DegradedLanguageNotice {
    pub language: String,
    pub extensions: Vec<String>,
    pub file_count: usize,
    pub message: String,
}

/// 项目静态分析概览摘要。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSummary {
    pub total_files: usize,
    #[serde(default)]
    pub total_directories: usize,
    pub analyzed_files: usize,
    pub ignored_files: usize,
    pub total_lines: usize,
    pub languages: Vec<LanguageStat>,
    pub frameworks: Vec<String>,
    pub infrastructure: Vec<String>,
    pub circular_dependency_count: usize,
    #[serde(default)]
    pub isolated_module_count: usize,
    #[serde(default)]
    pub hotspot_directories: Vec<DirectoryHotspot>,
    #[serde(default)]
    pub entry_point_count: usize,
    #[serde(default)]
    pub infrastructure_node_count: usize,
    #[serde(default)]
    pub external_endpoint_count: usize,
    #[serde(default)]
    pub degraded_languages: Vec<DegradedLanguageNotice>,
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

impl NodeKind {
    /// 是否属于外部中间件/数据存储/外部服务节点（供前端「显示外部中间件」开关过滤）。
    pub fn is_external_middleware(self) -> bool {
        matches!(
            self,
            NodeKind::Database | NodeKind::Cache | NodeKind::Queue | NodeKind::External
        )
    }
}

/// 图谱节点，ID 严格遵循基于 `projectHash + relativePath + symbolQualifiedName` 的稳定语义 ID。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GraphNode {
    pub id: String,
    pub label: String,
    /// 原始静态提取名称（当用户自定义中文业务名后保留用于小号副标签与恢复默认）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub original_label: Option<String>,
    /// 用户本地持久化的自定义中文业务名（仅存于应用本地数据目录，绝不污染目标仓库）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom_name: Option<String>,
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
    /// 用户本地持久化状态：隐藏节点。
    #[serde(default)]
    pub hidden: bool,
    /// 用户本地持久化状态：折叠子节点。
    #[serde(default)]
    pub collapsed: bool,
    /// 用户本地持久化状态：重点高亮节点。
    #[serde(default)]
    pub highlighted: bool,
}

/// 依赖边语义类型。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash, PartialOrd, Ord)]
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
    /// 按业务目录推导的分组名（供调用流程图左栏按模块分组展示）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub module_group: Option<String>,
    /// 从源码 JSDoc / Docstring / 注释首行提取的中文职责摘要。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub doc_summary: Option<String>,
    pub location: SourceLocation,
}

/// 单条静态调用关系事实（用于 F3.3 按入口构建 1~4 层调用流程图与时序图）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CallRelation {
    pub id: String,
    pub source_node_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_node_id: Option<String>,
    pub callee_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub receiver: Option<String>,
    pub edge_kind: EdgeKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default)]
    pub is_noise: bool,
    #[serde(default)]
    pub is_unresolved: bool,
    #[serde(default)]
    pub is_dynamic: bool,
    pub location: SourceLocation,
}

/// V1.5 预留：业务状态机模型（M1 负责提取状态枚举与联合类型元数据）。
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

/// 发现台：单个项目的语言占比项（浅层文件计数，不运行 AST）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LanguageShare {
    pub language: String,
    pub file_count: usize,
    pub percentage: u8,
}

/// 发现台：单项目资产元数据卡片（PRD F1.1 / F1.2 / F1.4）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredProject {
    pub id: String,
    pub name: String,
    pub root_path: String,
    pub canonical_path: String,
    pub relative_path: String,
    pub markers: Vec<String>,
    pub is_monorepo: bool,
    pub is_monorepo_child: bool,
    pub git_branch: Option<String>,
    pub git_remote_url: Option<String>,
    pub is_duplicate_copy: bool,
    pub duplicate_group_key: Option<String>,
    pub file_count: usize,
    pub languages: Vec<LanguageShare>,
    pub frameworks: Vec<String>,
    pub infrastructure: Vec<String>,
    #[serde(default)]
    pub has_cache: bool,
    #[serde(default)]
    pub last_analyzed_at: Option<String>,
}

/// 发现台：父目录批量扫描返回结果。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveryResult {
    pub parent_path: String,
    pub projects: Vec<DiscoveredProject>,
    pub elapsed_ms: u64,
    pub deduplicated_junctions: usize,
    pub cancelled: bool,
    pub warnings: Vec<String>,
}
