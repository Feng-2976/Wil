# Wil 首版代码结构规划

| 属性 | 内容 |
| --- | --- |
| 文档编号 | WIL-CODE-STRUCTURE-001 |
| 版本 | 0.1 |
| 状态 | 实施布局基线；Code OSS 上游接入细节见 Sprint 0 |
| 依据 | WIL-ARCH-001 1.9、WIL-DD-001 0.3 |

## 顶层布局

```text
Wil/
├─ workbench/                 Code OSS 基线与 Wil Workbench 贡献
│  └─ src/vs/workbench/contrib/wil/
│     ├─ sessions/             Session/Counter 界面和命令入口
│     ├─ tasks/                Task、需求、Goal/Todo 与验收视图
│     ├─ activity/             焦点和事件时间线
│     ├─ references/           编辑器、预览、终端和日志捕获
│     ├─ canvas/               流程图与自由涂鸦
│     └─ common/               Workbench 侧服务注册和贡献点
├─ src/
│  ├─ shared/contracts/        IPC、命令、事件、Schema 版本和错误类型
│  └─ runtime/
│     ├─ domain/               实体、值对象、策略和状态转移
│     ├─ application/          用例、命令处理、事务边界
│     ├─ agent/                 自研 loop、上下文组装和预算
│     ├─ tools/                 工具注册、策略检查和调度
│     ├─ context/               事件、检索、引用、画布语义
│     ├─ verification/          验收计划、证据和结果汇总
│     ├─ infrastructure/        SQLite、事件日志、Artifact、IPC
│     └─ adapters/               OpenAI、MCP、Skills、LSP、Executor 适配器
├─ native/executor/             C++17/Win32 执行器、Job Object、ConPTY
├─ test/
│  ├─ unit/                      领域和策略单元测试
│  ├─ integration/               SQLite、IPC、Executor 集成测试
│  ├─ e2e/                       Workbench 与端到端用户流程
│  └─ fixtures/                  去个人化、可重复的样例仓库和输入
├─ docs/                         需求、架构、决议、计划和验收文档
├─ tools/                        仓库检查和开发辅助工具
└─ .github/workflows/            CI 质量流水线
```

当前根目录 `package.json` 只管理 Wil 自有 Node 工具。Code OSS 上游可能有独立依赖与构建入口，不强行并入根 npm workspace；原生执行器由 CMake 管理。提交前须完成 Sprint 0 中 Code OSS 上游基线和许可证验证。

## 依赖方向

```text
Workbench UI -> Shared Contracts -> Runtime Application -> Domain
                                      |                 ^
                                      +-> Ports --------+
                                      ^
                           Infrastructure / Adapters
Native Executor <---------- versioned Named Pipe ------ Runtime
```

- `domain` 不导入 Electron、Node 平台 API、SQLite、模型 SDK 或 Win32 类型。
- `application` 通过 Wil 定义的端口调用存储、模型、工作区、执行器和时钟。
- `adapters` 将外部协议转换为 Wil 合同；模型、Skill、MCP 返回均作为不可信输入。
- Workbench 只发版本化命令并呈现事件，不自行决定权限、状态和持久化结果。
- C++ Executor 只接受 Runtime 的受控操作协议，不持有模型凭据，不实现 Agent loop。

## 模块职责与边界

| 模块 | 负责 | 不负责 |
| --- | --- | --- |
| `shared/contracts` | 稳定 IPC 消息、版本与错误语义 | 领域决策和持久化实现 |
| `runtime/domain` | Task/Session/Run 状态、需求门槛、有效权限规则 | 进程、UI、供应商调用 |
| `runtime/application` | 用例编排、幂等、事务提交和事件发布 | 把外部副作用放入数据库事务 |
| `runtime/agent` | 自研模型循环、上下文包、ToolRequest 校验 | 直接启动 shell 或写 SQLite |
| `runtime/tools` | 注册表、权限/风险检查、操作与 Attempt 生命周期 | 绕过 Executor 或审批策略 |
| `runtime/context` | 按来源、Session、显式 Task 标记检索内容 | 自动继承其他 Session 或未标记构思历史 |
| `runtime/verification` | 关联需求、工作区版本、运行和验收证据 | 把未执行检查报告为通过 |
| `runtime/infrastructure` | SQLite WAL、Artifact 和 IPC 适配实现 | 领域状态转移定义 |
| `runtime/adapters` | OpenAI、MCP、Skills、LSP 和 Executor 边界适配 | Agent 编排或授予权限 |
| `workbench/.../contrib/wil` | 用户交互视图、命令、焦点和画布贡献 | 独立维护与上游不兼容的 VS Code 扩展产品 |
| `native/executor` | 进程树、ConPTY、Job Object、操作核验 | Agent 推理或跨操作权限提升 |

## 命名和测试

TypeScript 文件采用 `kebab-case.ts`，类型与类采用 `PascalCase`，函数、变量和字段采用 `camelCase`，常量采用 `UPPER_SNAKE_CASE`。C++ 类型采用 `PascalCase`，函数/变量采用 `camelCase`，头文件使用 `.h`，实现使用 `.cpp`。跨进程字段统一使用 lower camel case，持久化列使用 `snake_case`。领域模块用 `index.ts` 明确公开 API，避免跨模块导入内部路径。

测试与被测模块同名并采用 `.test.ts` 或 `.test.cpp`。单元测试验证领域规则，集成测试验证存储和进程协议，端到端测试验证用户可见流程。样例不得含个人路径、真实凭据或未经许可复制的仓库内容。
