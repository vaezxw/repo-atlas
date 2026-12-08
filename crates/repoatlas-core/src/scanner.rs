use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use ignore::WalkBuilder;
use thiserror::Error;

use crate::ir::{
    ArchitectureLayer, EdgeKind, EntryPoint, GraphEdge, GraphNode, LanguageStat, LayerKind,
    NodeKind, ProjectGraphIR, ProjectSummary, SourceLocation, GRAPH_IR_SCHEMA_VERSION,
};
use crate::parser::{parse_source_file, ParsedFileFacts, SourceLanguage};
use crate::stable_id::{
    compute_project_hash, normalize_relative_path, stable_edge_id, stable_entry_id, stable_node_id,
};

/// 单文件最大解析体积：1 MB（遵循 PRD 5.2 防卡死红线）。
const MAX_FILE_SIZE_BYTES: u64 = 1024 * 1024;

/// 强过滤黑名单目录（始终跳过）。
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
    #[error("project path does not exist: {0}")]
    PathNotFound(String),
    #[error("project path is not a directory: {0}")]
    NotADirectory(String),
    #[error("failed to inspect path: {0}")]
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

/// 扫描本地目录并生成统一 `ProjectGraphIR`。
pub fn scan_project(root: impl AsRef<Path>) -> Result<ProjectGraphIR, ScanError> {
    scan_project_with_options(root, &ScanOptions::default())
}

/// 带自定义选项扫描本地目录并生成 `ProjectGraphIR`。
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

    let mut warnings = Vec::new();
    let mut visited_canonical_files = HashSet::<PathBuf>::new();
    let mut analyzed_files = Vec::<AnalyzedFile>::new();
    let mut total_files = 0usize;
    let mut ignored_files = 0usize;
    let mut total_lines = 0usize;
    let mut detected_frameworks = BTreeSet::<String>::new();
    let mut detected_infra = BTreeSet::<String>::new();

    detect_manifest_signals(
        &canonical_root,
        &mut detected_frameworks,
        &mut detected_infra,
    );

    let mut walker = WalkBuilder::new(&canonical_root);
    walker
        .hidden(false)
        .git_ignore(options.respect_gitignore)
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

        if !entry.file_type().map(|ft| ft.is_file()).unwrap_or(false) {
            continue;
        }

        let path = entry.path();
        let canonical_file = match fs::canonicalize(path) {
            Ok(p) => p,
            Err(err) => {
                warnings.push(format!("无法规范化路径 {}: {err}", path.display()));
                ignored_files += 1;
                continue;
            }
        };

        // Junction / Symlink Canonical Path 去重
        if !visited_canonical_files.insert(canonical_file) {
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

        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
        let Some(language) = SourceLanguage::from_extension(ext) else {
            continue;
        };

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

        match parse_source_file(language, &content) {
            Ok(facts) => {
                if facts.has_syntax_errors {
                    warnings.push(format!(
                        "文件存在局部语法错误，已启用 Tree-sitter 容错模式解析: {rel_path}"
                    ));
                }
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
    }

    // 确定性排序，确保多次扫描顺序一致
    analyzed_files.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));

    // 建立相对路径 -> 节点 ID 映射表
    let mut path_to_node_id = HashMap::<String, String>::new();
    let mut lang_stats = BTreeMap::<String, (usize, usize)>::new();
    let mut nodes = Vec::<GraphNode>::new();
    let mut entry_points = Vec::<EntryPoint>::new();

    for file in &analyzed_files {
        let lang_entry = lang_stats
            .entry(file.language.display_name().to_string())
            .or_insert((0, 0));
        lang_entry.0 += 1;
        lang_entry.1 += file.line_count;

        let qualified_name = derive_module_qualified_name(&file.relative_path);
        let node_id = stable_node_id(&project_hash, &file.relative_path, &qualified_name);
        let layer = classify_layer(&file.relative_path, file.language);
        let is_utility = is_utility_path(&file.relative_path);
        let kind = classify_node_kind(layer, is_utility);

        path_to_node_id.insert(file.relative_path.clone(), node_id.clone());

        for ep in &file.facts.entry_points {
            entry_points.push(EntryPoint {
                id: stable_entry_id(&project_hash, &file.relative_path, &ep.qualified_name),
                name: ep.name.clone(),
                kind: ep.kind,
                method: ep.method.clone(),
                route_or_target: ep.route_or_target.clone(),
                node_id: node_id.clone(),
                location: SourceLocation {
                    relative_path: file.relative_path.clone(),
                    start_line: ep.start_line,
                    end_line: ep.end_line,
                    symbol_name: Some(ep.qualified_name.clone()),
                },
            });
        }

        nodes.push(GraphNode {
            id: node_id,
            label: derive_display_label(&file.relative_path),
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
        });
    }

    // 解析 import 边（聚合同一对 source -> target 的多条引用并记录源码位置）
    let mut edge_acc = BTreeMap::<(String, String), Vec<SourceLocation>>::new();

    for file in &analyzed_files {
        let Some(source_id) = path_to_node_id.get(&file.relative_path) else {
            continue;
        };

        for imp in &file.facts.imports {
            let resolved_path = match file.language {
                SourceLanguage::TypeScript
                | SourceLanguage::Tsx
                | SourceLanguage::JavaScript
                | SourceLanguage::Jsx => {
                    resolve_ts_import(&file.relative_path, &imp.specifier, &path_to_node_id)
                }
                SourceLanguage::Python => {
                    resolve_python_import(&file.relative_path, &imp.specifier, &path_to_node_id)
                }
            };

            if let Some(target_rel) = resolved_path {
                if let Some(target_id) = path_to_node_id.get(&target_rel) {
                    if source_id != target_id {
                        edge_acc
                            .entry((source_id.clone(), target_id.clone()))
                            .or_default()
                            .push(SourceLocation {
                                relative_path: file.relative_path.clone(),
                                start_line: imp.start_line,
                                end_line: imp.end_line,
                                symbol_name: Some(imp.specifier.clone()),
                            });
                    }
                }
            }
        }
    }

    let mut edges: Vec<GraphEdge> = edge_acc
        .into_iter()
        .map(|((source, target), locations)| GraphEdge {
            id: stable_edge_id(&source, &target, EdgeKind::Import),
            source,
            target,
            kind: EdgeKind::Import,
            label: Some("import".to_string()),
            weight: locations.len(),
            is_circular: false,
            source_locations: locations,
        })
        .collect();

    let circular_count = mark_circular_edges(&mut edges);

    let languages: Vec<LanguageStat> = lang_stats
        .into_iter()
        .map(|(language, (file_count, line_count))| LanguageStat {
            language,
            file_count,
            line_count,
        })
        .collect();

    Ok(ProjectGraphIR {
        schema_version: GRAPH_IR_SCHEMA_VERSION.to_string(),
        project_id: project_hash,
        project_name,
        root_path: canonical_root.to_string_lossy().to_string(),
        generated_at: current_iso_timestamp(),
        summary: ProjectSummary {
            total_files,
            analyzed_files: analyzed_files.len(),
            ignored_files,
            total_lines,
            languages,
            frameworks: detected_frameworks.into_iter().collect(),
            infrastructure: detected_infra.into_iter().collect(),
            circular_dependency_count: circular_count,
        },
        layers: ArchitectureLayer::defaults(),
        nodes,
        edges,
        entry_points,
        state_machines: Vec::new(),
        warnings,
    })
}

fn is_blacklisted_dir(name: &str) -> bool {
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
    if stem == "index" || stem == "__init__" {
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
    segments.iter().any(|seg| {
        matches!(
            *seg,
            "utils" | "util" | "common" | "shared" | "types" | "constants" | "helpers" | "tests" | "__tests__"
        )
    })
}

fn classify_layer(rel_path: &str, language: SourceLanguage) -> LayerKind {
    let lower = rel_path.to_ascii_lowercase();
    let segments: Vec<&str> = lower.split('/').collect();

    if segments.iter().any(|s| {
        matches!(
            *s,
            "db" | "database" | "repositories" | "repository" | "dao" | "infra" | "infrastructure" | "storage" | "prisma" | "cache" | "models"
        )
    }) {
        return LayerKind::Infrastructure;
    }

    if segments.iter().any(|s| {
        matches!(
            *s,
            "api" | "routes" | "routers" | "router" | "controllers" | "controller" | "handlers" | "handler" | "gateway" | "endpoints" | "middleware"
        )
    }) {
        return LayerKind::Interface;
    }

    if segments.iter().any(|s| {
        matches!(
            *s,
            "pages" | "views" | "components" | "ui" | "screens" | "layouts" | "templates" | "web" | "cli"
        )
    }) || matches!(language, SourceLanguage::Tsx | SourceLanguage::Jsx)
    {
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
        LayerKind::Infrastructure => NodeKind::Database,
    }
}

fn resolve_ts_import(
    from_rel_path: &str,
    specifier: &str,
    known_paths: &HashMap<String, String>,
) -> Option<String> {
    if !specifier.starts_with('.') {
        return None;
    }
    let base_dir = Path::new(from_rel_path).parent().unwrap_or(Path::new(""));
    let joined = normalize_joined_path(base_dir, specifier)?;

    const TS_CANDIDATE_EXTS: &[&str] = &[
        "",
        ".ts",
        ".tsx",
        ".js",
        ".jsx",
        ".mts",
        ".mjs",
        "/index.ts",
        "/index.tsx",
        "/index.js",
        "/index.jsx",
    ];

    // 兼容 ESM TypeScript 中写 `.js` 后缀导入 `.ts` 文件的惯例
    let stripped_js = joined
        .strip_suffix(".js")
        .or_else(|| joined.strip_suffix(".jsx"))
        .or_else(|| joined.strip_suffix(".mjs"));

    for ext in TS_CANDIDATE_EXTS {
        let candidate = format!("{joined}{ext}");
        if known_paths.contains_key(&candidate) {
            return Some(candidate);
        }
    }

    if let Some(stem) = stripped_js {
        for ext in [".ts", ".tsx", ".mts"] {
            let candidate = format!("{stem}{ext}");
            if known_paths.contains_key(&candidate) {
                return Some(candidate);
            }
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

    // 兼容 src/ 布局（如 `from app.service import x` 对应 `src/app/service.py`）
    if !trimmed.starts_with('.') {
        for suffix in [".py", "/__init__.py"] {
            let candidate = format!("src/{candidate_base}{suffix}");
            if known_paths.contains_key(&candidate) {
                return Some(candidate);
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

fn detect_manifest_signals(
    root: &Path,
    frameworks: &mut BTreeSet<String>,
    infra: &mut BTreeSet<String>,
) {
    let pkg_json = root.join("package.json");
    if let Ok(text) = fs::read_to_string(&pkg_json) {
        let lower = text.to_ascii_lowercase();
        for (needle, label) in [
            ("\"react\"", "React"),
            ("\"vue\"", "Vue"),
            ("\"next\"", "Next.js"),
            ("\"@nestjs/core\"", "NestJS"),
            ("\"express\"", "Express"),
            ("\"vite\"", "Vite"),
            ("\"tailwindcss\"", "Tailwind CSS"),
            ("\"@tauri-apps/api\"", "Tauri v2"),
        ] {
            if lower.contains(needle) {
                frameworks.insert(label.to_string());
            }
        }
        for (needle, label) in [
            ("\"prisma\"", "Prisma ORM"),
            ("\"pg\"", "PostgreSQL"),
            ("\"redis\"", "Redis"),
            ("\"ioredis\"", "Redis"),
            ("\"mongoose\"", "MongoDB"),
        ] {
            if lower.contains(needle) {
                infra.insert(label.to_string());
            }
        }
    }

    for py_manifest in ["pyproject.toml", "requirements.txt"] {
        if let Ok(text) = fs::read_to_string(root.join(py_manifest)) {
            let lower = text.to_ascii_lowercase();
            for (needle, label) in [
                ("fastapi", "FastAPI"),
                ("flask", "Flask"),
                ("django", "Django"),
                ("sqlalchemy", "SQLAlchemy"),
            ] {
                if lower.contains(needle) {
                    frameworks.insert(label.to_string());
                }
            }
        }
    }

    if root.join("docker-compose.yml").exists()
        || root.join("docker-compose.yaml").exists()
        || root.join("Dockerfile").exists()
    {
        infra.insert("Docker".to_string());
    }
    if root.join("Cargo.toml").exists() {
        frameworks.insert("Rust / Cargo".to_string());
    }
}

/// 检测简单环路边（存在反向路径或双向边时标记 `is_circular = true`）。
fn mark_circular_edges(edges: &mut [GraphEdge]) -> usize {
    let mut adj = HashMap::<String, Vec<String>>::new();
    for edge in edges.iter() {
        adj.entry(edge.source.clone())
            .or_default()
            .push(edge.target.clone());
    }

    let mut count = 0usize;
    for edge in edges.iter_mut() {
        if can_reach(&adj, &edge.target, &edge.source) {
            edge.is_circular = true;
            count += 1;
        }
    }
    count
}

fn can_reach(adj: &HashMap<String, Vec<String>>, start: &str, goal: &str) -> bool {
    let mut visited = HashSet::<&str>::new();
    let mut stack = vec![start];
    while let Some(curr) = stack.pop() {
        if curr == goal {
            return true;
        }
        if !visited.insert(curr) {
            continue;
        }
        if let Some(neighbors) = adj.get(curr) {
            for next in neighbors {
                stack.push(next.as_str());
            }
        }
    }
    false
}

fn current_iso_timestamp() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format!("unix:{secs}")
}
