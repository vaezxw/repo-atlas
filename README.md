# RepoAtlas

零 AI 纯离线、多语言混合代码架构与汇报生成桌面端工具。

## 产品定位

面向开发者、架构师与技术负责人的离线轻量级代码逆向与汇报生成桌面端工具——无需配置任何大模型与 API Key，导入单个本地项目或批量扫描代码目录，即可提取技术架构与调用链路，并一键导出可直接用于汇报的图表与文档（纯矢量 SVG / 2x 高清 PNG / 单文件离线 HTML）。

## 工程结构（M0 基座）

- `crates/repoatlas-core/`：纯无头静态分析内核（不依赖 Tauri），包含统一 Graph IR、基于 `projectHash + relativePath + symbolQualifiedName` 的确定性稳定节点 ID、目录黑名单过滤与 Tree-sitter TS/JS + Python `import` 依赖提取。
- `src-tauri/`：Tauri v2 桌面端壳与命令桥接（暴露 `scan_project`、`get_demo_graph_ir`、`get_engine_info`）。
- `src/`：React 19 + TypeScript + Vite + Tailwind CSS 前端工作台，集成 `elkjs` Web Worker 分层排版、3 套汇报视觉皮肤（商务简报白 / 技术蓝图 / 深空暗黑）与零 DOM 依赖纯矢量 SVG 渲染导出闭环（严禁 `<foreignObject>`）。
- `rules/`：外置声明式框架与分层识别规则目录与 JSON Schema。

## 开发环境要求

- **Rust**：最新稳定版（Windows MSVC 工具链）
- **Node.js**：`>= 20.18.0`（仓库已配置 `.nvmrc` 为 `20.18.1`）

```powershell
# 在不修改系统全局默认 Node 的前提下使用 Node 20 运行前端命令
$env:PATH = "C:\Users\xiaowang.zhu\AppData\Roaming\nvm\v20.18.1;$env:PATH"
npm install
npx tsc --noEmit
npm test
npm run build

# 运行 Rust 内核单测与桌面壳检查
cargo test
cargo check --manifest-path src-tauri/Cargo.toml
```
