use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use repoatlas_core::{
    build_demo_graph_ir, discover_projects as core_discover_projects,
    inspect_single_project as core_inspect_single_project, scan_project as core_scan_project,
    DiscoveredProject, DiscoveryOptions, DiscoveryResult, ProjectGraphIR,
};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

#[derive(Default)]
pub struct DiscoveryControlState {
    active_scans: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineInfo {
    pub name: &'static str,
    pub version: &'static str,
    pub offline_zero_ai: bool,
    pub supported_languages: Vec<&'static str>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CachedAnalysisMeta {
    project_id: String,
    project_name: String,
    root_path: String,
    generated_at: String,
}

/// 在应用本地数据目录写入项目分析缓存索引（绝对红线：严禁向被扫描项目目录写入任何文件）。
fn cache_dir_for_app(app: &AppHandle) -> Option<PathBuf> {
    let base = app.path().app_local_data_dir().ok()?;
    let dir = base.join("cache").join("projects");
    fs::create_dir_all(&dir).ok()?;
    Some(dir)
}

fn save_project_cache(app: &AppHandle, ir: &ProjectGraphIR) {
    let Some(dir) = cache_dir_for_app(app) else {
        return;
    };
    let meta = CachedAnalysisMeta {
        project_id: ir.project_id.clone(),
        project_name: ir.project_name.clone(),
        root_path: ir.root_path.clone(),
        generated_at: ir.generated_at.clone(),
    };
    if let Ok(meta_json) = serde_json::to_string(&meta) {
        let _ = fs::write(dir.join(format!("{}.meta.json", ir.project_id)), meta_json);
    }
    if let Ok(ir_json) = serde_json::to_string(ir) {
        let _ = fs::write(dir.join(format!("{}.ir.json", ir.project_id)), ir_json);
    }
}

fn load_cached_meta_map(app: &AppHandle) -> HashMap<String, CachedAnalysisMeta> {
    let mut map = HashMap::new();
    let Some(dir) = cache_dir_for_app(app) else {
        return map;
    };
    let Ok(entries) = fs::read_dir(dir) else {
        return map;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path
            .file_name()
            .and_then(|n| n.to_str())
            .map(|s| s.ends_with(".meta.json"))
            .unwrap_or(false)
        {
            if let Ok(raw) = fs::read_to_string(&path) {
                if let Ok(meta) = serde_json::from_str::<CachedAnalysisMeta>(&raw) {
                    map.insert(meta.project_id.clone(), meta);
                }
            }
        }
    }
    map
}

/// 返回内置演示项目 Graph IR，用于工作台快速预览与导出验证。
#[tauri::command]
fn get_demo_graph_ir() -> ProjectGraphIR {
    build_demo_graph_ir()
}

/// F1.1：单项目轻量元信息识别（目录校验、语言占比与技术栈摘要）。
#[tauri::command]
async fn inspect_project(
    root_path: String,
    app: AppHandle,
) -> Result<DiscoveredProject, String> {
    let mut project = tauri::async_runtime::spawn_blocking(move || {
        core_inspect_single_project(&root_path).map_err(|err| err.to_string())
    })
    .await
    .map_err(|err| format!("后台任务执行异常: {err}"))??;

    let cached = load_cached_meta_map(&app);
    if let Some(meta) = cached.get(&project.id) {
        project.has_cache = true;
        project.last_analyzed_at = Some(meta.generated_at.clone());
    }
    Ok(project)
}

/// F1.2：父目录批量并发项目发现（支持 1~5 层深度、Junction 去重、Monorepo 白名单与中途取消）。
#[tauri::command]
async fn discover_projects(
    parent_path: String,
    max_depth: Option<usize>,
    scan_id: Option<String>,
    state: State<'_, DiscoveryControlState>,
    app: AppHandle,
) -> Result<DiscoveryResult, String> {
    let key = scan_id.unwrap_or_else(|| "default".to_string());
    let cancel_flag = Arc::new(AtomicBool::new(false));
    if let Ok(mut guard) = state.active_scans.lock() {
        guard.insert(key.clone(), cancel_flag.clone());
    }

    let opts = DiscoveryOptions {
        max_depth: max_depth.unwrap_or(3).clamp(1, 5),
    };
    let flag_for_task = cancel_flag.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        core_discover_projects(&parent_path, &opts, Some(flag_for_task))
            .map_err(|err| err.to_string())
    })
    .await
    .map_err(|err| format!("批量发现后台任务异常: {err}"))?;

    if let Ok(mut guard) = state.active_scans.lock() {
        guard.remove(&key);
    }

    let mut discovery = result?;
    let cached = load_cached_meta_map(&app);
    for proj in &mut discovery.projects {
        if let Some(meta) = cached.get(&proj.id) {
            proj.has_cache = true;
            proj.last_analyzed_at = Some(meta.generated_at.clone());
        }
    }
    Ok(discovery)
}

/// F1.2：中止正在进行的父目录批量发现。
#[tauri::command]
fn cancel_discovery(scan_id: Option<String>, state: State<'_, DiscoveryControlState>) -> bool {
    let key = scan_id.unwrap_or_else(|| "default".to_string());
    if let Ok(guard) = state.active_scans.lock() {
        if let Some(flag) = guard.get(&key) {
            flag.store(true, Ordering::Relaxed);
            return true;
        }
    }
    false
}

/// 扫描指定本地项目目录，调用纯分析内核 `repoatlas-core` 输出统一 Graph IR，并将缓存索引存入应用本地数据目录。
#[tauri::command]
async fn scan_project(root_path: String, app: AppHandle) -> Result<ProjectGraphIR, String> {
    let ir = tauri::async_runtime::spawn_blocking(move || {
        core_scan_project(&root_path).map_err(|err| err.to_string())
    })
    .await
    .map_err(|err| format!("分析后台任务异常: {err}"))??;

    save_project_cache(&app, &ir);
    Ok(ir)
}

/// 返回分析内核元信息。
#[tauri::command]
fn get_engine_info() -> EngineInfo {
    EngineInfo {
        name: "repoatlas-core",
        version: env!("CARGO_PKG_VERSION"),
        offline_zero_ai: true,
        supported_languages: vec!["TypeScript", "JavaScript", "Vue", "Python", "Universal Topology"],
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(DiscoveryControlState::default())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            get_demo_graph_ir,
            inspect_project,
            discover_projects,
            cancel_discovery,
            scan_project,
            get_engine_info
        ])
        .run(tauri::generate_context!())
        .expect("error while running RepoAtlas Tauri application");
}
