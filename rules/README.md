# RepoAtlas 外置框架与分层识别规则 (`rules/`)

RepoAtlas 采用**零 AI 静态分析 + 声明式外置规则**架构。通过将框架特征、路由/入口匹配模式与 4 层架构目录词典抽离为声明式规则文件，开发者与开源社区无需修改 Rust 核心代码即可扩展新框架与新语言的识别能力。

## 目录结构

```text
rules/
├── README.md                          # 规则体系与贡献说明
├── schema/
│   └── framework-rule.schema.json     # 规则文件 JSON Schema（版本 v1）
└── presets/
    ├── typescript-web.json            # TS/JS：React / Vue / Next.js / NestJS / Express / Fastify / Koa
    ├── python-web.json                # Python：FastAPI / Flask / Django
    └── infra-middleware.json          # 中间件：PostgreSQL / MySQL / MongoDB / Redis / MQTT / RabbitMQ / Kafka / Docker / Nginx
```

## 预设覆盖（PRD 六.4）

| 预设包 | 语言 | 已声明框架 / 中间件 |
| --- | --- | --- |
| `typescript-web.json` | `typescript` | React, Vue, Next.js, NestJS, Express, Fastify, Koa (+ Prisma ORM) |
| `python-web.json` | `python` | FastAPI, Flask, Django (+ SQLAlchemy ORM) |
| `infra-middleware.json` | `generic` | PostgreSQL, MySQL, MongoDB, Redis, MQTT, RabbitMQ, Kafka, Docker, Nginx |

所有预设必须通过 `framework-rule.schema.json` 校验：`schemaVersion` 固定为 `"1.0"`，`category` 仅允许 schema 枚举值（Docker 归入 `build-tool`，Nginx 归入 `web-backend`，消息中间件归入 `queue`）。

前端校验单测见 `rules/presetsValidation.test.ts`（Vitest；不纳入 `tsc` 的 `src` 范围）。

## 核心设计原则

1. **纯声明式、零代码执行**：规则仅描述静态特征（配置文件依赖项、目录命名模式、AST 装饰器/调用符号、分层映射），杜绝任意脚本执行风险。
2. **标准 4 层泳道映射**：所有框架规则均归一到 RepoAtlas 统一分层模型：
   - `presentation`（交互接入层）
   - `interface`（接口与路由层）
   - `business`（核心业务与引擎层）
   - `infrastructure`（数据与基础设施层）
3. **100% 确定性与可溯源**：每条命中规则必须能够回溯到对应的配置文件或源码符号路径，不凭空推断。

## 后续演进

- **M1**：在 `crates/repoatlas-core` 中接入外置规则加载器与默认内嵌规则集。
- **V1.1**：开放用户自定义目录规则覆盖，并支持 YAML/JSON 双格式社区贡献。
