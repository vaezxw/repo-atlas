use std::collections::HashMap;
use std::fs;
use std::path::Path;

use crate::stable_id::normalize_relative_path;

/// 单个 `tsconfig.json` / `jsconfig.json` 提供的路径别名映射规则。
#[derive(Debug, Clone)]
pub struct TsPathConfig {
    /// 配置文件所在目录相对于项目根的 POSIX 路径（根级为 `""`）。
    pub config_dir: String,
    /// `compilerOptions.baseUrl` 规范化后的相对项目根目录。
    pub base_url: Option<String>,
    /// `compilerOptions.paths` 映射表：pattern -> 目标模板列表。
    pub paths: Vec<(String, Vec<String>)>,
}

/// 项目级 TypeScript / JavaScript 别名解析器（支持 Monorepo 多级 `tsconfig.json` 与 JSONC 注释）。
#[derive(Debug, Default, Clone)]
pub struct TsConfigResolver {
    configs: Vec<TsPathConfig>,
}

impl TsConfigResolver {
    /// 加载单个配置文件（传入相对项目根的配置文件路径，例如 `"tsconfig.json"` 或 `"apps/web/tsconfig.json"`）。
    pub fn load_config_file(&mut self, project_root: &Path, config_rel_path: &str) {
        let abs_path = project_root.join(config_rel_path);
        let Ok(raw) = fs::read_to_string(&abs_path) else {
            return;
        };
        let config_dir = Path::new(config_rel_path)
            .parent()
            .map(|p| normalize_relative_path(&p.to_string_lossy()))
            .unwrap_or_default();

        if let Some(parsed) = parse_tsconfig_jsonc(&raw, &config_dir) {
            // 若该 tsconfig 通过 `extends` 继承父配置且自身未声明 paths，尝试递归合并父级 paths
            let mut merged = parsed;
            if merged.paths.is_empty() {
                if let Some(extends_rel) = extract_extends(&raw) {
                    let parent_rel = resolve_relative_config(&config_dir, &extends_rel);
                    if let Ok(parent_raw) = fs::read_to_string(project_root.join(&parent_rel)) {
                        if let Some(parent_cfg) = parse_tsconfig_jsonc(&parent_raw, &config_dir) {
                            if merged.base_url.is_none() {
                                merged.base_url = parent_cfg.base_url;
                            }
                            merged.paths = parent_cfg.paths;
                        }
                    }
                }
            }

            if merged.base_url.is_some() || !merged.paths.is_empty() {
                self.configs.push(merged);
                // 按目录深度降序排列，确保子包里的 tsconfig 优先于根目录 tsconfig 匹配
                self.configs
                    .sort_by(|a, b| b.config_dir.len().cmp(&a.config_dir.len()));
            }
        }
    }

    /// 尝试使用最近祖先 `tsconfig.json` 解析非相对 import specifier（如 `@/services/order`）。
    pub fn resolve_alias(
        &self,
        from_rel_path: &str,
        specifier: &str,
        known_paths: &HashMap<String, String>,
    ) -> Option<String> {
        if specifier.starts_with('.') {
            return None;
        }
        let norm_from = normalize_relative_path(from_rel_path);

        for cfg in &self.configs {
            if !cfg.config_dir.is_empty()
                && !norm_from.starts_with(&format!("{}/", cfg.config_dir))
                && norm_from != cfg.config_dir
            {
                continue;
            }

            let effective_base = cfg
                .base_url
                .as_deref()
                .unwrap_or(cfg.config_dir.as_str());

            // 1. 优先匹配 compilerOptions.paths
            for (pattern, targets) in &cfg.paths {
                if let Some(matched_rest) = match_ts_path_pattern(pattern, specifier) {
                    for target_tpl in targets {
                        let replaced = if let Some(rest) = &matched_rest {
                            target_tpl.replacen('*', rest, 1)
                        } else {
                            target_tpl.clone()
                        };
                        let joined = join_posix(effective_base, &replaced);
                        if let Some(found) = probe_ts_candidates(&joined, known_paths) {
                            return Some(found);
                        }
                    }
                }
            }

            // 2. 次优尝试 baseUrl 直接解析
            if let Some(base) = &cfg.base_url {
                let joined = join_posix(base, specifier);
                if let Some(found) = probe_ts_candidates(&joined, known_paths) {
                    return Some(found);
                }
            }
        }

        None
    }
}

/// 解析含候选扩展名的 TS/JS 路径。
pub fn probe_ts_candidates(
    joined: &str,
    known_paths: &HashMap<String, String>,
) -> Option<String> {
    const TS_CANDIDATE_EXTS: &[&str] = &[
        "",
        ".ts",
        ".tsx",
        ".js",
        ".jsx",
        ".mts",
        ".mjs",
        ".vue",
        "/index.ts",
        "/index.tsx",
        "/index.js",
        "/index.jsx",
        "/index.vue",
    ];

    for ext in TS_CANDIDATE_EXTS {
        let candidate = format!("{joined}{ext}");
        if known_paths.contains_key(&candidate) {
            return Some(candidate);
        }
    }

    // 兼容 ESM TypeScript 写 `.js` 后缀导入 `.ts` 文件
    let stripped_js = joined
        .strip_suffix(".js")
        .or_else(|| joined.strip_suffix(".jsx"))
        .or_else(|| joined.strip_suffix(".mjs"));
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

fn match_ts_path_pattern(pattern: &str, specifier: &str) -> Option<Option<String>> {
    if let Some((prefix, suffix)) = pattern.split_once('*') {
        if specifier.starts_with(prefix) && specifier.ends_with(suffix) {
            let end = specifier.len().saturating_sub(suffix.len());
            if end >= prefix.len() {
                return Some(Some(specifier[prefix.len()..end].to_string()));
            }
        }
        None
    } else if pattern == specifier {
        Some(None)
    } else {
        None
    }
}

fn parse_tsconfig_jsonc(raw: &str, config_dir: &str) -> Option<TsPathConfig> {
    let clean_json = strip_jsonc_comments_and_trailing_commas(raw);
    let value: serde_json::Value = serde_json::from_str(&clean_json).ok()?;
    let compiler_opts = value.get("compilerOptions")?;

    let base_url = compiler_opts
        .get("baseUrl")
        .and_then(|v| v.as_str())
        .map(|b| join_posix(config_dir, b));

    let mut paths = Vec::new();
    if let Some(paths_obj) = compiler_opts.get("paths").and_then(|v| v.as_object()) {
        for (pattern, targets_val) in paths_obj {
            if let Some(arr) = targets_val.as_array() {
                let targets: Vec<String> = arr
                    .iter()
                    .filter_map(|t| t.as_str().map(ToString::to_string))
                    .collect();
                if !targets.is_empty() {
                    paths.push((pattern.clone(), targets));
                }
            }
        }
    }

    // 较长前缀优先匹配
    paths.sort_by(|a, b| b.0.len().cmp(&a.0.len()));

    Some(TsPathConfig {
        config_dir: config_dir.to_string(),
        base_url,
        paths,
    })
}

fn extract_extends(raw: &str) -> Option<String> {
    let clean = strip_jsonc_comments_and_trailing_commas(raw);
    let value: serde_json::Value = serde_json::from_str(&clean).ok()?;
    value
        .get("extends")
        .and_then(|v| v.as_str())
        .map(ToString::to_string)
}

fn resolve_relative_config(config_dir: &str, extends_rel: &str) -> String {
    let with_ext = if extends_rel.ends_with(".json") {
        extends_rel.to_string()
    } else {
        format!("{extends_rel}.json")
    };
    join_posix(config_dir, &with_ext)
}

fn join_posix(base: &str, rel: &str) -> String {
    let mut parts: Vec<String> = base
        .replace('\\', "/")
        .split('/')
        .filter(|s| !s.is_empty() && *s != ".")
        .map(ToString::to_string)
        .collect();

    for seg in rel.replace('\\', "/").split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            other => parts.push(other.to_string()),
        }
    }

    parts.join("/")
}

/// 去除 JSONC 中的 `//` 行注释、`/* */` 块注释与尾随逗号，以便用标准 `serde_json` 安全解析。
pub fn strip_jsonc_comments_and_trailing_commas(input: &str) -> String {
    let bytes = input.as_bytes();
    let len = bytes.len();
    let mut no_comments = String::with_capacity(len);
    let mut i = 0usize;
    let mut in_string = false;
    let mut escaped = false;

    while i < len {
        let ch = bytes[i];
        if in_string {
            no_comments.push(ch as char);
            if escaped {
                escaped = false;
            } else if ch == b'\\' {
                escaped = true;
            } else if ch == b'"' {
                in_string = false;
            }
            i += 1;
            continue;
        }

        if ch == b'"' {
            in_string = true;
            no_comments.push('"');
            i += 1;
            continue;
        }

        if ch == b'/' && i + 1 < len && bytes[i + 1] == b'/' {
            i += 2;
            while i < len && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }

        if ch == b'/' && i + 1 < len && bytes[i + 1] == b'*' {
            i += 2;
            while i + 1 < len && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                i += 1;
            }
            i = (i + 2).min(len);
            continue;
        }

        // 保留多字节 UTF-8 字符
        if ch < 0x80 {
            no_comments.push(ch as char);
            i += 1;
        } else {
            let s = &input[i..];
            if let Some(c) = s.chars().next() {
                no_comments.push(c);
                i += c.len_utf8();
            } else {
                i += 1;
            }
        }
    }

    // 去除对象或数组末尾的尾随逗号 `,}` 或 `,]`
    let chars: Vec<char> = no_comments.chars().collect();
    let mut out = String::with_capacity(no_comments.len());
    let mut in_str = false;
    let mut esc = false;

    for idx in 0..chars.len() {
        let c = chars[idx];
        if in_str {
            out.push(c);
            if esc {
                esc = false;
            } else if c == '\\' {
                esc = true;
            } else if c == '"' {
                in_str = false;
            }
            continue;
        }
        if c == '"' {
            in_str = true;
            out.push(c);
            continue;
        }
        if c == ',' {
            let mut look = idx + 1;
            while look < chars.len() && chars[look].is_whitespace() {
                look += 1;
            }
            if look < chars.len() && (chars[look] == '}' || chars[look] == ']') {
                continue;
            }
        }
        out.push(c);
    }

    out
}
