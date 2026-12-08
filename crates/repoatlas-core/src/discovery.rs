use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use crate::ir::{DiscoveredProject, DiscoveryResult, LanguageShare};
use crate::scanner::{is_blacklisted_dir, ScanError};
use crate::stable_id::{
    clean_display_path, compute_project_hash, normalize_relative_path, normalize_root_path,
};

/// 发现阶段单项目浅层统计深度与最大抽样文件数（保证 50 项目 < 2s 红线）。
const SHALLOW_STAT_MAX_DEPTH: usize = 4;
const SHALLOW_STAT_FILE_CAP: usize = 4000;

/// 父目录批量发现选项（PRD F1.2）。
#[derive(Debug, Clone)]
pub struct DiscoveryOptions {
    /// 最大递归深度（默认 3，允许范围 1..=5）。
    pub max_depth: usize,
}

impl Default for DiscoveryOptions {
    fn default() -> Self {
        Self { max_depth: 3 }
    }
}

impl DiscoveryOptions {
    pub fn clamped_max_depth(&self) -> usize {
        self.max_depth.clamp(1, 5)
    }
}

#[derive(Debug, Clone)]
struct CandidateProject {
    display_path: PathBuf,
    canonical_path: PathBuf,
    canonical_key: String,
    relative_path: String,
    markers: Vec<String>,
    is_monorepo: bool,
    is_monorepo_child: bool,
}

/// F1.1：单项目直接导入与轻量元信息识别（不运行全量 AST）。
pub fn inspect_single_project(root: impl AsRef<Path>) -> Result<DiscoveredProject, ScanError> {
    let root_path = root.as_ref();
    if !root_path.exists() {
        return Err(ScanError::PathNotFound(root_path.display().to_string()));
    }
    if !root_path.is_dir() {
        return Err(ScanError::NotADirectory(root_path.display().to_string()));
    }

    let canonical = fs::canonicalize(root_path)?;
    let canonical_key = normalize_root_path(&canonical);
    let markers = detect_root_markers(&canonical);
    let is_monorepo = is_monorepo_root(&canonical, &markers);

    let candidate = CandidateProject {
        display_path: canonical.clone(),
        canonical_path: canonical,
        canonical_key,
        relative_path: ".".to_string(),
        markers,
        is_monorepo,
        is_monorepo_child: false,
    };

    Ok(build_discovered_project(&candidate, None))
}

/// F1.2：父目录并发批量扫描发现（默认深度 3，支持 1~5 层、Monorepo 白名单、Junction Canonical Path 去重与中途取消）。
pub fn discover_projects(
    parent: impl AsRef<Path>,
    options: &DiscoveryOptions,
    cancel_flag: Option<Arc<AtomicBool>>,
) -> Result<DiscoveryResult, ScanError> {
    let started = Instant::now();
    let parent_path = parent.as_ref();
    if !parent_path.exists() {
        return Err(ScanError::PathNotFound(parent_path.display().to_string()));
    }
    if !parent_path.is_dir() {
        return Err(ScanError::NotADirectory(parent_path.display().to_string()));
    }

    let canonical_parent = fs::canonicalize(parent_path)?;
    let parent_canonical_key = normalize_root_path(&canonical_parent);
    let max_depth = options.clamped_max_depth();

    let mut warnings = Vec::<String>::new();
    let mut visited_canonical_dirs = HashSet::<String>::new();
    visited_canonical_dirs.insert(parent_canonical_key.clone());

    let mut candidates = Vec::<CandidateProject>::new();
    let mut deduplicated_junctions = 0usize;
    let mut cancelled = false;

    // 队列元素: (展示路径, 当前深度, 是否位于 Monorepo 内部)
    let mut queue = VecDeque::<(PathBuf, usize, bool)>::new();
    queue.push_back((canonical_parent.clone(), 0, false));

    while let Some((dir_path, depth, under_monorepo)) = queue.pop_front() {
        if is_cancelled(&cancel_flag) {
            cancelled = true;
            break;
        }
        if depth >= max_depth {
            continue;
        }

        let entries = match fs::read_dir(&dir_path) {
            Ok(iter) => iter,
            Err(err) => {
                warnings.push(format!("无权限或无法读取目录 {}: {err}", clean_display_path(&dir_path)));
                continue;
            }
        };

        let mut child_dirs = Vec::<PathBuf>::new();
        for entry_res in entries {
            let entry = match entry_res {
                Ok(e) => e,
                Err(err) => {
                    warnings.push(format!("读取目录项失败: {err}"));
                    continue;
                }
            };
            let file_name = entry.file_name();
            let name_str = file_name.to_string_lossy();
            if is_blacklisted_dir(&name_str) {
                continue;
            }
            // 使用 path.is_dir() 可穿透 Windows Directory Junction 与 Symlink 到目标目录
            let path = entry.path();
            if path.is_dir() {
                child_dirs.push(path);
            }
        }
        // 确定性排序，避免不同文件系统顺序导致去重保留路径抖动
        child_dirs.sort();

        for child_path in child_dirs {
            if is_cancelled(&cancel_flag) {
                cancelled = true;
                break;
            }

            let canonical_child = match fs::canonicalize(&child_path) {
                Ok(c) => c,
                Err(err) => {
                    warnings.push(format!(
                        "跳过无效符号链接或无权限目录 {}: {err}",
                        clean_display_path(&child_path)
                    ));
                    continue;
                }
            };

            let canonical_key = normalize_root_path(&canonical_child);
            if !visited_canonical_dirs.insert(canonical_key.clone()) {
                // Canonical Path 已出现过：说明是 Windows Directory Junction / Symlink 指向重复物理目录或循环链接
                deduplicated_junctions += 1;
                continue;
            }

            let markers = detect_root_markers(&canonical_child);
            let next_depth = depth + 1;

            if !markers.is_empty() {
                let is_monorepo = is_monorepo_root(&canonical_child, &markers);
                let rel = child_path
                    .strip_prefix(&canonical_parent)
                    .map(|p| normalize_relative_path(&p.to_string_lossy()))
                    .unwrap_or_else(|_| {
                        child_path
                            .file_name()
                            .map(|n| n.to_string_lossy().to_string())
                            .unwrap_or_default()
                    });

                candidates.push(CandidateProject {
                    display_path: child_path.clone(),
                    canonical_path: canonical_child,
                    canonical_key,
                    relative_path: rel,
                    markers,
                    is_monorepo,
                    is_monorepo_child: under_monorepo,
                });

                // 命中根特征即停止向下递归，仅 Monorepo 白名单例外继续向内发现子包
                if is_monorepo && next_depth < max_depth {
                    queue.push_back((child_path, next_depth, true));
                }
            } else if next_depth < max_depth {
                queue.push_back((child_path, next_depth, under_monorepo));
            }
        }
    }

    // 并发执行各候选项目的轻量元信息提取（浅层语言统计 + 清单框架/基建 + Git 分支与 remote）
    let mut projects = if cancelled || candidates.is_empty() {
        Vec::new()
    } else {
        let worker_count = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4)
            .clamp(1, 8)
            .min(candidates.len());

        let results = Mutex::new(Vec::<DiscoveredProject>::with_capacity(candidates.len()));
        let chunk_size = candidates.len().div_ceil(worker_count);

        std::thread::scope(|scope| {
            for chunk in candidates.chunks(chunk_size) {
                let results_ref = &results;
                let cancel_ref = cancel_flag.clone();
                scope.spawn(move || {
                    let mut local = Vec::with_capacity(chunk.len());
                    for cand in chunk {
                        if is_cancelled(&cancel_ref) {
                            break;
                        }
                        local.push(build_discovered_project(cand, cancel_ref.as_ref()));
                    }
                    if let Ok(mut guard) = results_ref.lock() {
                        guard.extend(local);
                    }
                });
            }
        });

        if is_cancelled(&cancel_flag) {
            cancelled = true;
        }
        results.into_inner().unwrap_or_default()
    };

    // 标记同源多副本（相同 Git Remote URL 或同项目名不同目录/分支）
    annotate_duplicate_copies(&mut projects);

    // 确定性排序（先按相对路径）
    projects.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));

    Ok(DiscoveryResult {
        parent_path: clean_display_path(&canonical_parent),
        projects,
        elapsed_ms: started.elapsed().as_millis() as u64,
        deduplicated_junctions,
        cancelled,
        warnings,
    })
}

fn is_cancelled(flag: &Option<Arc<AtomicBool>>) -> bool {
    flag.as_ref()
        .map(|f| f.load(Ordering::Relaxed))
        .unwrap_or(false)
}

/// 检测目录根特征文件（PRD F1.2）。
pub fn detect_root_markers(dir: &Path) -> Vec<String> {
    let mut markers = Vec::<String>::new();

    const FIXED_MARKERS: &[&str] = &[
        ".git",
        ".svn",
        "package.json",
        "pom.xml",
        "build.gradle",
        "build.gradle.kts",
        "go.mod",
        "pyproject.toml",
        "requirements.txt",
        "setup.py",
        "Cargo.toml",
    ];

    for marker in FIXED_MARKERS {
        if dir.join(marker).exists() {
            markers.push((*marker).to_string());
        }
    }

    // 检查 *.sln / *.csproj
    if let Ok(entries) = fs::read_dir(dir) {
        let mut has_sln = false;
        let mut has_csproj = false;
        for entry in entries.flatten() {
            let name = entry.file_name();
            let lower = name.to_string_lossy().to_ascii_lowercase();
            if lower.ends_with(".sln") {
                has_sln = true;
            } else if lower.ends_with(".csproj") {
                has_csproj = true;
            }
            if has_sln && has_csproj {
                break;
            }
        }
        if has_sln {
            markers.push("*.sln".to_string());
        }
        if has_csproj {
            markers.push("*.csproj".to_string());
        }
    }

    markers
}

/// Monorepo 白名单判定（PRD F1.2）。
pub fn is_monorepo_root(dir: &Path, markers: &[String]) -> bool {
    for mono_file in [
        "pnpm-workspace.yaml",
        "settings.gradle",
        "settings.gradle.kts",
        "nx.json",
        "turbo.json",
    ] {
        if dir.join(mono_file).exists() {
            return true;
        }
    }

    if markers.iter().any(|m| m == "package.json") {
        if let Ok(content) = fs::read_to_string(dir.join("package.json")) {
            if let Ok(json) = serde_json::from_str::<serde_json::Value>(&content) {
                if json.get("workspaces").is_some() {
                    return true;
                }
            }
        }
    }

    if markers.iter().any(|m| m == "Cargo.toml") {
        if let Ok(content) = fs::read_to_string(dir.join("Cargo.toml")) {
            if content.contains("[workspace]") {
                return true;
            }
        }
    }

    false
}

fn build_discovered_project(
    cand: &CandidateProject,
    cancel_flag: Option<&Arc<AtomicBool>>,
) -> DiscoveredProject {
    let project_id = compute_project_hash(&cand.canonical_path);
    let name = cand
        .display_path
        .file_name()
        .or_else(|| cand.canonical_path.file_name())
        .and_then(|n| n.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("unnamed-project")
        .to_string();

    let (git_branch, git_remote_url) = read_git_lightweight_info(&cand.canonical_path);
    let (frameworks, infrastructure) = detect_lightweight_stack(&cand.canonical_path);
    let (file_count, languages) = collect_shallow_language_stats(&cand.canonical_path, cancel_flag);

    DiscoveredProject {
        id: project_id,
        name,
        root_path: clean_display_path(&cand.canonical_path),
        canonical_path: cand.canonical_key.clone(),
        relative_path: cand.relative_path.clone(),
        markers: cand.markers.clone(),
        is_monorepo: cand.is_monorepo,
        is_monorepo_child: cand.is_monorepo_child,
        git_branch,
        git_remote_url,
        is_duplicate_copy: false,
        duplicate_group_key: None,
        file_count,
        languages,
        frameworks,
        infrastructure,
        has_cache: false,
        last_analyzed_at: None,
    }
}

/// 轻量直接读取 `.git/HEAD` 与 `.git/config`（兼容 git worktree 的 `.git` 文件），零子进程开销。
fn read_git_lightweight_info(project_root: &Path) -> (Option<String>, Option<String>) {
    let dot_git = project_root.join(".git");
    if !dot_git.exists() {
        return (None, None);
    }

    let git_dir = if dot_git.is_dir() {
        dot_git
    } else if dot_git.is_file() {
        // Git worktree / submodule 的 `.git` 是一个文本文件：`gitdir: /path/to/gitdir`
        match fs::read_to_string(&dot_git) {
            Ok(text) => {
                if let Some(rest) = text.trim().strip_prefix("gitdir:") {
                    let raw = rest.trim();
                    let p = PathBuf::from(raw);
                    if p.is_absolute() {
                        p
                    } else {
                        project_root.join(p)
                    }
                } else {
                    return (None, None);
                }
            }
            Err(_) => return (None, None),
        }
    } else {
        return (None, None);
    };

    let branch = fs::read_to_string(git_dir.join("HEAD")).ok().and_then(|head| {
        let trimmed = head.trim();
        if let Some(ref_path) = trimmed.strip_prefix("ref:") {
            let ref_trimmed = ref_path.trim();
            Some(
                ref_trimmed
                    .strip_prefix("refs/heads/")
                    .unwrap_or(ref_trimmed)
                    .to_string(),
            )
        } else if trimmed.len() >= 7 {
            Some(format!("detached@{}", &trimmed[..7]))
        } else {
            None
        }
    });

    // worktree 模式下 config 可能在 commondir 中
    let config_path = if git_dir.join("config").exists() {
        git_dir.join("config")
    } else if let Ok(common_rel) = fs::read_to_string(git_dir.join("commondir")) {
        git_dir.join(common_rel.trim()).join("config")
    } else {
        git_dir.join("config")
    };

    let remote_url = fs::read_to_string(config_path)
        .ok()
        .and_then(|cfg| extract_git_origin_url(&cfg));

    (branch, remote_url)
}

fn extract_git_origin_url(config_text: &str) -> Option<String> {
    let mut in_origin_remote = false;
    let mut fallback_remote = false;
    let mut first_any_url: Option<String> = None;

    for raw_line in config_text.lines() {
        let line = raw_line.trim();
        if line.starts_with('[') && line.ends_with(']') {
            let lower = line.to_ascii_lowercase();
            in_origin_remote = lower == "[remote \"origin\"]";
            fallback_remote = lower.starts_with("[remote \"");
            continue;
        }
        if let Some((k, v)) = line.split_once('=') {
            if k.trim().eq_ignore_ascii_case("url") {
                let url = v.trim().to_string();
                if url.is_empty() {
                    continue;
                }
                if in_origin_remote {
                    return Some(url);
                }
                if fallback_remote && first_any_url.is_none() {
                    first_any_url = Some(url);
                }
            }
        }
    }

    first_any_url
}

fn normalize_remote_key(url: &str) -> String {
    url.trim()
        .trim_end_matches('/')
        .trim_end_matches(".git")
        .to_ascii_lowercase()
}

fn annotate_duplicate_copies(projects: &mut [DiscoveredProject]) {
    let mut remote_counts = HashMap::<String, usize>::new();
    let mut name_counts = HashMap::<String, usize>::new();

    for p in projects.iter() {
        if let Some(remote) = &p.git_remote_url {
            *remote_counts.entry(normalize_remote_key(remote)).or_insert(0) += 1;
        }
        *name_counts.entry(p.name.to_ascii_lowercase()).or_insert(0) += 1;
    }

    for p in projects.iter_mut() {
        if let Some(remote) = &p.git_remote_url {
            let key = normalize_remote_key(remote);
            if remote_counts.get(&key).copied().unwrap_or(0) > 1 {
                p.is_duplicate_copy = true;
                p.duplicate_group_key = Some(format!("remote:{key}"));
                continue;
            }
        }
        let name_key = p.name.to_ascii_lowercase();
        if name_counts.get(&name_key).copied().unwrap_or(0) > 1 {
            p.is_duplicate_copy = true;
            p.duplicate_group_key = Some(format!("name:{name_key}"));
        }
    }
}

/// 浅层统计目录中的有效代码文件与语言分布（不读取源码内容，遇到黑名单目录立即跳过）。
fn collect_shallow_language_stats(
    root: &Path,
    cancel_flag: Option<&Arc<AtomicBool>>,
) -> (usize, Vec<LanguageShare>) {
    let mut counts = BTreeMap::<&'static str, usize>::new();
    let mut total_code_files = 0usize;

    let mut stack = vec![(root.to_path_buf(), 0usize)];
    while let Some((dir, depth)) = stack.pop() {
        if let Some(flag) = cancel_flag {
            if flag.load(Ordering::Relaxed) {
                break;
            }
        }
        if total_code_files >= SHALLOW_STAT_FILE_CAP {
            break;
        }

        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };

        for entry in entries.flatten() {
            let name = entry.file_name();
            let name_str = name.to_string_lossy();
            let Ok(ft) = entry.file_type() else {
                continue;
            };

            if ft.is_dir() {
                if depth < SHALLOW_STAT_MAX_DEPTH && !is_blacklisted_dir(&name_str) {
                    stack.push((entry.path(), depth + 1));
                }
            } else if ft.is_file() {
                let lower = name_str.to_ascii_lowercase();
                if lower.ends_with(".min.js")
                    || lower.ends_with(".bundle.js")
                    || lower.contains(".generated.")
                {
                    continue;
                }
                if let Some(ext) = Path::new(&*name_str).extension().and_then(|e| e.to_str()) {
                    if let Some(lang) = classify_extension_language(ext) {
                        *counts.entry(lang).or_insert(0) += 1;
                        total_code_files += 1;
                        if total_code_files >= SHALLOW_STAT_FILE_CAP {
                            break;
                        }
                    }
                }
            }
        }
    }

    if total_code_files == 0 {
        return (0, Vec::new());
    }

    let mut pairs: Vec<(&'static str, usize)> = counts.into_iter().collect();
    pairs.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(b.0)));

    let shares = pairs
        .into_iter()
        .take(5)
        .map(|(language, file_count)| {
            let percentage = ((file_count as f64 / total_code_files as f64) * 100.0).round() as u8;
            LanguageShare {
                language: language.to_string(),
                file_count,
                percentage: percentage.max(1),
            }
        })
        .collect();

    (total_code_files, shares)
}

/// 统一扩展名到可读语言名称映射（供发现台与多语言降级模块共用）。
pub fn classify_extension_language(ext: &str) -> Option<&'static str> {
    match ext.to_ascii_lowercase().as_str() {
        "ts" | "mts" | "cts" | "tsx" => Some("TypeScript"),
        "js" | "mjs" | "cjs" | "jsx" => Some("JavaScript"),
        "vue" => Some("Vue"),
        "py" | "pyw" => Some("Python"),
        "rs" => Some("Rust"),
        "go" => Some("Go"),
        "java" => Some("Java"),
        "kt" | "kts" => Some("Kotlin"),
        "cs" => Some("C#"),
        "php" => Some("PHP"),
        "rb" => Some("Ruby"),
        "swift" => Some("Swift"),
        "c" | "h" => Some("C"),
        "cpp" | "cc" | "cxx" | "hpp" | "hh" => Some("C++"),
        "dart" => Some("Dart"),
        "scala" => Some("Scala"),
        "sql" => Some("SQL"),
        "sh" | "bash" | "zsh" | "ps1" => Some("Shell"),
        _ => None,
    }
}

/// 轻量读取项目根部包清单与基础设施特征（仅读固定根文件，不做深度扫描）。
pub fn detect_lightweight_stack(root: &Path) -> (Vec<String>, Vec<String>) {
    let mut frameworks = BTreeSet::<String>::new();
    let mut infra = BTreeSet::<String>::new();

    if let Ok(text) = fs::read_to_string(root.join("package.json")) {
        let lower = text.to_ascii_lowercase();
        for (needle, label) in [
            ("\"react\"", "React"),
            ("\"vue\"", "Vue"),
            ("\"next\"", "Next.js"),
            ("\"nuxt\"", "Nuxt"),
            ("\"svelte\"", "Svelte"),
            ("\"@nestjs/core\"", "NestJS"),
            ("\"express\"", "Express"),
            ("\"fastify\"", "Fastify"),
            ("\"koa\"", "Koa"),
            ("\"vite\"", "Vite"),
            ("\"tailwindcss\"", "Tailwind CSS"),
            ("\"@tauri-apps/api\"", "Tauri v2"),
            ("\"electron\"", "Electron"),
        ] {
            if lower.contains(needle) {
                frameworks.insert(label.to_string());
            }
        }
        for (needle, label) in [
            ("\"prisma\"", "Prisma ORM"),
            ("\"@prisma/client\"", "Prisma ORM"),
            ("\"typeorm\"", "TypeORM"),
            ("\"drizzle-orm\"", "Drizzle ORM"),
            ("\"pg\"", "PostgreSQL"),
            ("\"mysql2\"", "MySQL"),
            ("\"redis\"", "Redis"),
            ("\"ioredis\"", "Redis"),
            ("\"mongoose\"", "MongoDB"),
            ("\"mongodb\"", "MongoDB"),
            ("\"amqplib\"", "RabbitMQ"),
            ("\"kafkajs\"", "Kafka"),
            ("\"mqtt\"", "MQTT"),
        ] {
            if lower.contains(needle) {
                infra.insert(label.to_string());
            }
        }
    }

    for py_manifest in ["pyproject.toml", "requirements.txt", "setup.py"] {
        if let Ok(text) = fs::read_to_string(root.join(py_manifest)) {
            let lower = text.to_ascii_lowercase();
            for (needle, label) in [
                ("fastapi", "FastAPI"),
                ("flask", "Flask"),
                ("django", "Django"),
                ("sqlalchemy", "SQLAlchemy"),
                ("celery", "Celery"),
                ("pytorch", "PyTorch"),
                ("torch", "PyTorch"),
            ] {
                if lower.contains(needle) {
                    frameworks.insert(label.to_string());
                }
            }
            for (needle, label) in [
                ("psycopg", "PostgreSQL"),
                ("pymysql", "MySQL"),
                ("redis", "Redis"),
                ("pymongo", "MongoDB"),
                ("pika", "RabbitMQ"),
                ("kafka", "Kafka"),
            ] {
                if lower.contains(needle) {
                    infra.insert(label.to_string());
                }
            }
        }
    }

    if let Ok(text) = fs::read_to_string(root.join("Cargo.toml")) {
        frameworks.insert("Rust / Cargo".to_string());
        let lower = text.to_ascii_lowercase();
        for (needle, label) in [
            ("tauri", "Tauri v2"),
            ("axum", "Axum"),
            ("actix-web", "Actix-Web"),
            ("tokio", "Tokio"),
            ("sqlx", "SQLx"),
        ] {
            if lower.contains(needle) {
                frameworks.insert(label.to_string());
            }
        }
    }

    if let Ok(text) = fs::read_to_string(root.join("go.mod")) {
        frameworks.insert("Go Module".to_string());
        let lower = text.to_ascii_lowercase();
        for (needle, label) in [
            ("gin-gonic/gin", "Gin"),
            ("labstack/echo", "Echo"),
            ("gofiber/fiber", "Fiber"),
            ("gorm.io/gorm", "GORM"),
        ] {
            if lower.contains(needle) {
                frameworks.insert(label.to_string());
            }
        }
    }

    for java_manifest in ["pom.xml", "build.gradle", "build.gradle.kts"] {
        if let Ok(text) = fs::read_to_string(root.join(java_manifest)) {
            let lower = text.to_ascii_lowercase();
            if lower.contains("spring-boot") {
                frameworks.insert("Spring Boot".to_string());
            } else if java_manifest == "pom.xml" {
                frameworks.insert("Java / Maven".to_string());
            } else {
                frameworks.insert("Java / Gradle".to_string());
            }
            if lower.contains("mysql") {
                infra.insert("MySQL".to_string());
            }
            if lower.contains("postgresql") {
                infra.insert("PostgreSQL".to_string());
            }
            if lower.contains("redis") {
                infra.insert("Redis".to_string());
            }
        }
    }

    for compose in [
        "docker-compose.yml",
        "docker-compose.yaml",
        "compose.yml",
        "compose.yaml",
    ] {
        if let Ok(text) = fs::read_to_string(root.join(compose)) {
            infra.insert("Docker".to_string());
            let lower = text.to_ascii_lowercase();
            for (needle, label) in [
                ("postgres", "PostgreSQL"),
                ("mysql", "MySQL"),
                ("mariadb", "MySQL"),
                ("mongo", "MongoDB"),
                ("redis", "Redis"),
                ("rabbitmq", "RabbitMQ"),
                ("kafka", "Kafka"),
                ("mosquitto", "MQTT"),
                ("emqx", "MQTT"),
                ("nginx", "Nginx"),
            ] {
                if lower.contains(needle) {
                    infra.insert(label.to_string());
                }
            }
        }
    }

    if root.join("Dockerfile").exists() {
        infra.insert("Docker".to_string());
    }
    if root.join("prisma/schema.prisma").exists() {
        infra.insert("Prisma ORM".to_string());
    }
    if root.join("nginx.conf").exists() {
        infra.insert("Nginx".to_string());
    }

    (frameworks.into_iter().collect(), infra.into_iter().collect())
}
