pub mod aggregator;
pub mod annotations;
pub mod demo;
pub mod discovery;
pub mod flow;
pub mod infra;
pub mod ir;
pub mod parser;
pub mod scanner;
pub mod source_trace;
pub mod stable_id;
pub mod tsconfig;

pub use annotations::{
    annotation_file_path, apply_annotations_to_ir, load_project_annotations,
    restore_hidden_annotations, save_project_annotations, upsert_node_annotation, NodeAnnotation,
    NodeAnnotationPatch, ProjectAnnotations,
};
pub use demo::build_demo_graph_ir;
pub use discovery::{
    classify_extension_language, detect_lightweight_stack, detect_root_markers, discover_projects,
    inspect_single_project, is_monorepo_root, DiscoveryOptions,
};
pub use flow::{
    build_call_flow, CallFlowEdge, CallFlowGraph, CallFlowNode, CallFlowNodeKind, CallFlowOptions,
    SequenceMessage, SequenceParticipant,
};
pub use infra::{InfraCategory, InfraScanner};
pub use ir::{
    ArchitectureLayer, CallRelation, CompactGraphView, DegradedLanguageNotice, DirectoryHotspot,
    DiscoveredProject, DiscoveryResult, EdgeKind, EntryPoint, EntryPointKind, GraphEdge, GraphNode,
    LanguageShare, LanguageStat, LayerKind, NodeKind, ProjectGraphIR, ProjectSummary,
    SourceLocation, StateMachine, StateTransition, GRAPH_IR_SCHEMA_VERSION,
};
pub use parser::{is_dynamic_callee, is_noise_callee, parse_source_file, ParsedFileFacts, SourceLanguage};
pub use scanner::{scan_project, scan_project_with_options, ScanError, ScanOptions};
pub use source_trace::{
    build_source_trace_detail, resolve_safe_source_path, SourceLocationDetail, SourceTraceDetail,
    TraceEdgeSummary,
};
pub use stable_id::{
    clean_display_path, compute_project_hash, normalize_relative_path, normalize_root_path,
    stable_edge_id, stable_entry_id, stable_node_id,
};
pub use tsconfig::TsConfigResolver;

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::AtomicBool;
    use std::sync::Arc;
    use std::time::{SystemTime, UNIX_EPOCH};

    use super::*;

    fn create_temp_project_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system clock")
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("repoatlas_test_{tag}_{nanos}"));
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    fn graph_ir_roundtrip_serde_json() {
        let ir = build_demo_graph_ir();
        let json = serde_json::to_string_pretty(&ir).expect("serialize ProjectGraphIR");
        let parsed: ProjectGraphIR =
            serde_json::from_str(&json).expect("deserialize ProjectGraphIR");
        assert_eq!(ir, parsed);
        assert_eq!(parsed.layers.len(), 4);
        assert!(json.contains("\"schemaVersion\""));
        assert!(json.contains("\"entryPoints\""));
        assert!(json.contains("\"stateMachines\""));
        assert!(json.contains("\"hotspotDirectories\""));
    }

    #[test]
    fn stable_node_id_is_deterministic_and_path_separator_agnostic() {
        let hash = compute_project_hash(Path::new("E:\\projects\\demo-app"));
        let id_unix = stable_node_id(&hash, "src/services/order.ts", "src.services.order");
        let id_win = stable_node_id(&hash, ".\\src\\services\\order.ts", "src.services.order");
        let id_again = stable_node_id(&hash, "./src/services/order.ts", "src.services.order");

        assert_eq!(id_unix, id_win);
        assert_eq!(id_unix, id_again);
        assert!(id_unix.starts_with("node_"));
        assert_eq!(id_unix.len(), "node_".len() + 16);

        let other = stable_node_id(&hash, "src/services/order.ts", "src.services.billing");
        assert_ne!(id_unix, other);
    }

    #[test]
    fn stable_node_id_survives_line_number_shifts_across_rescans() {
        let dir = create_temp_project_dir("line_shift");
        let api_dir = dir.join("src").join("api");
        fs::create_dir_all(&api_dir).unwrap();
        let file = api_dir.join("orders.ts");

        fs::write(&file, "export function createOrder() { return true; }\n").unwrap();
        let first_scan = scan_project(&dir).expect("first scan");

        fs::write(
            &file,
            "// header\n\n\n\n\n// shifted lines\nexport function createOrder() {\n  return true;\n}\n",
        )
        .unwrap();
        let second_scan = scan_project(&dir).expect("second scan");

        assert_eq!(first_scan.nodes.len(), 1);
        assert_eq!(second_scan.nodes.len(), 1);
        assert_eq!(first_scan.nodes[0].id, second_scan.nodes[0].id);
        assert_ne!(
            first_scan.nodes[0].line_count,
            second_scan.nodes[0].line_count
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn scan_project_respects_gitignore_blacklist_size_and_non_utf8() {
        let dir = create_temp_project_dir("gitignore_and_bounds");

        // .gitignore 忽略规则（无 .git 目录也必须生效）
        fs::write(dir.join(".gitignore"), "secret_dir/\nignored_file.ts\n").unwrap();
        fs::create_dir_all(dir.join("secret_dir")).unwrap();
        fs::write(
            dir.join("secret_dir/hidden.ts"),
            "export const secret = 1;\n",
        )
        .unwrap();
        fs::write(dir.join("ignored_file.ts"), "export const x = 1;\n").unwrap();

        // 强过滤黑名单目录
        for ignored in [".git", "node_modules/fake-pkg", "dist", "target/debug", ".venv"] {
            let p = dir.join(ignored);
            fs::create_dir_all(&p).unwrap();
            fs::write(p.join("ignored.ts"), "export const ignored = 1;\n").unwrap();
        }

        // 压缩/生成文件 & 超大文件 (> 1MB) & 非 UTF-8 文件
        fs::create_dir_all(dir.join("src")).unwrap();
        fs::write(dir.join("src/app.min.js"), "console.log(1);\n").unwrap();
        fs::write(dir.join("src/schema.generated.ts"), "export const g = 1;\n").unwrap();
        let huge = "a".repeat(1024 * 1024 + 128);
        fs::write(dir.join("src/huge.ts"), huge).unwrap();
        fs::write(dir.join("src/bad_encoding.ts"), vec![0xff, 0xfe, 0x00, 0x80]).unwrap();

        // 唯一合法业务源码
        fs::write(
            dir.join("src/main.ts"),
            "// 主业务入口\nexport function bootstrap() { return 42; }\n",
        )
        .unwrap();

        let ir = scan_project(&dir).expect("scan with boundaries");
        assert_eq!(ir.summary.analyzed_files, 1, "nodes = {:?}", ir.nodes);
        assert!(ir.summary.ignored_files >= 4);
        assert!(ir.warnings.iter().any(|w| w.contains("超过 1MB")));
        assert!(ir.warnings.iter().any(|w| w.contains("非 UTF-8")));
        assert!(ir
            .nodes
            .iter()
            .all(|n| n.relative_path.as_deref() == Some("src/main.ts")));
        // 绝对红线：严禁向被扫描项目目录写入 .repoatlas
        assert!(!dir.join(".repoatlas").exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn scan_project_resolves_tsconfig_paths_nestjs_routes_calls_http_and_infra() {
        let dir = create_temp_project_dir("ts_deep_ast");

        // tsconfig.json (含 JSONC 注释与尾逗号)
        fs::write(
            dir.join("tsconfig.json"),
            r#"{
  // 路径别名配置
  "compilerOptions": {
    "baseUrl": ".",
    "paths": {
      "@/*": ["src/*"],
    },
  },
}"#,
        )
        .unwrap();

        // 基础设施配置：docker-compose.yml + prisma/schema.prisma
        fs::write(
            dir.join("docker-compose.yml"),
            "services:\n  db:\n    image: postgres:16\n  cache:\n    image: redis:7-alpine\n  mq:\n    image: rabbitmq:3-management\n",
        )
        .unwrap();
        fs::create_dir_all(dir.join("prisma")).unwrap();
        fs::write(
            dir.join("prisma/schema.prisma"),
            "datasource db {\n  provider = \"postgresql\"\n}\nmodel Order {\n  id Int @id\n}\n",
        )
        .unwrap();

        fs::create_dir_all(dir.join("src/pages")).unwrap();
        fs::create_dir_all(dir.join("src/controllers")).unwrap();
        fs::create_dir_all(dir.join("src/services")).unwrap();
        fs::create_dir_all(dir.join("src/db")).unwrap();

        // React 页面 + axios 外部请求 + 别名导入
        fs::write(
            dir.join("src/pages/OrderPage.tsx"),
            "// 订单前端主页面\nimport axios from 'axios';\nimport { OrderController } from '@/controllers/orderController';\nexport function OrderPage() {\n  axios.post('https://pay.example.com/charge');\n  return <div>{OrderController.name}</div>;\n}\n",
        )
        .unwrap();

        // NestJS 路由控制器 + 别名调用 Service
        fs::write(
            dir.join("src/controllers/orderController.ts"),
            "import { Controller, Post, Get } from '@nestjs/common';\nimport { createOrder } from '@/services/orderService';\n\n@Controller('orders')\nexport class OrderController {\n  /** 创建订单接口 */\n  @Post('create')\n  handleCreate() {\n    return createOrder();\n  }\n\n  @Get()\n  listAll() {\n    return [];\n  }\n}\n",
        )
        .unwrap();

        // Service 层：状态枚举 + 调用仓储 + Redis 驱动
        fs::write(
            dir.join("src/services/orderService.ts"),
            "import Redis from 'ioredis';\nimport { saveOrder } from '@/db/orderRepo';\n\nexport enum OrderStatus {\n  CREATED = 'CREATED',\n  PAID = 'PAID',\n  DONE = 'DONE'\n}\n\nexport type PaymentState = 'PENDING' | 'SUCCESS' | 'FAILED';\n\nexport function createOrder() {\n  return saveOrder();\n}\n",
        )
        .unwrap();

        // DB 仓储层
        fs::write(
            dir.join("src/db/orderRepo.ts"),
            "import { Pool } from 'pg';\nexport function saveOrder() { return true; }\n",
        )
        .unwrap();

        let ir = scan_project(&dir).expect("scan ts deep ast");

        // 校验基础设施节点（PostgreSQL / Redis / RabbitMQ / ExternalApi）
        assert!(ir.summary.infrastructure.contains(&"PostgreSQL".to_string()));
        assert!(ir.summary.infrastructure.contains(&"Redis".to_string()));
        assert!(ir.summary.infrastructure.contains(&"RabbitMQ".to_string()));
        assert!(ir.summary.infrastructure_node_count >= 3);
        assert!(ir.summary.external_endpoint_count >= 1);

        // 校验 NestJS 路由拼接 (`/orders/create`, `/orders`) 与 React 页面入口
        assert!(
            ir.entry_points
                .iter()
                .any(|e| e.route_or_target.as_deref() == Some("/orders/create")
                    && e.method.as_deref() == Some("POST")),
            "entries = {:?}",
            ir.entry_points
        );
        assert!(
            ir.entry_points
                .iter()
                .any(|e| e.kind == EntryPointKind::FrontendPage),
            "entries = {:?}",
            ir.entry_points
        );

        // 校验跨文件 Call 边（via tsconfig `@/*` 别名）
        assert!(
            ir.edges
                .iter()
                .any(|e| e.kind == EdgeKind::Call && e.label.as_deref().unwrap_or("").contains("createOrder")),
            "edges = {:?}",
            ir.edges
        );
        assert!(
            ir.edges
                .iter()
                .any(|e| e.kind == EdgeKind::Call && e.label.as_deref().unwrap_or("").contains("saveOrder")),
            "edges = {:?}",
            ir.edges
        );
        // 校验数据库/缓存/外部 HTTP 连线
        assert!(ir.edges.iter().any(|e| e.kind == EdgeKind::DataAccess));
        assert!(ir.edges.iter().any(|e| e.kind == EdgeKind::HttpRequest));

        // 校验状态枚举元数据提取（OrderStatus + PaymentState）
        assert!(
            ir.state_machines.iter().any(|sm| sm.name == "OrderStatus" && sm.states.len() == 3),
            "state_machines = {:?}",
            ir.state_machines
        );
        assert!(
            ir.state_machines.iter().any(|sm| sm.name == "PaymentState" && sm.states.len() == 3),
            "state_machines = {:?}",
            ir.state_machines
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn scan_project_parses_python_fastapi_flask_imports_calls_and_docstrings() {
        let dir = create_temp_project_dir("python_deep_ast");

        fs::create_dir_all(dir.join("backend/routes")).unwrap();
        fs::create_dir_all(dir.join("backend/services")).unwrap();
        fs::create_dir_all(dir.join("backend/db")).unwrap();

        fs::write(
            dir.join("backend/routes/orders.py"),
            r#""""订单 FastAPI 路由模块"""
from fastapi import APIRouter
from ..services.order_service import process_order

router = APIRouter(prefix="/api/v1/orders")

@router.post("/submit")
def submit_order():
    """提交新订单"""
    return process_order()
"#,
        )
        .unwrap();

        fs::write(
            dir.join("backend/services/order_service.py"),
            r#""""订单核心业务编排"""
from enum import Enum
import requests
from ..db import repository

class OrderStatus(Enum):
    NEW = "new"
    CONFIRMED = "confirmed"

def process_order():
    requests.post("https://notify.example.com/hook")
    return repository.save()
"#,
        )
        .unwrap();

        fs::write(
            dir.join("backend/db/repository.py"),
            "import psycopg2\n\ndef save():\n    return True\n",
        )
        .unwrap();

        let ir = scan_project(&dir).expect("scan python deep ast");

        // 校验 FastAPI prefix 拼接 + 函数 Docstring 标题
        let submit_ep = ir
            .entry_points
            .iter()
            .find(|e| e.route_or_target.as_deref() == Some("/api/v1/orders/submit"))
            .expect("expected prefixed FastAPI route");
        assert_eq!(submit_ep.method.as_deref(), Some("POST"));
        assert!(submit_ep.name.contains("提交新订单"));

        // 校验跨文件 Call 边（routes -> services -> db）
        assert!(
            ir.edges
                .iter()
                .any(|e| e.kind == EdgeKind::Call && e.label.as_deref().unwrap_or("").contains("process_order")),
            "edges = {:?}",
            ir.edges
        );
        assert!(
            ir.edges
                .iter()
                .any(|e| e.kind == EdgeKind::Call && e.label.as_deref().unwrap_or("").contains("repository.save")),
            "edges = {:?}",
            ir.edges
        );
        assert!(ir.state_machines.iter().any(|s| s.name == "OrderStatus"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn scan_project_gracefully_degrades_unknown_languages_without_empty_graph() {
        let dir = create_temp_project_dir("degraded_multi_lang");

        fs::write(dir.join("go.mod"), "module example.com/shop\nrequire github.com/gin-gonic/gin v1.9.1\n").unwrap();
        fs::create_dir_all(dir.join("cmd/server")).unwrap();
        fs::create_dir_all(dir.join("internal/order")).unwrap();
        fs::create_dir_all(dir.join("crates/engine/src")).unwrap();

        fs::write(
            dir.join("cmd/server/main.go"),
            "package main\nimport (\n  \"example.com/shop/internal/order\"\n)\nfunc main() {\n  r.GET(\"/health\", handler)\n}\n",
        )
        .unwrap();
        fs::write(
            dir.join("internal/order/service.go"),
            "package order\n// redis client\nfunc Create() {}\n",
        )
        .unwrap();
        fs::write(
            dir.join("crates/engine/src/lib.rs"),
            "pub fn run_engine() -> bool { true }\n",
        )
        .unwrap();

        let ir = scan_project(&dir).expect("scan degraded languages");
        assert!(ir.nodes.len() >= 3, "nodes = {:?}", ir.nodes);
        assert!(!ir.summary.degraded_languages.is_empty());
        assert!(ir
            .summary
            .degraded_languages
            .iter()
            .any(|d| d.language == "Go" && d.message.contains("通用目录结构")));
        assert!(ir
            .summary
            .degraded_languages
            .iter()
            .any(|d| d.language == "Rust"));
        assert!(ir
            .entry_points
            .iter()
            .any(|e| e.route_or_target.as_deref() == Some("/health")));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn discovery_handles_monorepo_duplicates_cancellation_and_junction_dedup() {
        let root = create_temp_project_dir("discovery_suite");

        // 1. 普通独立项目（非 Monorepo，不应继续向下挖子目录）
        let app_a = root.join("app-a");
        fs::create_dir_all(app_a.join(".git")).unwrap();
        fs::write(app_a.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        fs::write(
            app_a.join(".git/config"),
            "[remote \"origin\"]\n\turl = https://github.com/acme/shared-repo.git\n",
        )
        .unwrap();
        fs::write(app_a.join("package.json"), "{\"dependencies\":{\"react\":\"^19.0.0\"}}").unwrap();
        fs::create_dir_all(app_a.join("src")).unwrap();
        fs::write(app_a.join("src/index.tsx"), "export const App = () => null;\n").unwrap();
        // 内部嵌套子目录含 package.json，但 app-a 不是 Monorepo，不应单独扫出
        fs::create_dir_all(app_a.join("examples/sub")).unwrap();
        fs::write(app_a.join("examples/sub/package.json"), "{}").unwrap();

        // 2. 同源多副本（相同 git remote URL，不同目录与分支）
        let app_a_copy = root.join("worktrees/app-a-hotfix");
        fs::create_dir_all(app_a_copy.join(".git")).unwrap();
        fs::write(app_a_copy.join(".git/HEAD"), "ref: refs/heads/hotfix/pay\n").unwrap();
        fs::write(
            app_a_copy.join(".git/config"),
            "[remote \"origin\"]\n\turl = https://github.com/acme/shared-repo.git\n",
        )
        .unwrap();
        fs::write(app_a_copy.join("package.json"), "{}").unwrap();

        // 3. Monorepo 根 + 子包（白名单生效，继续发现 packages/*）
        let mono = root.join("mono-suite");
        fs::create_dir_all(mono.join("packages/web")).unwrap();
        fs::create_dir_all(mono.join("packages/api")).unwrap();
        fs::write(mono.join("pnpm-workspace.yaml"), "packages:\n  - packages/*\n").unwrap();
        fs::write(mono.join("package.json"), "{\"workspaces\":[\"packages/*\"]}").unwrap();
        fs::write(mono.join("packages/web/package.json"), "{\"dependencies\":{\"vue\":\"^3.4.0\"}}").unwrap();
        fs::write(mono.join("packages/api/pyproject.toml"), "[project]\ndependencies = [\"fastapi\"]\n").unwrap();

        // 4. 在 Windows 上创建 Directory Junction 指向 app-a，验证 Canonical Path 去重
        #[cfg(windows)]
        {
            let junction_path = root.join("z-junction-to-app-a");
            let status = std::process::Command::new("cmd")
                .args([
                    "/C",
                    "mklink",
                    "/J",
                    &junction_path.to_string_lossy(),
                    &app_a.to_string_lossy(),
                ])
                .output();
            if let Ok(out) = status {
                assert!(out.status.success(), "mklink /J failed: {:?}", out);
            }
        }

        let res = discover_projects(&root, &DiscoveryOptions { max_depth: 3 }, None)
            .expect("discover projects");

        let rels: Vec<&str> = res.projects.iter().map(|p| p.relative_path.as_str()).collect();
        assert!(rels.contains(&"app-a"), "rels = {rels:?}");
        assert!(!rels.contains(&"app-a/examples/sub"), "non-monorepo child should not be scanned");
        assert!(rels.contains(&"worktrees/app-a-hotfix"), "rels = {rels:?}");
        assert!(rels.contains(&"mono-suite"), "rels = {rels:?}");
        assert!(rels.contains(&"mono-suite/packages/web"), "rels = {rels:?}");
        assert!(rels.contains(&"mono-suite/packages/api"), "rels = {rels:?}");

        // 验证同源多副本标记与分支提取
        let orig = res.projects.iter().find(|p| p.relative_path == "app-a").unwrap();
        let copy = res
            .projects
            .iter()
            .find(|p| p.relative_path == "worktrees/app-a-hotfix")
            .unwrap();
        assert!(orig.is_duplicate_copy);
        assert!(copy.is_duplicate_copy);
        assert_eq!(orig.git_branch.as_deref(), Some("main"));
        assert_eq!(copy.git_branch.as_deref(), Some("hotfix/pay"));

        // 验证 Monorepo 标记
        let mono_proj = res.projects.iter().find(|p| p.relative_path == "mono-suite").unwrap();
        let mono_web = res
            .projects
            .iter()
            .find(|p| p.relative_path == "mono-suite/packages/web")
            .unwrap();
        assert!(mono_proj.is_monorepo);
        assert!(mono_web.is_monorepo_child);

        #[cfg(windows)]
        {
            assert!(
                res.deduplicated_junctions >= 1,
                "expected Windows Junction deduplication >= 1"
            );
            assert!(
                !rels.contains(&"z-junction-to-app-a"),
                "junction duplicate should be deduplicated"
            );
        }

        // 验证取消标志生效
        let cancel = Arc::new(AtomicBool::new(true));
        let cancelled_res =
            discover_projects(&root, &DiscoveryOptions { max_depth: 3 }, Some(cancel))
                .expect("cancelled discovery");
        assert!(cancelled_res.cancelled);

        // 清理（Windows 下先移除 junction 再删目录）
        #[cfg(windows)]
        {
            let _ = fs::remove_dir(root.join("z-junction-to-app-a"));
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn discovery_50_projects_under_2_seconds() {
        let root = create_temp_project_dir("perf_50_projects");
        for i in 0..55 {
            let proj = root.join(format!("svc-{i:02}"));
            fs::create_dir_all(proj.join("src")).unwrap();
            fs::write(
                proj.join("package.json"),
                "{\"dependencies\":{\"react\":\"^19.0.0\",\"express\":\"^4.19.0\"}}",
            )
            .unwrap();
            for j in 0..6 {
                fs::write(
                    proj.join(format!("src/file_{j}.ts")),
                    "export const ok = true;\n",
                )
                .unwrap();
            }
        }

        let res = discover_projects(&root, &DiscoveryOptions { max_depth: 3 }, None)
            .expect("discover 55 projects");
        assert_eq!(res.projects.len(), 55);
        assert!(
            res.elapsed_ms < 2000,
            "55 projects discovery took {}ms (target < 2000ms)",
            res.elapsed_ms
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn compact_graph_converges_large_project_to_at_most_20_nodes() {
        let dir = create_temp_project_dir("compact_convergence");
        // 创建 25 个二级模块目录、每目录 2 个文件（共 50 个详细节点）
        for i in 0..25 {
            let sub = dir.join(format!("src/modules/mod_{i:02}"));
            fs::create_dir_all(&sub).unwrap();
            fs::write(
                sub.join("service.ts"),
                format!("export function run_{i}() {{ return {i}; }}\n"),
            )
            .unwrap();
            fs::write(
                sub.join("helper.ts"),
                format!("import {{ run_{i} }} from './service';\nexport const h = run_{i}();\n"),
            )
            .unwrap();
        }

        let ir = scan_project(&dir).expect("scan 50 files");
        assert_eq!(ir.nodes.len(), 50);
        let compact = ir.compact_graph.expect("compact graph should exist");
        assert!(
            compact.nodes.len() <= 20,
            "compact view must converge to <= 20 nodes, got {}",
            compact.nodes.len()
        );
        assert!(compact.aggregation_note.is_some());
        assert_eq!(ir.summary.hotspot_directories.len(), 5);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn real_e_code_parent_discovery_performance_check() {
        let e_code = Path::new(r"E:\code");
        if !e_code.is_dir() {
            return;
        }
        let res = discover_projects(e_code, &DiscoveryOptions { max_depth: 3 }, None)
            .expect("discover E:\\code");
        println!(
            "[E:\\code 实测] discovered={} projects, deduplicated_junctions={}, elapsed={}ms, warnings={}",
            res.projects.len(),
            res.deduplicated_junctions,
            res.elapsed_ms,
            res.warnings.len()
        );
        assert!(
            res.elapsed_ms < 2000,
            "E:\\code discovery took {}ms (target < 2000ms)",
            res.elapsed_ms
        );
    }

    #[test]
    fn m2_extracts_http_page_cron_cli_entries_and_traces_1_to_4_depths_with_noise_cycle_and_unresolved() {
        let dir = create_temp_project_dir("m2_flow_suite");
        fs::create_dir_all(dir.join("src/pages")).unwrap();
        fs::create_dir_all(dir.join("src/controllers")).unwrap();
        fs::create_dir_all(dir.join("src/services")).unwrap();
        fs::create_dir_all(dir.join("src/repo")).unwrap();
        fs::create_dir_all(dir.join("src/jobs")).unwrap();
        fs::create_dir_all(dir.join("src/cli")).unwrap();

        // 1. 前端页面入口
        fs::write(
            dir.join("src/pages/CheckoutPage.tsx"),
            "// 结账确认页面\nexport function CheckoutPage() { return <div>checkout</div>; }\n",
        )
        .unwrap();

        // 2. HTTP API 入口 + 噪声调用(logger.info / console.log / formatDate) + 调用 ServiceA
        fs::write(
            dir.join("src/controllers/orderApi.ts"),
            r#"import { Router } from 'express';
import { placeOrder } from '../services/orderService';

const router = Router();

/** 提交订单核心接口 */
router.post('/api/v1/orders', (req, res) => {
  logger.info('receive order');
  console.log('debug payload');
  formatDate(new Date());
  return placeOrder(req.body);
});
"#,
        )
        .unwrap();

        // 3. ServiceA -> ServiceB + Repo + 动态反射调用 (Reflect.apply)
        fs::write(
            dir.join("src/services/orderService.ts"),
            r#"import { reserveStock } from './inventoryService';
import { insertOrder } from '../repo/orderRepo';

export function placeOrder(payload: unknown) {
  logger.debug('placing order');
  reserveStock(payload);
  Reflect.apply(dynamicHook, null, [payload]);
  return insertOrder(payload);
}

export function rollbackOrder() {
  return true;
}
"#,
        )
        .unwrap();

        // 4. ServiceB -> 反向调用 ServiceA（形成 A -> B -> A 环路）
        fs::write(
            dir.join("src/services/inventoryService.ts"),
            r#"import { rollbackOrder } from './orderService';
import Redis from 'ioredis';

export function reserveStock(payload: unknown) {
  return rollbackOrder();
}
"#,
        )
        .unwrap();

        // 5. Repo -> PostgreSQL 驱动（第 4 层数据存储）
        fs::write(
            dir.join("src/repo/orderRepo.ts"),
            "import { Pool } from 'pg';\nexport function insertOrder(data: unknown) { return data; }\n",
        )
        .unwrap();

        // 6. Cron 定时任务入口
        fs::write(
            dir.join("src/jobs/reconcileJob.ts"),
            r#"import cron from 'node-cron';
import { placeOrder } from '../services/orderService';

// 每 5 分钟巡检补单
cron.schedule('*/5 * * * *', () => {
  placeOrder({});
});
"#,
        )
        .unwrap();

        // 7. CLI 命令入口
        fs::write(
            dir.join("src/cli/adminCli.ts"),
            r#"// 手动同步订单命令
program.command('sync-orders');
"#,
        )
        .unwrap();

        let ir = scan_project(&dir).expect("scan m2 project");

        // 验证 4 类入口全部提取成功且带模块分组
        let http_ep = ir
            .entry_points
            .iter()
            .find(|e| e.kind == EntryPointKind::HttpApi && e.route_or_target.as_deref() == Some("/api/v1/orders"))
            .expect("expected HTTP entry");
        assert_eq!(http_ep.method.as_deref(), Some("POST"));
        assert!(http_ep.name.contains("提交订单核心接口"));
        assert!(http_ep.module_group.is_some());

        assert!(
            ir.entry_points.iter().any(|e| e.kind == EntryPointKind::FrontendPage),
            "expected FrontendPage entry, got {:?}",
            ir.entry_points
        );
        let cron_ep = ir
            .entry_points
            .iter()
            .find(|e| e.kind == EntryPointKind::CronJob)
            .expect("expected CronJob entry");
        assert_eq!(cron_ep.method.as_deref(), Some("CRON"));
        assert!(
            ir.entry_points.iter().any(|e| e.kind == EntryPointKind::CliCommand),
            "expected CliCommand entry, got {:?}",
            ir.entry_points
        );

        // 验证 1~4 层深度限制
        let depth1 = build_call_flow(
            &ir,
            &CallFlowOptions {
                entry_ids: vec![http_ep.id.clone()],
                max_depth: 1,
                filter_noise: true,
            },
        );
        assert!(depth1.nodes.iter().all(|n| n.depth <= 1));

        let depth4_filtered = build_call_flow(
            &ir,
            &CallFlowOptions {
                entry_ids: vec![http_ep.id.clone()],
                max_depth: 4,
                filter_noise: true,
            },
        );
        assert!(
            depth4_filtered.nodes.iter().any(|n| n.depth >= 3),
            "expected >=3 depth nodes, got {:?}",
            depth4_filtered.nodes
        );
        // 噪声过滤生效（logger / console / formatDate 被过滤）
        assert!(
            depth4_filtered.filtered_noise_count >= 2,
            "expected filtered noise >= 2, got {}",
            depth4_filtered.filtered_noise_count
        );
        assert!(
            depth4_filtered.nodes.iter().all(|n| !n.is_noise),
            "filtered flow must not contain noise nodes"
        );

        // 环路截断生效并标注 (递归/循环)
        assert!(
            depth4_filtered.truncated_cycle_count >= 1,
            "expected cycle truncation, edges = {:?}",
            depth4_filtered.edges
        );
        assert!(
            depth4_filtered
                .edges
                .iter()
                .any(|e| e.is_recursive && e.label.contains("(递归/循环)")),
            "expected recursive edge marker, edges = {:?}",
            depth4_filtered.edges
        );
        assert!(
            depth4_filtered
                .messages
                .iter()
                .any(|m| m.is_recursive && m.label.contains("(递归/循环)")),
            "expected recursive sequence message"
        );

        // 未解析动态调用 Reflect.apply 以虚线节点标注
        assert!(
            depth4_filtered.unresolved_count >= 1,
            "expected unresolved dynamic node, nodes = {:?}",
            depth4_filtered.nodes
        );
        assert!(
            depth4_filtered
                .nodes
                .iter()
                .any(|n| n.kind == CallFlowNodeKind::Unresolved && n.is_unresolved && n.label.contains("Reflect")),
            "expected Reflect unresolved node, nodes = {:?}",
            depth4_filtered.nodes
        );

        // 关闭噪声过滤后，噪声调用可见
        let depth4_unfiltered = build_call_flow(
            &ir,
            &CallFlowOptions {
                entry_ids: vec![http_ep.id.clone()],
                max_depth: 4,
                filter_noise: false,
            },
        );
        assert_eq!(depth4_unfiltered.filtered_noise_count, 0);
        assert!(depth4_unfiltered.nodes.len() > depth4_filtered.nodes.len());

        // 多选入口（HTTP + Cron）合并追踪
        let multi = build_call_flow(
            &ir,
            &CallFlowOptions {
                entry_ids: vec![http_ep.id.clone(), cron_ep.id.clone()],
                max_depth: 3,
                filter_noise: true,
            },
        );
        assert_eq!(multi.selected_entry_ids.len(), 2);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn m2_annotations_persist_outside_target_repo_and_survive_rescan_with_line_shifts() {
        let project_dir = create_temp_project_dir("m2_ann_project");
        let app_data_dir = create_temp_project_dir("m2_ann_appdata");

        fs::create_dir_all(project_dir.join("src/controllers")).unwrap();
        fs::create_dir_all(project_dir.join("src/services")).unwrap();

        let ctrl_file = project_dir.join("src/controllers/payCtrl.ts");
        let svc_file = project_dir.join("src/services/payService.ts");

        fs::write(
            &ctrl_file,
            "import { charge } from '../services/payService';\n/** 发起扣款 */\nrouter.post('/pay', () => charge());\n",
        )
        .unwrap();
        fs::write(&svc_file, "/** 支付服务 */\nexport function charge() { return true; }\n").unwrap();

        let first_ir = scan_project(&project_dir).expect("first scan");
        let svc_node = first_ir
            .nodes
            .iter()
            .find(|n| n.relative_path.as_deref() == Some("src/services/payService.ts"))
            .expect("service node");
        let ctrl_node = first_ir
            .nodes
            .iter()
            .find(|n| n.relative_path.as_deref() == Some("src/controllers/payCtrl.ts"))
            .expect("ctrl node");

        // 写入应用本地数据目录微调记录（改名 + 高亮 + 隐藏）
        upsert_node_annotation(
            &app_data_dir,
            &first_ir.project_id,
            &svc_node.id,
            &NodeAnnotationPatch {
                custom_name: Some("核心支付结算引擎".to_string()),
                highlighted: Some(true),
                collapsed: Some(true),
                hidden: None,
            },
        )
        .expect("save service annotation");

        upsert_node_annotation(
            &app_data_dir,
            &first_ir.project_id,
            &ctrl_node.id,
            &NodeAnnotationPatch {
                custom_name: None,
                hidden: Some(true),
                collapsed: None,
                highlighted: None,
            },
        )
        .expect("save ctrl hidden annotation");

        // 绝对红线校验：被扫描目标项目目录严禁产生 .repoatlas 脏文件
        assert!(!project_dir.join(".repoatlas").exists());
        assert!(annotation_file_path(&app_data_dir, &first_ir.project_id).exists());

        // 模拟源码新增大量注释导致行号整体偏移后重新扫描
        fs::write(
            &svc_file,
            "// line 1\n// line 2\n// line 3\n// line 4\n/** 支付服务 */\nexport function charge() {\n  return true;\n}\n",
        )
        .unwrap();

        let mut rescanned_ir = scan_project(&project_dir).expect("rescan");
        let loaded_anns = load_project_annotations(&app_data_dir, &rescanned_ir.project_id);
        apply_annotations_to_ir(&mut rescanned_ir, &loaded_anns);

        let svc_after = rescanned_ir
            .nodes
            .iter()
            .find(|n| n.id == svc_node.id)
            .expect("service node after rescan");
        assert_eq!(svc_after.label, "核心支付结算引擎");
        assert_eq!(svc_after.original_label.as_deref(), Some("payService"));
        assert!(svc_after.highlighted);
        assert!(svc_after.collapsed);

        let ctrl_after = rescanned_ir
            .nodes
            .iter()
            .find(|n| n.id == ctrl_node.id)
            .expect("ctrl node after rescan");
        assert!(ctrl_after.hidden);

        // 调用流程图也同步展示自定义中文名
        let ep = rescanned_ir.entry_points.first().expect("http entry");
        let flow = build_call_flow(
            &rescanned_ir,
            &CallFlowOptions {
                entry_ids: vec![ep.id.clone()],
                max_depth: 3,
                filter_noise: true,
            },
        );
        assert!(flow.nodes.iter().any(|n| n.label == "核心支付结算引擎"));

        // 恢复隐藏状态校验
        let restored = restore_hidden_annotations(&app_data_dir, &rescanned_ir.project_id, None)
            .expect("restore hidden");
        apply_annotations_to_ir(&mut rescanned_ir, &restored);
        assert!(rescanned_ir.nodes.iter().all(|n| !n.hidden));

        // 源码溯源详情校验（节点 + 边 + 防路径穿越）
        let trace_node = build_source_trace_detail(&rescanned_ir, &svc_node.id, Some("node"))
            .expect("node source trace");
        assert_eq!(trace_node.title, "核心支付结算引擎");
        assert!(trace_node.locations[0].exists_on_disk);
        assert!(trace_node.locations[0]
            .code_snippet
            .as_deref()
            .unwrap_or("")
            .contains("支付服务"));
        assert!(!trace_node.incoming_edges.is_empty());

        let first_edge = rescanned_ir.edges.first().expect("call edge");
        let trace_edge = build_source_trace_detail(&rescanned_ir, &first_edge.id, Some("edge"))
            .expect("edge source trace");
        assert_eq!(trace_edge.target_kind, "edge");
        assert!(resolve_safe_source_path(&rescanned_ir.root_path, "../../etc/passwd").is_none());

        let _ = fs::remove_dir_all(&project_dir);
        let _ = fs::remove_dir_all(&app_data_dir);
    }

    fn assert_graph_integrity(nodes: &[GraphNode], edges: &[GraphEdge], label: &str) {
        let mut node_ids = std::collections::HashSet::<&str>::new();
        for node in nodes {
            assert!(
                node_ids.insert(node.id.as_str()),
                "[{label}] duplicate node id detected: {}",
                node.id
            );
        }

        let mut edge_ids = std::collections::HashSet::<&str>::new();
        for edge in edges {
            assert!(
                edge_ids.insert(edge.id.as_str()),
                "[{label}] duplicate edge id detected: {}",
                edge.id
            );
            assert!(
                node_ids.contains(edge.source.as_str()),
                "[{label}] dangling edge source {} on edge {}",
                edge.source,
                edge.id
            );
            assert!(
                node_ids.contains(edge.target.as_str()),
                "[{label}] dangling edge target {} on edge {}",
                edge.target,
                edge.id
            );
            assert_ne!(
                edge.source, edge.target,
                "[{label}] self-loop edge detected on node {}",
                edge.source
            );
        }
    }

    #[test]
    fn compact_and_detailed_graphs_guarantee_integrity_for_105_module_repo() {
        let dir = create_temp_project_dir("integrity_105_modules");
        // 模拟多目录 105 个模块（触发一级目录收敛）
        let top_dirs = ["src/ui", "src/engine", "src/domain", "src/api", "src/store", "src/data"];
        for d in top_dirs {
            for sub in 0..4 {
                let p = dir.join(format!("{d}/sub_{sub}"));
                fs::create_dir_all(&p).unwrap();
                for f in 0..4 {
                    let target = if f > 0 {
                        format!("import {{ fn_{} }} from './mod_{}';\n", f - 1, f - 1)
                    } else {
                        String::new()
                    };
                    fs::write(
                        p.join(format!("mod_{f}.ts")),
                        format!("{target}export function fn_{f}() {{ return {f}; }}\n"),
                    )
                    .unwrap();
                }
            }
        }
        fs::create_dir_all(dir.join("scripts")).unwrap();
        for i in 0..9 {
            fs::write(
                dir.join(format!("scripts/task_{i}.mjs")),
                format!("export const t = {i};\n"),
            )
            .unwrap();
        }

        let ir = scan_project(&dir).expect("scan 105-module repo");
        assert_eq!(ir.nodes.len(), 105);
        assert_graph_integrity(&ir.nodes, &ir.edges, "detailed-105");
        let compact = ir.compact_graph.as_ref().expect("compact graph");
        assert!(compact.nodes.len() <= 20);
        assert_graph_integrity(&compact.nodes, &compact.edges, "compact-105");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn real_plant_station_3d_studio_graph_integrity_check() {
        let target = Path::new(r"E:\plant-station-3d-studio");
        if !target.is_dir() {
            return;
        }
        let ir = scan_project(target).expect("scan E:\\plant-station-3d-studio");
        assert_graph_integrity(&ir.nodes, &ir.edges, "plant-station-detailed");
        let compact = ir.compact_graph.as_ref().expect("compact graph should exist");
        assert_graph_integrity(&compact.nodes, &compact.edges, "plant-station-compact");
        println!(
            "[plant-station-3d-studio 实测] detailed_nodes={}, detailed_edges={}, compact_nodes={}, compact_edges={}, note={:?}",
            ir.nodes.len(),
            ir.edges.len(),
            compact.nodes.len(),
            compact.edges.len(),
            compact.aggregation_note
        );
        for n in &compact.nodes {
            println!(
                "  compact node: id={} label={} layer={:?} kind={:?} is_utility={} files={} lines={}",
                n.id, n.label, n.layer, n.kind, n.is_utility, n.file_count, n.line_count
            );
        }
        for e in &compact.edges {
            println!(
                "  compact edge: id={} {} -> {} kind={:?} weight={} circular={}",
                e.id, e.source, e.target, e.kind, e.weight, e.is_circular
            );
        }
        if let Ok(dump_path) = std::env::var("REPOATLAS_DUMP_IR_PATH") {
            let json = serde_json::to_string_pretty(&ir).expect("serialize ir");
            fs::write(&dump_path, json).expect("write dump ir");
        }
    }
}
