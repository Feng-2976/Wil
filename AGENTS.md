# Repository Guidelines

## 项目定位与决策权限

Wil 取自「Word is Law」，中文名为「言出法随」。项目的主旨是解决软件开发过程中的人机交互问题，让专业软件工程师在开发、迭代和长期维护中更高效地与 AI 协作。Wil 为真实工程场景提供 coding agent / harness，支持多模态交流，并优化上下文管理、专业知识注入和 token 用量。

首版范围、技术路线与仓库治理已获批准，以 [需求规格说明书](docs/specs/wil-v1-software-requirements-specification.md) 和 [决议 WIL-DEC-001](docs/decisions/wil-v1-scope-technology-governance-proposal.md) 为准。新的项目决策须先征得维护者明确同意，获批后再归档或实施。

所有开发阶段均须使用 Wil 自研 Agent 框架，包括原型与测试。禁止直接或间接引入 LangChain、LangGraph 或其他第三方 Agent 框架。Agent loop、编排、工具调度、权限和会话状态由 Wil 自己实现。

## 文档与目录

- 文档优先使用中文。根目录 `README.md` 介绍项目，模块专属说明放在对应目录的 `README.md`。
- 正式规约放入 `docs/specs/`，架构与接口说明放入 `docs/architecture/`，获批决议放入 `docs/decisions/`，验收计划和说明放入 `docs/testing/`。
- 草稿、草图、非正式文档、临时脚本和测试产物放入 `temp/`，按日期或批次在本地归档。检查操作产生的文件，只保留任务所需内容。

## 本地检查与开发规范

使用 Node.js 22+ 和 npm 10。Windows 上 `better-sqlite3` 优先使用匹配的预编译二进制，缺少兼容包时才需 Visual Studio C++ Build Tools 与 Windows SDK。首次安装执行 `npm ci`，日常运行 `npm run check`，其中包含 Markdown lint、仓库隐私/临时文件检查、TypeScript strict 类型检查和 Node.js 内置测试。提交前另运行 `git diff --check` 并检查 `git diff --cached`。产品构建、Code OSS 和 C++ Executor 命令在其 Sprint 接入时补充。

代码职责和依赖方向见 [编码结构规划](docs/architecture/wil-v1-code-structure.md)。TypeScript 使用 `kebab-case.ts` 文件名、PascalCase 类型及 camelCase 标识符；C++ 类型使用 PascalCase，函数和变量使用 camelCase。领域规则不得依赖 Electron、SQLite、模型供应商或 Win32 实现。测试按 `unit/`、`integration/`、`e2e/` 分层，使用脱敏且可重复的样例。

## 开发日志与提交

每次开发都记录开发日志。推送前核对开发日志、变更日志、`README.md` 和相关说明文档。默认分支为 `main`，主题分支采用 `codex/<topic>`，通过 PR 合并。提交标题使用 `type(scope): summary`，类型清单见 `CONTRIBUTING.md`，由 Commitlint 和 Husky 本地检查，并由 CI 复核 PR 提交。PR 须说明范围、验证结果与文档变化，具体要求见 WIL-DEC-001 第 12 节。合并到 `main` 须通过 `quality` 与 `native-executor` 状态检查。

## 隐私与本地排除

每个本地克隆都必须在 `.git/info/exclude` 中添加 `/temp/`，排除仓库根目录下的整个 `temp/` 及其内容。其他个人文件、含个人信息的文件和临时产物也加入本地排除名单。对开发或运行中反复使用或生成的敏感或个性化文件（如 `.env`、含 API 密钥的配置、日志），按敏感程度确定 `.gitignore` 规则。提交、推送或发布前检查内容，确保个人信息、本机路径、密钥和临时产物均未进入 GitHub 上的仓库内容、历史、议题、PR 或流水线输出。
