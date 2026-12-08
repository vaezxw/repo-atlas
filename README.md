# RepoAtlas

零 AI 纯离线、多语言混合代码架构与汇报生成桌面端工具。

## 产品定位

面向开发者、架构师与技术负责人的离线轻量级代码逆向与汇报生成桌面端工具——无需配置任何大模型与 API Key，导入单个本地项目或批量扫描代码目录，即可提取技术架构、调用链路与核心业务状态流转，并一键导出可直接用于汇报的图表与文档（PNG / SVG / Mermaid / Markdown / 单文件离线 HTML）。

## 计划技术栈

- **桌面端外壳**：Tauri v2（Rust + React + TypeScript + Tailwind CSS）
- **静态分析内核**：Tree-sitter 多语言 AST 解析 + 通用基础设施扫描
- **排版与画布**：ELKjs + SVG / React Flow

## 当前阶段

- **M0**：仓库初始化与工程基座搭建阶段。
