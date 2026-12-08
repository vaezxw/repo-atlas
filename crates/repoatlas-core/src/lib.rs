pub mod demo;
pub mod ir;
pub mod parser;
pub mod scanner;
pub mod stable_id;

pub use demo::build_demo_graph_ir;
pub use ir::{
    ArchitectureLayer, EdgeKind, EntryPoint, EntryPointKind, GraphEdge, GraphNode, LanguageStat,
    LayerKind, NodeKind, ProjectGraphIR, ProjectSummary, SourceLocation, StateMachine,
    StateTransition, GRAPH_IR_SCHEMA_VERSION,
};
pub use parser::{parse_source_file, ParsedFileFacts, SourceLanguage};
pub use scanner::{scan_project, scan_project_with_options, ScanError, ScanOptions};
pub use stable_id::{
    compute_project_hash, normalize_relative_path, stable_edge_id, stable_entry_id, stable_node_id,
};

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::PathBuf;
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
    }

    #[test]
    fn stable_node_id_is_deterministic_and_path_separator_agnostic() {
        let hash = compute_project_hash(std::path::Path::new("E:\\projects\\demo-app"));
        let id_unix = stable_node_id(&hash, "src/services/order.ts", "src.services.order");
        let id_win = stable_node_id(&hash, ".\\src\\services\\order.ts", "src.services.order");
        let id_again = stable_node_id(&hash, "./src/services/order.ts", "src.services.order");

        assert_eq!(id_unix, id_win);
        assert_eq!(id_unix, id_again);
        assert!(id_unix.starts_with("node_"));
        assert_eq!(id_unix.len(), "node_".len() + 16);

        // 不同符号限定名产生不同 ID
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

        // 插入大量注释和空行，改变行号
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
    fn scan_project_parses_ts_and_python_imports_and_skips_blacklisted_dirs() {
        let dir = create_temp_project_dir("ts_py_scan");

        // 创建应被跳过的目录（.git / node_modules / dist / target）
        for ignored in [".git", "node_modules/fake-pkg", "dist", "target/debug"] {
            let p = dir.join(ignored);
            fs::create_dir_all(&p).unwrap();
            fs::write(p.join("ignored.ts"), "export const ignored = 1;\n").unwrap();
        }

        // 创建 TS 源码：pages -> api -> services
        fs::create_dir_all(dir.join("src/pages")).unwrap();
        fs::create_dir_all(dir.join("src/api")).unwrap();
        fs::create_dir_all(dir.join("src/services")).unwrap();

        fs::write(
            dir.join("src/pages/Home.tsx"),
            "// 首页工作台组件\nimport { fetchOrders } from '../api/orders';\nexport const Home = () => fetchOrders();\n",
        )
        .unwrap();

        fs::write(
            dir.join("src/api/orders.ts"),
            "import { runOrder } from '../services/orderService';\napp.get('/api/orders', () => runOrder());\nexport function fetchOrders() { return runOrder(); }\n",
        )
        .unwrap();

        fs::write(
            dir.join("src/services/orderService.ts"),
            "export function runOrder() { return 'ok'; }\n",
        )
        .unwrap();

        // 创建 Python 源码：backend/routes -> backend/db
        fs::create_dir_all(dir.join("backend/routes")).unwrap();
        fs::create_dir_all(dir.join("backend/db")).unwrap();

        fs::write(
            dir.join("backend/routes/orders.py"),
            "\"\"\"订单路由接口\"\"\"\nfrom ..db import repository\n\n@app.post('/orders')\ndef create_order():\n    return repository.save()\n",
        )
        .unwrap();

        fs::write(
            dir.join("backend/db/repository.py"),
            "def save():\n    return True\n",
        )
        .unwrap();

        let ir = scan_project(&dir).expect("scan mixed ts + py project");

        // 校验黑名单目录全部跳过：仅解析 5 个有效文件
        assert_eq!(ir.summary.analyzed_files, 5);
        assert_eq!(ir.nodes.len(), 5);
        assert!(ir
            .nodes
            .iter()
            .all(|n| !n.relative_path.as_deref().unwrap_or("").contains("node_modules")));
        assert!(ir
            .nodes
            .iter()
            .all(|n| !n.relative_path.as_deref().unwrap_or("").contains("dist/")));
        assert!(ir
            .nodes
            .iter()
            .all(|n| !n.relative_path.as_deref().unwrap_or("").contains("target/")));

        // 校验 TS 与 Python 的 import 边提取
        // Home.tsx -> api/orders.ts -> services/orderService.ts (2 条)
        // backend/routes/orders.py -> backend/db/repository.py (1 条)
        assert_eq!(ir.edges.len(), 3, "edges = {:?}", ir.edges);

        // 校验 4 层归类
        let find_node = |suffix: &str| {
            ir.nodes
                .iter()
                .find(|n| n.relative_path.as_deref().unwrap_or("").ends_with(suffix))
                .expect("expected node")
        };
        assert_eq!(find_node("Home.tsx").layer, LayerKind::Presentation);
        assert_eq!(find_node("api/orders.ts").layer, LayerKind::Interface);
        assert_eq!(find_node("orderService.ts").layer, LayerKind::Business);
        assert_eq!(find_node("repository.py").layer, LayerKind::Infrastructure);

        // 校验路由入口信号提取（Express app.get + Python @app.post）
        assert_eq!(ir.entry_points.len(), 2, "entries = {:?}", ir.entry_points);

        let _ = fs::remove_dir_all(&dir);
    }
}
