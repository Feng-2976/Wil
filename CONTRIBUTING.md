# 贡献指南

## 项目规则

开发前阅读 [AGENTS.md](AGENTS.md)、[需求规格](docs/specs/wil-v1-software-requirements-specification.md)、[架构设计](docs/architecture/wil-v1-architecture-design.md) 和 [详细设计](docs/architecture/wil-v1-detailed-design.md)。已批准基线之外的产品决策先提交讨论并取得维护者同意。任何阶段均使用 Wil 自研 Agent 框架，不引入 LangChain、LangGraph 或同类编排框架。

文档优先使用中文。规约、架构和计划按 [AGENTS.md](AGENTS.md) 放入对应 `docs/` 子目录。每次开发记录写入本地 `temp/YYYY-MM-DD/wil-development-log.md`，并确认根目录 `temp/` 已加入 `.git/info/exclude`。

## 环境与检查

- TypeScript/Node.js 使用 Node.js 22+ 和 npm。Windows 上 `better-sqlite3` 优先下载 Node ABI 匹配的预编译二进制；只有目标环境没有兼容预编译包时才需要 Visual Studio C++ Build Tools 与 Windows SDK。
- Windows 执行器使用批准的 C++17、Win32 API 与 CMake 工具链。
- 首次安装执行 `npm ci`，随后运行 `npm run check`。类型检查为 `npm run check:types`，测试为 `npm test`。
- 提交前运行 `git diff --check`，检查暂存文件与敏感内容，并同步相关 README、CHANGELOG 和开发日志。

产品 Workbench、模型服务和 Windows Executor 尚未接入。对应构建及端到端命令将在实现进入各 Sprint 时补充，不以当前类型检查和单元/存储测试替代产品验收。

## 分支、提交与 PR

默认分支为 `main`。工作分支命名为 `codex/<topic>`，使用 Pull Request 合并。提交标题遵循 Conventional Commits，推荐 `type(scope): summary`，例如 `feat(runtime): add task state store`、`docs(spec): clarify approval gate`。提交类型包括 `feat`、`fix`、`docs`、`spec`、`chore`、`build`、`ci`、`refactor`、`perf`、`test`、`revert` 和 `style`。标题使用英文小写类型，简洁描述变更。

PR 说明动机、范围、验证命令及结果、未覆盖事项和文档变化。涉及需求时引用需求编号，涉及 UI 时附截图或录屏。合并前要求 `quality` 与 `native-executor` 检查通过；仓库管理员应在 GitHub 分支规则中将这两个状态设为必需检查。

## 依赖与隐私

新增依赖须说明用途、许可证和维护边界。避免引入与当前阶段无关的框架。`.env`、API 凭据、日志、本机配置和构建产物不得提交。推送前核对 `git status --short`、`git diff --cached`、文档更新和 GitHub 可见内容。
