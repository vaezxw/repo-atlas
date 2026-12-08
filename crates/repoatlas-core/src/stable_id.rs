use std::path::Path;

use sha2::{Digest, Sha256};

use crate::ir::EdgeKind;

/// 规范化相对路径：统一使用 POSIX 正斜杠 `/`，去除前导 `./` 与首尾斜杠。
pub fn normalize_relative_path(relative_path: &str) -> String {
    let replaced = relative_path.trim().replace('\\', "/");
    let mut trimmed = replaced.as_str();
    while let Some(rest) = trimmed.strip_prefix("./") {
        trimmed = rest;
    }
    trimmed.trim_matches('/').to_string()
}

/// 规范化项目根路径，去除 Windows `\\?\` 扩展前缀并统一路径分隔符（用于稳定哈希与去重键）。
pub fn normalize_root_path(root: &Path) -> String {
    let raw = root.to_string_lossy().replace('\\', "/");
    let stripped = raw
        .strip_prefix("//?/")
        .or_else(|| raw.strip_prefix("//./"))
        .unwrap_or(&raw);
    let cleaned = stripped.trim_end_matches('/');
    if cfg!(windows) {
        cleaned.to_ascii_lowercase()
    } else {
        cleaned.to_string()
    }
}

/// 生成供展示与跨模块传递的干净规范路径（去除 Windows `\\?\` 前缀但保留原大小写）。
pub fn clean_display_path(path: &Path) -> String {
    let raw = path.to_string_lossy();
    let stripped = raw
        .strip_prefix(r"\\?\UNC\")
        .map(|rest| format!(r"\\{rest}"))
        .or_else(|| raw.strip_prefix(r"\\?\").map(ToString::to_string))
        .or_else(|| raw.strip_prefix("//?/").map(ToString::to_string))
        .unwrap_or_else(|| raw.into_owned());
    stripped
}

fn short_sha256_hex(input: &str, hex_len: usize) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    let digest = hasher.finalize();
    let mut out = String::with_capacity(hex_len);
    for byte in digest {
        if out.len() >= hex_len {
            break;
        }
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{:02x}", byte);
    }
    out.truncate(hex_len);
    out
}

/// 基于项目规范根路径生成确定性的项目哈希（12 位十六进制）。
pub fn compute_project_hash(canonical_root: &Path) -> String {
    let normalized = normalize_root_path(canonical_root);
    short_sha256_hex(&normalized, 12)
}

/// 生成确定性稳定节点 ID：严格基于 `projectHash + relativePath + symbolQualifiedName`。
///
/// 严禁传入源码行号或自增计数器，确保代码增删行与重扫后用户的中文重命名与隐藏设置不丢失。
pub fn stable_node_id(
    project_hash: &str,
    relative_path: &str,
    symbol_qualified_name: &str,
) -> String {
    let norm_path = normalize_relative_path(relative_path);
    let norm_symbol = symbol_qualified_name.trim();
    let payload = format!("node::{}::{}::{}", project_hash.trim(), norm_path, norm_symbol);
    format!("node_{}", short_sha256_hex(&payload, 16))
}

/// 生成确定性稳定边 ID：基于起止节点稳定 ID 与边类型。
pub fn stable_edge_id(source_id: &str, target_id: &str, kind: EdgeKind) -> String {
    let payload = format!("edge::{}::{}::{}", source_id, target_id, kind.as_token());
    format!("edge_{}", short_sha256_hex(&payload, 16))
}

/// 生成确定性稳定入口点 ID：基于 `projectHash + relativePath + entryQualifiedName`。
pub fn stable_entry_id(
    project_hash: &str,
    relative_path: &str,
    entry_qualified_name: &str,
) -> String {
    let norm_path = normalize_relative_path(relative_path);
    let payload = format!(
        "entry::{}::{}::{}",
        project_hash.trim(),
        norm_path,
        entry_qualified_name.trim()
    );
    format!("entry_{}", short_sha256_hex(&payload, 16))
}
