# 变更记录

本项目遵循 Keep a Changelog，并在首版稳定发布前使用 `Unreleased` 记录面向维护者的变更。

## [Unreleased]

### Added

- 建立首版需求、架构、详细设计和治理文档。
- 准备仓库工程化、提交校验和 Sprint 规划。
- 增加 TypeScript strict 检查、共享 IPC 契约、Task 控制状态机及 SQLite Session/Task/事件基础设施。
- 增加仓库隐私检查、SQLite 迁移、WAL、事件序号和请求幂等测试。
- 增加事务化 Task 命令服务、用户确认门槛、待决风险关联、自研 Agent loop 和 OpenAI Responses mock 适配测试。
- 增加 C++17 Windows Executor 核心原型，覆盖资源策略、幂等启动、查询和取消状态。
- 增加验收证据服务与 SQLite v4 schema，记录验证状态、覆盖边界并按需求/工作区修订标记过期。
- CI 增加 Windows 原生 Executor 构建与 CTest job，并将 npm audit 纳入质量检查。
