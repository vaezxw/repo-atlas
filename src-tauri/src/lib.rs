use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use repoatlas_core::{
    apply_annotations_to_ir, build_call_flow as core_build_call_flow, build_demo_graph_ir,
    build_source_trace_detail, discover_projects as core_discover_projects,
    inspect_single_project as core_inspect_single_project,
    load_project_annotations as core_load_project_annotations, resolve_safe_source_path,
    restore_hidden_annotations as core_restore_hidden_annotations, scan_project as core_scan_project,
    upsert_node_annotation as core_upsert_node_annotation, CallFlowGraph, CallFlowOptions,
    DiscoveredProject, DiscoveryOptions, DiscoveryResult, NodeAnnotationPatch, ProjectAnnotations,
    ProjectGraphIR, SourceTraceDetail,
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

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalOpenResult {
    pub ok: bool,
    pub used_editor: String,
    pub fallback_used: bool,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CachedAnalysisMeta {
    project_id: String,
    project_name: String,
    root_path: String,
    generated_at: String,
}

/// 获取应用本地数据根目录（绝对红线：所有缓存与用户微调只写应用本地数据目录，严禁污染目标仓库）。
fn app_storage_root(app: &AppHandle) -> Option<PathBuf> {
    let base = app.path().app_local_data_dir().ok()?;
    fs::create_dir_all(&base).ok()?;
    Some(base)
}

/// 在应用本地数据目录写入项目分析缓存索引。
fn cache_dir_for_app(app: &AppHandle) -> Option<PathBuf> {
    let base = app_storage_root(app)?;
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

/// 返回内置演示项目 Graph IR，并自动合并该演示项目在本地持久化的微调状态。
#[tauri::command]
fn get_demo_graph_ir(app: AppHandle) -> ProjectGraphIR {
    let mut ir = build_demo_graph_ir();
    if let Some(storage) = app_storage_root(&app) {
        let annotations = core_load_project_annotations(&storage, &ir.project_id);
        apply_annotations_to_ir(&mut ir, &annotations);
    }
    ir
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

/// 扫描指定本地项目目录，自动合并应用本地数据目录中已保存的节点改名/隐藏/折叠/高亮微调状态。
#[tauri::command]
async fn scan_project(root_path: String, app: AppHandle) -> Result<ProjectGraphIR, String> {
    let mut ir = tauri::async_runtime::spawn_blocking(move || {
        core_scan_project(&root_path).map_err(|err| err.to_string())
    })
    .await
    .map_err(|err| format!("分析后台任务异常: {err}"))??;

    if let Some(storage) = app_storage_root(&app) {
        let annotations = core_load_project_annotations(&storage, &ir.project_id);
        apply_annotations_to_ir(&mut ir, &annotations);
    }

    save_project_cache(&app, &ir);
    Ok(ir)
}

/// F3.3：按选定入口（单选或多选）构建 1~4 层调用流程图与时序图结构。
#[tauri::command]
fn build_call_flow(
    ir: ProjectGraphIR,
    entry_ids: Vec<String>,
    max_depth: Option<usize>,
    filter_noise: Option<bool>,
) -> CallFlowGraph {
    let opts = CallFlowOptions {
        entry_ids,
        max_depth: max_depth.unwrap_or(3).clamp(1, 4),
        filter_noise: filter_noise.unwrap_or(true),
    };
    core_build_call_flow(&ir, &opts)
}

/// F4.2：根据 Node ID 或 Edge ID 返回真实源码文件、行号、原始注释片段与出入边依赖明细。
#[tauri::command]
fn get_source_trace(
    ir: ProjectGraphIR,
    target_id: String,
    target_kind: Option<String>,
) -> Result<SourceTraceDetail, String> {
    build_source_trace_detail(&ir, &target_id, target_kind.as_deref())
        .ok_or_else(|| format!("未找到目标元素溯源信息: {target_id}"))
}

/// F4.2：在系统资源管理器中显示目标源码文件（跨平台：Windows explorer /select、macOS open -R、Linux xdg-open）。
#[tauri::command]
fn reveal_in_explorer(
    root_path: String,
    relative_path: String,
) -> Result<ExternalOpenResult, String> {
    let target = resolve_safe_source_path(&root_path, &relative_path)
        .or_else(|| {
            let root = Path::new(&root_path);
            root.exists().then(|| root.to_path_buf())
        })
        .ok_or_else(|| format!("目标源码路径在本地磁盘不存在（若为内置演示项目则无本机源码文件）: {relative_path}"))?;

    let display_target = repoatlas_core::clean_display_path(&target);

    #[cfg(target_os = "windows")]
    {
        let arg = if target.is_file() {
            format!("/select,{}", display_target)
        } else {
            display_target.clone()
        };
        Command::new("explorer.exe")
            .arg(&arg)
            .spawn()
            .map_err(|err| format!("无法打开 Windows 资源管理器: {err}"))?;
    }

    #[cfg(target_os = "macos")]
    {
        let mut cmd = Command::new("open");
        if target.is_file() {
            cmd.arg("-R");
        }
        cmd.arg(&target)
            .spawn()
            .map_err(|err| format!("无法打开 Finder: {err}"))?;
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let open_dir = if target.is_file() {
            target.parent().unwrap_or(&target)
        } else {
            &target
        };
        Command::new("xdg-open")
            .arg(open_dir)
            .spawn()
            .map_err(|err| format!("无法打开文件管理器: {err}"))?;
    }

    Ok(ExternalOpenResult {
        ok: true,
        used_editor: "File Explorer".to_string(),
        fallback_used: false,
        message: format!("已在系统文件管理器中定位: {relative_path}"),
    })
}

/// F4.2：优先在 VS Code 中打开源码文件并定位到行号 (`code -g <file>:<line>`)；不可用时平滑回退系统默认编辑器。
#[tauri::command]
fn open_in_editor(
    root_path: String,
    relative_path: String,
    line: Option<usize>,
) -> Result<ExternalOpenResult, String> {
    let target = resolve_safe_source_path(&root_path, &relative_path)
        .ok_or_else(|| format!("目标源码文件在本地磁盘不存在（若为内置演示项目则无本机文件）: {relative_path}"))?;

    let line_no = line.unwrap_or(1).max(1);
    let clean_path = repoatlas_core::clean_display_path(&target);
    let goto_spec = format!("{clean_path}:{line_no}");

    // 优先尝试 VS Code CLI (`code -g <file>:<line>`)
    #[cfg(target_os = "windows")]
    let vscode_candidates = ["code.cmd", "code"];
    #[cfg(not(target_os = "windows"))]
    let vscode_candidates = ["code"];

    for bin in vscode_candidates {
        if Command::new(bin)
            .args(["-g", &goto_spec])
            .spawn()
            .is_ok()
        {
            return Ok(ExternalOpenResult {
                ok: true,
                used_editor: "VS Code".to_string(),
                fallback_used: false,
                message: format!("已在 VS Code 中打开 {relative_path}:{line_no}"),
            });
        }
    }

    // 回退系统默认应用打开，并返回友好提示
    #[cfg(target_os = "windows")]
    let fallback_res = Command::new("cmd")
        .args(["/C", "start", "", &clean_path])
        .spawn();

    #[cfg(target_os = "macos")]
    let fallback_res = Command::new("open").arg(&target).spawn();

    #[cfg(all(unix, not(target_os = "macos")))]
    let fallback_res = Command::new("xdg-open").arg(&target).spawn();

    fallback_res.map_err(|err| {
        format!("未检测到 VS Code CLI (`code`)，且调用系统默认程序打开失败: {err}")
    })?;

    Ok(ExternalOpenResult {
        ok: true,
        used_editor: "System Default".to_string(),
        fallback_used: true,
        message: format!(
            "未检测到 VS Code CLI (`code`)，已回退系统默认程序打开 {relative_path}（请手动跳转至第 {line_no} 行）"
        ),
    })
}

/// F4.3：读取当前项目存储在应用本地数据目录的节点微调记录。
#[tauri::command]
fn load_project_annotations(
    project_id: String,
    app: AppHandle,
) -> Result<ProjectAnnotations, String> {
    let storage = app_storage_root(&app)
        .ok_or_else(|| "无法访问应用本地数据目录".to_string())?;
    Ok(core_load_project_annotations(&storage, &project_id))
}

/// F4.3：更新并持久化单个节点的中文改名 / 隐藏 / 折叠 / 高亮状态。
#[tauri::command]
fn update_node_annotation(
    project_id: String,
    node_id: String,
    patch: NodeAnnotationPatch,
    app: AppHandle,
) -> Result<ProjectAnnotations, String> {
    let storage = app_storage_root(&app)
        .ok_or_else(|| "无法访问应用本地数据目录".to_string())?;
    core_upsert_node_annotation(&storage, &project_id, &node_id, &patch)
        .map_err(|err| format!("保存节点微调状态失败: {err}"))
}

/// F4.3：恢复单个或全部已隐藏节点。
#[tauri::command]
fn restore_hidden_nodes(
    project_id: String,
    node_ids: Option<Vec<String>>,
    app: AppHandle,
) -> Result<ProjectAnnotations, String> {
    let storage = app_storage_root(&app)
        .ok_or_else(|| "无法访问应用本地数据目录".to_string())?;
    core_restore_hidden_annotations(&storage, &project_id, node_ids.as_deref())
        .map_err(|err| format!("恢复已隐藏节点失败: {err}"))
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
            build_call_flow,
            get_source_trace,
            reveal_in_explorer,
            open_in_editor,
            load_project_annotations,
            update_node_annotation,
            restore_hidden_nodes,
            get_engine_info
        ])
        .run(tauri::generate_context!())
        .expect("error while running RepoAtlas Tauri application");
}
