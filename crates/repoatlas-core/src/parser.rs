use tree_sitter::{Node, Parser};

use crate::ir::EntryPointKind;

/// 支持的 AST 源码语言类型（M0 验证 TS/JS 与 Python）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SourceLanguage {
    TypeScript,
    Tsx,
    JavaScript,
    Jsx,
    Python,
}

impl SourceLanguage {
    pub fn from_extension(ext: &str) -> Option<Self> {
        match ext.to_ascii_lowercase().as_str() {
            "ts" | "mts" | "cts" => Some(Self::TypeScript),
            "tsx" => Some(Self::Tsx),
            "js" | "mjs" | "cjs" => Some(Self::JavaScript),
            "jsx" => Some(Self::Jsx),
            "py" => Some(Self::Python),
            _ => None,
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            Self::TypeScript | Self::Tsx => "TypeScript",
            Self::JavaScript | Self::Jsx => "JavaScript",
            Self::Python => "Python",
        }
    }
}

/// 单条源码导入事实。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExtractedImport {
    pub specifier: String,
    pub start_line: usize,
    pub end_line: usize,
    pub is_relative: bool,
}

/// 单条入口点候选事实。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExtractedEntryPoint {
    pub name: String,
    pub qualified_name: String,
    pub kind: EntryPointKind,
    pub method: Option<String>,
    pub route_or_target: Option<String>,
    pub start_line: usize,
    pub end_line: usize,
}

/// 单文件 AST 解析产出。
#[derive(Debug, Clone, Default)]
pub struct ParsedFileFacts {
    pub imports: Vec<ExtractedImport>,
    pub entry_points: Vec<ExtractedEntryPoint>,
    pub doc_summary: Option<String>,
    pub has_syntax_errors: bool,
}

/// 使用 Tree-sitter 解析单个 TS/JS 或 Python 源文件，提取 import 依赖、首行文档注释与基础入口信号。
pub fn parse_source_file(
    language: SourceLanguage,
    source: &str,
) -> Result<ParsedFileFacts, String> {
    let mut parser = Parser::new();
    match language {
        SourceLanguage::TypeScript | SourceLanguage::JavaScript => {
            parser
                .set_language(&tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into())
                .map_err(|e| format!("failed to load TypeScript grammar: {e}"))?;
        }
        SourceLanguage::Tsx | SourceLanguage::Jsx => {
            parser
                .set_language(&tree_sitter_typescript::LANGUAGE_TSX.into())
                .map_err(|e| format!("failed to load TSX grammar: {e}"))?;
        }
        SourceLanguage::Python => {
            parser
                .set_language(&tree_sitter_python::LANGUAGE.into())
                .map_err(|e| format!("failed to load Python grammar: {e}"))?;
        }
    }

    let tree = parser
        .parse(source, None)
        .ok_or_else(|| "tree-sitter failed to produce syntax tree".to_string())?;

    let root = tree.root_node();
    let mut facts = ParsedFileFacts {
        has_syntax_errors: root.has_error(),
        ..ParsedFileFacts::default()
    };

    match language {
        SourceLanguage::TypeScript
        | SourceLanguage::Tsx
        | SourceLanguage::JavaScript
        | SourceLanguage::Jsx => {
            collect_ts_facts(root, source.as_bytes(), &mut facts);
        }
        SourceLanguage::Python => {
            collect_python_facts(root, source.as_bytes(), &mut facts);
        }
    }

    Ok(facts)
}

fn node_text<'a>(node: Node<'a>, bytes: &'a [u8]) -> &'a str {
    node.utf8_text(bytes).unwrap_or("")
}

fn unquote_string_literal(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.len() >= 2 {
        let first = trimmed.as_bytes()[0];
        let last = trimmed.as_bytes()[trimmed.len() - 1];
        if (first == b'\'' && last == b'\'')
            || (first == b'"' && last == b'"')
            || (first == b'`' && last == b'`')
        {
            return trimmed[1..trimmed.len() - 1].to_string();
        }
    }
    trimmed.to_string()
}

fn clean_doc_comment(raw: &str) -> Option<String> {
    for line in raw.lines() {
        let cleaned = line
            .trim()
            .trim_start_matches("/**")
            .trim_start_matches("/*")
            .trim_start_matches("//")
            .trim_start_matches('*')
            .trim_start_matches('#')
            .trim_start_matches("\"\"\"")
            .trim_start_matches("'''")
            .trim_end_matches("*/")
            .trim_end_matches("\"\"\"")
            .trim_end_matches("'''")
            .trim();
        if !cleaned.is_empty() && !cleaned.starts_with('@') {
            return Some(cleaned.chars().take(120).collect());
        }
    }
    None
}

fn collect_ts_facts(node: Node<'_>, bytes: &[u8], facts: &mut ParsedFileFacts) {
    let kind = node.kind();

    if facts.doc_summary.is_none() && kind == "comment" && node.start_position().row <= 6 {
        facts.doc_summary = clean_doc_comment(node_text(node, bytes));
    }

    match kind {
        "import_statement" | "export_statement" => {
            if let Some(source_node) = node.child_by_field_name("source") {
                let spec = unquote_string_literal(node_text(source_node, bytes));
                if !spec.is_empty() {
                    facts.imports.push(ExtractedImport {
                        is_relative: spec.starts_with('.'),
                        specifier: spec,
                        start_line: node.start_position().row + 1,
                        end_line: node.end_position().row + 1,
                    });
                }
            }
        }
        "call_expression" => {
            if let Some(func_node) = node.child_by_field_name("function") {
                let func_text = node_text(func_node, bytes).trim();
                // 处理 CommonJS require('...') 与动态 import('...')
                if func_text == "require" || func_text == "import" {
                    if let Some(args) = node.child_by_field_name("arguments") {
                        if let Some(first_arg) = first_string_argument(args, bytes) {
                            facts.imports.push(ExtractedImport {
                                is_relative: first_arg.starts_with('.'),
                                specifier: first_arg,
                                start_line: node.start_position().row + 1,
                                end_line: node.end_position().row + 1,
                            });
                        }
                    }
                } else if let Some(method) = extract_express_route_method(func_text) {
                    if let Some(args) = node.child_by_field_name("arguments") {
                        if let Some(route) = first_string_argument(args, bytes) {
                            if route.starts_with('/') {
                                let name = format!("{} {}", method, route);
                                facts.entry_points.push(ExtractedEntryPoint {
                                    qualified_name: format!("http.{}.{}", method.to_lowercase(), route),
                                    name,
                                    kind: EntryPointKind::HttpApi,
                                    method: Some(method.to_string()),
                                    route_or_target: Some(route),
                                    start_line: node.start_position().row + 1,
                                    end_line: node.end_position().row + 1,
                                });
                            }
                        }
                    }
                }
            }
        }
        _ => {}
    }

    let mut cursor = node.walk();
    for child in node.children(&mut cursor) {
        collect_ts_facts(child, bytes, facts);
    }
}

fn first_string_argument(args_node: Node<'_>, bytes: &[u8]) -> Option<String> {
    let mut cursor = args_node.walk();
    for child in args_node.named_children(&mut cursor) {
        if child.kind() == "string" || child.kind() == "template_string" {
            let unquoted = unquote_string_literal(node_text(child, bytes));
            if !unquoted.is_empty() {
                return Some(unquoted);
            }
        }
    }
    None
}

fn extract_express_route_method(func_text: &str) -> Option<&'static str> {
    let lower = func_text.to_ascii_lowercase();
    let suffix = lower.rsplit('.').next()?;
    if !lower.contains('.') {
        return None;
    }
    let receiver = lower.rsplit_once('.')?.0;
    if !(receiver.ends_with("app")
        || receiver.ends_with("router")
        || receiver.ends_with("server")
        || receiver.ends_with("fastify"))
    {
        return None;
    }
    match suffix {
        "get" => Some("GET"),
        "post" => Some("POST"),
        "put" => Some("PUT"),
        "delete" => Some("DELETE"),
        "patch" => Some("PATCH"),
        _ => None,
    }
}

fn collect_python_facts(node: Node<'_>, bytes: &[u8], facts: &mut ParsedFileFacts) {
    let kind = node.kind();

    // 提取模块顶部 docstring 或首行注释
    if facts.doc_summary.is_none() && node.start_position().row <= 5 {
        if kind == "comment" {
            facts.doc_summary = clean_doc_comment(node_text(node, bytes));
        } else if kind == "expression_statement" {
            if let Some(first) = node.named_child(0) {
                if first.kind() == "string" {
                    facts.doc_summary = clean_doc_comment(node_text(first, bytes));
                }
            }
        }
    }

    match kind {
        "import_statement" => {
            let mut cursor = node.walk();
            for child in node.named_children(&mut cursor) {
                let target_module = match child.kind() {
                    "dotted_name" => Some(node_text(child, bytes).trim().to_string()),
                    "aliased_import" => child
                        .child_by_field_name("name")
                        .map(|n| node_text(n, bytes).trim().to_string()),
                    _ => None,
                };
                if let Some(spec) = target_module.filter(|s| !s.is_empty()) {
                    facts.imports.push(ExtractedImport {
                        is_relative: spec.starts_with('.'),
                        specifier: spec,
                        start_line: node.start_position().row + 1,
                        end_line: node.end_position().row + 1,
                    });
                }
            }
        }
        "import_from_statement" => {
            if let Some(module_node) = node.child_by_field_name("module_name") {
                let base_spec = node_text(module_node, bytes).trim().to_string();
                if !base_spec.is_empty() {
                    let start_line = node.start_position().row + 1;
                    let end_line = node.end_position().row + 1;
                    facts.imports.push(ExtractedImport {
                        is_relative: base_spec.starts_with('.'),
                        specifier: base_spec.clone(),
                        start_line,
                        end_line,
                    });

                    // 同时支持 `from ..db import repository` 指向 `db/repository.py` 子模块
                    let mut cursor = node.walk();
                    for child in node.named_children(&mut cursor) {
                        if child.id() == module_node.id() {
                            continue;
                        }
                        let imported_name = match child.kind() {
                            "dotted_name" => Some(node_text(child, bytes).trim().to_string()),
                            "aliased_import" => child
                                .child_by_field_name("name")
                                .map(|n| node_text(n, bytes).trim().to_string()),
                            _ => None,
                        };
                        if let Some(name) = imported_name.filter(|s| !s.is_empty()) {
                            let combined = if base_spec.ends_with('.') {
                                format!("{base_spec}{name}")
                            } else {
                                format!("{base_spec}.{name}")
                            };
                            facts.imports.push(ExtractedImport {
                                is_relative: combined.starts_with('.'),
                                specifier: combined,
                                start_line,
                                end_line,
                            });
                        }
                    }
                }
            }
        }
        "decorated_definition" => {
            extract_python_route_entry(node, bytes, facts);
        }
        _ => {}
    }

    let mut cursor = node.walk();
    for child in node.children(&mut cursor) {
        collect_python_facts(child, bytes, facts);
    }
}

fn extract_python_route_entry(node: Node<'_>, bytes: &[u8], facts: &mut ParsedFileFacts) {
    let mut fn_name: Option<String> = None;
    let mut cursor = node.walk();
    for child in node.named_children(&mut cursor) {
        if child.kind() == "function_definition" {
            if let Some(name_node) = child.child_by_field_name("name") {
                fn_name = Some(node_text(name_node, bytes).trim().to_string());
            }
        }
    }

    let mut cursor2 = node.walk();
    for child in node.named_children(&mut cursor2) {
        if child.kind() != "decorator" {
            continue;
        }
        let raw = node_text(child, bytes).trim();
        let lower = raw.to_ascii_lowercase();
        let method = if lower.contains(".get(") {
            Some("GET")
        } else if lower.contains(".post(") {
            Some("POST")
        } else if lower.contains(".put(") {
            Some("PUT")
        } else if lower.contains(".delete(") {
            Some("DELETE")
        } else if lower.contains(".patch(") {
            Some("PATCH")
        } else if lower.contains(".route(") {
            Some("ROUTE")
        } else {
            None
        };

        if let Some(http_method) = method {
            let route = extract_first_quoted_substring(raw).unwrap_or_else(|| "/".to_string());
            let symbol = fn_name.clone().unwrap_or_else(|| route.clone());
            facts.entry_points.push(ExtractedEntryPoint {
                qualified_name: format!("py.http.{}.{}", http_method.to_lowercase(), symbol),
                name: format!("{} {}", http_method, route),
                kind: EntryPointKind::HttpApi,
                method: Some(http_method.to_string()),
                route_or_target: Some(route),
                start_line: node.start_position().row + 1,
                end_line: node.end_position().row + 1,
            });
        }
    }
}

fn extract_first_quoted_substring(raw: &str) -> Option<String> {
    for quote in ['"', '\''] {
        if let Some(start) = raw.find(quote) {
            let rest = &raw[start + 1..];
            if let Some(end) = rest.find(quote) {
                let candidate = &rest[..end];
                if !candidate.is_empty() {
                    return Some(candidate.to_string());
                }
            }
        }
    }
    None
}
