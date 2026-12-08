use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use ignore::WalkBuilder;
use thiserror::Error;

use crate::aggregator::{
    build_compact_graph_view, compute_hotspot_directories, compute_isolated_module_count,
    mark_circular_edges_in_place,
};
use crate::discovery::{classify_extension_language, detect_lightweight_stack};
use crate::infra::{classify_driver_import, InfraCategory, InfraScanner};
use crate::ir::{
    ArchitectureLayer, CallRelation, DegradedLanguageNotice, EdgeKind, EntryPoint, EntryPointKind,
    GraphEdge, GraphNode, LanguageStat, LayerKind, NodeKind, ProjectGraphIR, ProjectSummary,
    SourceLocation, StateMachine, GRAPH_IR_SCHEMA_VERSION,
};
use crate::parser::{parse_source_file, ParsedFileFacts, SourceLanguage};
use crate::stable_id::{
    clean_display_path, compute_project_hash, normalize_relative_path, normalize_root_path,
    stable_edge_id, stable_entry_id, stable_node_id,
};
use crate::tsconfig::{probe_ts_candidates, TsConfigResolver};

/// 单文件最大解析体积：1 MB（遵循 PRD 5.2 防卡死红线）。
const MAX_FILE_SIZE_BYTES: u64 = 1024 * 1024;

/// 强过滤黑名单目录（始终跳过，PRD F1.3）。
pub const IGNORED_DIR_NAMES: &[&str] = &[
    ".git",
    ".svn",
    "node_modules",
    "dist",
    "build",
    "out",
    "target",
    "bin",
    "obj",
    "vendor",
    ".venv",
    "venv",
    "__pycache__",
    ".idea",
    ".vscode",
    ".next",
    ".nuxt",
    "coverage",
];

#[derive(Debug, Error)]
pub enum ScanError {
    #[error("路径不存在，请检查目录是否有效: {0}")]
    PathNotFound(String),
    #[error("请选择项目目录（当前路径不是有效文件夹）: {0}")]
    NotADirectory(String),
    #[error("无法读取目标路径: {0}")]
    Io(#[from] std::io::Error),
}

#[derive(Debug, Clone)]
pub struct ScanOptions {
    pub respect_gitignore: bool,
    pub max_file_size_bytes: u64,
}

impl Default for ScanOptions {
    fn default() -> Self {
        Self {
            respect_gitignore: true,
            max_file_size_bytes: MAX_FILE_SIZE_BYTES,
        }
    }
}

struct AnalyzedFile {
    relative_path: String,
    language: SourceLanguage,
    line_count: usize,
    facts: ParsedFileFacts,
}

struct DegradedFile {
    relative_path: String,
    dir_key: String,
    language: String,
    extension: String,
    line_count: usize,
    route_hints: Vec<(String, String, usize)>,
    internal_refs: Vec<(String, usize)>,
    infra_drivers: Vec<(InfraCategory, usize)>,
}

/// 扫描本地目录并生成统一 `ProjectGraphIR`（三层静态分析管线 + 未知语言降级 + 精简聚合视图）。
pub fn scan_project(root: impl AsRef<Path>) -> Result<ProjectGraphIR, ScanError> {
    scan_project_with_options(root, &ScanOptions::default())
}

/// 带自定义选项扫描本地目录并生成统一 `ProjectGraphIR`。
pub fn scan_project_with_options(
    root: impl AsRef<Path>,
    options: &ScanOptions,
) -> Result<ProjectGraphIR, ScanError> {
    let root_path = root.as_ref();
    if !root_path.exists() {
        return Err(ScanError::PathNotFound(root_path.display().to_string()));
    }
    if !root_path.is_dir() {
        return Err(ScanError::NotADirectory(root_path.display().to_string()));
    }

    let canonical_root = fs::canonicalize(root_path)?;
    let project_hash = compute_project_hash(&canonical_root);
    let project_name = canonical_root
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("unnamed-project")
        .to_string();

    let mut warnings = Vec::<String>::new();
    let mut visited_canonical_files = HashSet::<String>::new();
    let mut visited_canonical_dirs = HashSet::<String>::new();
    visited_canonical_dirs.insert(normalize_root_path(&canonical_root));

    let mut analyzed_files = Vec::<AnalyzedFile>::new();
    let mut degraded_files = Vec::<DegradedFile>::new();
    let mut dir_stats = BTreeMap::<String, (usize, usize)>::new();
    let mut total_directories = 0usize;
    let mut total_files = 0usize;
    let mut ignored_files = 0usize;
    let mut total_lines = 0usize;

    let (base_frameworks, base_infra) = detect_lightweight_stack(&canonical_root);
    let mut detected_frameworks: BTreeSet<String> = base_frameworks.into_iter().collect();
    let mut detected_infra: BTreeSet<String> = base_infra.into_iter().collect();
    let mut infra_scanner = InfraScanner::default();
    let mut tsconfig_resolver = TsConfigResolver::default();

    let mut walker = WalkBuilder::new(&canonical_root);
    walker
        .hidden(false)
        .git_ignore(options.respect_gitignore)
        .require_git(false)
        .git_global(false)
        .git_exclude(options.respect_gitignore)
        .filter_entry(|entry| {
            if entry.depth() == 0 {
                return true;
            }
            if entry.file_type().map(|ft| ft.is_dir()).unwrap_or(false) {
                if let Some(name) = entry.file_name().to_str() {
                    if is_blacklisted_dir(name) {
                        return false;
                    }
                }
            }
            true
        });

    for entry_result in walker.build() {
        let entry = match entry_result {
            Ok(e) => e,
            Err(err) => {
                warnings.push(format!("跳过不可读路径: {err}"));
                continue;
            }
        };

        let path = entry.path();
        if entry.file_type().map(|ft| ft.is_dir()).unwrap_or(false) {
            if entry.depth() > 0 {
                if let Ok(canon_dir) = fs::canonicalize(path) {
                    if visited_canonical_dirs.insert(normalize_root_path(&canon_dir)) {
                        total_directories += 1;
                    }
                }
            }
            continue;
        }

        if !entry.file_type().map(|ft| ft.is_file()).unwrap_or(false) {
            continue;
        }

        let canonical_file = match fs::canonicalize(path) {
            Ok(p) => p,
            Err(err) => {
                warnings.push(format!("无法规范化路径 {}: {err}", clean_display_path(path)));
                ignored_files += 1;
                continue;
            }
        };

        // Windows Junction / Symlink Canonical Path 去重
        if !visited_canonical_files.insert(normalize_root_path(&canonical_file)) {
            continue;
        }

        let rel_path = match path.strip_prefix(&canonical_root) {
            Ok(rel) => normalize_relative_path(&rel.to_string_lossy()),
            Err(_) => continue,
        };

        if is_generated_or_minified(&rel_path) {
            ignored_files += 1;
            continue;
        }

        total_files += 1;

        let metadata = match fs::metadata(path) {
            Ok(m) => m,
            Err(_) => {
                ignored_files += 1;
                continue;
            }
        };

        if metadata.len() > options.max_file_size_bytes {
            ignored_files += 1;
            warnings.push(format!("文件超过 1MB 已自动跳过: {rel_path}"));
            continue;
        }

        let file_name_lower = Path::new(&rel_path)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();

        // 加载项目内 tsconfig.json / jsconfig.json（支持子包多配置）
        if file_name_lower == "tsconfig.json"
            || file_name_lower == "tsconfig.app.json"
            || file_name_lower == "jsconfig.json"
        {
            tsconfig_resolver.load_config_file(&canonical_root, &rel_path);
        }

        // 第一层：通用基础设施配置文件扫描（语言无关）
        if InfraScanner::is_infra_file(&rel_path) {
            if let Ok(raw) = fs::read(path) {
                if let Ok(text) = String::from_utf8(raw) {
                    infra_scanner.scan_file(&rel_path, &text);
                }
            }
            // `.sql` 以外的配置文件不作为代码 AST 节点继续解析
            if !file_name_lower.ends_with(".sql") {
                continue;
            }
        }

        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");

        // 第二层：核心深度 AST 语言（TS / JS / Vue / Python）
        if let Some(language) = SourceLanguage::from_extension(ext) {
            let raw_bytes = match fs::read(path) {
                Ok(b) => b,
                Err(err) => {
                    warnings.push(format!("读取失败已跳过 {rel_path}: {err}"));
                    ignored_files += 1;
                    continue;
                }
            };

            let content = match String::from_utf8(raw_bytes) {
                Ok(s) => s,
                Err(_) => {
                    warnings.push(format!("非 UTF-8 编码文件已跳过: {rel_path}"));
                    ignored_files += 1;
                    continue;
                }
            };

            let line_count = content.lines().count();
            total_lines += line_count;
            record_dir_stat(&mut dir_stats, &rel_path, line_count);

            match parse_source_file(language, &content) {
                Ok(facts) => {
                    if facts.has_syntax_errors {
                        warnings.push(format!(
                            "文件存在局部语法错误，已启用 Tree-sitter 容错模式解析: {rel_path}"
                        ));
                    }
                    detect_code_framework_signals(&facts, &mut detected_frameworks);
                    analyzed_files.push(AnalyzedFile {
                        relative_path: rel_path,
                        language,
                        line_count,
                        facts,
                    });
                }
                Err(err) => {
                    warnings.push(format!("AST 解析失败 {rel_path}: {err}"));
                }
            }
            continue;
        }

        // 第三层：未知/未启用深度 AST 语言自动降级（Go / Java / C# / Rust / PHP / Ruby / C++ 等，PRD F2.3）
        if let Some(lang_name) = classify_extension_language(ext) {
            if lang_name == "SQL" {
                // SQL 已由基础设施层处理
                continue;
            }
            let raw_bytes = match fs::read(path) {
                Ok(b) => b,
                Err(err) => {
                    warnings.push(format!("读取失败已跳过 {rel_path}: {err}"));
                    ignored_files += 1;
                    continue;
                }
            };
            let content = match String::from_utf8(raw_bytes) {
                Ok(s) => s,
                Err(_) => {
                    warnings.push(format!("非 UTF-8 编码文件已跳过: {rel_path}"));
                    ignored_files += 1;
                    continue;
                }
            };

            let line_count = content.lines().count();
            total_lines += line_count;
            record_dir_stat(&mut dir_stats, &rel_path, line_count);

            let dir_key = parent_dir_key(&rel_path);
            let (route_hints, internal_refs, infra_drivers) =
                extract_degraded_skeleton_signals(lang_name, &content);

            degraded_files.push(DegradedFile {
                relative_path: rel_path,
                dir_key,
                language: lang_name.to_string(),
                extension: format!(".{}", ext.to_ascii_lowercase()),
                line_count,
                route_hints,
                internal_refs,
                infra_drivers,
            });
        }
    }

    // 确定性排序
    analyzed_files.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));
    degraded_files.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));

    // 建立详细节点、语言统计、入口点、状态机与源码映射
    let mut path_to_node_id = HashMap::<String, String>::new();
    let mut lang_stats = BTreeMap::<String, (usize, usize)>::new();
    let mut nodes = Vec::<GraphNode>::new();
    let mut entry_points = Vec::<EntryPoint>::new();
    let mut state_machines = Vec::<StateMachine>::new();
    let mut external_endpoint_count = 0usize;

    // 预先收集各文件导出的符号名，用于精确建立跨文件调用边
    let mut file_exported_symbols = HashMap::<String, HashSet<String>>::new();
    for file in &analyzed_files {
        let syms: HashSet<String> = file
            .facts
            .defined_symbols
            .iter()
            .map(|s| s.name.clone())
            .collect();
        file_exported_symbols.insert(file.relative_path.clone(), syms);
    }

    for file in &analyzed_files {
        let lang_entry = lang_stats
            .entry(file.language.display_name().to_string())
            .or_insert((0, 0));
        lang_entry.0 += 1;
        lang_entry.1 += file.line_count;

        let qualified_name = derive_module_qualified_name(&file.relative_path);
        let node_id = stable_node_id(&project_hash, &file.relative_path, &qualified_name);
        let is_utility = is_utility_path(&file.relative_path);
        let layer = classify_layer_with_ast(&file.relative_path, file.language, &file.facts);
        let kind = classify_node_kind(layer, is_utility);

        path_to_node_id.insert(file.relative_path.clone(), node_id.clone());

        let module_group = derive_entry_module_group(&file.relative_path);

        // HTTP / Cron / CLI 等 AST 入口
        for ep in &file.facts.entry_points {
            entry_points.push(EntryPoint {
                id: stable_entry_id(&project_hash, &file.relative_path, &ep.qualified_name),
                name: ep.name.clone(),
                kind: ep.kind,
                method: ep.method.clone(),
                route_or_target: ep.route_or_target.clone(),
                node_id: node_id.clone(),
                module_group: Some(module_group.clone()),
                doc_summary: ep.doc_comment.clone().or_else(|| file.facts.doc_summary.clone()),
                location: SourceLocation {
                    relative_path: file.relative_path.clone(),
                    start_line: ep.start_line,
                    end_line: ep.end_line,
                    symbol_name: Some(ep.qualified_name.clone()),
                },
            });
        }

        // React / Vue 页面入口自动识别
        if let Some(page_ep) = detect_frontend_page_entry(&project_hash, file, &node_id) {
            entry_points.push(page_ep);
        }

        // 状态枚举元数据（接入 Graph IR state_machines）
        for st in &file.facts.state_enums {
            state_machines.push(StateMachine {
                id: stable_node_id(&project_hash, &file.relative_path, &st.name),
                name: st.name.clone(),
                states: st.states.clone(),
                transitions: Vec::new(),
                source_location: SourceLocation {
                    relative_path: file.relative_path.clone(),
                    start_line: st.start_line,
                    end_line: st.end_line,
                    symbol_name: Some(st.name.clone()),
                },
            });
        }

        // 代码内引用了外部 HTTP (axios/fetch/requests/httpx) 或数据库/缓存/MQ 客户端驱动
        for http_call in &file.facts.http_calls {
            external_endpoint_count += 1;
            infra_scanner.record_code_inferred_infra(
                InfraCategory::ExternalApi,
                &file.relative_path,
                http_call.start_line,
                &format!("{} {}", http_call.method, http_call.url_or_path),
            );
        }
        for imp in &file.facts.imports {
            if !imp.is_relative {
                if let Some(cat) = classify_driver_import(&imp.specifier) {
                    infra_scanner.record_code_inferred_infra(
                        cat,
                        &file.relative_path,
                        imp.start_line,
                        &format!("源码依赖驱动 `{}`", imp.specifier),
                    );
                }
            }
        }

        let display_label = derive_display_label(&file.relative_path);
        nodes.push(GraphNode {
            id: node_id,
            label: display_label.clone(),
            original_label: Some(display_label),
            custom_name: None,
            qualified_name: qualified_name.clone(),
            kind,
            layer,
            language: Some(file.language.display_name().to_string()),
            relative_path: Some(file.relative_path.clone()),
            file_count: 1,
            line_count: file.line_count,
            summary: file.facts.doc_summary.clone(),
            source_locations: vec![SourceLocation {
                relative_path: file.relative_path.clone(),
                start_line: 1,
                end_line: file.line_count.max(1),
                symbol_name: Some(qualified_name),
            }],
            tags: vec![file.language.display_name().to_string()],
            is_utility,
            hidden: false,
            collapsed: false,
            highlighted: false,
        });
    }

    // 处理未知语言降级：按目录拓扑生成模块节点 + 友好降级提示（绝不空白或报错）
    let mut degraded_notices = Vec::<DegradedLanguageNotice>::new();
    let mut degraded_dir_to_node_id = HashMap::<String, String>::new();
    let mut degraded_edge_candidates = Vec::<(String, String, usize, String)>::new();
    let mut degraded_infra_links = Vec::<(String, InfraCategory, String, usize)>::new();

    if !degraded_files.is_empty() {
        let mut by_lang = BTreeMap::<String, (BTreeSet<String>, usize)>::new();
        let mut by_dir = BTreeMap::<String, Vec<&DegradedFile>>::new();

        for df in &degraded_files {
            let ls = lang_stats.entry(df.language.clone()).or_insert((0, 0));
            ls.0 += 1;
            ls.1 += df.line_count;

            let notice_acc = by_lang
                .entry(df.language.clone())
                .or_insert_with(|| (BTreeSet::new(), 0));
            notice_acc.0.insert(df.extension.clone());
            notice_acc.1 += 1;

            by_dir.entry(df.dir_key.clone()).or_default().push(df);
        }

        // 生成可读降级提示
        for (lang, (exts, count)) in &by_lang {
            let ext_list: Vec<String> = exts.iter().cloned().collect();
            let message = format!(
                "部分 {lang} 文件（{}，共 {count} 个）采用通用目录结构与包依赖模式解析",
                ext_list.join(" / ")
            );
            warnings.push(message.clone());
            degraded_notices.push(DegradedLanguageNotice {
                language: lang.clone(),
                extensions: ext_list,
                file_count: *count,
                message,
            });
        }

        for (dir_key, files) in &by_dir {
            let qualified = format!("topology.{}", dir_key.replace('/', "."));
            let node_id = stable_node_id(&project_hash, dir_key, &qualified);
            degraded_dir_to_node_id.insert(dir_key.clone(), node_id.clone());

            let total_dir_lines: usize = files.iter().map(|f| f.line_count).sum();
            let primary_lang = files[0].language.clone();
            let has_route = files.iter().any(|f| !f.route_hints.is_empty());
            let is_utility = is_utility_path(dir_key);
            let layer = if has_route {
                LayerKind::Interface
            } else {
                classify_layer_by_path(dir_key)
            };
            let kind = classify_node_kind(layer, is_utility);

            let mut locs = Vec::new();
            for f in files.iter().take(10) {
                locs.push(SourceLocation {
                    relative_path: f.relative_path.clone(),
                    start_line: 1,
                    end_line: f.line_count.max(1),
                    symbol_name: Some(f.relative_path.clone()),
                });
                for (method, route, line_no) in &f.route_hints {
                    let is_cron = method == "CRON";
                    entry_points.push(EntryPoint {
                        id: stable_entry_id(
                            &project_hash,
                            &f.relative_path,
                            &format!("degraded.{}.{}.{}", if is_cron { "cron" } else { "http" }, method.to_lowercase(), route),
                        ),
                        name: format!("{method} {route}"),
                        kind: if is_cron { EntryPointKind::CronJob } else { EntryPointKind::HttpApi },
                        method: Some(method.clone()),
                        route_or_target: Some(route.clone()),
                        node_id: node_id.clone(),
                        module_group: Some(derive_entry_module_group(&f.relative_path)),
                        doc_summary: None,
                        location: SourceLocation {
                            relative_path: f.relative_path.clone(),
                            start_line: *line_no,
                            end_line: *line_no,
                            symbol_name: Some(route.clone()),
                        },
                    });
                }
                for (ref_token, line_no) in &f.internal_refs {
                    degraded_edge_candidates.push((
                        node_id.clone(),
                        ref_token.clone(),
                        *line_no,
                        f.relative_path.clone(),
                    ));
                }
                for (cat, line_no) in &f.infra_drivers {
                    infra_scanner.record_code_inferred_infra(
                        *cat,
                        &f.relative_path,
                        *line_no,
                        &format!("{primary_lang} 源码中引用 {} 依赖", cat.display_name()),
                    );
                    degraded_infra_links.push((node_id.clone(), *cat, f.relative_path.clone(), *line_no));
                }
            }

            let label = if dir_key == "root" {
                format!("{project_name} (根目录)")
            } else {
                dir_key.clone()
            };

            nodes.push(GraphNode {
                id: node_id,
                label: label.clone(),
                original_label: Some(label),
                custom_name: None,
                qualified_name: qualified,
                kind,
                layer,
                language: Some(primary_lang.clone()),
                relative_path: Some(dir_key.clone()),
                file_count: files.len(),
                line_count: total_dir_lines,
                summary: Some(format!(
                    "通用目录拓扑模块（{primary_lang} · {} 个文件）",
                    files.len()
                )),
                source_locations: locs,
                tags: vec![primary_lang, "目录拓扑".to_string()],
                is_utility,
                hidden: false,
                collapsed: false,
                highlighted: false,
            });
        }
    }

    // 合并基础设施徽章并构建基础设施节点（PostgreSQL / Redis / MQ / Nginx / External 等）
    for badge in &infra_scanner.badges {
        detected_infra.insert(badge.clone());
    }
    let (infra_nodes, infra_cat_to_node_id) = infra_scanner.build_infra_nodes(&project_hash);
    let infrastructure_node_count = infra_nodes.len();
    nodes.extend(infra_nodes);

    // 解析边：Import 边 + 跨文件 Call 边 + DataAccess/HttpRequest 基础设施边 + F3.3 调用链事实表
    let mut edge_acc = BTreeMap::<
        (String, String, EdgeKind),
        (BTreeSet<String>, Vec<SourceLocation>),
    >::new();
    let mut call_relations = Vec::<CallRelation>::new();
    let mut call_rel_seen = HashSet::<(String, Option<String>, String, bool)>::new();
    let mut call_rel_seq = 0usize;

    for file in &analyzed_files {
        let Some(source_id) = path_to_node_id.get(&file.relative_path) else {
            continue;
        };

        // 记录当前文件 `本地符号名 -> (目标相对路径, 目标节点ID, 是否命名空间)` 以解析精确跨文件函数调用边
        let mut local_symbol_targets = HashMap::<String, (String, String, bool)>::new();
        // 记录外部第三方包导入绑定（用于识别未解析的外部 SDK 调用）
        let mut external_symbol_pkgs = HashMap::<String, String>::new();

        for imp in &file.facts.imports {
            let resolved_path = match file.language {
                SourceLanguage::TypeScript
                | SourceLanguage::Tsx
                | SourceLanguage::JavaScript
                | SourceLanguage::Jsx
                | SourceLanguage::Vue => resolve_ts_import(
                    &file.relative_path,
                    &imp.specifier,
                    &path_to_node_id,
                    &tsconfig_resolver,
                ),
                SourceLanguage::Python => {
                    resolve_python_import(&file.relative_path, &imp.specifier, &path_to_node_id)
                }
            };

            if let Some(target_rel) = resolved_path {
                if let Some(target_id) = path_to_node_id.get(&target_rel) {
                    if source_id != target_id {
                        let entry = edge_acc
                            .entry((source_id.clone(), target_id.clone(), EdgeKind::Import))
                            .or_default();
                        entry.1.push(SourceLocation {
                            relative_path: file.relative_path.clone(),
                            start_line: imp.start_line,
                            end_line: imp.end_line,
                            symbol_name: Some(imp.specifier.clone()),
                        });

                        for sym in &imp.imported_symbols {
                            local_symbol_targets.insert(
                                sym.local_name.clone(),
                                (target_rel.clone(), target_id.clone(), sym.is_namespace),
                            );
                        }
                    }
                }
            } else if !imp.is_relative {
                // 匹配外部中间件/数据库驱动依赖 -> 连向基础设施节点
                if let Some(cat) = classify_driver_import(&imp.specifier) {
                    if let Some(infra_id) = infra_cat_to_node_id.get(&cat) {
                        let entry = edge_acc
                            .entry((source_id.clone(), infra_id.clone(), EdgeKind::DataAccess))
                            .or_default();
                        entry.0.insert(cat.badge_name().to_string());
                        entry.1.push(SourceLocation {
                            relative_path: file.relative_path.clone(),
                            start_line: imp.start_line,
                            end_line: imp.end_line,
                            symbol_name: Some(imp.specifier.clone()),
                        });

                        let key = (
                            source_id.clone(),
                            Some(infra_id.clone()),
                            cat.badge_name().to_string(),
                            false,
                        );
                        if call_rel_seen.insert(key) {
                            call_rel_seq += 1;
                            call_relations.push(CallRelation {
                                id: format!("call_{call_rel_seq:05}"),
                                source_node_id: source_id.clone(),
                                target_node_id: Some(infra_id.clone()),
                                callee_name: cat.badge_name().to_string(),
                                receiver: Some(imp.specifier.clone()),
                                edge_kind: EdgeKind::DataAccess,
                                label: Some(format!("数据/中间件访问 ({})", cat.badge_name())),
                                is_noise: false,
                                is_unresolved: false,
                                is_dynamic: false,
                                location: SourceLocation {
                                    relative_path: file.relative_path.clone(),
                                    start_line: imp.start_line,
                                    end_line: imp.end_line,
                                    symbol_name: Some(imp.specifier.clone()),
                                },
                            });
                        }
                    }
                } else {
                    for sym in &imp.imported_symbols {
                        external_symbol_pkgs.insert(sym.local_name.clone(), imp.specifier.clone());
                    }
                }
            }
        }

        // 跨文件函数/方法调用边（基于导入绑定 + 调用点）以及 F3.3 调用链事实
        for call in &file.facts.call_sites {
            let matched = if let Some(recv) = &call.receiver {
                local_symbol_targets
                    .get(recv)
                    .map(|(t_rel, t_id, _)| (t_rel, t_id, format!("{recv}.{}", call.callee)))
            } else {
                local_symbol_targets
                    .get(&call.callee)
                    .map(|(t_rel, t_id, _)| (t_rel, t_id, call.callee.clone()))
            };

            if let Some((target_rel, target_id, call_label)) = matched {
                if source_id != target_id {
                    // 如果是具名调用，校验目标文件是否定义了相关符号（命名空间调用直接放行）
                    let allow = call.receiver.is_some()
                        || file_exported_symbols
                            .get(target_rel)
                            .map(|s| s.is_empty() || s.contains(&call.callee))
                            .unwrap_or(true);
                    if allow {
                        if !call.is_noise {
                            let entry = edge_acc
                                .entry((source_id.clone(), target_id.clone(), EdgeKind::Call))
                                .or_default();
                            if entry.0.len() < 3 {
                                entry.0.insert(call_label.clone());
                            }
                            entry.1.push(SourceLocation {
                                relative_path: file.relative_path.clone(),
                                start_line: call.start_line,
                                end_line: call.end_line,
                                symbol_name: Some(call.callee.clone()),
                            });
                        }

                        let key = (
                            source_id.clone(),
                            Some(target_id.clone()),
                            call_label.clone(),
                            call.is_noise,
                        );
                        if call_rel_seen.insert(key) {
                            call_rel_seq += 1;
                            call_relations.push(CallRelation {
                                id: format!("call_{call_rel_seq:05}"),
                                source_node_id: source_id.clone(),
                                target_node_id: Some(target_id.clone()),
                                callee_name: call.callee.clone(),
                                receiver: call.receiver.clone(),
                                edge_kind: EdgeKind::Call,
                                label: Some(call_label),
                                is_noise: call.is_noise,
                                is_unresolved: false,
                                is_dynamic: call.is_dynamic,
                                location: SourceLocation {
                                    relative_path: file.relative_path.clone(),
                                    start_line: call.start_line,
                                    end_line: call.end_line,
                                    symbol_name: Some(call.callee.clone()),
                                },
                            });
                        }
                    }
                }
            } else if call.is_noise {
                // 记录噪声调用（默认过滤，关闭噪声开关时可在调用流程图查看）
                let display_callee = match &call.receiver {
                    Some(r) => format!("{r}.{}", call.callee),
                    None => call.callee.clone(),
                };
                let key = (source_id.clone(), None, display_callee.clone(), true);
                if call_rel_seen.insert(key) {
                    call_rel_seq += 1;
                    call_relations.push(CallRelation {
                        id: format!("call_{call_rel_seq:05}"),
                        source_node_id: source_id.clone(),
                        target_node_id: None,
                        callee_name: display_callee.clone(),
                        receiver: call.receiver.clone(),
                        edge_kind: EdgeKind::Call,
                        label: Some(display_callee),
                        is_noise: true,
                        is_unresolved: true,
                        is_dynamic: false,
                        location: SourceLocation {
                            relative_path: file.relative_path.clone(),
                            start_line: call.start_line,
                            end_line: call.end_line,
                            symbol_name: Some(call.callee.clone()),
                        },
                    });
                }
            } else if call.is_dynamic {
                // 动态反射 / 回调调用 -> 诚实边界虚线节点
                let display_callee = match &call.receiver {
                    Some(r) => format!("{r}.{}", call.callee),
                    None => call.callee.clone(),
                };
                let key = (source_id.clone(), None, display_callee.clone(), false);
                if call_rel_seen.insert(key) {
                    call_rel_seq += 1;
                    call_relations.push(CallRelation {
                        id: format!("call_{call_rel_seq:05}"),
                        source_node_id: source_id.clone(),
                        target_node_id: None,
                        callee_name: display_callee.clone(),
                        receiver: call.receiver.clone(),
                        edge_kind: EdgeKind::Call,
                        label: Some(format!("动态/回调调用: {display_callee}")),
                        is_noise: false,
                        is_unresolved: true,
                        is_dynamic: true,
                        location: SourceLocation {
                            relative_path: file.relative_path.clone(),
                            start_line: call.start_line,
                            end_line: call.end_line,
                            symbol_name: Some(call.callee.clone()),
                        },
                    });
                }
            } else {
                // 检查是否为第三方外部 SDK 调用（未解析到本地文件）
                let ext_pkg = call
                    .receiver
                    .as_ref()
                    .and_then(|r| external_symbol_pkgs.get(r))
                    .or_else(|| external_symbol_pkgs.get(&call.callee));
                if let Some(pkg) = ext_pkg {
                    let display_callee = match &call.receiver {
                        Some(r) => format!("{r}.{}", call.callee),
                        None => call.callee.clone(),
                    };
                    let key = (source_id.clone(), None, display_callee.clone(), false);
                    if call_rel_seen.insert(key) {
                        call_rel_seq += 1;
                        call_relations.push(CallRelation {
                            id: format!("call_{call_rel_seq:05}"),
                            source_node_id: source_id.clone(),
                            target_node_id: None,
                            callee_name: format!("{display_callee} ({pkg})"),
                            receiver: call.receiver.clone(),
                            edge_kind: EdgeKind::Call,
                            label: Some(format!("外部依赖: {display_callee}")),
                            is_noise: false,
                            is_unresolved: true,
                            is_dynamic: false,
                            location: SourceLocation {
                                relative_path: file.relative_path.clone(),
                                start_line: call.start_line,
                                end_line: call.end_line,
                                symbol_name: Some(call.callee.clone()),
                            },
                        });
                    }
                }
            }
        }

        // 外部 HTTP 调用边（axios / fetch / requests / httpx -> ExternalApi 节点）
        if !file.facts.http_calls.is_empty() {
            if let Some(ext_id) = infra_cat_to_node_id.get(&InfraCategory::ExternalApi) {
                let entry = edge_acc
                    .entry((source_id.clone(), ext_id.clone(), EdgeKind::HttpRequest))
                    .or_default();
                for hc in &file.facts.http_calls {
                    let lbl = format!("{} {}", hc.method, hc.url_or_path);
                    if entry.0.len() < 2 {
                        entry.0.insert(lbl.clone());
                    }
                    entry.1.push(SourceLocation {
                        relative_path: file.relative_path.clone(),
                        start_line: hc.start_line,
                        end_line: hc.end_line,
                        symbol_name: Some(hc.url_or_path.clone()),
                    });
                    let key = (source_id.clone(), Some(ext_id.clone()), lbl.clone(), false);
                    if call_rel_seen.insert(key) {
                        call_rel_seq += 1;
                        call_relations.push(CallRelation {
                            id: format!("call_{call_rel_seq:05}"),
                            source_node_id: source_id.clone(),
                            target_node_id: Some(ext_id.clone()),
                            callee_name: lbl.clone(),
                            receiver: Some("HTTP".to_string()),
                            edge_kind: EdgeKind::HttpRequest,
                            label: Some(lbl),
                            is_noise: false,
                            is_unresolved: false,
                            is_dynamic: false,
                            location: SourceLocation {
                                relative_path: file.relative_path.clone(),
                                start_line: hc.start_line,
                                end_line: hc.end_line,
                                symbol_name: Some(hc.url_or_path.clone()),
                            },
                        });
                    }
                }
            }
        }
    }

    // 为降级拓扑目录补齐基础内部包依赖边与基础设施边
    for (src_id, token, line_no, rel_path) in degraded_edge_candidates {
        for (dir_key, dst_id) in &degraded_dir_to_node_id {
            if src_id == *dst_id || dir_key == "root" {
                continue;
            }
            let dir_tail = dir_key.rsplit('/').next().unwrap_or(dir_key);
            if token == *dir_key || token.ends_with(&format!("/{dir_key}")) || token == dir_tail {
                let entry = edge_acc
                    .entry((src_id.clone(), dst_id.clone(), EdgeKind::DependsOn))
                    .or_default();
                entry.0.insert("module".to_string());
                entry.1.push(SourceLocation {
                    relative_path: rel_path.clone(),
                    start_line: line_no,
                    end_line: line_no,
                    symbol_name: Some(token.clone()),
                });
                break;
            }
        }
    }
    for (src_id, cat, rel_path, line_no) in degraded_infra_links {
        if let Some(infra_id) = infra_cat_to_node_id.get(&cat) {
            let entry = edge_acc
                .entry((src_id, infra_id.clone(), EdgeKind::DataAccess))
                .or_default();
            entry.0.insert(cat.badge_name().to_string());
            entry.1.push(SourceLocation {
                relative_path: rel_path,
                start_line: line_no,
                end_line: line_no,
                symbol_name: Some(cat.key().to_string()),
            });
        }
    }

    // 如果同一对 (source, target) 同时有 Call 边和 Import 边，保留语义更丰富的 Call 边（合并来源位置），避免重复双线杂乱
    let call_pairs: HashSet<(String, String)> = edge_acc
        .keys()
        .filter(|(_, _, k)| *k == EdgeKind::Call)
        .map(|(s, t, _)| (s.clone(), t.clone()))
        .collect();

    let mut edges: Vec<GraphEdge> = edge_acc
        .into_iter()
        .filter(|((s, t, k), _)| !(*k == EdgeKind::Import && call_pairs.contains(&(s.clone(), t.clone()))))
        .map(|((source, target, kind), (labels, locations))| {
            let label = if !labels.is_empty() {
                Some(labels.into_iter().take(2).collect::<Vec<_>>().join(", "))
            } else {
                Some(match kind {
                    EdgeKind::Import => "import".to_string(),
                    EdgeKind::Call => "call".to_string(),
                    EdgeKind::DataAccess => "data access".to_string(),
                    EdgeKind::HttpRequest => "http".to_string(),
                    EdgeKind::DependsOn => "depends on".to_string(),
                })
            };
            GraphEdge {
                id: stable_edge_id(&source, &target, kind),
                source,
                target,
                kind,
                label,
                weight: locations.len().max(1),
                is_circular: false,
                source_locations: locations,
            }
        })
        .collect();

    let circular_count = mark_circular_edges_in_place(&mut edges);
    let isolated_module_count = compute_isolated_module_count(&nodes, &edges);
    let hotspot_directories = compute_hotspot_directories(&dir_stats);
    let compact_graph = build_compact_graph_view(&project_hash, &nodes, &edges);

    let mut languages: Vec<LanguageStat> = lang_stats
        .into_iter()
        .map(|(language, (file_count, line_count))| LanguageStat {
            language,
            file_count,
            line_count,
        })
        .collect();
    languages.sort_by(|a, b| b.line_count.cmp(&a.line_count).then_with(|| a.language.cmp(&b.language)));

    let analyzed_total = analyzed_files.len() + degraded_files.len();
    let entry_point_count = entry_points.len();

    Ok(ProjectGraphIR {
        schema_version: GRAPH_IR_SCHEMA_VERSION.to_string(),
        project_id: project_hash,
        project_name,
        root_path: clean_display_path(&canonical_root),
        generated_at: current_iso_timestamp(),
        summary: ProjectSummary {
            total_files,
            total_directories,
            analyzed_files: analyzed_total,
            ignored_files,
            total_lines,
            languages,
            frameworks: detected_frameworks.into_iter().collect(),
            infrastructure: detected_infra.into_iter().collect(),
            circular_dependency_count: circular_count,
            isolated_module_count,
            hotspot_directories,
            entry_point_count,
            infrastructure_node_count,
            external_endpoint_count,
            degraded_languages: degraded_notices,
        },
        layers: ArchitectureLayer::defaults(),
        nodes,
        edges,
        compact_graph: Some(compact_graph),
        entry_points,
        state_machines,
        call_relations,
        warnings,
    })
}

pub fn is_blacklisted_dir(name: &str) -> bool {
    IGNORED_DIR_NAMES
        .iter()
        .any(|blocked| blocked.eq_ignore_ascii_case(name))
}

fn is_generated_or_minified(rel_path: &str) -> bool {
    let lower = rel_path.to_ascii_lowercase();
    lower.ends_with(".min.js")
        || lower.ends_with(".bundle.js")
        || lower.contains(".generated.")
        || lower.ends_with(".d.ts")
}

fn record_dir_stat(dir_stats: &mut BTreeMap<String, (usize, usize)>, rel_path: &str, line_count: usize) {
    let dir_key = parent_dir_key(rel_path);
    let entry = dir_stats.entry(dir_key).or_insert((0, 0));
    entry.0 += 1;
    entry.1 += line_count;
}

fn parent_dir_key(rel_path: &str) -> String {
    Path::new(rel_path)
        .parent()
        .map(|p| normalize_relative_path(&p.to_string_lossy()))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "root".to_string())
}

fn derive_module_qualified_name(rel_path: &str) -> String {
    let without_ext = match rel_path.rsplit_once('.') {
        Some((stem, _)) => stem,
        None => rel_path,
    };
    without_ext.replace('/', ".")
}

fn derive_display_label(rel_path: &str) -> String {
    let path = Path::new(rel_path);
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(rel_path);
    if stem == "index" || stem == "__init__" || stem == "mod" || stem == "page" {
        if let Some(parent_name) = path
            .parent()
            .and_then(|p| p.file_name())
            .and_then(|n| n.to_str())
        {
            return format!("{parent_name}/{stem}");
        }
    }
    stem.to_string()
}

fn is_utility_path(rel_path: &str) -> bool {
    let lower = rel_path.to_ascii_lowercase();
    let segments: Vec<&str> = lower.split('/').collect();
    if segments.iter().any(|seg| {
        matches!(
            *seg,
            "utils"
                | "util"
                | "common"
                | "shared"
                | "types"
                | "constants"
                | "helpers"
                | "assets"
                | "tests"
                | "__tests__"
                | "mocks"
                | "fixtures"
        )
    }) {
        return true;
    }
    let file_name = segments.last().copied().unwrap_or("");
    file_name.ends_with(".test.ts")
        || file_name.ends_with(".spec.ts")
        || file_name.ends_with(".test.tsx")
        || file_name.ends_with(".spec.tsx")
        || file_name.ends_with(".test.js")
        || file_name.ends_with(".spec.js")
        || file_name.starts_with("test_")
        || file_name.ends_with("_test.py")
}

fn classify_layer_with_ast(
    rel_path: &str,
    language: SourceLanguage,
    facts: &ParsedFileFacts,
) -> LayerKind {
    // 1. AST 强信号优先：声明了 HTTP 路由装饰器或路由注册的文件归入接口与路由层
    if facts
        .entry_points
        .iter()
        .any(|ep| ep.kind == EntryPointKind::HttpApi)
    {
        return LayerKind::Interface;
    }

    // 2. 路径关键字分层
    let path_layer = classify_layer_by_path(rel_path);
    if path_layer != LayerKind::Business {
        return path_layer;
    }

    // 3. UI 语法特征（JSX / Vue template）归入交互接入层
    if matches!(language, SourceLanguage::Tsx | SourceLanguage::Jsx | SourceLanguage::Vue)
        || facts.has_jsx_or_template
    {
        return LayerKind::Presentation;
    }

    LayerKind::Business
}

fn classify_layer_by_path(rel_path: &str) -> LayerKind {
    let lower = rel_path.to_ascii_lowercase();
    let segments: Vec<&str> = lower.split('/').collect();

    if segments.iter().any(|s| {
        matches!(
            *s,
            "db" | "database"
                | "repositories"
                | "repository"
                | "repo"
                | "dao"
                | "infra"
                | "infrastructure"
                | "storage"
                | "prisma"
                | "cache"
                | "models"
                | "migrations"
                | "clients"
        )
    }) {
        return LayerKind::Infrastructure;
    }

    if segments.iter().any(|s| {
        matches!(
            *s,
            "api"
                | "routes"
                | "routers"
                | "router"
                | "controllers"
                | "controller"
                | "handlers"
                | "handler"
                | "gateway"
                | "endpoints"
                | "middleware"
                | "grpc"
                | "rpc"
        )
    }) {
        return LayerKind::Interface;
    }

    if segments.iter().any(|s| {
        matches!(
            *s,
            "pages"
                | "views"
                | "components"
                | "ui"
                | "screens"
                | "layouts"
                | "templates"
                | "web"
                | "cli"
                | "cmd"
                | "frontend"
        )
    }) {
        return LayerKind::Presentation;
    }

    LayerKind::Business
}

fn classify_node_kind(layer: LayerKind, is_utility: bool) -> NodeKind {
    if is_utility {
        return NodeKind::Module;
    }
    match layer {
        LayerKind::Presentation => NodeKind::Component,
        LayerKind::Interface => NodeKind::Controller,
        LayerKind::Business => NodeKind::Service,
        LayerKind::Infrastructure => NodeKind::Module,
    }
}

fn detect_code_framework_signals(facts: &ParsedFileFacts, frameworks: &mut BTreeSet<String>) {
    for imp in &facts.imports {
        let lower = imp.specifier.to_ascii_lowercase();
        if lower == "react" || lower.starts_with("react/") {
            frameworks.insert("React".to_string());
        } else if lower == "vue" || lower.starts_with("vue-") {
            frameworks.insert("Vue".to_string());
        } else if lower.starts_with("@nestjs/") {
            frameworks.insert("NestJS".to_string());
        } else if lower == "express" {
            frameworks.insert("Express".to_string());
        } else if lower == "fastify" {
            frameworks.insert("Fastify".to_string());
        } else if lower == "koa" {
            frameworks.insert("Koa".to_string());
        } else if lower == "fastapi" || lower.starts_with("fastapi.") {
            frameworks.insert("FastAPI".to_string());
        } else if lower == "flask" || lower.starts_with("flask.") {
            frameworks.insert("Flask".to_string());
        } else if lower == "django" || lower.starts_with("django.") {
            frameworks.insert("Django".to_string());
        }
    }
}

fn detect_frontend_page_entry(
    project_hash: &str,
    file: &AnalyzedFile,
    node_id: &str,
) -> Option<EntryPoint> {
    let lower = file.relative_path.to_ascii_lowercase();
    let is_page_path = lower.contains("/pages/")
        || lower.starts_with("pages/")
        || lower.contains("/views/")
        || lower.starts_with("views/")
        || lower.contains("/screens/")
        || lower.ends_with("/page.tsx")
        || lower.ends_with("/page.jsx")
        || lower.ends_with("/page.vue");

    if !is_page_path {
        return None;
    }

    let is_frontend_lang = matches!(
        file.language,
        SourceLanguage::Tsx | SourceLanguage::Jsx | SourceLanguage::Vue | SourceLanguage::TypeScript
    );
    if !is_frontend_lang {
        return None;
    }

    let label = derive_display_label(&file.relative_path);
    let route_guess = derive_frontend_route(&file.relative_path);
    let display = match &file.facts.doc_summary {
        Some(doc) => format!("PAGE {route_guess} · {doc}"),
        None => format!("PAGE {route_guess} · {label}"),
    };

    Some(EntryPoint {
        id: stable_entry_id(project_hash, &file.relative_path, &format!("page.{label}")),
        name: display,
        kind: EntryPointKind::FrontendPage,
        method: Some("PAGE".to_string()),
        route_or_target: Some(route_guess),
        node_id: node_id.to_string(),
        module_group: Some(derive_entry_module_group(&file.relative_path)),
        doc_summary: file.facts.doc_summary.clone(),
        location: SourceLocation {
            relative_path: file.relative_path.clone(),
            start_line: 1,
            end_line: file.line_count.max(1),
            symbol_name: Some(label),
        },
    })
}

fn derive_entry_module_group(rel_path: &str) -> String {
    let parts: Vec<&str> = rel_path.split('/').filter(|s| !s.is_empty()).collect();
    if parts.len() <= 1 {
        return "root".to_string();
    }
    let dirs = &parts[..parts.len() - 1];
    if dirs.len() >= 2 && matches!(dirs[0], "src" | "app" | "apps" | "packages" | "services" | "backend") {
        dirs[..dirs.len().min(3)].join("/")
    } else {
        dirs[..dirs.len().min(2)].join("/")
    }
}

fn derive_frontend_route(rel_path: &str) -> String {
    let lower = rel_path.replace('\\', "/");
    for marker in ["pages/", "views/", "screens/", "app/"] {
        if let Some(idx) = lower.find(marker) {
            let rest = &lower[idx + marker.len()..];
            let without_ext = rest.rsplit_once('.').map(|(s, _)| s).unwrap_or(rest);
            let cleaned = without_ext
                .trim_end_matches("/index")
                .trim_end_matches("/page");
            if cleaned.is_empty() || cleaned.eq_ignore_ascii_case("index") || cleaned.eq_ignore_ascii_case("home") {
                return "/".to_string();
            }
            return format!("/{}", cleaned.to_ascii_lowercase());
        }
    }
    format!("/{}", derive_display_label(rel_path).to_ascii_lowercase())
}

/// 轻量骨架提取：为 Go / Java / C# / Rust 等未启用深度 AST 的语言保留基础路由、模块引用与基础设施连接。
fn extract_degraded_skeleton_signals(
    lang_name: &str,
    content: &str,
) -> (
    Vec<(String, String, usize)>,
    Vec<(String, usize)>,
    Vec<(InfraCategory, usize)>,
) {
    let mut routes = Vec::new();
    let mut refs = Vec::new();
    let mut infra = Vec::new();

    for (idx, raw_line) in content.lines().enumerate() {
        let line_no = idx + 1;
        let trimmed = raw_line.trim();
        let lower = trimmed.to_ascii_lowercase();

        match lang_name {
            "Java" | "Kotlin" => {
                for (anno, method) in [
                    ("@GetMapping", "GET"),
                    ("@PostMapping", "POST"),
                    ("@PutMapping", "PUT"),
                    ("@DeleteMapping", "DELETE"),
                    ("@PatchMapping", "PATCH"),
                    ("@RequestMapping", "ROUTE"),
                    ("@Scheduled", "CRON"),
                ] {
                    if trimmed.starts_with(anno) {
                        let path = extract_quoted(trimmed).unwrap_or_else(|| "/".to_string());
                        routes.push((method.to_string(), path, line_no));
                    }
                }
                if trimmed.starts_with("import ") {
                    let pkg = trimmed
                        .trim_start_matches("import ")
                        .trim_end_matches(';')
                        .trim();
                    if let Some(seg) = pkg.split('.').rev().nth(1) {
                        refs.push((seg.to_string(), line_no));
                    }
                }
            }
            "Go" => {
                for (needle, method) in [
                    (".GET(", "GET"),
                    (".POST(", "POST"),
                    (".PUT(", "PUT"),
                    (".DELETE(", "DELETE"),
                    ("http.HandleFunc(", "ROUTE"),
                ] {
                    if trimmed.contains(needle) {
                        if let Some(path) = extract_quoted(trimmed) {
                            if path.starts_with('/') {
                                routes.push((method.to_string(), path, line_no));
                            }
                        }
                    }
                }
                if trimmed.starts_with('"') && trimmed.ends_with('"') && trimmed.contains('/') {
                    let pkg = trimmed.trim_matches('"');
                    if let Some(last) = pkg.rsplit('/').next() {
                        refs.push((last.to_string(), line_no));
                    }
                }
            }
            "C#" => {
                for (anno, method) in [
                    ("[HttpGet", "GET"),
                    ("[HttpPost", "POST"),
                    ("[HttpPut", "PUT"),
                    ("[HttpDelete", "DELETE"),
                ] {
                    if trimmed.starts_with(anno) {
                        let path = extract_quoted(trimmed).unwrap_or_else(|| "/".to_string());
                        routes.push((method.to_string(), path, line_no));
                    }
                }
            }
            "Rust" => {
                if let Some(rest) = trimmed.strip_prefix("use crate::") {
                    if let Some(mod_name) = rest.split("::").next() {
                        refs.push((mod_name.trim_end_matches(';').to_string(), line_no));
                    }
                }
            }
            _ => {}
        }

        // 基础设施客户端关键词匹配
        if lower.contains("postgres") || lower.contains("pgx") || lower.contains("npgsql") {
            infra.push((InfraCategory::PostgreSql, line_no));
        } else if lower.contains("mysql") || lower.contains("mariadb") {
            infra.push((InfraCategory::MySql, line_no));
        } else if lower.contains("redis") || lower.contains("jedis") || lower.contains("lettuce") {
            infra.push((InfraCategory::Redis, line_no));
        } else if lower.contains("kafka") {
            infra.push((InfraCategory::Kafka, line_no));
        } else if lower.contains("rabbitmq") || lower.contains("amqp") {
            infra.push((InfraCategory::RabbitMq, line_no));
        }
    }

    (routes, refs, infra)
}

fn extract_quoted(raw: &str) -> Option<String> {
    for q in ['"', '\''] {
        if let Some(s) = raw.find(q) {
            let rest = &raw[s + 1..];
            if let Some(e) = rest.find(q) {
                let val = &rest[..e];
                if !val.is_empty() {
                    return Some(val.to_string());
                }
            }
        }
    }
    None
}

fn resolve_ts_import(
    from_rel_path: &str,
    specifier: &str,
    known_paths: &HashMap<String, String>,
    tsconfig_resolver: &TsConfigResolver,
) -> Option<String> {
    if specifier.starts_with('.') {
        let base_dir = Path::new(from_rel_path).parent().unwrap_or(Path::new(""));
        let joined = normalize_joined_path(base_dir, specifier)?;
        return probe_ts_candidates(&joined, known_paths);
    }

    // 优先使用 tsconfig.json paths / baseUrl 别名映射
    if let Some(found) = tsconfig_resolver.resolve_alias(from_rel_path, specifier, known_paths) {
        return Some(found);
    }

    // 常见约定兜底：`@/` 或 `~/` 默认映射至 `src/`
    if let Some(rest) = specifier
        .strip_prefix("@/")
        .or_else(|| specifier.strip_prefix("~/"))
    {
        if let Some(found) = probe_ts_candidates(&format!("src/{rest}"), known_paths) {
            return Some(found);
        }
    }

    None
}

fn resolve_python_import(
    from_rel_path: &str,
    specifier: &str,
    known_paths: &HashMap<String, String>,
) -> Option<String> {
    let trimmed = specifier.trim();
    if trimmed.is_empty() {
        return None;
    }

    let candidate_base = if trimmed.starts_with('.') {
        let dots = trimmed.chars().take_while(|c| *c == '.').count();
        let rest = &trimmed[dots..];
        let mut dir = Path::new(from_rel_path)
            .parent()
            .unwrap_or(Path::new(""))
            .to_path_buf();
        for _ in 1..dots {
            dir.pop();
        }
        let rest_path = rest.replace('.', "/");
        if rest_path.is_empty() {
            normalize_relative_path(&dir.to_string_lossy())
        } else {
            normalize_joined_path(&dir, &rest_path)?
        }
    } else {
        trimmed.replace('.', "/")
    };

    for suffix in [".py", "/__init__.py"] {
        let candidate = format!("{candidate_base}{suffix}");
        if known_paths.contains_key(&candidate) {
            return Some(candidate);
        }
    }

    // 兼容 src/ 或 app/ 布局
    if !trimmed.starts_with('.') {
        for prefix in ["src/", "backend/", "app/"] {
            for suffix in [".py", "/__init__.py"] {
                let candidate = format!("{prefix}{candidate_base}{suffix}");
                if known_paths.contains_key(&candidate) {
                    return Some(candidate);
                }
            }
        }
    }

    None
}

fn normalize_joined_path(base_dir: &Path, relative_spec: &str) -> Option<String> {
    let mut parts: Vec<String> = base_dir
        .to_string_lossy()
        .replace('\\', "/")
        .split('/')
        .filter(|s| !s.is_empty() && *s != ".")
        .map(ToString::to_string)
        .collect();

    for seg in relative_spec.replace('\\', "/").split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            other => parts.push(other.to_string()),
        }
    }

    Some(parts.join("/"))
}

fn current_iso_timestamp() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format!("unix:{secs}")
}
