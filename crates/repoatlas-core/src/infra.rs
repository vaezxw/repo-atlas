use std::collections::{BTreeMap, BTreeSet};

use crate::ir::{GraphNode, LayerKind, NodeKind, SourceLocation};
use crate::stable_id::stable_node_id;

/// 基础设施规范分类键（用于把配置发现的组件与代码里的驱动导入自动关联）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum InfraCategory {
    PostgreSql,
    MySql,
    MongoDb,
    Sqlite,
    Redis,
    RabbitMq,
    Kafka,
    Mqtt,
    Elasticsearch,
    NginxGateway,
    DockerRuntime,
    OpenApiSpec,
    ExternalApi,
}

impl InfraCategory {
    pub fn key(self) -> &'static str {
        match self {
            InfraCategory::PostgreSql => "postgresql",
            InfraCategory::MySql => "mysql",
            InfraCategory::MongoDb => "mongodb",
            InfraCategory::Sqlite => "sqlite",
            InfraCategory::Redis => "redis",
            InfraCategory::RabbitMq => "rabbitmq",
            InfraCategory::Kafka => "kafka",
            InfraCategory::Mqtt => "mqtt",
            InfraCategory::Elasticsearch => "elasticsearch",
            InfraCategory::NginxGateway => "nginx_gateway",
            InfraCategory::DockerRuntime => "docker",
            InfraCategory::OpenApiSpec => "openapi",
            InfraCategory::ExternalApi => "external_api",
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            InfraCategory::PostgreSql => "PostgreSQL",
            InfraCategory::MySql => "MySQL",
            InfraCategory::MongoDb => "MongoDB",
            InfraCategory::Sqlite => "SQLite",
            InfraCategory::Redis => "Redis",
            InfraCategory::RabbitMq => "RabbitMQ",
            InfraCategory::Kafka => "Kafka",
            InfraCategory::Mqtt => "MQTT Broker",
            InfraCategory::Elasticsearch => "Elasticsearch",
            InfraCategory::NginxGateway => "Nginx 反向代理网关",
            InfraCategory::DockerRuntime => "Docker",
            InfraCategory::OpenApiSpec => "OpenAPI / Swagger",
            InfraCategory::ExternalApi => "外部 HTTP 服务",
        }
    }

    pub fn badge_name(self) -> &'static str {
        match self {
            InfraCategory::PostgreSql => "PostgreSQL",
            InfraCategory::MySql => "MySQL",
            InfraCategory::MongoDb => "MongoDB",
            InfraCategory::Sqlite => "SQLite",
            InfraCategory::Redis => "Redis",
            InfraCategory::RabbitMq => "RabbitMQ",
            InfraCategory::Kafka => "Kafka",
            InfraCategory::Mqtt => "MQTT",
            InfraCategory::Elasticsearch => "Elasticsearch",
            InfraCategory::NginxGateway => "Nginx",
            InfraCategory::DockerRuntime => "Docker",
            InfraCategory::OpenApiSpec => "OpenAPI",
            InfraCategory::ExternalApi => "External HTTP",
        }
    }

    pub fn node_kind(self) -> NodeKind {
        match self {
            InfraCategory::PostgreSql
            | InfraCategory::MySql
            | InfraCategory::MongoDb
            | InfraCategory::Sqlite
            | InfraCategory::Elasticsearch => NodeKind::Database,
            InfraCategory::Redis => NodeKind::Cache,
            InfraCategory::RabbitMq | InfraCategory::Kafka | InfraCategory::Mqtt => NodeKind::Queue,
            InfraCategory::NginxGateway => NodeKind::Controller,
            InfraCategory::ExternalApi | InfraCategory::OpenApiSpec | InfraCategory::DockerRuntime => {
                NodeKind::External
            }
        }
    }

    pub fn layer(self) -> LayerKind {
        match self {
            InfraCategory::NginxGateway => LayerKind::Interface,
            _ => LayerKind::Infrastructure,
        }
    }

    /// 是否应当在架构图中作为独立基础设施节点渲染（Docker 仅作徽章，不画成无连接孤岛节点）。
    pub fn renders_as_node(self) -> bool {
        !matches!(
            self,
            InfraCategory::DockerRuntime | InfraCategory::OpenApiSpec
        )
    }
}

/// 单个被识别出的基础设施证据记录。
#[derive(Debug, Clone)]
pub struct InfraEvidence {
    pub category: InfraCategory,
    pub instance_name: String,
    pub detail: String,
    pub location: SourceLocation,
}

/// 通用基础设施扫描汇总器（语言无关，F2.1 第一层）。
#[derive(Debug, Default)]
pub struct InfraScanner {
    pub evidences: Vec<InfraEvidence>,
    pub badges: BTreeSet<String>,
    pub sql_table_count: usize,
    pub prisma_model_count: usize,
    pub openapi_path_count: usize,
}

impl InfraScanner {
    /// 判断某相对路径是否为基础设施/配置/契约文件。
    pub fn is_infra_file(rel_path: &str) -> bool {
        let lower = rel_path.to_ascii_lowercase();
        let file_name = lower.rsplit('/').next().unwrap_or(&lower);

        file_name == "docker-compose.yml"
            || file_name == "docker-compose.yaml"
            || file_name == "compose.yml"
            || file_name == "compose.yaml"
            || file_name == "dockerfile"
            || file_name.starts_with("dockerfile.")
            || file_name == "nginx.conf"
            || (lower.contains("nginx") && file_name.ends_with(".conf"))
            || file_name == ".env"
            || file_name.starts_with(".env.")
            || file_name == "application.yml"
            || file_name == "application.yaml"
            || file_name == "application.properties"
            || file_name.starts_with("application-")
                && (file_name.ends_with(".yml")
                    || file_name.ends_with(".yaml")
                    || file_name.ends_with(".properties"))
            || file_name == "appsettings.json"
            || (file_name.starts_with("appsettings.") && file_name.ends_with(".json"))
            || file_name == "schema.prisma"
            || file_name.ends_with(".sql")
            || file_name == "openapi.json"
            || file_name == "openapi.yaml"
            || file_name == "openapi.yml"
            || file_name == "swagger.json"
            || file_name == "swagger.yaml"
            || file_name == "swagger.yml"
    }

    /// 扫描单个基础设施配置文件文本。
    pub fn scan_file(&mut self, rel_path: &str, content: &str) {
        let lower = rel_path.to_ascii_lowercase();
        let file_name = lower.rsplit('/').next().unwrap_or(&lower);

        if file_name == "docker-compose.yml"
            || file_name == "docker-compose.yaml"
            || file_name == "compose.yml"
            || file_name == "compose.yaml"
        {
            self.badges.insert("Docker".to_string());
            self.scan_docker_compose(rel_path, content);
        } else if file_name == "dockerfile" || file_name.starts_with("dockerfile.") {
            self.badges.insert("Docker".to_string());
            self.record_evidence(
                InfraCategory::DockerRuntime,
                "Docker".to_string(),
                format!("容器构建文件 ({rel_path})"),
                rel_path,
                1,
                content.lines().count().max(1),
            );
        } else if file_name == "nginx.conf"
            || (lower.contains("nginx") && file_name.ends_with(".conf"))
        {
            self.scan_nginx_conf(rel_path, content);
        } else if file_name == ".env" || file_name.starts_with(".env.") {
            self.scan_env_file(rel_path, content);
        } else if file_name.starts_with("application")
            && (file_name.ends_with(".yml")
                || file_name.ends_with(".yaml")
                || file_name.ends_with(".properties"))
        {
            self.scan_spring_config(rel_path, content);
        } else if file_name == "appsettings.json"
            || (file_name.starts_with("appsettings.") && file_name.ends_with(".json"))
        {
            self.scan_appsettings_json(rel_path, content);
        } else if file_name == "schema.prisma" {
            self.scan_prisma_schema(rel_path, content);
        } else if file_name.ends_with(".sql") {
            self.scan_sql_file(rel_path, content);
        } else if file_name.starts_with("openapi.") || file_name.starts_with("swagger.") {
            self.scan_openapi_file(rel_path, content);
        }
    }

    /// 根据包清单或代码内已识别的中间件特征补充轻量证据（例如代码里明确使用了 Redis/PG 但项目未提交 docker-compose）。
    pub fn record_code_inferred_infra(
        &mut self,
        category: InfraCategory,
        rel_path: &str,
        line: usize,
        detail: &str,
    ) {
        self.record_evidence(
            category,
            category.display_name().to_string(),
            detail.to_string(),
            rel_path,
            line,
            line,
        );
    }

    fn record_evidence(
        &mut self,
        category: InfraCategory,
        instance_name: String,
        detail: String,
        rel_path: &str,
        start_line: usize,
        end_line: usize,
    ) {
        self.badges.insert(category.badge_name().to_string());
        self.evidences.push(InfraEvidence {
            category,
            instance_name,
            detail,
            location: SourceLocation {
                relative_path: rel_path.to_string(),
                start_line: start_line.max(1),
                end_line: end_line.max(start_line.max(1)),
                symbol_name: Some(format!("infra.{}", category.key())),
            },
        });
    }

    fn scan_docker_compose(&mut self, rel_path: &str, content: &str) {
        let mut current_service: Option<String> = None;
        let mut in_services = false;

        for (idx, raw_line) in content.lines().enumerate() {
            let line_no = idx + 1;
            let trimmed = raw_line.trim();
            if trimmed.is_empty() || trimmed.starts_with('#') {
                continue;
            }
            let indent = raw_line.len() - raw_line.trim_start().len();

            if indent == 0 {
                in_services = trimmed.starts_with("services:");
                current_service = None;
                continue;
            }

            if !in_services {
                continue;
            }

            // services 下的二级键视为服务名（典型缩进 2 空格）
            if indent == 2 && trimmed.ends_with(':') && !trimmed.starts_with('-') {
                current_service = Some(trimmed.trim_end_matches(':').trim().to_string());
                continue;
            }

            if let Some(rest) = trimmed.strip_prefix("image:") {
                let image = rest
                    .trim()
                    .trim_matches('"')
                    .trim_matches('\'')
                    .to_ascii_lowercase();
                if let Some(cat) = classify_image_or_url(&image) {
                    let svc = current_service
                        .clone()
                        .unwrap_or_else(|| cat.display_name().to_string());
                    self.record_evidence(
                        cat,
                        format!("{} ({svc})", cat.display_name()),
                        format!("Docker Compose 服务 `{svc}` · image: {image}"),
                        rel_path,
                        line_no,
                        line_no,
                    );
                }
            }
        }
    }

    fn scan_nginx_conf(&mut self, rel_path: &str, content: &str) {
        let mut upstreams = Vec::<String>::new();
        let mut first_line = 1usize;

        for (idx, raw_line) in content.lines().enumerate() {
            let trimmed = raw_line.trim();
            if trimmed.starts_with('#') {
                continue;
            }
            if let Some(rest) = trimmed.strip_prefix("proxy_pass") {
                if first_line == 1 {
                    first_line = idx + 1;
                }
                let target = rest.trim().trim_end_matches(';').trim();
                if !target.is_empty() {
                    upstreams.push(target.to_string());
                }
            }
        }

        let detail = if upstreams.is_empty() {
            format!("Nginx 网关配置 ({rel_path})")
        } else {
            format!("Nginx 反向代理 · proxy_pass: {}", upstreams.join(", "))
        };
        self.record_evidence(
            InfraCategory::NginxGateway,
            "Nginx 网关".to_string(),
            detail,
            rel_path,
            first_line,
            first_line,
        );
    }

    fn scan_env_file(&mut self, rel_path: &str, content: &str) {
        for (idx, raw_line) in content.lines().enumerate() {
            let line_no = idx + 1;
            let trimmed = raw_line.trim();
            if trimmed.is_empty() || trimmed.starts_with('#') {
                continue;
            }
            let Some((raw_key, raw_val)) = trimmed.split_once('=') else {
                continue;
            };
            let key = raw_key.trim().to_ascii_uppercase();
            let val = raw_val
                .trim()
                .trim_matches('"')
                .trim_matches('\'')
                .to_ascii_lowercase();

            // 优先通过协议前缀判断，严禁把实际密钥或口令写入 detail
            if let Some(cat) = classify_image_or_url(&val).or_else(|| classify_env_key(&key)) {
                self.record_evidence(
                    cat,
                    cat.display_name().to_string(),
                    format!("环境变量 `{key}` 声明的 {} 连接", cat.display_name()),
                    rel_path,
                    line_no,
                    line_no,
                );
            }
        }
    }

    fn scan_spring_config(&mut self, rel_path: &str, content: &str) {
        for (idx, raw_line) in content.lines().enumerate() {
            let line_no = idx + 1;
            let lower = raw_line.trim().to_ascii_lowercase();
            if lower.is_empty() || lower.starts_with('#') {
                continue;
            }
            if let Some(cat) = classify_image_or_url(&lower) {
                self.record_evidence(
                    cat,
                    cat.display_name().to_string(),
                    format!("应用配置文件声明的 {} 依赖", cat.display_name()),
                    rel_path,
                    line_no,
                    line_no,
                );
            }
        }
    }

    fn scan_appsettings_json(&mut self, rel_path: &str, content: &str) {
        let lower = content.to_ascii_lowercase();
        for (needle, cat) in [
            ("npgsql", InfraCategory::PostgreSql),
            ("postgres", InfraCategory::PostgreSql),
            ("mysql", InfraCategory::MySql),
            ("mongodb", InfraCategory::MongoDb),
            ("sqlite", InfraCategory::Sqlite),
            ("redis", InfraCategory::Redis),
            ("rabbitmq", InfraCategory::RabbitMq),
            ("kafka", InfraCategory::Kafka),
        ] {
            if lower.contains(needle) {
                self.record_evidence(
                    cat,
                    cat.display_name().to_string(),
                    format!("appsettings.json 中声明的 {} 连接配置", cat.display_name()),
                    rel_path,
                    1,
                    1,
                );
            }
        }
    }

    fn scan_prisma_schema(&mut self, rel_path: &str, content: &str) {
        self.badges.insert("Prisma ORM".to_string());
        let mut provider_cat: Option<(InfraCategory, usize)> = None;
        let mut models = 0usize;

        for (idx, raw_line) in content.lines().enumerate() {
            let line_no = idx + 1;
            let trimmed = raw_line.trim();
            if trimmed.starts_with("model ") {
                models += 1;
            }
            if trimmed.starts_with("provider") && trimmed.contains('=') {
                let lower = trimmed.to_ascii_lowercase();
                if lower.contains("postgresql") || lower.contains("postgres") {
                    provider_cat = Some((InfraCategory::PostgreSql, line_no));
                } else if lower.contains("mysql") {
                    provider_cat = Some((InfraCategory::MySql, line_no));
                } else if lower.contains("mongodb") {
                    provider_cat = Some((InfraCategory::MongoDb, line_no));
                } else if lower.contains("sqlite") {
                    provider_cat = Some((InfraCategory::Sqlite, line_no));
                }
            }
        }

        self.prisma_model_count += models;
        if let Some((cat, line_no)) = provider_cat {
            self.record_evidence(
                cat,
                cat.display_name().to_string(),
                format!("Prisma Schema 数据源（共定义 {models} 个数据模型）"),
                rel_path,
                line_no,
                line_no,
            );
        }
    }

    fn scan_sql_file(&mut self, rel_path: &str, content: &str) {
        let mut tables = 0usize;
        let mut first_table_line = 1usize;
        for (idx, raw_line) in content.lines().enumerate() {
            let upper = raw_line.trim().to_ascii_uppercase();
            if upper.starts_with("CREATE TABLE") || upper.contains("CREATE TABLE IF NOT EXISTS") {
                if tables == 0 {
                    first_table_line = idx + 1;
                }
                tables += 1;
            }
        }
        if tables > 0 {
            self.sql_table_count += tables;
            self.badges.insert("SQL Schema".to_string());
            // 若脚本明确含 postgres/mysql 方言提示则归入对应库，否则不强行编造具体厂商
            let lower = content.to_ascii_lowercase();
            let inferred = if lower.contains("serial primary key") || lower.contains("jsonb") {
                Some(InfraCategory::PostgreSql)
            } else if lower.contains("auto_increment") || lower.contains("engine=innodb") {
                Some(InfraCategory::MySql)
            } else if lower.contains("autoincrement") {
                Some(InfraCategory::Sqlite)
            } else {
                None
            };
            if let Some(cat) = inferred {
                self.record_evidence(
                    cat,
                    cat.display_name().to_string(),
                    format!("SQL 建表脚本（含 {tables} 张表定义）"),
                    rel_path,
                    first_table_line,
                    first_table_line,
                );
            }
        }
    }

    fn scan_openapi_file(&mut self, rel_path: &str, content: &str) {
        self.badges.insert("OpenAPI".to_string());
        let mut path_count = 0usize;
        if rel_path.to_ascii_lowercase().ends_with(".json") {
            if let Ok(json) = serde_json::from_str::<serde_json::Value>(content) {
                if let Some(paths) = json.get("paths").and_then(|v| v.as_object()) {
                    path_count = paths.len();
                }
            }
        } else {
            // 轻量统计 YAML `paths:` 下 `/` 开头路径定义
            for line in content.lines() {
                let trimmed = line.trim();
                if trimmed.starts_with('/') && trimmed.ends_with(':') {
                    path_count += 1;
                }
            }
        }
        self.openapi_path_count += path_count;
        self.record_evidence(
            InfraCategory::OpenApiSpec,
            "OpenAPI 规范".to_string(),
            format!("API 契约文档（识别 {path_count} 条路径定义）"),
            rel_path,
            1,
            1,
        );
    }

    /// 将去重后的基础设施证据转化为稳定的 Graph IR 基础设施节点，返回 `(节点列表, 类别 -> 节点ID 映射)`。
    pub fn build_infra_nodes(
        &self,
        project_hash: &str,
    ) -> (Vec<GraphNode>, BTreeMap<InfraCategory, String>) {
        let mut grouped = BTreeMap::<InfraCategory, Vec<&InfraEvidence>>::new();
        for ev in &self.evidences {
            if ev.category.renders_as_node() {
                grouped.entry(ev.category).or_default().push(ev);
            }
        }

        let mut nodes = Vec::new();
        let mut category_to_node_id = BTreeMap::new();

        for (category, items) in grouped {
            let first = items[0];
            let qualified_name = format!("infra.{}", category.key());
            let node_id = stable_node_id(project_hash, &first.location.relative_path, &qualified_name);

            let mut locations = Vec::<SourceLocation>::new();
            let mut seen_loc = BTreeSet::<(String, usize)>::new();
            for item in &items {
                if seen_loc.insert((item.location.relative_path.clone(), item.location.start_line)) {
                    locations.push(item.location.clone());
                }
                if locations.len() >= 10 {
                    break;
                }
            }

            let summary = items
                .iter()
                .map(|i| i.detail.as_str())
                .collect::<BTreeSet<_>>()
                .into_iter()
                .take(3)
                .collect::<Vec<_>>()
                .join("；");

            nodes.push(GraphNode {
                id: node_id.clone(),
                label: first.instance_name.clone(),
                original_label: Some(first.instance_name.clone()),
                custom_name: None,
                qualified_name,
                kind: category.node_kind(),
                layer: category.layer(),
                language: None,
                relative_path: Some(first.location.relative_path.clone()),
                file_count: locations.len().max(1),
                line_count: 1,
                summary: Some(summary),
                source_locations: locations,
                tags: vec![category.badge_name().to_string(), "Infrastructure".to_string()],
                is_utility: false,
                hidden: false,
                collapsed: false,
                highlighted: false,
            });
            category_to_node_id.insert(category, node_id);
        }

        (nodes, category_to_node_id)
    }
}

fn classify_image_or_url(text: &str) -> Option<InfraCategory> {
    if text.contains("postgres") || text.contains("postgresql://") || text.contains("jdbc:postgresql") {
        return Some(InfraCategory::PostgreSql);
    }
    if text.contains("mysql") || text.contains("mariadb") || text.contains("jdbc:mysql") {
        return Some(InfraCategory::MySql);
    }
    if text.contains("mongodb://") || text.contains("mongodb+srv://") || text.starts_with("mongo") {
        return Some(InfraCategory::MongoDb);
    }
    if text.contains("sqlite") || text.contains(".sqlite") {
        return Some(InfraCategory::Sqlite);
    }
    if text.contains("redis") || text.contains("rediss://") {
        return Some(InfraCategory::Redis);
    }
    if text.contains("rabbitmq") || text.contains("amqp://") || text.contains("amqps://") {
        return Some(InfraCategory::RabbitMq);
    }
    if text.contains("kafka") || text.contains("redpanda") {
        return Some(InfraCategory::Kafka);
    }
    if text.contains("mosquitto") || text.contains("emqx") || text.contains("mqtt://") {
        return Some(InfraCategory::Mqtt);
    }
    if text.contains("elasticsearch") || text.contains("opensearch") {
        return Some(InfraCategory::Elasticsearch);
    }
    if text.starts_with("nginx") || text.contains("/nginx") {
        return Some(InfraCategory::NginxGateway);
    }
    None
}

fn classify_env_key(upper_key: &str) -> Option<InfraCategory> {
    if upper_key.contains("POSTGRES") || upper_key.contains("PGHOST") || upper_key.contains("PG_URL") {
        return Some(InfraCategory::PostgreSql);
    }
    if upper_key.contains("MYSQL") {
        return Some(InfraCategory::MySql);
    }
    if upper_key.contains("MONGO") {
        return Some(InfraCategory::MongoDb);
    }
    if upper_key.contains("REDIS") {
        return Some(InfraCategory::Redis);
    }
    if upper_key.contains("RABBITMQ") || upper_key.contains("AMQP") {
        return Some(InfraCategory::RabbitMq);
    }
    if upper_key.contains("KAFKA") {
        return Some(InfraCategory::Kafka);
    }
    if upper_key.contains("MQTT") {
        return Some(InfraCategory::Mqtt);
    }
    if upper_key.ends_with("_API_URL") || upper_key.ends_with("_BASE_URL") || upper_key.ends_with("_ENDPOINT") {
        return Some(InfraCategory::ExternalApi);
    }
    None
}

/// 根据源码 import specifier 判断其引用的基础设施客户端类别（供自动建立业务 -> 中间件边）。
pub fn classify_driver_import(specifier: &str) -> Option<InfraCategory> {
    let lower = specifier.to_ascii_lowercase();
    let root_pkg = if lower.starts_with('@') {
        lower.split('/').take(2).collect::<Vec<_>>().join("/")
    } else {
        lower
            .split(['/', '.'])
            .next()
            .unwrap_or(&lower)
            .to_string()
    };

    match root_pkg.as_str() {
        "pg" | "postgres" | "psycopg" | "psycopg2" | "asyncpg" => Some(InfraCategory::PostgreSql),
        "mysql" | "mysql2" | "pymysql" | "aiomysql" => Some(InfraCategory::MySql),
        "mongoose" | "mongodb" | "pymongo" | "motor" => Some(InfraCategory::MongoDb),
        "sqlite3" | "better-sqlite3" | "aiosqlite" => Some(InfraCategory::Sqlite),
        "redis" | "ioredis" | "aioredis" => Some(InfraCategory::Redis),
        "amqplib" | "pika" | "aio_pika" | "celery" => Some(InfraCategory::RabbitMq),
        "kafkajs" | "kafka" | "aiokafka" | "confluent_kafka" => Some(InfraCategory::Kafka),
        "mqtt" | "paho" => Some(InfraCategory::Mqtt),
        "@elastic/elasticsearch" | "elasticsearch" => Some(InfraCategory::Elasticsearch),
        _ => None,
    }
}
