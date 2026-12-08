use std::collections::HashMap;

use tree_sitter::{Node, Parser};

use crate::ir::EntryPointKind;

/// 支持的深度 AST 源码语言类型（V1.0 核心深度：TS/JS/Vue + Python）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SourceLanguage {
    TypeScript,
    Tsx,
    JavaScript,
    Jsx,
    Vue,
    Python,
}

impl SourceLanguage {
    pub fn from_extension(ext: &str) -> Option<Self> {
        match ext.to_ascii_lowercase().as_str() {
            "ts" | "mts" | "cts" => Some(Self::TypeScript),
            "tsx" => Some(Self::Tsx),
            "js" | "mjs" | "cjs" => Some(Self::JavaScript),
            "jsx" => Some(Self::Jsx),
            "vue" => Some(Self::Vue),
            "py" | "pyw" => Some(Self::Python),
            _ => None,
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            Self::TypeScript | Self::Tsx => "TypeScript",
            Self::JavaScript | Self::Jsx => "JavaScript",
            Self::Vue => "Vue",
            Self::Python => "Python",
        }
    }
}

/// 导入语句中绑定的符号映射（用于跨文件函数/方法调用边精准解析）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImportedSymbol {
    /// 当前文件内的本地标识符（如 `import { run as exec }` 中的 `exec`）。
    pub local_name: String,
    /// 目标模块中的导出符号名（默认导入或命名空间导入为 `None`）。
    pub exported_name: Option<String>,
    /// 是否为命名空间导入（如 `import * as svc` 或 Python `import svc`）。
    pub is_namespace: bool,
}

/// 单条源码导入事实。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExtractedImport {
    pub specifier: String,
    pub imported_symbols: Vec<ImportedSymbol>,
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
    pub doc_comment: Option<String>,
    pub start_line: usize,
    pub end_line: usize,
}

/// 文件内定义的符号（函数/类/方法/组件）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DefinedSymbol {
    pub name: String,
    pub doc_summary: Option<String>,
    pub start_line: usize,
    pub end_line: usize,
    pub is_exported: bool,
}

/// 文件内提取的调用点（用于跨文件调用边与 F3.3 调用链追踪）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExtractedCallSite {
    /// 可选接收者（如 `orderService.create` 中的 `orderService`）。
    pub receiver: Option<String>,
    /// 被调用的函数或方法名（如 `create` 或 `runOrder`）。
    pub callee: String,
    /// 是否属于默认噪声调用（logger/console、简单 getter/setter、基础格式化/内建工具）。
    pub is_noise: bool,
    /// 是否属于动态反射/回调调用（如 Reflect.apply / getattr / callback）。
    pub is_dynamic: bool,
    pub start_line: usize,
    pub end_line: usize,
}

/// 识别到的外部 HTTP 请求特征（axios / fetch / requests / httpx）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExtractedHttpCall {
    pub method: String,
    pub url_or_path: String,
    pub start_line: usize,
    pub end_line: usize,
}

/// 状态枚举 / 联合类型元数据（预留接入 Graph IR `state_machines`）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExtractedStateEnum {
    pub name: String,
    pub states: Vec<String>,
    pub start_line: usize,
    pub end_line: usize,
}

/// 单文件 AST 解析产出。
#[derive(Debug, Clone, Default)]
pub struct ParsedFileFacts {
    pub imports: Vec<ExtractedImport>,
    pub entry_points: Vec<ExtractedEntryPoint>,
    pub defined_symbols: Vec<DefinedSymbol>,
    pub call_sites: Vec<ExtractedCallSite>,
    pub http_calls: Vec<ExtractedHttpCall>,
    pub state_enums: Vec<ExtractedStateEnum>,
    pub doc_summary: Option<String>,
    pub has_jsx_or_template: bool,
    pub has_syntax_errors: bool,
}

/// 使用 Tree-sitter 解析单个 TS/JS/Vue 或 Python 源文件，提取模块导入、路由/页面入口、调用点、外部 HTTP、注释与状态枚举。
pub fn parse_source_file(
    language: SourceLanguage,
    source: &str,
) -> Result<ParsedFileFacts, String> {
    if language == SourceLanguage::Vue {
        return parse_vue_sfc(source);
    }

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
        SourceLanguage::Vue => unreachable!(),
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
            let mut ts_ctx = TsWalkContext::default();
            collect_ts_facts(root, source.as_bytes(), &mut ts_ctx, &mut facts);
        }
        SourceLanguage::Python => {
            let mut py_ctx = PyWalkContext::default();
            precollect_python_router_prefixes(root, source.as_bytes(), &mut py_ctx);
            collect_python_facts(root, source.as_bytes(), &py_ctx, &mut facts);
        }
        SourceLanguage::Vue => unreachable!(),
    }

    Ok(facts)
}

/// 解析 Vue 单文件组件：提取 `<script>` / `<script setup>` 区域交由 TypeScript Tree-sitter 解析并保留行号偏移。
fn parse_vue_sfc(source: &str) -> Result<ParsedFileFacts, String> {
    let lower = source.to_ascii_lowercase();
    let has_template = lower.contains("<template");

    let mut combined = ParsedFileFacts {
        has_jsx_or_template: has_template,
        ..ParsedFileFacts::default()
    };

    let mut search_from = 0usize;
    while let Some(rel_start) = lower[search_from..].find("<script") {
        let tag_start = search_from + rel_start;
        let Some(tag_end_rel) = lower[tag_start..].find('>') else {
            break;
        };
        let content_start = tag_start + tag_end_rel + 1;
        let Some(close_rel) = lower[content_start..].find("</script>") else {
            break;
        };
        let content_end = content_start + close_rel;
        let line_offset = source[..content_start].bytes().filter(|b| *b == b'\n').count();
        let script_body = &source[content_start..content_end];

        if let Ok(mut sub) = parse_source_file(SourceLanguage::TypeScript, script_body) {
            for imp in &mut sub.imports {
                imp.start_line += line_offset;
                imp.end_line += line_offset;
            }
            for ep in &mut sub.entry_points {
                ep.start_line += line_offset;
                ep.end_line += line_offset;
            }
            for sym in &mut sub.defined_symbols {
                sym.start_line += line_offset;
                sym.end_line += line_offset;
            }
            for call in &mut sub.call_sites {
                call.start_line += line_offset;
                call.end_line += line_offset;
            }
            for http in &mut sub.http_calls {
                http.start_line += line_offset;
                http.end_line += line_offset;
            }
            for st in &mut sub.state_enums {
                st.start_line += line_offset;
                st.end_line += line_offset;
            }
            combined.imports.extend(sub.imports);
            combined.entry_points.extend(sub.entry_points);
            combined.defined_symbols.extend(sub.defined_symbols);
            combined.call_sites.extend(sub.call_sites);
            combined.http_calls.extend(sub.http_calls);
            combined.state_enums.extend(sub.state_enums);
            if combined.doc_summary.is_none() {
                combined.doc_summary = sub.doc_summary;
            }
            combined.has_syntax_errors |= sub.has_syntax_errors;
        }

        search_from = content_end + "</script>".len();
    }

    Ok(combined)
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

fn find_preceding_comment(node: Node<'_>, bytes: &[u8]) -> Option<String> {
    let mut prev = node.prev_sibling();
    while let Some(sib) = prev {
        if sib.kind() == "comment" {
            let gap = node.start_position().row.saturating_sub(sib.end_position().row);
            if gap <= 2 {
                return clean_doc_comment(node_text(sib, bytes));
            }
            return None;
        }
        if sib.kind() == "decorator" {
            prev = sib.prev_sibling();
            continue;
        }
        break;
    }
    None
}

fn join_http_routes(prefix: &str, sub: &str) -> String {
    let p = prefix.trim().trim_matches('/');
    let s = sub.trim().trim_matches('/');
    match (p.is_empty(), s.is_empty()) {
        (true, true) => "/".to_string(),
        (true, false) => format!("/{s}"),
        (false, true) => format!("/{p}"),
        (false, false) => format!("/{p}/{s}"),
    }
}

/// 判断某次调用是否属于应被默认去噪的调用（logger/console、简单 getter/setter、基础格式化与语言内建函数）。
pub fn is_noise_callee(receiver: Option<&str>, callee: &str) -> bool {
    let lower_c = callee.to_ascii_lowercase();
    if let Some(recv) = receiver {
        let lower_r = recv.to_ascii_lowercase();
        if matches!(
            lower_r.as_str(),
            "console"
                | "logger"
                | "log"
                | "logging"
                | "winston"
                | "pino"
                | "math"
                | "json"
                | "object"
                | "array"
                | "promise"
                | "date"
                | "number"
                | "string"
                | "window"
                | "document"
                | "path"
                | "os"
                | "sys"
                | "fmt"
                | "formatter"
                | "formatters"
        ) {
            return true;
        }
        if lower_r.ends_with("logger") || lower_r.ends_with("log") {
            return true;
        }
        // 简单本地 getter / setter
        if (lower_r == "this" || lower_r == "self")
            && matches!(
                lower_c.as_str(),
                "getid" | "getname" | "getvalue" | "setvalue" | "getkey" | "getstate" | "setstate"
            )
        {
            return true;
        }
    }

    if lower_c.starts_with("format")
        && matches!(
            lower_c.as_str(),
            "format"
                | "formatdate"
                | "formattime"
                | "formatdatetime"
                | "formatnumber"
                | "formatcurrency"
                | "formatmoney"
                | "formatprice"
                | "formatstring"
                | "formatjson"
                | "format_date"
                | "format_time"
                | "format_money"
                | "format_price"
                | "format_currency"
        )
    {
        return true;
    }

    matches!(
        callee,
        "require"
            | "import"
            | "console"
            | "print"
            | "debug"
            | "trace"
            | "len"
            | "str"
            | "int"
            | "float"
            | "bool"
            | "dict"
            | "list"
            | "set"
            | "tuple"
            | "range"
            | "enumerate"
            | "isinstance"
            | "super"
            | "type"
            | "map"
            | "filter"
            | "reduce"
            | "forEach"
            | "push"
            | "pop"
            | "slice"
            | "join"
            | "split"
            | "trim"
            | "replace"
            | "toString"
            | "valueOf"
            | "toFixed"
            | "toISOString"
            | "toLocaleString"
            | "toLowerCase"
            | "toUpperCase"
            | "stringify"
            | "parseInt"
            | "parseFloat"
            | "hasOwnProperty"
            | "setTimeout"
            | "setInterval"
            | "clearTimeout"
            | "useState"
            | "useEffect"
            | "useMemo"
            | "useCallback"
            | "useRef"
            | "getId"
            | "getName"
            | "getValue"
            | "setValue"
            | "getTime"
            | "getFullYear"
    )
}

/// 判断是否属于动态反射 / 回调调用（静态分析应诚实标注虚线边界，不虚构下文）。
pub fn is_dynamic_callee(receiver: Option<&str>, callee: &str) -> bool {
    let lower_c = callee.to_ascii_lowercase();
    if let Some(recv) = receiver {
        let lower_r = recv.to_ascii_lowercase();
        if lower_r == "reflect"
            || lower_r == "importlib"
            || lower_r == "eventemitter"
            || lower_r.ends_with("emitter")
            || lower_r.ends_with("bus")
        {
            return true;
        }
    }
    matches!(
        lower_c.as_str(),
        "eval"
            | "getattr"
            | "setattr"
            | "import_module"
            | "__import__"
            | "callback"
            | "cb"
            | "onsuccess"
            | "onerror"
            | "oncomplete"
            | "dispatchevent"
            | "emit"
            | "invoke"
            | "apply"
    )
}

/// 过滤明显属于语言语法/基础操作符而不应作为业务调用图节点展示的超低级调用。
fn is_ignorable_builtin_call(receiver: Option<&str>, callee: &str) -> bool {
    if receiver.is_none()
        && matches!(
            callee,
            "require"
                | "import"
                | "len"
                | "str"
                | "int"
                | "float"
                | "bool"
                | "dict"
                | "list"
                | "set"
                | "tuple"
                | "range"
                | "enumerate"
                | "isinstance"
                | "super"
                | "type"
                | "useState"
                | "useEffect"
                | "useMemo"
                | "useCallback"
                | "useRef"
                | "setTimeout"
                | "setInterval"
                | "clearTimeout"
        )
    {
        return true;
    }
    matches!(
        callee,
        "map"
            | "filter"
            | "reduce"
            | "forEach"
            | "push"
            | "pop"
            | "slice"
            | "join"
            | "split"
            | "trim"
            | "replace"
            | "toLowerCase"
            | "toUpperCase"
            | "hasOwnProperty"
            | "valueOf"
    )
}

fn is_state_enum_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.contains("status") || lower.contains("state") || lower.ends_with("stage") || lower.ends_with("phase")
}

#[derive(Default)]
struct TsWalkContext {
    /// NestJS 当前类上的 `@Controller('prefix')` 路径前缀。
    controller_prefix: Option<String>,
}

fn collect_ts_facts(
    node: Node<'_>,
    bytes: &[u8],
    ctx: &mut TsWalkContext,
    facts: &mut ParsedFileFacts,
) {
    let kind = node.kind();

    if facts.doc_summary.is_none() && kind == "comment" && node.start_position().row <= 6 {
        facts.doc_summary = clean_doc_comment(node_text(node, bytes));
    }

    if matches!(kind, "jsx_element" | "jsx_self_closing_element" | "jsx_fragment") {
        facts.has_jsx_or_template = true;
    }

    match kind {
        "import_statement" => {
            if let Some(source_node) = node.child_by_field_name("source") {
                let spec = unquote_string_literal(node_text(source_node, bytes));
                if !spec.is_empty() {
                    let symbols = extract_ts_import_symbols(node, bytes);
                    facts.imports.push(ExtractedImport {
                        is_relative: spec.starts_with('.'),
                        specifier: spec,
                        imported_symbols: symbols,
                        start_line: node.start_position().row + 1,
                        end_line: node.end_position().row + 1,
                    });
                }
            }
        }
        "export_statement" => {
            if let Some(source_node) = node.child_by_field_name("source") {
                let spec = unquote_string_literal(node_text(source_node, bytes));
                if !spec.is_empty() {
                    facts.imports.push(ExtractedImport {
                        is_relative: spec.starts_with('.'),
                        specifier: spec,
                        imported_symbols: Vec::new(),
                        start_line: node.start_position().row + 1,
                        end_line: node.end_position().row + 1,
                    });
                }
            }
            // 处理 `export const Foo = ...` / `export function bar() ...`
            extract_ts_exported_symbols(node, bytes, facts);
        }
        "function_declaration" => {
            if let Some(name_node) = node.child_by_field_name("name") {
                let name = node_text(name_node, bytes).trim().to_string();
                if !name.is_empty() {
                    let is_exported = node
                        .parent()
                        .map(|p| p.kind() == "export_statement")
                        .unwrap_or(false);
                    let doc = find_preceding_comment(node, bytes).or_else(|| {
                        node.parent().and_then(|p| find_preceding_comment(p, bytes))
                    });
                    facts.defined_symbols.push(DefinedSymbol {
                        name,
                        doc_summary: doc,
                        start_line: node.start_position().row + 1,
                        end_line: node.end_position().row + 1,
                        is_exported,
                    });
                }
            }
        }
        "class_declaration" => {
            if let Some(name_node) = node.child_by_field_name("name") {
                let name = node_text(name_node, bytes).trim().to_string();
                if !name.is_empty() {
                    let is_exported = node
                        .parent()
                        .map(|p| p.kind() == "export_statement")
                        .unwrap_or(false);
                    let doc = find_preceding_comment(node, bytes).or_else(|| {
                        node.parent().and_then(|p| find_preceding_comment(p, bytes))
                    });
                    facts.defined_symbols.push(DefinedSymbol {
                        name,
                        doc_summary: doc,
                        start_line: node.start_position().row + 1,
                        end_line: node.end_position().row + 1,
                        is_exported,
                    });
                }
            }

            // 检测 NestJS `@Controller('prefix')` 装饰器（可能挂在 class_declaration 上或其父 export_statement 上）
            let prev_prefix = ctx.controller_prefix.clone();
            if let Some(ctrl_prefix) = extract_nestjs_controller_prefix(node, bytes) {
                ctx.controller_prefix = Some(ctrl_prefix);
            }

            let mut cursor = node.walk();
            for child in node.children(&mut cursor) {
                collect_ts_facts(child, bytes, ctx, facts);
            }
            ctx.controller_prefix = prev_prefix;
            return;
        }
        "method_definition" => {
            if let Some(name_node) = node.child_by_field_name("name") {
                let method_name = node_text(name_node, bytes).trim().to_string();
                let doc = find_preceding_comment(node, bytes);
                if !method_name.is_empty() && method_name != "constructor" {
                    facts.defined_symbols.push(DefinedSymbol {
                        name: method_name.clone(),
                        doc_summary: doc.clone(),
                        start_line: node.start_position().row + 1,
                        end_line: node.end_position().row + 1,
                        is_exported: true,
                    });
                }
                // 检测 NestJS `@Get()` / `@Post()` / `@Put()` / `@Delete()` / `@Patch()` 装饰器
                extract_nestjs_method_routes(node, bytes, &method_name, doc, ctx, facts);
            }
        }
        "enum_declaration" => {
            extract_ts_enum_state_machine(node, bytes, facts);
        }
        "type_alias_declaration" => {
            extract_ts_union_state_machine(node, bytes, facts);
        }
        "variable_declarator" => {
            // 识别 CommonJS `const foo = require('./bar')` 或 `const { a, b } = require('./bar')`
            if let (Some(name_node), Some(val_node)) = (
                node.child_by_field_name("name"),
                node.child_by_field_name("value"),
            ) {
                if val_node.kind() == "call_expression" {
                    if let Some(func) = val_node.child_by_field_name("function") {
                        if node_text(func, bytes).trim() == "require" {
                            if let Some(args) = val_node.child_by_field_name("arguments") {
                                if let Some(spec) = first_string_argument(args, bytes) {
                                    let symbols = extract_commonjs_binding_symbols(name_node, bytes);
                                    facts.imports.push(ExtractedImport {
                                        is_relative: spec.starts_with('.'),
                                        specifier: spec,
                                        imported_symbols: symbols,
                                        start_line: node.start_position().row + 1,
                                        end_line: node.end_position().row + 1,
                                    });
                                }
                            }
                        }
                    }
                }
            }
        }
        "call_expression" => {
            handle_ts_call_expression(node, bytes, facts);
        }
        _ => {}
    }

    let mut cursor = node.walk();
    for child in node.children(&mut cursor) {
        collect_ts_facts(child, bytes, ctx, facts);
    }
}

fn extract_ts_import_symbols(import_node: Node<'_>, bytes: &[u8]) -> Vec<ImportedSymbol> {
    let mut symbols = Vec::new();
    let mut cursor = import_node.walk();
    for child in import_node.named_children(&mut cursor) {
        if child.kind() == "import_clause" {
            collect_import_clause_symbols(child, bytes, &mut symbols);
        }
    }
    symbols
}

fn collect_import_clause_symbols(clause: Node<'_>, bytes: &[u8], out: &mut Vec<ImportedSymbol>) {
    let mut cursor = clause.walk();
    for child in clause.named_children(&mut cursor) {
        match child.kind() {
            "identifier" => {
                let local = node_text(child, bytes).trim().to_string();
                if !local.is_empty() {
                    out.push(ImportedSymbol {
                        local_name: local,
                        exported_name: None,
                        is_namespace: false,
                    });
                }
            }
            "namespace_import" => {
                let mut c = child.walk();
                for sub in child.named_children(&mut c) {
                    if sub.kind() == "identifier" {
                        out.push(ImportedSymbol {
                            local_name: node_text(sub, bytes).trim().to_string(),
                            exported_name: None,
                            is_namespace: true,
                        });
                    }
                }
            }
            "named_imports" => {
                let mut c = child.walk();
                for spec in child.named_children(&mut c) {
                    if spec.kind() == "import_specifier" {
                        let orig = spec
                            .child_by_field_name("name")
                            .map(|n| node_text(n, bytes).trim().to_string());
                        let alias = spec
                            .child_by_field_name("alias")
                            .map(|n| node_text(n, bytes).trim().to_string());
                        if let Some(orig_name) = orig.filter(|s| !s.is_empty()) {
                            let local = alias.unwrap_or_else(|| orig_name.clone());
                            out.push(ImportedSymbol {
                                local_name: local,
                                exported_name: Some(orig_name),
                                is_namespace: false,
                            });
                        }
                    }
                }
            }
            _ => {}
        }
    }
}

fn extract_commonjs_binding_symbols(name_node: Node<'_>, bytes: &[u8]) -> Vec<ImportedSymbol> {
    let mut out = Vec::new();
    match name_node.kind() {
        "identifier" => {
            let local = node_text(name_node, bytes).trim().to_string();
            if !local.is_empty() {
                out.push(ImportedSymbol {
                    local_name: local,
                    exported_name: None,
                    is_namespace: true,
                });
            }
        }
        "object_pattern" => {
            let mut cursor = name_node.walk();
            for child in name_node.named_children(&mut cursor) {
                match child.kind() {
                    "shorthand_property_identifier_pattern" => {
                        let n = node_text(child, bytes).trim().to_string();
                        if !n.is_empty() {
                            out.push(ImportedSymbol {
                                local_name: n.clone(),
                                exported_name: Some(n),
                                is_namespace: false,
                            });
                        }
                    }
                    "pair_pattern" => {
                        let key = child
                            .child_by_field_name("key")
                            .map(|n| node_text(n, bytes).trim().to_string());
                        let val = child
                            .child_by_field_name("value")
                            .map(|n| node_text(n, bytes).trim().to_string());
                        if let (Some(k), Some(v)) = (key, val) {
                            out.push(ImportedSymbol {
                                local_name: v,
                                exported_name: Some(k),
                                is_namespace: false,
                            });
                        }
                    }
                    _ => {}
                }
            }
        }
        _ => {}
    }
    out
}

fn extract_ts_exported_symbols(export_node: Node<'_>, bytes: &[u8], facts: &mut ParsedFileFacts) {
    let doc = find_preceding_comment(export_node, bytes);
    let mut cursor = export_node.walk();
    for child in export_node.named_children(&mut cursor) {
        if child.kind() == "lexical_declaration" || child.kind() == "variable_declaration" {
            let mut c2 = child.walk();
            for decl in child.named_children(&mut c2) {
                if decl.kind() == "variable_declarator" {
                    if let Some(name_node) = decl.child_by_field_name("name") {
                        if name_node.kind() == "identifier" {
                            let name = node_text(name_node, bytes).trim().to_string();
                            if !name.is_empty() {
                                facts.defined_symbols.push(DefinedSymbol {
                                    name,
                                    doc_summary: doc.clone(),
                                    start_line: decl.start_position().row + 1,
                                    end_line: decl.end_position().row + 1,
                                    is_exported: true,
                                });
                            }
                        }
                    }
                }
            }
        }
    }
}

fn extract_nestjs_controller_prefix(class_node: Node<'_>, bytes: &[u8]) -> Option<String> {
    // 装饰器可能在 class_declaration 子节点中，也可能挂在父节点 export_statement 下
    let check_decorators = |container: Node<'_>| -> Option<String> {
        let mut cursor = container.walk();
        for child in container.named_children(&mut cursor) {
            if child.kind() == "decorator" {
                let raw = node_text(child, bytes).trim();
                if raw.starts_with("@Controller") {
                    return Some(extract_first_quoted_substring(raw).unwrap_or_default());
                }
            }
        }
        None
    };

    check_decorators(class_node).or_else(|| {
        class_node
            .parent()
            .filter(|p| p.kind() == "export_statement")
            .and_then(check_decorators)
    })
}

fn extract_nestjs_method_routes(
    method_node: Node<'_>,
    bytes: &[u8],
    method_name: &str,
    doc: Option<String>,
    ctx: &TsWalkContext,
    facts: &mut ParsedFileFacts,
) {
    // Tree-sitter TypeScript 中方法装饰器常作为 method_definition 的前置兄弟节点位于 class_body 中
    let mut decorators = Vec::<String>::new();
    let mut prev = method_node.prev_sibling();
    while let Some(sib) = prev {
        if sib.kind() == "decorator" {
            decorators.push(node_text(sib, bytes).trim().to_string());
            prev = sib.prev_sibling();
        } else if sib.kind() == "comment" {
            prev = sib.prev_sibling();
        } else {
            break;
        }
    }
    let mut cursor = method_node.walk();
    for child in method_node.named_children(&mut cursor) {
        if child.kind() == "decorator" {
            decorators.push(node_text(child, bytes).trim().to_string());
        }
    }

    for raw in decorators {
        let http_method = if raw.starts_with("@Get") {
            Some("GET")
        } else if raw.starts_with("@Post") {
            Some("POST")
        } else if raw.starts_with("@Put") {
            Some("PUT")
        } else if raw.starts_with("@Delete") {
            Some("DELETE")
        } else if raw.starts_with("@Patch") {
            Some("PATCH")
        } else if raw.starts_with("@All") {
            Some("ALL")
        } else {
            None
        };

        if let Some(m) = http_method {
            let sub = extract_first_quoted_substring(&raw).unwrap_or_default();
            let prefix = ctx.controller_prefix.as_deref().unwrap_or("");
            let route = join_http_routes(prefix, &sub);
            let display_name = match &doc {
                Some(d) => format!("{m} {route} · {d}"),
                None => format!("{m} {route}"),
            };
            facts.entry_points.push(ExtractedEntryPoint {
                qualified_name: format!("nest.{}.{}.{}", m.to_lowercase(), route, method_name),
                name: display_name,
                kind: EntryPointKind::HttpApi,
                method: Some(m.to_string()),
                route_or_target: Some(route),
                doc_comment: doc.clone(),
                start_line: method_node.start_position().row + 1,
                end_line: method_node.end_position().row + 1,
            });
            continue;
        }

        // 检测定时任务装饰器：@Cron(...) / @Interval(...) / @Timeout(...) / @Scheduled(...)
        if raw.starts_with("@Cron")
            || raw.starts_with("@Interval")
            || raw.starts_with("@Timeout")
            || raw.starts_with("@Scheduled")
        {
            let expr = extract_first_quoted_substring(&raw)
                .unwrap_or_else(|| method_name.to_string());
            let display_name = match &doc {
                Some(d) => format!("CRON {expr} · {d}"),
                None => format!("CRON {expr} · {method_name}"),
            };
            facts.entry_points.push(ExtractedEntryPoint {
                qualified_name: format!("cron.{method_name}"),
                name: display_name,
                kind: EntryPointKind::CronJob,
                method: Some("CRON".to_string()),
                route_or_target: Some(expr),
                doc_comment: doc.clone(),
                start_line: method_node.start_position().row + 1,
                end_line: method_node.end_position().row + 1,
            });
        }
    }
}

fn handle_ts_call_expression(node: Node<'_>, bytes: &[u8], facts: &mut ParsedFileFacts) {
    let Some(func_node) = node.child_by_field_name("function") else {
        return;
    };
    let func_text = node_text(func_node, bytes).trim();
    let start_line = node.start_position().row + 1;
    let end_line = node.end_position().row + 1;

    // 1. CommonJS require('...') 与动态 import('...')（若已被 variable_declarator 捕获则去重）
    if func_text == "require" || func_text == "import" {
        let handled_by_var_decl = func_text == "require"
            && node
                .parent()
                .map(|p| p.kind() == "variable_declarator")
                .unwrap_or(false);
        if !handled_by_var_decl {
            if let Some(args) = node.child_by_field_name("arguments") {
                if let Some(first_arg) = first_string_argument(args, bytes) {
                    facts.imports.push(ExtractedImport {
                        is_relative: first_arg.starts_with('.'),
                        specifier: first_arg,
                        imported_symbols: Vec::new(),
                        start_line,
                        end_line,
                    });
                }
            }
        }
        return;
    }

    // 2. Express / Fastify / Koa 路由注册
    if let Some(method) = extract_express_route_method(func_text) {
        if let Some(args) = node.child_by_field_name("arguments") {
            if let Some(route) = first_string_argument(args, bytes) {
                if route.starts_with('/') {
                    let doc = node
                        .parent()
                        .and_then(|p| find_preceding_comment(p, bytes));
                    let name = match &doc {
                        Some(d) => format!("{method} {route} · {d}"),
                        None => format!("{method} {route}"),
                    };
                    facts.entry_points.push(ExtractedEntryPoint {
                        qualified_name: format!("http.{}.{}", method.to_lowercase(), route),
                        name,
                        kind: EntryPointKind::HttpApi,
                        method: Some(method.to_string()),
                        route_or_target: Some(route),
                        doc_comment: doc,
                        start_line,
                        end_line,
                    });
                    return;
                }
            }
        }
    }

    // 2.1 定时任务注册（node-cron / node-schedule：cron.schedule('0 * * * *', ...)）
    let lower_fn = func_text.to_ascii_lowercase();
    if lower_fn.ends_with("cron.schedule")
        || lower_fn.ends_with("nodecron.schedule")
        || lower_fn.ends_with("schedule.schedulejob")
        || lower_fn.ends_with("scheduler.addjob")
    {
        let expr = node
            .child_by_field_name("arguments")
            .and_then(|args| first_string_argument(args, bytes))
            .unwrap_or_else(|| "scheduled-task".to_string());
        let doc = node
            .parent()
            .and_then(|p| find_preceding_comment(p, bytes));
        let name = match &doc {
            Some(d) => format!("CRON {expr} · {d}"),
            None => format!("CRON {expr}"),
        };
        facts.entry_points.push(ExtractedEntryPoint {
            qualified_name: format!("cron.js.{expr}.{start_line}"),
            name,
            kind: EntryPointKind::CronJob,
            method: Some("CRON".to_string()),
            route_or_target: Some(expr),
            doc_comment: doc,
            start_line,
            end_line,
        });
        return;
    }

    // 2.2 CLI 命令注册（commander / yargs / cac：program.command('sync')）
    if lower_fn.ends_with("program.command")
        || lower_fn.ends_with("cli.command")
        || lower_fn.ends_with("yargs.command")
    {
        if let Some(args) = node.child_by_field_name("arguments") {
            if let Some(cmd) = first_string_argument(args, bytes) {
                let doc = node
                    .parent()
                    .and_then(|p| find_preceding_comment(p, bytes));
                let name = match &doc {
                    Some(d) => format!("CLI {cmd} · {d}"),
                    None => format!("CLI {cmd}"),
                };
                facts.entry_points.push(ExtractedEntryPoint {
                    qualified_name: format!("cli.js.{cmd}"),
                    name,
                    kind: EntryPointKind::CliCommand,
                    method: Some("CLI".to_string()),
                    route_or_target: Some(cmd),
                    doc_comment: doc,
                    start_line,
                    end_line,
                });
                return;
            }
        }
    }

    // 3. axios / fetch 外部 HTTP 调用特征
    if let Some((http_method, target)) = extract_ts_http_call(func_text, node, bytes) {
        facts.http_calls.push(ExtractedHttpCall {
            method: http_method,
            url_or_path: target,
            start_line,
            end_line,
        });
        return;
    }

    // 4. 一般函数/方法调用点（供跨文件调用边与 F3.3 调用链构建器使用，保留噪声与动态标记）
    match func_node.kind() {
        "identifier" => {
            let callee = node_text(func_node, bytes).trim();
            if !callee.is_empty() && !is_ignorable_builtin_call(None, callee) {
                facts.call_sites.push(ExtractedCallSite {
                    receiver: None,
                    callee: callee.to_string(),
                    is_noise: is_noise_callee(None, callee),
                    is_dynamic: is_dynamic_callee(None, callee),
                    start_line,
                    end_line,
                });
            }
        }
        "member_expression" => {
            if let (Some(obj), Some(prop)) = (
                func_node.child_by_field_name("object"),
                func_node.child_by_field_name("property"),
            ) {
                let recv = node_text(obj, bytes).trim();
                let callee = node_text(prop, bytes).trim();
                let root_recv = recv.split('.').next().unwrap_or(recv);
                if !callee.is_empty() && !is_ignorable_builtin_call(Some(root_recv), callee) {
                    facts.call_sites.push(ExtractedCallSite {
                        receiver: Some(root_recv.to_string()),
                        callee: callee.to_string(),
                        is_noise: is_noise_callee(Some(root_recv), callee),
                        is_dynamic: is_dynamic_callee(Some(root_recv), callee),
                        start_line,
                        end_line,
                    });
                }
            }
        }
        _ => {}
    }
}

fn extract_ts_http_call(
    func_text: &str,
    call_node: Node<'_>,
    bytes: &[u8],
) -> Option<(String, String)> {
    let lower = func_text.to_ascii_lowercase();
    let args = call_node.child_by_field_name("arguments")?;
    let target = first_string_argument(args, bytes)?;

    if lower == "fetch" || lower == "window.fetch" || lower == "global.fetch" {
        return Some(("FETCH".to_string(), target));
    }

    if lower == "axios" {
        return Some(("HTTP".to_string(), target));
    }

    if let Some((recv, method)) = lower.rsplit_once('.') {
        if recv.ends_with("axios") || recv.ends_with("httpclient") || recv.ends_with("http") {
            let http_m = match method {
                "get" => "GET",
                "post" => "POST",
                "put" => "PUT",
                "delete" => "DELETE",
                "patch" => "PATCH",
                "request" => "HTTP",
                _ => return None,
            };
            return Some((http_m.to_string(), target));
        }
    }

    None
}

fn extract_ts_enum_state_machine(node: Node<'_>, bytes: &[u8], facts: &mut ParsedFileFacts) {
    let Some(name_node) = node.child_by_field_name("name") else {
        return;
    };
    let name = node_text(name_node, bytes).trim().to_string();
    if !is_state_enum_name(&name) {
        return;
    }

    let mut states = Vec::new();
    if let Some(body) = node.child_by_field_name("body") {
        let mut cursor = body.walk();
        for child in body.named_children(&mut cursor) {
            let member_name = match child.kind() {
                "property_identifier" => Some(node_text(child, bytes).trim().to_string()),
                "enum_assignment" => child
                    .child_by_field_name("name")
                    .map(|n| node_text(n, bytes).trim().to_string()),
                _ => None,
            };
            if let Some(m) = member_name.filter(|s| !s.is_empty()) {
                states.push(m);
            }
        }
    }

    if !states.is_empty() {
        facts.state_enums.push(ExtractedStateEnum {
            name,
            states,
            start_line: node.start_position().row + 1,
            end_line: node.end_position().row + 1,
        });
    }
}

fn extract_ts_union_state_machine(node: Node<'_>, bytes: &[u8], facts: &mut ParsedFileFacts) {
    let Some(name_node) = node.child_by_field_name("name") else {
        return;
    };
    let name = node_text(name_node, bytes).trim().to_string();
    if !is_state_enum_name(&name) {
        return;
    }
    let Some(val_node) = node.child_by_field_name("value") else {
        return;
    };

    let mut states = Vec::new();
    collect_union_string_literals(val_node, bytes, &mut states);
    if states.len() >= 2 {
        facts.state_enums.push(ExtractedStateEnum {
            name,
            states,
            start_line: node.start_position().row + 1,
            end_line: node.end_position().row + 1,
        });
    }
}

fn collect_union_string_literals(node: Node<'_>, bytes: &[u8], out: &mut Vec<String>) {
    if node.kind() == "string" {
        let s = unquote_string_literal(node_text(node, bytes));
        if !s.is_empty() {
            out.push(s);
        }
        return;
    }
    let mut cursor = node.walk();
    for child in node.named_children(&mut cursor) {
        collect_union_string_literals(child, bytes, out);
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
    let (receiver, suffix) = lower.rsplit_once('.')?;
    if !(receiver.ends_with("app")
        || receiver.ends_with("router")
        || receiver.ends_with("server")
        || receiver.ends_with("fastify")
        || receiver.ends_with("koa"))
    {
        return None;
    }
    match suffix {
        "get" => Some("GET"),
        "post" => Some("POST"),
        "put" => Some("PUT"),
        "delete" => Some("DELETE"),
        "patch" => Some("PATCH"),
        "all" => Some("ALL"),
        _ => None,
    }
}

#[derive(Default)]
struct PyWalkContext {
    /// 收集同文件 `router = APIRouter(prefix='/api/v1')` 或 `bp = Blueprint('x', __name__, url_prefix='/api')` 的变量前缀。
    router_prefixes: HashMap<String, String>,
}

fn precollect_python_router_prefixes(node: Node<'_>, bytes: &[u8], ctx: &mut PyWalkContext) {
    if node.kind() == "assignment" {
        if let (Some(left), Some(right)) = (
            node.child_by_field_name("left"),
            node.child_by_field_name("right"),
        ) {
            let var_name = node_text(left, bytes).trim();
            let rhs = node_text(right, bytes);
            if rhs.contains("APIRouter(") || rhs.contains("Blueprint(") {
                if let Some(prefix) = extract_python_keyword_string(rhs, "prefix")
                    .or_else(|| extract_python_keyword_string(rhs, "url_prefix"))
                {
                    ctx.router_prefixes.insert(var_name.to_string(), prefix);
                }
            }
        }
    }
    let mut cursor = node.walk();
    for child in node.named_children(&mut cursor) {
        precollect_python_router_prefixes(child, bytes, ctx);
    }
}

fn extract_python_keyword_string(text: &str, key: &str) -> Option<String> {
    let pattern = format!("{key}=");
    let idx = text.find(&pattern)?;
    let rest = &text[idx + pattern.len()..];
    extract_first_quoted_substring(rest)
}

fn collect_python_facts(
    node: Node<'_>,
    bytes: &[u8],
    ctx: &PyWalkContext,
    facts: &mut ParsedFileFacts,
) {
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
                let (target_module, alias) = match child.kind() {
                    "dotted_name" => {
                        let name = node_text(child, bytes).trim().to_string();
                        (Some(name.clone()), Some(name))
                    }
                    "aliased_import" => (
                        child
                            .child_by_field_name("name")
                            .map(|n| node_text(n, bytes).trim().to_string()),
                        child
                            .child_by_field_name("alias")
                            .map(|n| node_text(n, bytes).trim().to_string()),
                    ),
                    _ => (None, None),
                };
                if let Some(spec) = target_module.filter(|s| !s.is_empty()) {
                    let local_name = alias
                        .unwrap_or_else(|| spec.rsplit('.').next().unwrap_or(&spec).to_string());
                    facts.imports.push(ExtractedImport {
                        is_relative: spec.starts_with('.'),
                        specifier: spec,
                        imported_symbols: vec![ImportedSymbol {
                            local_name,
                            exported_name: None,
                            is_namespace: true,
                        }],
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

                    let mut base_symbols = Vec::<ImportedSymbol>::new();
                    let mut submodule_entries = Vec::<(String, ImportedSymbol)>::new();

                    let mut cursor = node.walk();
                    for child in node.named_children(&mut cursor) {
                        if child.id() == module_node.id() {
                            continue;
                        }
                        let (orig, alias) = match child.kind() {
                            "dotted_name" => {
                                let n = node_text(child, bytes).trim().to_string();
                                (Some(n.clone()), Some(n))
                            }
                            "aliased_import" => (
                                child
                                    .child_by_field_name("name")
                                    .map(|n| node_text(n, bytes).trim().to_string()),
                                child
                                    .child_by_field_name("alias")
                                    .map(|n| node_text(n, bytes).trim().to_string()),
                            ),
                            _ => (None, None),
                        };
                        if let Some(orig_name) = orig.filter(|s| !s.is_empty()) {
                            let local = alias.unwrap_or_else(|| orig_name.clone());
                            base_symbols.push(ImportedSymbol {
                                local_name: local.clone(),
                                exported_name: Some(orig_name.clone()),
                                is_namespace: false,
                            });
                            let combined = if base_spec.ends_with('.') {
                                format!("{base_spec}{orig_name}")
                            } else {
                                format!("{base_spec}.{orig_name}")
                            };
                            submodule_entries.push((
                                combined,
                                ImportedSymbol {
                                    local_name: local,
                                    exported_name: None,
                                    is_namespace: true,
                                },
                            ));
                        }
                    }

                    facts.imports.push(ExtractedImport {
                        is_relative: base_spec.starts_with('.'),
                        specifier: base_spec,
                        imported_symbols: base_symbols,
                        start_line,
                        end_line,
                    });

                    // 同时支持 `from ..db import repository` 指向 `db/repository.py` 子模块
                    for (combined, sym) in submodule_entries {
                        facts.imports.push(ExtractedImport {
                            is_relative: combined.starts_with('.'),
                            specifier: combined,
                            imported_symbols: vec![sym],
                            start_line,
                            end_line,
                        });
                    }
                }
            }
        }
        "function_definition" => {
            if let Some(name_node) = node.child_by_field_name("name") {
                let name = node_text(name_node, bytes).trim().to_string();
                if !name.is_empty() && !name.starts_with("__") {
                    let doc = extract_python_body_docstring(node, bytes);
                    facts.defined_symbols.push(DefinedSymbol {
                        name,
                        doc_summary: doc,
                        start_line: node.start_position().row + 1,
                        end_line: node.end_position().row + 1,
                        is_exported: true,
                    });
                }
            }
        }
        "class_definition" => {
            if let Some(name_node) = node.child_by_field_name("name") {
                let name = node_text(name_node, bytes).trim().to_string();
                let doc = extract_python_body_docstring(node, bytes);
                if !name.is_empty() {
                    facts.defined_symbols.push(DefinedSymbol {
                        name: name.clone(),
                        doc_summary: doc,
                        start_line: node.start_position().row + 1,
                        end_line: node.end_position().row + 1,
                        is_exported: true,
                    });
                    extract_python_enum_state_machine(node, bytes, &name, facts);
                }
            }
        }
        "decorated_definition" => {
            extract_python_route_entry(node, bytes, ctx, facts);
        }
        "call" => {
            handle_python_call(node, bytes, facts);
        }
        _ => {}
    }

    let mut cursor = node.walk();
    for child in node.children(&mut cursor) {
        collect_python_facts(child, bytes, ctx, facts);
    }
}

fn extract_python_body_docstring(def_node: Node<'_>, bytes: &[u8]) -> Option<String> {
    let body = def_node.child_by_field_name("body")?;
    let first_stmt = body.named_child(0)?;
    if first_stmt.kind() == "expression_statement" {
        let expr = first_stmt.named_child(0)?;
        if expr.kind() == "string" {
            return clean_doc_comment(node_text(expr, bytes));
        }
    }
    None
}

fn extract_python_enum_state_machine(
    class_node: Node<'_>,
    bytes: &[u8],
    name: &str,
    facts: &mut ParsedFileFacts,
) {
    let superclasses = class_node
        .child_by_field_name("superclasses")
        .map(|n| node_text(n, bytes))
        .unwrap_or("");
    if !(superclasses.contains("Enum") || is_state_enum_name(name)) {
        return;
    }
    if !is_state_enum_name(name) {
        return;
    }

    let mut states = Vec::new();
    if let Some(body) = class_node.child_by_field_name("body") {
        let mut cursor = body.walk();
        for stmt in body.named_children(&mut cursor) {
            if stmt.kind() == "expression_statement" {
                if let Some(assign) = stmt.named_child(0) {
                    if assign.kind() == "assignment" {
                        if let Some(left) = assign.child_by_field_name("left") {
                            let member = node_text(left, bytes).trim().to_string();
                            if !member.is_empty() && !member.starts_with('_') {
                                states.push(member);
                            }
                        }
                    }
                }
            }
        }
    }

    if !states.is_empty() {
        facts.state_enums.push(ExtractedStateEnum {
            name: name.to_string(),
            states,
            start_line: class_node.start_position().row + 1,
            end_line: class_node.end_position().row + 1,
        });
    }
}

fn extract_python_route_entry(
    node: Node<'_>,
    bytes: &[u8],
    ctx: &PyWalkContext,
    facts: &mut ParsedFileFacts,
) {
    let mut fn_name: Option<String> = None;
    let mut fn_doc: Option<String> = None;
    let mut cursor = node.walk();
    for child in node.named_children(&mut cursor) {
        if child.kind() == "function_definition" {
            if let Some(name_node) = child.child_by_field_name("name") {
                fn_name = Some(node_text(name_node, bytes).trim().to_string());
            }
            fn_doc = extract_python_body_docstring(child, bytes);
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
            Some(extract_flask_route_method(&lower))
        } else if lower.contains(".api_route(") {
            Some("ROUTE")
        } else {
            None
        };

        if let Some(http_method) = method {
            let sub_route = extract_first_quoted_substring(raw).unwrap_or_else(|| "/".to_string());
            let decorator_var = raw
                .trim_start_matches('@')
                .split('.')
                .next()
                .unwrap_or("")
                .trim();
            let route = match ctx.router_prefixes.get(decorator_var) {
                Some(prefix) => join_http_routes(prefix, &sub_route),
                None => sub_route,
            };
            let symbol = fn_name.clone().unwrap_or_else(|| route.clone());
            let display = match &fn_doc {
                Some(doc) => format!("{http_method} {route} · {doc}"),
                None => format!("{http_method} {route}"),
            };
            facts.entry_points.push(ExtractedEntryPoint {
                qualified_name: format!("py.http.{}.{}", http_method.to_lowercase(), symbol),
                name: display,
                kind: EntryPointKind::HttpApi,
                method: Some(http_method.to_string()),
                route_or_target: Some(route),
                doc_comment: fn_doc.clone(),
                start_line: node.start_position().row + 1,
                end_line: node.end_position().row + 1,
            });
            continue;
        }

        // Python 定时任务装饰器（APScheduler / Celery / FastAPI repeat_every）
        if lower.contains("scheduled_job")
            || lower.contains("periodic_task")
            || lower.contains("repeat_every")
            || lower.contains(".task")
            || lower.contains("shared_task")
            || lower.starts_with("@scheduled")
        {
            let symbol = fn_name.clone().unwrap_or_else(|| "scheduled_job".to_string());
            let expr = extract_first_quoted_substring(raw).unwrap_or_else(|| symbol.clone());
            let display = match &fn_doc {
                Some(doc) => format!("CRON {expr} · {doc}"),
                None => format!("CRON {expr} · {symbol}"),
            };
            facts.entry_points.push(ExtractedEntryPoint {
                qualified_name: format!("py.cron.{symbol}"),
                name: display,
                kind: EntryPointKind::CronJob,
                method: Some("CRON".to_string()),
                route_or_target: Some(expr),
                doc_comment: fn_doc.clone(),
                start_line: node.start_position().row + 1,
                end_line: node.end_position().row + 1,
            });
            continue;
        }

        // Python CLI 命令装饰器（Click / Typer）
        if lower.contains(".command") {
            let symbol = fn_name.clone().unwrap_or_else(|| "cli_command".to_string());
            let cmd = extract_first_quoted_substring(raw).unwrap_or_else(|| symbol.clone());
            let display = match &fn_doc {
                Some(doc) => format!("CLI {cmd} · {doc}"),
                None => format!("CLI {cmd}"),
            };
            facts.entry_points.push(ExtractedEntryPoint {
                qualified_name: format!("py.cli.{symbol}"),
                name: display,
                kind: EntryPointKind::CliCommand,
                method: Some("CLI".to_string()),
                route_or_target: Some(cmd),
                doc_comment: fn_doc.clone(),
                start_line: node.start_position().row + 1,
                end_line: node.end_position().row + 1,
            });
        }
    }
}

fn extract_flask_route_method(lower_decorator: &str) -> &'static str {
    if lower_decorator.contains("post") {
        "POST"
    } else if lower_decorator.contains("put") {
        "PUT"
    } else if lower_decorator.contains("delete") {
        "DELETE"
    } else if lower_decorator.contains("patch") {
        "PATCH"
    } else {
        "ROUTE"
    }
}

fn handle_python_call(node: Node<'_>, bytes: &[u8], facts: &mut ParsedFileFacts) {
    let Some(func_node) = node.child_by_field_name("function") else {
        return;
    };
    let func_text = node_text(func_node, bytes).trim();
    let start_line = node.start_position().row + 1;
    let end_line = node.end_position().row + 1;

    // 1. Django urlpatterns: path('orders/', views.create_order) / re_path(...)
    if func_text == "path" || func_text == "re_path" || func_text.ends_with(".path") {
        if let Some(args) = node.child_by_field_name("arguments") {
            let mut arg_cursor = args.walk();
            let named_args: Vec<Node<'_>> = args.named_children(&mut arg_cursor).collect();
            if named_args.len() >= 2 && named_args[0].kind() == "string" {
                let raw_route = unquote_string_literal(node_text(named_args[0], bytes));
                let handler = node_text(named_args[1], bytes).trim().to_string();
                let route = if raw_route.starts_with('/') {
                    raw_route
                } else {
                    format!("/{raw_route}")
                };
                facts.entry_points.push(ExtractedEntryPoint {
                    qualified_name: format!("django.route.{route}.{handler}"),
                    name: format!("ROUTE {route} · {handler}"),
                    kind: EntryPointKind::HttpApi,
                    method: Some("ROUTE".to_string()),
                    route_or_target: Some(route),
                    doc_comment: None,
                    start_line,
                    end_line,
                });
                return;
            }
        }
    }

    // 2. Python 外部 HTTP 调用（requests / httpx）
    let lower = func_text.to_ascii_lowercase();
    if let Some((recv, method)) = lower.rsplit_once('.') {
        if (recv == "requests" || recv == "httpx" || recv.ends_with("client") || recv.ends_with("session"))
            && matches!(method, "get" | "post" | "put" | "delete" | "patch" | "request")
        {
            if let Some(args) = node.child_by_field_name("arguments") {
                if let Some(url) = first_string_argument(args, bytes) {
                    if url.starts_with("http://") || url.starts_with("https://") || url.starts_with('/') {
                        facts.http_calls.push(ExtractedHttpCall {
                            method: method.to_ascii_uppercase(),
                            url_or_path: url,
                            start_line,
                            end_line,
                        });
                        return;
                    }
                }
            }
        }
    }

    // 3. 一般调用点（保留噪声与动态标记供 F3.3 调用链构建器过滤/标注）
    match func_node.kind() {
        "identifier" => {
            let callee = node_text(func_node, bytes).trim();
            if !callee.is_empty() && !is_ignorable_builtin_call(None, callee) {
                facts.call_sites.push(ExtractedCallSite {
                    receiver: None,
                    callee: callee.to_string(),
                    is_noise: is_noise_callee(None, callee),
                    is_dynamic: is_dynamic_callee(None, callee),
                    start_line,
                    end_line,
                });
            }
        }
        "attribute" => {
            if let (Some(obj), Some(attr)) = (
                func_node.child_by_field_name("object"),
                func_node.child_by_field_name("attribute"),
            ) {
                let recv = node_text(obj, bytes).trim();
                let callee = node_text(attr, bytes).trim();
                let root_recv = recv.split('.').next().unwrap_or(recv);
                if !callee.is_empty() && !is_ignorable_builtin_call(Some(root_recv), callee) {
                    facts.call_sites.push(ExtractedCallSite {
                        receiver: Some(root_recv.to_string()),
                        callee: callee.to_string(),
                        is_noise: is_noise_callee(Some(root_recv), callee),
                        is_dynamic: is_dynamic_callee(Some(root_recv), callee),
                        start_line,
                        end_line,
                    });
                }
            }
        }
        _ => {}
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
