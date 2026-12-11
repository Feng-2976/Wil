# Wil

Wil（Word is Law，中文名“言出法随”）面向具备专业知识的软件工程师，旨在改善软件开发、迭代和长期维护中的人机协作。项目以多模态沟通、可控 Agent 执行、上下文与专业知识管理为核心，持续优化交付质量和协作效率。

首版以 Windows 桌面单 Agent 闭环为范围，基于 Code OSS 提供基本 IDE 能力，Agent loop、上下文、工具调度和权限由 Wil 自研。系统不依赖 LangChain、LangGraph 或其他第三方 Agent 框架。

## 文档

- [需求规格说明书](docs/specs/wil-v1-software-requirements-specification.md)
- [架构设计](docs/architecture/wil-v1-architecture-design.md)
- [详细设计](docs/architecture/wil-v1-detailed-design.md)
- [编码结构规划](docs/architecture/wil-v1-code-structure.md)
- [Sprint 规划](docs/planning/wil-v1-sprint-plan.md)
- [技术路线与治理决议](docs/decisions/wil-v1-scope-technology-governance-proposal.md)
- [贡献指南](CONTRIBUTING.md)
- [变更记录](CHANGELOG.md)

## 仓库状态

仓库正从设计阶段进入首版实现。已完成运行时契约、Task 状态机、SQLite 事件与验收证据存储、Task 应用服务、自研 Agent loop、OpenAI Responses mock 适配及 Windows Executor 核心原型。它们尚未全部接入 Code OSS Workbench。多模态引用、实际 Named Pipe ACL、ConPTY、Executor 跨重启核验、真实模型服务和产品端到端验收仍按 Sprint 计划推进。

## 本地检查

需要 Node.js 22 或更高版本及 npm。首次安装依赖时会配置 Git hooks。`better-sqlite3` 优先使用 Windows 预编译二进制，当前环境的 `npm ci` 已验证成功。

```powershell
npm ci
npm run check
```

检查覆盖 Markdown 规范、仓库隐私与临时文件规则、TypeScript strict 类型检查和 Node.js 测试。产品构建和端到端测试将在相应代码模块进入后加入。

每个本地克隆还须在 `.git/info/exclude` 中添加 `/temp/`。该目录只用于本地开发日志、草稿及临时产物，不得提交。
