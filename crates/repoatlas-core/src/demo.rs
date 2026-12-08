use std::path::Path;

use crate::ir::{
    ArchitectureLayer, DirectoryHotspot, EdgeKind, EntryPoint, EntryPointKind, GraphEdge,
    GraphNode, LanguageStat, LayerKind, NodeKind, ProjectGraphIR, ProjectSummary, SourceLocation,
    StateMachine, StateTransition, GRAPH_IR_SCHEMA_VERSION,
};
use crate::stable_id::{compute_project_hash, stable_edge_id, stable_entry_id, stable_node_id};

/// 构建内置演示用 `ProjectGraphIR`（严格控制在 10 个核心聚合节点，遵循 8~20 防毛线球红线）。
pub fn build_demo_graph_ir() -> ProjectGraphIR {
    let project_hash = compute_project_hash(Path::new("/demo/order-platform"));

    let make_node = |rel_path: &str,
                     qualified: &str,
                     label: &str,
                     kind: NodeKind,
                     layer: LayerKind,
                     lang: Option<&str>,
                     file_count: usize,
                     line_count: usize,
                     summary: &str,
                     is_utility: bool| {
        GraphNode {
            id: stable_node_id(&project_hash, rel_path, qualified),
            label: label.to_string(),
            qualified_name: qualified.to_string(),
            kind,
            layer,
            language: lang.map(ToString::to_string),
            relative_path: Some(rel_path.to_string()),
            file_count,
            line_count,
            summary: Some(summary.to_string()),
            source_locations: vec![SourceLocation {
                relative_path: rel_path.to_string(),
                start_line: 1,
                end_line: line_count.max(1),
                symbol_name: Some(qualified.to_string()),
            }],
            tags: lang.map(|l| vec![l.to_string()]).unwrap_or_default(),
            is_utility,
        }
    };

    let n_web = make_node(
        "apps/web/src/pages/OrderWorkbench.tsx",
        "apps.web.pages.OrderWorkbench",
        "订单工作台 Web",
        NodeKind::Component,
        LayerKind::Presentation,
        Some("TypeScript"),
        18,
        2460,
        "React 订单创建、支付追踪与售后运营前端主界面",
        false,
    );
    let n_admin = make_node(
        "apps/admin/src/views/Dashboard.tsx",
        "apps.admin.views.Dashboard",
        "运营监控大屏",
        NodeKind::Component,
        LayerKind::Presentation,
        Some("TypeScript"),
        9,
        1180,
        "面向运维与产品团队的实时履约指标看板",
        false,
    );
    let n_gateway = make_node(
        "services/gateway/src/routes/api.ts",
        "services.gateway.routes.api",
        "API 聚合网关",
        NodeKind::Controller,
        LayerKind::Interface,
        Some("TypeScript"),
        12,
        1640,
        "统一鉴权、限流与 REST/GraphQL 请求转发层",
        false,
    );
    let n_webhook = make_node(
        "services/gateway/src/routes/paymentWebhook.ts",
        "services.gateway.routes.paymentWebhook",
        "支付回调接口",
        NodeKind::Controller,
        LayerKind::Interface,
        Some("TypeScript"),
        4,
        520,
        "接收第三方支付渠道异步回调并验签落单",
        false,
    );
    let n_order_svc = make_node(
        "services/core/order/order_service.py",
        "services.core.order.order_service",
        "订单核心引擎",
        NodeKind::Service,
        LayerKind::Business,
        Some("Python"),
        14,
        2890,
        "订单状态机编排、价格核验与履约触发核心服务",
        false,
    );
    let n_inventory_svc = make_node(
        "services/core/inventory/stock_service.py",
        "services.core.inventory.stock_service",
        "库存预占服务",
        NodeKind::Service,
        LayerKind::Business,
        Some("Python"),
        8,
        1420,
        "SKU 库存锁定、释放与超卖防重控制",
        false,
    );
    let n_utils = make_node(
        "packages/shared/src/utils/formatters.ts",
        "packages.shared.utils.formatters",
        "通用工具包 (utils)",
        NodeKind::Module,
        LayerKind::Business,
        Some("TypeScript"),
        11,
        680,
        "金额格式化、日期处理与通用校验工具集",
        true,
    );
    let n_repo = make_node(
        "services/infra/db/order_repository.py",
        "services.infra.db.order_repository",
        "订单仓储 DAO",
        NodeKind::Database,
        LayerKind::Infrastructure,
        Some("Python"),
        7,
        960,
        "SQLAlchemy 持久化仓储与事务隔离访问层",
        false,
    );
    let n_pg = make_node(
        "infra/docker-compose.yml#postgres",
        "infra.postgres.order_db",
        "PostgreSQL 主库",
        NodeKind::Database,
        LayerKind::Infrastructure,
        None,
        1,
        120,
        "核心订单与库存事务关系型数据库",
        false,
    );
    let n_redis = make_node(
        "infra/docker-compose.yml#redis",
        "infra.redis.lock_cache",
        "Redis 分布式锁",
        NodeKind::Cache,
        LayerKind::Infrastructure,
        None,
        1,
        80,
        "热点商品库存缓存与幂等防重分布式锁",
        false,
    );

    let make_edge = |src: &GraphNode,
                     dst: &GraphNode,
                     kind: EdgeKind,
                     label: &str,
                     weight: usize,
                     is_circular: bool| {
        GraphEdge {
            id: stable_edge_id(&src.id, &dst.id, kind),
            source: src.id.clone(),
            target: dst.id.clone(),
            kind,
            label: Some(label.to_string()),
            weight,
            is_circular,
            source_locations: src.source_locations.clone(),
        }
    };

    let edges = vec![
        make_edge(&n_web, &n_gateway, EdgeKind::HttpRequest, "POST /api/orders", 6, false),
        make_edge(&n_admin, &n_gateway, EdgeKind::HttpRequest, "GET /api/metrics", 4, false),
        make_edge(&n_gateway, &n_order_svc, EdgeKind::Call, "创建/查询订单", 5, false),
        make_edge(&n_webhook, &n_order_svc, EdgeKind::Call, "支付状态确认", 2, false),
        make_edge(&n_order_svc, &n_inventory_svc, EdgeKind::Call, "锁定库存", 3, true),
        make_edge(&n_inventory_svc, &n_order_svc, EdgeKind::Call, "库存异常回滚", 1, true),
        make_edge(&n_web, &n_utils, EdgeKind::Import, "import", 4, false),
        make_edge(&n_gateway, &n_utils, EdgeKind::Import, "import", 3, false),
        make_edge(&n_order_svc, &n_repo, EdgeKind::DataAccess, "事务落库", 5, false),
        make_edge(&n_inventory_svc, &n_redis, EdgeKind::DataAccess, "SETNX 锁", 4, false),
        make_edge(&n_repo, &n_pg, EdgeKind::DataAccess, "SQL CRUD", 8, false),
        make_edge(&n_gateway, &n_redis, EdgeKind::DataAccess, "令牌桶限流", 2, false),
    ];

    let entry_points = vec![
        EntryPoint {
            id: stable_entry_id(
                &project_hash,
                "services/gateway/src/routes/api.ts",
                "http.post./api/orders",
            ),
            name: "POST /api/orders · 创建交易订单".to_string(),
            kind: EntryPointKind::HttpApi,
            method: Some("POST".to_string()),
            route_or_target: Some("/api/orders".to_string()),
            node_id: n_gateway.id.clone(),
            location: SourceLocation {
                relative_path: "services/gateway/src/routes/api.ts".to_string(),
                start_line: 42,
                end_line: 88,
                symbol_name: Some("createOrderHandler".to_string()),
            },
        },
        EntryPoint {
            id: stable_entry_id(
                &project_hash,
                "services/gateway/src/routes/paymentWebhook.ts",
                "http.post./webhooks/payment",
            ),
            name: "POST /webhooks/payment · 支付回调验签".to_string(),
            kind: EntryPointKind::HttpApi,
            method: Some("POST".to_string()),
            route_or_target: Some("/webhooks/payment".to_string()),
            node_id: n_webhook.id.clone(),
            location: SourceLocation {
                relative_path: "services/gateway/src/routes/paymentWebhook.ts".to_string(),
                start_line: 19,
                end_line: 64,
                symbol_name: Some("handlePaymentCallback".to_string()),
            },
        },
        EntryPoint {
            id: stable_entry_id(
                &project_hash,
                "apps/web/src/pages/OrderWorkbench.tsx",
                "page.OrderWorkbench",
            ),
            name: "PAGE /orders · 订单工作台页面".to_string(),
            kind: EntryPointKind::FrontendPage,
            method: Some("PAGE".to_string()),
            route_or_target: Some("/orders".to_string()),
            node_id: n_web.id.clone(),
            location: SourceLocation {
                relative_path: "apps/web/src/pages/OrderWorkbench.tsx".to_string(),
                start_line: 15,
                end_line: 140,
                symbol_name: Some("OrderWorkbench".to_string()),
            },
        },
    ];

    let state_machines = vec![StateMachine {
        id: stable_node_id(
            &project_hash,
            "services/core/order/order_service.py",
            "OrderStatus",
        ),
        name: "OrderStatus".to_string(),
        states: vec![
            "CREATED".to_string(),
            "PAID".to_string(),
            "FULFILLED".to_string(),
            "CANCELLED".to_string(),
        ],
        transitions: vec![
            StateTransition {
                from: "CREATED".to_string(),
                to: "PAID".to_string(),
                trigger: "confirm_payment".to_string(),
                location: None,
            },
            StateTransition {
                from: "PAID".to_string(),
                to: "FULFILLED".to_string(),
                trigger: "dispatch_order".to_string(),
                location: None,
            },
        ],
        source_location: SourceLocation {
            relative_path: "services/core/order/order_service.py".to_string(),
            start_line: 12,
            end_line: 24,
            symbol_name: Some("OrderStatus".to_string()),
        },
    }];

    ProjectGraphIR {
        schema_version: GRAPH_IR_SCHEMA_VERSION.to_string(),
        project_id: project_hash,
        project_name: "order-platform-demo".to_string(),
        root_path: "E:/demo/order-platform-demo".to_string(),
        generated_at: "2026-12-08T16:00:00+08:00".to_string(),
        summary: ProjectSummary {
            total_files: 112,
            total_directories: 24,
            analyzed_files: 85,
            ignored_files: 27,
            total_lines: 11430,
            languages: vec![
                LanguageStat {
                    language: "TypeScript".to_string(),
                    file_count: 54,
                    line_count: 6480,
                },
                LanguageStat {
                    language: "Python".to_string(),
                    file_count: 29,
                    line_count: 4750,
                },
                LanguageStat {
                    language: "YAML / SQL".to_string(),
                    file_count: 2,
                    line_count: 200,
                },
            ],
            frameworks: vec![
                "React".to_string(),
                "Express".to_string(),
                "FastAPI".to_string(),
                "SQLAlchemy".to_string(),
            ],
            infrastructure: vec![
                "PostgreSQL".to_string(),
                "Redis".to_string(),
                "Docker".to_string(),
            ],
            circular_dependency_count: 2,
            isolated_module_count: 0,
            hotspot_directories: vec![
                DirectoryHotspot {
                    relative_path: "services/core/order".to_string(),
                    file_count: 14,
                    line_count: 2890,
                },
                DirectoryHotspot {
                    relative_path: "apps/web/src/pages".to_string(),
                    file_count: 18,
                    line_count: 2460,
                },
                DirectoryHotspot {
                    relative_path: "services/gateway/src/routes".to_string(),
                    file_count: 16,
                    line_count: 2160,
                },
                DirectoryHotspot {
                    relative_path: "services/core/inventory".to_string(),
                    file_count: 8,
                    line_count: 1420,
                },
                DirectoryHotspot {
                    relative_path: "apps/admin/src/views".to_string(),
                    file_count: 9,
                    line_count: 1180,
                },
            ],
            entry_point_count: entry_points.len(),
            infrastructure_node_count: 2,
            external_endpoint_count: 1,
            degraded_languages: vec![],
        },
        layers: ArchitectureLayer::defaults(),
        nodes: vec![
            n_web,
            n_admin,
            n_gateway,
            n_webhook,
            n_order_svc,
            n_inventory_svc,
            n_utils,
            n_repo,
            n_pg,
            n_redis,
        ],
        edges,
        compact_graph: None,
        entry_points,
        state_machines,
        warnings: vec![],
    }
}
