use repoatlas_core::{build_demo_graph_ir, scan_project as core_scan_project, ProjectGraphIR};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineInfo {
    pub name: &'static str,
    pub version: &'static str,
    pub offline_zero_ai: bool,
    pub supported_languages: Vec<&'static str>,
}

/// 返回内置演示项目 Graph IR，用于工作台快速预览与导出验证。
#[tauri::command]
fn get_demo_graph_ir() -> ProjectGraphIR {
    build_demo_graph_ir()
}

/// 扫描指定本地项目目录，调用纯分析内核 `repoatlas-core` 输出统一 Graph IR。
#[tauri::command]
fn scan_project(root_path: String) -> Result<ProjectGraphIR, String> {
    core_scan_project(&root_path).map_err(|err| err.to_string())
}

/// 返回分析内核元信息。
#[tauri::command]
fn get_engine_info() -> EngineInfo {
    EngineInfo {
        name: "repoatlas-core",
        version: env!("CARGO_PKG_VERSION"),
        offline_zero_ai: true,
        supported_languages: vec!["TypeScript", "JavaScript", "Python"],
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            get_demo_graph_ir,
            scan_project,
            get_engine_info
        ])
        .run(tauri::generate_context!())
        .expect("error while running RepoAtlas Tauri application");
}
