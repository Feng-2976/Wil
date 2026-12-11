# Wil 首版软件架构设计说明书

| 文档属性 | 内容 |
| --- | --- |
| 文档编号 | WIL-ARCH-001 |
| 版本 | 1.9 |
| 状态 | A-01 至 A-05、T-01 至 T-09、P-29 至 P-39 已批准；接口契约和逻辑数据模型为待评审设计建议 |
| 适用范围 | Windows 首个可用版本 |
| 更新日期 | 2026-12-10 |

## 1. 设计依据与范围

首版架构以 [需求规格说明书 2.6](../specs/wil-v1-software-requirements-specification.md) 和 [首版决议 WIL-DEC-001](../decisions/wil-v1-scope-technology-governance-proposal.md) 为依据。首版交付需求澄清、实现、验证和用户验收的完整流程。用户可选择通用 Agent 或单独的专业职责配置，但每个活动 Run 仅由一个 Agent 实例执行，不自动派发子 Agent 或协调并行 Task。Session 级主 Agent 和伪并行属于后续目标架构，不改变 P-29 的首版边界。首版技术路线 T-01 至 T-09 及 P-29 至 P-39 已获维护者批准，具体依赖版本仍待原型验证后锁定。

Wil 在原型、测试和后续开发中均采用自研 Agent 框架。Agent loop、任务编排、工具调度、上下文组装、权限、会话及暂停恢复由 Wil 实现。按 WIL-NFR-007 和第 8 节验证矩阵审查运行路径及直接、传递依赖，禁止引入 LangChain、LangGraph 或其他第三方 Agent 框架。Code OSS、Electron、SQLite、语言服务及模型 API 分别用于桌面、存储和外部能力接入。

### 1.1 架构驱动因素

| 驱动因素 | 架构响应 |
| --- | --- |
| 用户须确认需求、即时介入、暂停和最终验收 | 运行时拥有任务状态；界面通过版本化命令修改状态；事件可追溯。 |
| Agent 操作可能失败、取消未确认或产生副作用 | 工具执行独立于模型 loop；未知结果先核对，不自动重复有副作用的操作。 |
| Agent 权限级联且对每次操作生效 | 工具调度和执行器均检查授权；操作启动时记录权限版本。 |
| 多模态引用须保留捕获内容及来源 | 引用分别保存捕获快照和可变来源定位状态。 |
| Windows 优先并提供基本 IDE 能力 | 采用 Code OSS Workbench 与 Electron，语言服务通过适配层接入。 |
| Agent 框架全程自研 | Agent loop、编排、上下文、权限、状态和恢复归属 Wil 运行时。 |

## 2. 进程与模块边界

**首版采用单机多进程架构。** Code OSS 工作台承载交互，Electron 主进程管理进程生命周期和受控 IPC，自研 Agent 运行时和 Windows 执行器分别运行在独立进程。SQLite 由运行时统一写入，任务状态随桌面界面重新连接而恢复显示。

### 2.1 系统上下文图

```mermaid
flowchart LR
    User["专业软件工程师"]
    Wil["Wil 桌面应用<br/>需求、执行、协作、验收"]
    Repo["本地 Git 工作区<br/>源码与项目文档"]
    Models["模型服务<br/>文本或视觉能力"]
    LSP["语言服务<br/>clangd、TypeScript、basedpyright"]
    Tools["受控工具<br/>Shell、测试、MCP"]
    User <-->|"需求、引用、控制、验收"| Wil
    Wil <-->|"版本化编辑、文件观察"| Repo
    Wil <-->|"模型请求与流式响应"| Models
    Wil <-->|"LSP 请求与工作区编辑"| LSP
    Wil <-->|"经权限校验的操作"| Tools
```

模型服务、语言服务和工具均为外部边界。工作区内容、模型凭据及工具输出按各自数据策略处理，不因接入协议而自动成为可信输入。

**进程部署视图**

```mermaid
flowchart LR
    User["用户"] --> UI["Code OSS 工作台"]
    UI <-->|"受控 IPC"| Host["Electron 主进程"]
    Host --> Preview["隔离的 Chromium 预览"]
    Preview -->|"选区与来源信息"| Host
    Host <-->|"任务命令、事件与工作区请求"| Runtime["Wil 自研 Agent 运行时"]
    Host <--> Workspace["工作区与语言服务适配层"]
    Runtime <--> Broker["Windows 执行器进程"]
    Broker --> Process["命令与子进程"]
    Runtime <--> Store[("SQLite WAL 与本地产物")]
    Runtime <-->|"模型适配"| Provider["模型服务"]
```

| 模块 | 职责与数据归属 |
| --- | --- |
| Code OSS 工作台 | 复用编辑器、文件树、差异视图和终端展示。呈现会话、确认、审批、焦点、画布和验收结果。工作区适配层读写编辑缓冲区与项目文件，通过文档版本或内容摘要检测冲突。 |
| Electron 主进程 | 启动并监督运行时和预览，校验 IPC 来源及载荷，按窗口绑定工作区和任务。预览只经受控采集通道返回选区数据。 |
| Agent 运行时 | 持有任务状态、需求版本、Goal、Todo、指令队列、授权和操作记录。负责模型调用、工具调度、审批、恢复、验收证据及事件发布。 |
| Windows 执行器 | 校验运行时签发的单次启动许可，代理命令执行、ConPTY 输出、取消和子进程跟踪。可执行工具由受控注册表声明输入、权限、预期副作用和取消能力。 |
| 本地存储 | 运行时以单写入者管理 SQLite WAL。受控本地产物存放大体积输出、截图、涂鸦和证据附件。 |
| 外部适配器 | 通过明确接口接入模型、语言服务、项目验证命令和浏览器验证。Skill 按公开 Agent Skills 格式读取；MCP 客户端支持批准的核心能力与传输，均经 Wil 工具权限策略调度。 |

### 2.2 运行时模块图

```mermaid
flowchart TB
    Host["Electron 主进程"] -->|"版本化 IPC"| API["运行时命令与事件 API"]
    API --> Task["任务与工作流服务"]
    Task --> Engine["自研 Agent Loop"]
    Engine --> Context["上下文组装与检索"]
    Engine --> Skills["Skill 发现与按需加载"]
    Engine --> Model["模型适配器"]
    Engine --> Dispatcher["工具注册表与调度器"]
    Dispatcher --> MCP["MCP 协议客户端"]
    Dispatcher --> Policy["权限与审批策略"]
    Dispatcher --> Workspace["工作区适配器"]
    Dispatcher --> Exec["执行器适配器"]
    Task --> Events["事件与焦点投影"]
    Task --> Store["状态仓储与事务队列"]
    Context --> Store
    Policy --> Store
    Events --> Store
    Store --> SQLite[("SQLite WAL / FTS5")]
    Model --> Provider["Responses / 兼容 HTTP"]
    Exec --> Broker["C++ Windows 执行器"]
    Workspace --> LSP["LSP 服务器"]
    Broker --> Processes["Job Object / ConPTY"]
```

运行时作为单写入者管理任务状态。模块通过应用层接口协作，领域规则不依赖 Electron IPC、SQLite、模型供应商或具体执行器实现。

### 2.3 技术选型与评审状态

| 类别 | 技术选择 | 依据与限制 | 状态 |
| --- | --- | --- | --- |
| 已批准 P-13 | Code OSS Workbench + Electron | 复用基本 IDE 能力；使用 Wil 自有品牌，不提供 VS Code 扩展兼容。 | 已批准 |
| 已批准 P-14 | LSP 适配层与五种语言服务 | C/C++ 使用 clangd，TypeScript/JavaScript 使用 TypeScript 语言服务，Python 使用 basedpyright。 | 已批准 |
| 已批准 P-15 | Chromium、Windows ConPTY、PowerShell 7 | 预览、终端和命令生命周期基础。 | 已批准 |
| 已批准 P-16/17 | SQLite WAL，模型适配优先 OpenAI Responses API | SQLite 单写入者；提供 OpenAI 兼容 HTTP 入口。 | 已批准 |
| 已批准 P-21 | Job Object、工作区路径白名单、受控环境变量和默认不转发凭据 | 实际隔离边界须经 Windows 原型验证。 | 已批准 |
| T-01 | Workbench 界面贡献使用 TypeScript；Agent Runtime 使用 TypeScript/Node.js，运行于 Electron `utilityProcess`。 | Code OSS 上游以 TypeScript 编写，Wil 的工作台贡献沿用其语言生态；Runtime 与工作台界面、Electron 主进程分离，自研 loop 和编排逻辑不使用第三方 Agent 框架。 | 已批准 |
| T-02 | Workbench 与 Runtime 使用 Electron `MessagePort`；Runtime 与执行器使用当前用户 ACL 限定的 Named Pipe。 | 消息包含协议版本、请求 ID、任务/操作 ID 和状态版本；启动、取消及恢复命令支持幂等处理或结果核对。 | 已批准 |
| T-03 | Windows 执行器采用 C++17、Win32 API 和 CMake。 | 原生层负责 Job Object、ConPTY、进程树和取消确认；不持有模型凭据。 | 已批准 |
| T-04 | Chromium 预览采用 Electron `WebContentsView`。 | 关闭 Node 集成，启用上下文隔离和渲染器沙箱；逐条校验主进程 IPC 来源。 | 已批准 |
| T-05 | 终端显示复用 Code OSS 内的 xterm.js 组件，命令生命周期和进程所有权由 Windows 执行器管理。 | xterm.js 仅负责终端界面显示，不负责创建或隔离命令进程。 | 已批准 |
| T-06 | SQLite 访问采用 `better-sqlite3`，置于 Runtime 单写入队列；检索使用 FTS5/BM25 和结构化元数据过滤。 | Electron 原生模块打包、WAL 恢复、FTS5 编译能力和查询延迟须经原型验证。 | 已批准 |
| T-07 | OpenAI Responses 使用官方 TypeScript SDK 作为传输适配器；兼容服务使用独立 HTTP 适配器。 | SDK 仅封装 API 传输；Agent loop、工具调度和策略由 Wil 自研实现。 | 已批准 |
| T-08 | 流程图使用 Wil 自有版本化 JSON 语义模型，SVG 渲染结构化节点与关系，Canvas 图层绘制自由笔迹。 | 导入导出语法不作为内部语义模型；初版不承诺图形关系构成执行约束。 | 已批准 |
| T-09 | UI 关键路径使用 Code OSS Workbench 内置贡献点；端到端 UI 使用 Playwright，原生执行器使用 CTest。 | 不额外采用 UI 框架或 Agent 测试框架；Workbench 测试运行器在上游工作区验证后锁定，不提供 VS Code 扩展兼容。 | 已批准 |

技术版本在首次可构建原型时按兼容矩阵锁定，并记录 Electron、Code OSS、Node.js、原生模块、Windows SDK 和语言服务器版本。接口契约和逻辑数据模型属于本稿的设计建议，待评审后再作为详细设计基线。

表中 P-13 至 P-17、P-21 是已批准技术决议摘要；T-01 至 T-09 是已批准的实现级技术取舍。批准确定了所选技术和边界，具体依赖版本仍在 Electron 与 Code OSS 原型互操作验证后锁定，不跟随浮动的 `latest` 标签。

工作台与运行时之间采用版本化消息，区分命令、响应和事件。命令包含请求标识、任务标识和适用的期望版本。状态命令示例包括确认需求、暂停目标、恢复任务和接受交付。运行时提交事务后才确认状态更新，重复请求按请求标识返回既有结果。界面重连时读取快照并从快照游标继续订阅，旧游标失效时重新读取快照。

预览关闭 Node 集成并启用上下文隔离和渲染器沙箱。采集通道仅接收来自当前预览窗口及框架的捕获数据，主进程依据发送方分别授权界面操作和工具操作。[Electron 进程模型](https://www.electronjs.org/docs/latest/tutorial/process-model) · [Electron 安全指南](https://www.electronjs.org/docs/latest/tutorial/security)

### 2.4 模块设计

| 模块 | 输入 | 输出 | 关键规则与失败处理 |
| --- | --- | --- | --- |
| 工作台界面 | 用户输入、焦点、编辑器与预览选区 | 版本化用户命令、界面操作和显示状态 | 不自行判定业务权限；任务状态以 Runtime 返回为准；明确显示需求、阶段和指令版本。 |
| Electron 主进程 | Workbench 请求、窗口及进程生命周期事件 | 校验后的 Runtime 消息、预览捕获结果 | 校验 IPC 来源和消息结构；拒绝未知协议版本；启动并监督 `utilityProcess`、`WebContentsView` 与执行器。 |
| 任务服务 | TaskCommand、用户确认和控制命令 | Task 状态转换及领域事件 | 用乐观版本校验阻止过期命令；重复 `requestId` 返回原结果；事务失败不发布成功事件。 |
| 工作流引擎 | 工作流修订（`WorkflowRevision`）、阶段依赖和退出条件 | 下一可运行阶段、阻塞原因、工作流修订 | 不得修改系统硬门槛；操作失败先记录独立 attempt；用户或 Agent 修改流程均创建新版本。 |
| Wil 自研 Agent Loop | 当前任务快照、上下文包和模型流 | Assistant 消息、工具请求、需求或验收产物 | 模型只能提出请求，不能绕过工具调度器调用工具、写文件或变更任务状态。 |
| 上下文组装与检索 | 已批准规约、需求、用户引用和焦点摘要 | 带来源与版本的上下文包 | 先按权限、审批状态和资源范围过滤；超预算时按优先级裁剪并记录遗漏。 |
| 权限策略引擎 | Agent 授权、父级授权、用户/系统上限和工具声明 | 允许、拒绝或需审批结果及授权快照 | 每项新操作均检查；审批绑定明确的操作范围；策略故障时默认拒绝。 |
| 工具调度器 | 结构化 ToolRequest | operation/attempt、执行器请求及状态事件 | 统一检查消息结构、权限、需求门槛、暂停屏障、去重键和资源范围。 |
| 验收证据服务 | 测试结果、截图、差异和需求基线 | 带版本的验收证据及覆盖边界 | 证据关联实际工作区修订（`WorkspaceRevision`）；相关文件变化后标记为过期。 |
| 状态仓储与事件日志 | 事务命令、领域事件和快照 | 持久化状态及可续传事件序号 | Runtime 单写入者；业务状态与关键事件在同一事务提交；日志轮转不触及恢复数据。 |
| Windows 执行器 | 携带权限快照的 Start/Cancel/Query 消息 | PTY 输出、进程状态、退出码或 unknown | 仅接受 ACL 限定的 Runtime 管道；`operationId` 幂等；未确认取消时不得报告 cancelled。 |
| 语言服务适配器 | 文档版本、定义/重命名请求 | 符号位置、版本化工作区编辑（`WorkspaceEdit`） | 状态不确定或版本冲突时返回明确冲突，不静默应用不匹配编辑。 |
| 引用与画布服务 | 捕获内容、来源定位和画布 schema | 不可变快照、来源定位及过期/歧义状态 | 捕获快照不可变；更新来源定位必须记录用户确认。 |
| Skill 加载器 | 用户选择的 Skill 目录、`SKILL.md` 元数据和相对资源 | 可检索元数据、按需加载的指令与资源 | 校验公开格式；内容按不可信输入处理；不自动执行附带脚本或授予权限。 |
| MCP 客户端 | 已配置服务器、协议协商和 Wil 授权快照 | 工具、资源、提示模板及调用结果 | 按锁定的公开 MCP 版本和受支持传输通信；工具调用统一经 Wil 调度和权限审批。 |

### 2.5 模块接口与消息契约

所有模块接口以端口/适配器边界定义。领域层只依赖 Wil 自己的数据类型，不直接导入 Electron、SQLite、OpenAI SDK、LSP 客户端或 Win32 类型。

#### 2.5.1 Workbench 与 Runtime 通信

Workbench 与 utilityProcess 通过 Electron MessagePort 双向传输结构化消息。Host 校验来源后转发；Runtime 负责授权和业务校验。命令信封至少包含：

~~~ts
interface CommandEnvelope<T> {
  protocolVersion: number;
  requestId: string;
  sessionId: string;
  taskId?: string;
  expectedSessionRevision?: number;
  expectedTaskRevision?: number;
  command: T;
}

interface EventEnvelope<T> {
  protocolVersion: number;
  eventId: string;
  sessionId: string;
  taskId?: string;
  agentInstanceId?: string;
  sequence: number;
  occurredAt: string;
  source: "agent" | "runtime" | "workbench" | "executor" | "model";
  event: T;
}
~~~

核心命令包括 `task.create`、`requirement.submit`、`requirement.approve`、`task.pause`、`task.resume`、`task.interrupt`、`task.end`、`instruction.enqueue`、`instruction.update`、`instruction.reorder`、`instruction.withdraw`、`phase.revise`、`approval.resolve` 和 `delivery.accept`。每个有副作用的命令必须可去重，并明确 expected revision 冲突行为。

事件序号由 Runtime 持久化分配。UI 使用 `(taskId, sequence)` 续传。发生缺号或游标过期时先获取快照，再订阅后续事件。大图像和大日志通过 ArtifactRef 传递，禁止放进 IPC 控制消息。

#### 2.5.2 Runtime 到 Windows 执行器通信

Runtime 通过当前用户 ACL 限定的 Windows Named Pipe 与 Executor 通信。协议采用带长度前缀的 UTF-8 JSON frame，协议版本、operationId 和 attemptId 必填。命令集为 `start`、`writeStdin`、`resizePty`、`cancel`、`query`、`close`。输出事件区分 stdout/stderr/PTY bytes、进程启动确认、cancel acknowledgement、exit code 和 connection loss。

Start 请求声明 executable、arguments 或 shell script、工作目录、环境变量 allowlist、资源范围、授权快照 ID、超时策略及终端配置。Executor 返回 `accepted` 后仍须报告 `started`；Runtime 收到可靠启动边界后才把 operation 标为 running。断线导致启动结果不确定时标记 unknown 并核对，不能重新执行同一个有副作用命令。

#### 2.5.3 Runtime 端口接口

| 端口 | 核心方法 | 一致性要求 |
| --- | --- | --- |
| ModelPort | `streamResponse(request, signal)`、`cancel(responseId)`、`capabilities(modelId)` | 流事件带 response/tool-call ID；取消返回 requested/confirmed/unknown；未提供的 token usage 不推算为精确值。 |
| WorkspacePort | `read(uri, version)`、`applyWorkspaceEdit(edit, expectedVersions)`、`resolveSymbol(query)` | 编辑采用 compare-and-swap 版本；冲突返回文件与版本差异，不做模糊覆盖。 |
| ExecutorPort | `start(operation)`、`cancel(operationId)`、`query(operationId)` | operationId 唯一且幂等；结果未知与失败分开。 |
| StateStorePort | `transact(commandId, expectedRevision, mutations, events)`、`loadSnapshot(taskId)`、`readEvents(taskId, afterSequence)` | 状态变更和关键事件原子提交；单写入者；重放不重复派发外部副作用。 |
| ArtifactPort | `put(stream, metadata)`、`open(artifactRef)`、`retain(artifactRef, policy)` | 返回内容哈希、长度、MIME、保留类别；引用和验收证据具备明确生命周期。 |
| ReferencePort | `capture(source, selection)`、`resolve(locator)`、`confirmRelink(referenceId, target)` | Snapshot 不可变；locator 的 resolved/stale/ambiguous/deleted 状态明确。 |
| SkillPort | `discover(root)`、`readMetadata(skillId)`、`loadInstructions(skillId)`、`readResource(skillId, relativePath)` | 只读取用户明确配置的 Skill 根目录；按需加载；拒绝越出 Skill 根目录的资源路径。 |
| MCPPort | `connect(serverConfig)`、`listTools()`、`listResources()`、`readResource(uri)`、`listPrompts()`、`callTool(name, arguments, authorization)` | 支持标准输入输出与 Streamable HTTP；显式协商协议版本和服务器能力；工具调用使用 Wil 授权快照。 |

关键 TypeScript 领域契约如下。IPC 边界使用运行时 schema validator 校验外部消息，类型定义本身不作为输入验证。

~~~ts
type OperationStatus =
  | "queued"
  | "dispatching"
  | "running"
  | "cancel_requested"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "unknown";

interface TextPosition {
  line: number;
  character: number;
}

interface TextRange {
  start: TextPosition;
  end: TextPosition;
}

interface WorkspaceEditRequest {
  taskId: string;
  operationId: string;
  edits: Array<{
    uri: string;
    expectedVersion: number | null;
    edits: Array<{ range: TextRange; newText: string }>;
  }>;
}

interface ToolStartRequest {
  operationId: string;
  attemptId: string;
  executable: string;
  args: string[];
  cwd: string;
  envPolicyId: string;
  permissionSnapshotId: string;
  resourceScope: string[];
}

interface ToolStartResult {
  operationId: string;
  attemptId: string;
  status: "accepted" | "started" | "rejected" | "unknown";
  processId?: number;
  startedAt?: string;
  reasonCode?: string;
}
~~~

文本位置使用从零开始的行号和字符索引，字符索引按 UTF-16 代码单元计数。语言服务适配器负责在此内部表示与 LSP 协商的位置编码之间转换。定义跳转返回稳定资源定位和符号范围；重命名返回有文档版本的多文件编辑集。编辑应用采用 compare-and-swap：任何目标文件版本不匹配时整组拒绝并返回冲突清单，由 Runtime 重新计算或向用户报告。执行器命令只使用已注册工具描述和受限字段，不把任意 IPC 消息解释为可信 shell 命令。

### 2.6 技术组合图

```mermaid
flowchart TB
    subgraph Desktop["桌面与呈现 TypeScript"]
        Workbench["Code OSS Workbench"]
        Main["Electron Main / WebContentsView"]
        TerminalUI["Workbench xterm.js"]
    end
    subgraph Runtime["自研 Agent Runtime TypeScript / Node.js"]
        Loop["自研 Loop / Workflow"]
        Context["Context / FTS5"]
        Store["State Store / better-sqlite3"]
    end
    subgraph Native["Windows 原生边界"]
        Broker["C++17 / CMake Executor"]
        Job["Job Object"]
        PTY["ConPTY"]
    end
    Workbench --> Main
    Main -->|"MessagePort"| Loop
    Main --> TerminalUI
    Loop --> Context
    Loop --> Store
    Loop -->|"Named Pipe"| Broker
    Broker --> Job
    Broker --> PTY
```

## 3. 自研运行时与任务控制

### 3.1 需求、执行与验收

「需求澄清 → 待需求确认 → 实现 → 验证 → 待用户验收 → 已完成」是首版默认工作流模板，不是所有任务的固定阶段顺序。任务阶段可按任务定制。任务暂停、工具运行结果和工作流阶段分别建模，不合并为一个状态机。

首版运行时以同一套自研框架驱动通用 Agent、需求 Agent 和验收 Agent。需求 Agent 可以独立提交需求草案，验收 Agent 可以独立提交验证结论，通用 Agent 串起端到端流程。Agent 配置定义职责、知识、可用工具和权限，不分别复制 loop 实现。

首版由用户选择单个 Agent 配置执行一个 Run，不从主 Agent 自动派发子 Agent。Session 级主 Agent、子 Agent 委派和伪并行仅属于后续目标架构，不形成首版调度行为。

#### 3.1.1 状态域分离

三个彼此关联但独立版本化的数据域分开管理：

| 数据域 | 表示内容 | 示例 |
| --- | --- | --- |
| 任务控制状态 | 整个任务是否可以继续执行或等待用户 | 运行中、正在暂停、已暂停、等待用户确认、待用户验收、已完成、已结束 |
| 任务工作流 | 该任务的阶段、顺序、依赖、退出条件及阶段历史 | 需求澄清、设计、实现、验证、返工 |
| 操作执行状态 | 单次模型、工具、命令或 MCP 调用的生命周期 | 排队、运行中、成功、失败、取消中、已取消、结果未知 |

需求确认和用户最终验收保留为不可绕过、不可删除的系统门槛。任务工作流阶段可循环或分支，不能代替这两个门槛。操作失败记录在操作及其尝试上，不能直接把整个任务标记为失败或完成。可安全重试的操作创建新尝试；结果未知且可能产生副作用的操作先核对，不盲目重跑。无法自动恢复的任务保持未完成，转为等待用户处理。

用户在最终验收前要求返工时，创建新的工作流修订，重新打开受影响阶段，并将依赖已变更内容的验收证据标记为需复核。已接受的交付保留不可变的验收快照；后续新需求创建关联的后续任务，保留原完成记录。

这种状态域区分参考耐久工作流中 Workflow 执行状态与 Activity 操作状态分开表达的做法；Wil 仍由自研框架实现，不依赖该类框架。[Temporal Workflow Executions](https://docs.temporal.io/workflow-execution) · [Temporal Activity Execution](https://docs.temporal.io/activity-execution)

#### 3.1.2 阶段可定制性

用户可直接创建、调整、排序和删除任务阶段。Agent 可在当前已批准需求基线内创建或调整阶段，并记录修改版本与理由。变更若影响需求范围、验收条件或不可绕过的系统门槛，Agent 必须先请求用户确认。进入执行的阶段按版本锁定；正在执行时的修改作为新版本生效，不改写旧运行历史。

阶段是带稳定 ID、名称、输入、退出条件、关联证据和状态的任务数据，不是可以用来绕过需求确认或最终用户验收的系统控制状态。用户可维护任务阶段模板。阶段变更必须版本化，历史运行和验收证据继续指向原阶段版本。

- **需求确认**绑定具体基线版本。确认前，运行时只提供需求编写和项目只读分析能力。可修改项目的命令同样受此门槛约束。并发编辑产生新版本时，旧确认仍保留在历史中，后续写入须使用当前获批版本。
- **实现与验证**由自研 loop 组装上下文、发起模型调用、收集结构化工具请求、校验权限、启动操作并记录结果。模型提出的命令、编辑和状态变更均经同一调度入口。用户的新指令进入高优先级控制队列，在下一次相关操作开始前检查是否已改变需求或执行计划。
- **风险确认**绑定受影响的需求版本与操作范围。持久化正在等待的确认，暂停受影响的工作。权限审批沿用独立授权流程。若一次操作同时涉及两项，执行前分别校验。
- **验收**将证据关联到需求版本、运行、操作与被验证的工作区版本。报告包含已执行命令、实际结果和未覆盖项。条件通过后进入「待用户验收」，只有明确接受该交付版本才进入「已完成」。工作区后续改动影响已有证据时，标记证据需复核。

#### 3.1.3 Session 上下文与 Task 归属

Session 是一段连续、上下文相关的交互边界，包含主 Agent 实例及其派发的全部子 Agent 实例和各自上下文。不同 Session 拥有独立的 Agent 实例树和上下文，不自动继承或派生彼此的上下文。

Session 上下文按 Agent 实例和时间组织。Agent 实例增加新的上下文流，Task 则标记这些流中属于某项委派工作的上下文片段。未归入 Task 的构思、澄清及一般交互仍属于 Session。Task 可包含同一 Session 中多个 Agent 实例的相关上下文，但各 Agent 的模型输入仍按授权和任务范围分别组装。

主 Agent 是 Session 级协调者，不隶属于任何 Task。它负责与用户交流和请示、派发任务、传递信息、管理子 Agent 并跟踪 Session 范围的整体状态。主 Agent 跟踪各 Task 的状态及其在 Session 中的标记范围，但不因此成为 Task 执行成员。Task Agent 的交付先返回主 Agent，由主 Agent 汇总并向用户提交验收；用户明确批准后 Task 才结束。

Agent 建议的工作在用户明确委派前仍属于 Session 交互，不构成已启动的 Task。Task 从用户委派或用户接受 Agent 的委派建议时开始。一个 Task 可由一个或多个子 Agent 实例执行，同一子 Agent 实例在任一时刻最多隶属于一个 Task。不同子 Agent 实例可分别执行不同 Task，使多个 Task 同时推进；主 Agent 负责协调交付，不作为 Task 成员。Agent 提交交付后 Task 进入「待用户验收」，用户明确接受后结束。用户要求返工时，Task 保持未完成并创建工作流修订。Task 的创建顺序记录在 Session 内，但各 Task 生命周期可以重叠。

Agent-Counter 是面向上下文的多模态交互视图，可呈现 Session 聚合上下文或聚焦某个 Agent 实例的上下文。Counter 不作为 Agent 身份或上下文数据的所有者。

Task 不持有或复制上下文。它是委派、执行和交付生命周期对象，并通过标记界定相关上下文流中的一段。上下文始终由 Session 和 Agent 实例持有，Task 关联的内容可由这些标记查询得到。主 Agent 保留 Session 范围的构思和交流上下文，不将整段构思历史作为子 Agent 的默认上下文。主 Agent 委派时向为该 Task 启动的子 Agent 提供任务所需的指令和资料。子 Agent 上下文只因对应 Task 而建立，不自动延续到其他 Task。历史消息的修改和撤回由所属 Session 或 Agent 实例的上下文历史机制处理，Task 不维护独立上下文副本或撤回传播规则。Task 的生命周期状态与 Session 的生命周期分别管理。

#### 3.1.4 首版任务主流程

```mermaid
sequenceDiagram
    actor User as 用户
    participant UI as Workbench
    participant RT as Wil Runtime
    participant Model as 模型适配器
    participant Tool as 工具调度器
    participant Exec as Windows Executor
    participant Store as SQLite
    User->>UI: 开始连续的构思对话
    UI->>RT: 创建或恢复 Session
    RT->>Store: 保存 Session 与上下文事件
    RT->>Model: 参与构思和需求澄清
    Model-->>RT: 建议与澄清问题
    RT-->>UI: 展示对话及可委派建议
    User->>UI: 明确委派 Task
    UI->>RT: task.create(sessionId)
    RT->>Store: 保存 Task 生命周期及上下文标记
    RT->>Model: 草拟需求基线
    Model-->>RT: 需求草案与待确认项
    RT-->>UI: 显示草案
    User->>UI: 批准需求基线版本
    UI->>RT: requirement.approve(revision)
    RT->>Store: 原子记录批准版本
    loop 实现与验证阶段
        RT->>Model: 输入当前阶段和证据
        Model-->>RT: 回复或结构化工具请求
        RT->>Tool: 提交工具请求
        Tool->>Store: 检查状态、范围与授权
        Tool->>Exec: Start(operation, permissionSnapshot)
        Exec-->>Tool: 操作结果及状态
        Tool->>Store: 提交结果、事件和产物索引
    end
    RT-->>UI: 提交验收证据与交付摘要
    User->>UI: 接受交付
    UI->>RT: delivery.accept(evidenceRevision)
    RT->>Store: 记录接受快照并完成任务
```

实际用户确认和审批都作为可持久化命令记录。模型回复或 UI 乐观显示不等于状态已提交；Runtime 确认事务成功后才发布对应状态事件。

### 3.2 暂停、中断、结束及指令队列

执行控制状态与任务阶段分别记录。一次任务级暂停可以覆盖实现或验证阶段，恢复后继续相应阶段。

| 操作 | 建议行为与持久化边界 |
| --- | --- |
| 暂停目标 | 提交任务级调度屏障，阻止该任务下的新操作及重试。向支持取消的运行中操作发出请求。待所有相关操作实际结束或确认取消，记录部分结果与检查点，再写入「已暂停」。等待时显示「正在暂停」及仍在运行、取消中或状态未知的操作。暂停保留已有改动，无自动回滚或强制终止。 |
| 中断当前执行 | 以当前执行为目标，取消模型响应并尽力取消可取消的工具。记录取消是否确认及已发生的影响。若任务同时处于暂停中，暂停屏障继续生效。 |
| 结束任务 | 关闭该任务后续调度，保留当前产物与未决操作状态。后续操作结果可补入该运行的记录。任务结束后只能由用户发起新的运行。 |
| 暂停期间的指令 | 「正在暂停」和「已暂停」均可提交。未处理项可编辑、排序及撤回，变更保留版本。恢复时按可见队列顺序领取，领取和锁定在同一事务中完成。已锁定项的纠正通过新指令提交。 |

建议恢复时先核对上次未决操作和当前工作区版本，再处理待处理指令，最后继续既有执行计划。队首指令触发需求或风险确认时，受影响的后续执行保持等待。对于不支持取消或断开连接的操作，持续显示其状态和最后一次可靠结果。由用户显式选择中断或结束时，继续保留尚无法确认的操作记录。

#### 3.3 任务控制状态机

该状态机表达用户可见的任务控制和验收状态，不承载每个业务阶段。暂停由任务级调度屏障控制；需求确认及用户接受为系统门槛。

```mermaid
stateDiagram-v2
    [*] --> Clarifying
    Clarifying --> AwaitingRequirementApproval: 需求基线已提交
    Clarifying --> Ended: 用户结束任务
    AwaitingRequirementApproval --> Clarifying: 用户要求修改
    AwaitingRequirementApproval --> Active: 用户批准基线
    AwaitingRequirementApproval --> Ended: 用户结束任务
    Active --> Pausing: 用户暂停任务
    Pausing --> Paused: 所有操作已结束或确认取消
    Paused --> Active: 用户明确恢复
    Active --> AwaitingUserDecision: 风险确认或阻塞
    AwaitingUserDecision --> Active: 用户作出决定
    Active --> AwaitingUserAcceptance: 证据已提交
    AwaitingUserAcceptance --> Completed: 用户接受交付
    AwaitingUserAcceptance --> Active: 用户要求返工
    AwaitingUserAcceptance --> Ended: 用户结束任务
    Active --> Ended: 用户结束任务
    Paused --> Ended: 用户结束任务
    AwaitingUserDecision --> Ended: 用户结束任务
    Completed --> [*]
    Ended --> [*]
```

任务控制状态及其触发命令在同一存储事务中提交。暂停期间，待处理指令在领取前可编辑、排序或撤回。恢复任务时重新校验已批准的需求版本，并以原子操作领取下一条指令。

#### 3.4 工作流阶段状态机

阶段组成绑定到工作流修订版本的有向图。默认模板是便利起点，不表示所有任务必须包含全部阶段或只能线性前进。

```mermaid
stateDiagram-v2
    [*] --> Pending
    Pending --> Ready: 依赖满足
    Ready --> Active: 调度器领取阶段
    Active --> Passed: 退出条件与证据满足
    Active --> Blocked: 失败、缺少输入或待审批
    Blocked --> Active: 问题解决或重试获准
    Active --> Skipped: 工作流定义允许跳过
    Passed --> Superseded: 新版本影响该阶段
    Skipped --> Superseded: 新版本影响该阶段
    Superseded --> [*]
    Passed --> [*]
    Skipped --> [*]
```

阶段版本声明稳定标识、名称、输入、依赖、退出条件、证据引用和负责人。用户编辑会创建新的工作流版本。Agent 在已批准需求基线内修改时也创建新版本，并记录原因和事件。若修改影响范围、验收条件或系统门槛，运行时暂停受影响工作并请求用户批准。正在运行的阶段绑定启动时的阶段版本；后续版本在下一个安全阶段边界生效。新版本不改写既有运行记录。

#### 3.5 操作与尝试状态机

操作表示一个逻辑工具请求。每次重试都是关联到该逻辑操作的独立尝试，便于分别审计取消、重试和结果不确定的副作用。

```mermaid
stateDiagram-v2
    [*] --> Queued
    Queued --> Dispatching: 调度器领取
    Dispatching --> Running: 执行器确认启动
    Dispatching --> Unknown: 启动确认丢失
    Dispatching --> Failed: 执行前拒绝
    Running --> Succeeded: 结果已提交
    Running --> Failed: 失败已提交
    Running --> CancelRequested: 请求取消
    Running --> Unknown: 进程或连接丢失
    CancelRequested --> Cancelled: 执行器确认取消
    CancelRequested --> Succeeded: 取消前已完成
    CancelRequested --> Failed: 取消期间执行失败
    CancelRequested --> Unknown: 无法确认最终状态
    Unknown --> Succeeded: 核对确认完成
    Unknown --> Failed: 核对确认失败
    Failed --> [*]
    Succeeded --> [*]
    Cancelled --> [*]
```

若尝试状态为 `Unknown`，且操作并非只读或幂等，系统不得自动重试。运行时应先核对结果或请求用户输入。重试使用新的尝试标识，并保留其与原逻辑请求的关联。

## 4. 工具执行、权限与信任边界

1. **调度门槛。** 按操作检查任务状态、需求基线、风险确认和权限。授权由 Agent 当前授权、父级有效授权、用户及系统上限和执行环境限制共同决定。授权查询及级联收回按 Agent 持久化。用户对越权操作的单次批准按当前有效上限重新校验。
2. **启动及降权。** 运行时为启动、暂停和降权建立同一串行顺序。执行器须在实际启动入口登记操作，并向运行时确认该边界。暂停或降权提交前，先确认已派发的启动许可已被使用或撤回。若派发状态不明，停止签发新许可，保留未决操作直至核对。尚未启动的请求使用最新权限校验。级联降权事务同时更新后代授权，父级恢复后后代仍保留撤回结果。已启动的工具、命令或单次 MCP 交互使用启动时权限，后续调用重新校验。
3. **故障与副作用。** 先记录操作意图和唯一标识，再派发执行，最后记录结果。运行时重启后核对意图已记录但结果缺失的操作。能够证明已完成时复用结果，能够确认未启动时才允许重新调度。外部结果未知时显示待核对状态，保留相关操作及现场证据。
4. **Windows 执行环境。** 执行器独立进程、Job Object、项目路径白名单、受控环境变量及默认不转发凭据沿用已批路线。Job Object 用于管理进程组，文件和网络限制须单独验证。受限模式下，若无法落实工具所需的隔离策略，执行器应阻止该次启动并解释限制。更强隔离机制须通过兼容性原型再定。工作区文件工具统一校验最终资源及工作区范围。命令型工具的进程树、文件访问和网络访问分别验收。[Windows Job Objects](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects) · [Windows AppContainer 隔离](https://learn.microsoft.com/en-us/windows/win32/secauthz/appcontainer-isolation)
5. **输入与凭据。** 文件、网页、日志、Skill 指令和工具结果均按带来源的不可信数据送入模型。对模型提供方和外部工具使用独立的凭据访问边界，执行环境默认不转发凭据。自动敏感内容识别、上下文过滤及单次放行不属于首版范围。风险操作按 P-32 请求与具体操作范围绑定的用户确认。

## 5. 持久化、事件与恢复

| 数据 | 建议存储和一致性边界 |
| --- | --- |
| 任务、Agent 与运行 | SQLite。包含任务阶段、控制状态、所属工作区、Agent 父级、活动运行及版本。任务状态、队列领取及操作记录使用短事务。 |
| 需求、Goal、Todo 与指令 | SQLite 版本记录。确认和处理绑定实际版本，记录用户来源与顺序。同一指令的已处理版本可追溯。 |
| 权限、批准与检查点 | SQLite。检查点记录任务阶段、当前需求与计划版本、指令游标、工作区版本和未决操作。检查点用于任务恢复，工作区回滚需按文件差异处理。 |
| 运行日志和时间线 | 状态事件记录任务、Agent、运行、操作、事件序号及来源。界面从运行状态投影当前焦点和活动列表。诊断日志按 64 MiB 初始预算环形轮转，单条事件上限 1 MiB。 |
| 引用、证据和附件 | SQLite 存索引，受控目录存原始附件。持久引用与验收证据所需附件单独保留。纯诊断附件随诊断记录回收，已失效事件的详情明确显示不可用。 |

### 5.1 核心逻辑数据实体

下图描述首版主要实体及关联，不等同于 SQLite 物理表定义。索引、唯一约束、删除策略和迁移版本将在详细设计阶段确定。

图中 `TASK_AGENT_ASSIGNMENT` 表达后续主从 Agent 目标模型，不要求首版运行时启用团队隶属或委派。首版 Run 与一个 Agent 实例关联。

```mermaid
erDiagram
    SESSION ||--o{ TASK : sequences
    SESSION ||--o{ AGENT_INSTANCE : contains
    SESSION ||--o{ EVENT : records
    TASK ||--o{ REQUIREMENT_REVISION : versions
    TASK ||--o{ RUN : executes
    TASK ||--o{ WORKFLOW_REVISION : configures
    TASK ||--o{ WORKSPACE_REVISION : tracks
    TASK ||--o{ TASK_AGENT_ASSIGNMENT : includes
    AGENT_INSTANCE ||--o{ TASK_AGENT_ASSIGNMENT : assigned
    WORKFLOW_REVISION ||--o{ PHASE_RUN : contains
    REQUIREMENT_REVISION ||--o{ WORKFLOW_REVISION : constrains
    RUN ||--o{ OPERATION : issues
    RUN ||--o{ RUN_AGENT : executes
    AGENT_INSTANCE ||--o{ RUN_AGENT : participates
    RUN ||--o{ CHECKPOINT : checkpoints
    OPERATION ||--o{ OPERATION_ATTEMPT : retries
    OPERATION ||--o{ CHECKPOINT_OPERATION : unresolved_at
    AGENT_INSTANCE ||--o{ PERMISSION_GRANT : receives
    AGENT_INSTANCE ||--o{ PERMISSION_SNAPSHOT : snapshots
    AGENT_INSTANCE o|--o{ AGENT_INSTANCE : delegates
    PERMISSION_GRANT o|--o{ PERMISSION_GRANT : limits
    PERMISSION_SNAPSHOT ||--o{ OPERATION : authorizes
    TASK ||--o{ USER_INSTRUCTION : queues
    TASK ||--o{ GOAL_REVISION : defines
    TASK ||--o{ TODO_ITEM : tracks
    TASK ||--o{ APPROVAL : requests
    TASK ||--o{ CHECKPOINT : checkpoints
    CHECKPOINT ||--o{ CHECKPOINT_OPERATION : records
    TASK ||--o{ REFERENCE : attaches
    TASK ||--o{ EVIDENCE : produces
    TASK o|--o{ EVENT : scopes
    AGENT_INSTANCE o|--o{ EVENT : emits
    RUN o|--o{ EVENT : contains
    OPERATION o|--o{ EVENT : describes
    ARTIFACT o|--o{ EVENT : details
    WORKSPACE_REVISION ||--o{ EVIDENCE : verifies
    WORKSPACE_REVISION ||--o{ CHECKPOINT : observes
    ARTIFACT ||--o{ REFERENCE : snapshots
    ARTIFACT ||--o{ EVIDENCE : supports

    TASK {
        string task_id PK
        string session_id FK
        int sequence_number
        string control_state
        int revision
        string active_run_id
    }
    SESSION {
        string session_id PK
        string root_agent_id FK
        string status
        string created_at
        string updated_at
        string archived_at
        int last_event_sequence
    }
    REQUIREMENT_REVISION {
        string requirement_revision_id PK
        string task_id FK
        int revision_number
        string status
        string content_json
        string content_hash
    }
    WORKFLOW_REVISION {
        string workflow_revision_id PK
        string task_id FK
        string requirement_revision_id FK
        string based_on_revision_id
        int revision_number
        string change_reason
    }
    WORKSPACE_REVISION {
        string workspace_revision_id PK
        string task_id FK
        string workspace_id
        string change_set_digest
        string created_at
    }
    PHASE_RUN {
        string phase_run_id PK
        string workflow_revision_id FK
        string phase_id
        string phase_status
    }
    RUN {
        string run_id PK
        string task_id FK
        string status
        int sequence
    }
    AGENT_INSTANCE {
        string agent_id PK
        string session_id FK
        string parent_agent_id
        int permission_revision
    }
    TASK_AGENT_ASSIGNMENT {
        string assignment_id PK
        string task_id FK
        string agent_id FK
        string assigned_at
        string released_at
    }
    RUN_AGENT {
        string run_agent_id PK
        string run_id FK
        string agent_id FK
    }
    OPERATION {
        string operation_id PK
        string run_id FK
        string agent_id FK
        string permission_snapshot_id FK
        string status
        string side_effect_class
    }
    OPERATION_ATTEMPT {
        string attempt_id PK
        string operation_id FK
        int attempt_number
        string executor_status
    }
    PERMISSION_GRANT {
        string grant_id PK
        string agent_id FK
        string parent_grant_id FK
        int permission_revision
        string capabilities_json
        string scope_json
    }
    PERMISSION_SNAPSHOT {
        string permission_snapshot_id PK
        string agent_id FK
        int permission_revision
        string effective_scope_json
        string captured_at
    }
    USER_INSTRUCTION {
        string instruction_id PK
        string task_id FK
        int queue_position
        int content_revision
        string content
        string status
    }
    GOAL_REVISION {
        string goal_revision_id PK
        string task_id FK
        int revision_number
        string content
    }
    TODO_ITEM {
        string todo_id PK
        string task_id FK
        int position
        int revision_number
        string content
        string status
    }
    APPROVAL {
        string approval_id PK
        string task_id FK
        string subject_type
        string subject_id
        string scope_hash
        string decision_status
        string resolved_by
        string resolved_at
    }
    CHECKPOINT {
        string checkpoint_id PK
        string task_id FK
        string run_id FK
        string requirement_revision_id FK
        string workflow_revision_id FK
        string instruction_cursor
        string workspace_revision_id FK
    }
    CHECKPOINT_OPERATION {
        string checkpoint_operation_id PK
        string checkpoint_id FK
        string operation_id FK
        string observed_status
    }
    REFERENCE {
        string reference_id PK
        string task_id FK
        string snapshot_artifact_id FK
        string locator_json
        string locator_status
    }
    EVIDENCE {
        string evidence_id PK
        string task_id FK
        string requirement_revision_id FK
        string workspace_revision_id FK
        string artifact_id FK
        string result_status
    }
    EVENT {
        string event_id PK
        string session_id FK
        string task_id FK
        string agent_id FK
        string run_id FK
        string operation_id FK
        int sequence
        string source
        string event_type
        string payload_json
        string artifact_id FK
        string occurred_at
    }
    ARTIFACT {
        string artifact_id PK
        string relative_path
        string content_hash
        string mime_type
        int byte_length
        string retention_class
    }
```

Session、Agent 实例和上下文事件使用稳定标识关联。`TASK.session_id` 将 Task 归属到唯一 Session，`sequence_number` 记录创建或委派顺序，不表示执行区间互斥。`EVENT.task_id` 可为空，表示尚未归入 Task 的 Session 交互；该字段只标记事件上下文范围，不表示 Task 拥有事件内容或 Agent 实例。一般构思及主 Agent 协调消息不标 Task；正在处理 Task 的 Agent 事件可标记 Task。目标模型中，为 Task 启动的子 Agent 事件标记该 Task。首版每个 Run 仅绑定一个 Agent 实例；目标模型可为 Task 关联多个子 Agent。物理模型应保证事件正文只保存一次，Session 归档不级联改变 Task/Run 状态。

需求草案和已批准基线以 `REQUIREMENT_REVISION` 表示，获批状态绑定具体修订。工作流、Goal、Todo、指令和授权均需保留版本或变更记录。`EVIDENCE` 关联需求修订与工作区修订；`CHECKPOINT_OPERATION` 将检查点与待核对操作关联，供恢复流程逐项检查。`PERMISSION_GRANT.parent_grant_id` 表示级联授权来源，父级授权恢复不自动重置已降权后代。进程重启后恢复原 `agent_id` 和授权状态；每个操作引用启动时生成的 `PERMISSION_SNAPSHOT`，以落实降权前已启动操作沿用原权限的规则。`EVENT` 的序号在 Session 内单调递增，物理实现应对 `(session_id, sequence)` 建立唯一约束，并对 `(checkpoint_id, operation_id)` 建立唯一约束。

引用快照、模型输出、终端大输出和截图存为 Artifact，由 SQLite 保存相对路径、内容哈希、MIME、大小和保留类别。数据库不保存绝对用户路径作为跨任务身份。

### 5.2 事务与恢复规则

| 操作 | 单事务内提交内容 | 重启后的恢复行为 |
| --- | --- | --- |
| 确认需求基线 | 基线状态、批准者与版本、任务修订版本、事件序号 | 只有该版本允许写项目文件；新修订使旧版本不再作为当前写权限依据。 |
| 领取待处理指令 | 队列序号、指令版本、领取状态、Agent/Run 归属 | 同一项不会被两个 Agent 同时领取；未被领取的项保持原序。 |
| 启动工具 | 操作、尝试、授权快照 ID、幂等请求 ID | 若执行器启动应答丢失，标记结果未知并查询，不盲目重新启动。 |
| 保存工具结果 | 尝试终态、产物引用、焦点事件及新的状态修订 | 结果和对应事件一致可恢复；缺失的外部结果进入核对。 |
| 接受交付 | 验收快照、证据版本、接受者和已完成状态 | 已验收快照不可变；新增需求创建关联任务。 |

SQLite WAL 采用单 Runtime 写入队列。事务只包围本地状态及事件索引，不在事务期间等待模型、磁盘大文件流或子进程。附件先写临时文件，校验完整性后原子替换并提交索引；启动清理器只回收未被数据库引用且超过安全时限的临时文件。WAL 的读写并发和单写者边界按 SQLite 官方说明进行原型验证。[SQLite Write-Ahead Logging](https://www.sqlite.org/wal.html)

环形诊断日志和关键恢复记录分开，轮转不得删除未决操作、待处理指令、权限变更或验收状态。大输出按分块落盘并记录摘要、哈希和截断状态。数据库位于本地磁盘，同一数据目录只允许一个 Runtime 实例持有写入锁，各 Workbench 窗口连接到该实例。备份及附件配额在详细设计中确定。

## 6. 工作区、多模态与上下文

### 6.1 语言服务和文件修改

Wil 的工作区适配层维护打开文档和磁盘内容的版本。C/C++ 接入 clangd，TypeScript/JavaScript 接入 TypeScript 语言服务，Python 接入 basedpyright。定义跳转返回明确的符号位置。重命名先生成跨文件编辑与差异，再确认受影响文件版本，版本不符时要求重新计算或核对。多文件写入中途失败时报告已应用与未应用的文件，并保留用于核对的差异。用户可从工作台审阅 Agent 的改动。版本化编辑语义参考 LSP。[LSP WorkspaceEdit](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.17/specification/#workspaceEdit)

### 6.2 引用、画布与焦点

引用保存不可变捕获内容及来源定位，属于 Session/Agent 上下文。文件来源包含工作区相对路径、文档版本和文本范围；网页来源包含 URL、frame 身份、构件语义和捕获区域；终端来源包含缓冲区范围及可选命令标识；日志来源包含事件标识；图片来源包含 Artifact 标识及可选区域。Task 仅标记相关上下文片段，不拥有引用内容。来源失效、删除或匹配歧义时保留快照，呈现来源状态和候选项；用户可重绑定、仅保留快照或移除引用，不静默改绑。

画布以有版本的 JSON 语义模型保存，节点包括 `start`、`end`、`step`、`decision`，连接为带可选标签的有向边，均使用稳定 ID。布局坐标归一化到 0 至 1。自由涂鸦保存为独立向量点列，并可保存渲染快照。结构化内容按确定性规则转换为文本，按模型能力附加渲染图像。Agent 可生成结构化流程图提案供用户查看和编辑，不生成自由涂鸦或任意位图，也不覆盖现有画布。首版不设独立文本批注对象。画布存于 Session/Agent 上下文并可按相关 Task 标记范围。

焦点按实际观测事件驱动更新，不使用定时轮询。事件包括 Agent 自述目标、模型回复、工具与命令生命周期、工作区文件读取和修改、图片/附件打开、语言服务符号操作、网页预览捕获、画布操作及任务控制状态。Agent 自述和系统观测分别标注，不根据模型内部推理推断活动。时间线默认展示动作、对象、状态和时间；用户展开时只读取事件已捕获的文本/附件，不重新读取或执行来源，并重新校验权限。多项操作并行时按操作分组；无捕获内容或无权读取时明确显示对应状态。

Skill 按公开 [Agent Skills 规范](https://agentskills.io/specification)发现并渐进加载：先读 `SKILL.md` 元数据，激活后读正文，需要时再读相对资源。首版使用 Anthropic Office Skills 中 DOCX、PPTX、XLSX、PDF 技能作互操作样例。随附脚本不自动执行，执行前须作为普通工具经 Wil 权限检查。

MCP 客户端遵循公开 [Model Context Protocol 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28)，并提供对 [2025-11-25](https://modelcontextprotocol.io/specification/2025-11-25) 服务器的兼容路径。首版覆盖工具、资源、提示模板，支持标准输入输出和 Streamable HTTP，不承诺旧式 HTTP+SSE。远程授权遵循对应协议版本的 OAuth 流程。服务器、声明和响应均视为外部输入，工具调用由 Wil 自研调度和权限策略控制。SDK 版本及兼容矩阵在原型启动时记录。

### 6.3 上下文与模型接口

上下文组装按适用范围载入仓库指南、已批准的规约和当前需求基线，再补入用户引用、相关检索片段及近期运行摘要。检索先按访问范围、状态和版本筛选，再按标题、编号和关键词排序。上下文预算优先保留约束及当前有效用户指令，记录实际选用的片段及其来源。跨轮摘要保留指向原引用及证据的标识。

模型调用通过 Wil 自有适配接口，优先接入 OpenAI Responses API，并提供 OpenAI 兼容 HTTP 入口。适配器声明图像、工具调用、结构化输出、取消及用量字段等能力。运行时掌控会话进度、成本记录及工具调度。文本模型遇到纯图像时说明无法读取并提示更换模型。

## 7. 实施顺序

1. **最小运行闭环。** 建立自研状态机、SQLite 事务及测试替身。由单个 Agent 配置跑通需求确认、一次受控工具操作、结果核对和用户验收。
2. **验证两个平台边界。** 对同一桌面原型验证 Code OSS 内的工作区适配、Chromium 预览隔离及 ConPTY 命令生命周期。使用受控样例测量执行器实际文件、网络和子进程边界。
3. **接入人机协作能力。** 实现焦点、引用、流程图及涂鸦、任务级暂停和指令队列，接入真实模型适配、文档检索、Agent Skills 和 MCP 核心互操作能力。
4. **完成首版验收。** 执行五种语言专项样例、三级权限测试和 TypeScript 任务列表状态筛选闭环。根据不少于十次同类任务的本地记录建立效能基线。

## 8. 验证矩阵

| 关注点 | 原型或验收用例 | 对应依据 |
| --- | --- | --- |
| 用户掌控交付 | 确认前拦截项目写入，确认后执行，相关风险触发再确认，提交证据后等待用户验收。 | WIL-FR-REQ-002、WIL-FR-REQ-003、WIL-FR-REQ-004 |
| 权限与并发 | 以策略测试替身构造父、子、孙三级授权树，交错测试操作启动和降权。重启并恢复父级权限，后代仍保持降权。 | WIL-FR-PERM-001 至 WIL-FR-PERM-007；首版运行时仍为单 Agent |
| 暂停和消息 | 并行运行可取消和不可取消的样例操作，暂停后禁止新调度。测试恢复时指令排序、撤回和领取锁定。 | WIL-FR-CTRL-001 至 WIL-FR-CTRL-004 |
| 崩溃恢复 | 在派发前、收到工具结果前及提交检查点前终止运行时，重启后核对结果与待处理状态。 | WIL-FR-RUN-001、P-16、P-19 |
| 预览和执行环境 | 验证项目预览只能提交捕获数据。用受控样例分别验证进程跟踪、文件范围、网络授权和凭据环境。 | WIL-IF-002、WIL-NFR-002、P-15、P-21 |
| 语义编辑与引用 | 五种语言分别验证正确跳转和重命名。修改来源版本、制造同名候选、轮转终端及日志，验证原捕获内容和失效提示。 | WIL-FR-IDE-001 至 WIL-FR-IDE-005、WIL-FR-REF-001 至 WIL-FR-REF-003 |
| 多模态和日志 | 用文本、视觉模型分别测试流程图和涂鸦。隐藏时间线后确认必要事件仍记录，日志轮转后确认检查点和引用可用。 | WIL-FR-CANVAS-001、WIL-FR-CANVAS-002、WIL-FR-LOG-001 至 WIL-FR-LOG-003 |
| 自研框架 | 审查原型、测试和产品的运行入口、依赖声明及锁文件。Agent loop、调度、策略和恢复路径均可追踪到 Wil 实现，直接和传递依赖中无第三方 Agent 框架。 | WIL-NFR-007、P-16 |
| 单 Agent 边界 | 使用通用、需求、验收配置分别完成 Run；验证首版不自动创建子 Agent、不发生跨 Agent 委派或团队调度。 | WIL-FR-AGT-001 至 WIL-FR-AGT-003、P-29 |
| 公共扩展协议 | 加载 Office Skills 四种样例并按需读取资源；连接 MCP stdio 和 Streamable HTTP 测试服务器，验证工具、资源、提示模板及权限拦截。 | WIL-FR-EXT-001 至 WIL-FR-EXT-003、P-30、P-31 |
| 风险确认和隐私边界 | 对范围、接口/持久化、安全边界、外部副作用和不可逆改动验证执行前确认；确认常规范围内修改可继续；验证首版不执行敏感内容自动检测。 | WIL-FR-REQ-003、WIL-NFR-006、P-32、P-33 |
| Session、画布与焦点 | 归档后恢复原 Session 标识且不改变 Task/Run 状态；核对事件 Task 标记；验证引用失效手动重绑定、四类节点、向量涂鸦、Agent 流程图提案和时间线权限校验。 | WIL-FR-SES-001、WIL-FR-SES-002、WIL-FR-REF-003、WIL-FR-REF-004、WIL-FR-CANVAS-001 至 WIL-FR-CANVAS-003、WIL-FR-FOCUS-001 至 WIL-FR-FOCUS-003、P-34 至 P-39 |

权限级联模型专项使用三级 Agent 策略测试替身验证；首版产品运行仍限单 Agent，不要求创建 Agent 团队。

## 9. 架构取舍评审

| 取舍 | 内容 | 评审状态 |
| --- | --- | --- |
| A-01 | 采用 Code OSS 工作台、独立 Agent 运行时、独立执行器及独立预览的进程边界。IPC 消息使用版本、任务和请求标识，重连时以快照及游标同步。 | 已批准 |
| A-02 | 区分任务控制状态、可定制任务阶段和单次操作状态。默认阶段顺序不是强制顺序；用户可直接修改阶段，Agent 可在已批准基线内修改并留版本记录，影响需求或验收门槛的修改须请求确认。操作失败按尝试记录，返工创建工作流修订，已验收交付后的新增工作创建关联任务。 | 已批准 |
| A-03 | SQLite 单写入者。关键恢复记录与环形日志分开，引用及验收附件独立保留。 | 已批准 |
| A-04 | 权限控制以执行器实际能施加的约束为上限，受限模式下无法提供所需隔离时阻止启动。Windows 隔离机制细节经原型验证后再确定。 | 已批准 |
| A-05 | 首版流程图采用小型语义节点集合，检索采用基于项目规约与元数据的本地筛选和排序。 | 已批准 |

T-01 至 T-09 的具体依赖版本须经原型互操作和能力验证后锁定。接口消息字段和物理数据模型仍属于待评审设计建议；Session、Agent-Counter 与 Task 的领域边界已按 WIL-SRS-001 定义。

技术预研重点是 Code OSS 的集成与上游维护成本、Windows 隔离边界、独立进程间启动一致性、五语言项目配置覆盖及模型适配的取消能力。具体包版本、SQLite 驱动、进程传输、终端适配组件、浏览器验证工具、附件生命周期参数及指标阈值在后续设计中确定。

## 10. 参考资料

- [Code OSS 与 Visual Studio Code 发行差异](https://github.com/microsoft/vscode/wiki/Differences-between-the-repository-and-Visual-Studio-Code)
- [Electron utilityProcess](https://www.electronjs.org/docs/latest/api/utility-process)
- [Electron WebContentsView](https://www.electronjs.org/docs/latest/api/web-contents-view)
- [Electron 安全指南](https://www.electronjs.org/docs/latest/tutorial/security)
- [xterm.js 项目说明](https://github.com/xtermjs/xterm.js)
- [SQLite Write-Ahead Logging](https://www.sqlite.org/wal.html)
- [SQLite FTS5 与 BM25](https://www.sqlite.org/fts5.html)
- [better-sqlite3 Electron 原生模块兼容性记录](https://github.com/WiseLibs/better-sqlite3/releases/tag/v13.0.0)
- [OpenAI Responses API](https://platform.openai.com/docs/api-reference/responses)
- [Agent Skills 规范](https://agentskills.io/specification)
- [Anthropic Skills 示例仓库](https://github.com/anthropics/skills)
- [MCP 规范 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28)
- [MCP 规范 2025-11-25](https://modelcontextprotocol.io/specification/2025-11-25)
- [Temporal Workflow 执行状态](https://docs.temporal.io/workflow-execution)
- [Temporal Activity 执行状态与生命周期](https://docs.temporal.io/activity-execution)
- [Temporal 工作流消息处理与顺序](https://docs.temporal.io/handling-messages)
- [LSP WorkspaceEdit](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.17/specification/#workspaceEdit)
- [Windows Job Objects](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects)
- [Windows AppContainer 隔离](https://learn.microsoft.com/en-us/windows/win32/secauthz/appcontainer-isolation)

## 修订记录

| 版本 | 日期 | 变更说明 | 状态 |
| --- | --- | --- | --- |
| 0.1 | 2026-12-09 | 形成首版架构初稿，列出进程边界、运行时、权限、恢复及验收方案。 | 初稿 |
| 0.2 | 2026-12-09 | 记录 A-01、A-03、A-04、A-05 获批；细化 A-02 的状态域区分、失败与返工语义及阶段定制选项。 | A-02 待澄清 |
| 0.3 | 2026-12-09 | 记录 A-02 获批，明确任务阶段可定制及系统门槛不可绕过。 | A-01 至 A-05 已批准 |
| 1.0 | 2026-12-09 | 基于已批准决议形成首版架构设计，加入进程边界、状态机、技术选型、模块接口和验证方案。 | 维护者评审中 |
| 1.1 | 2026-12-09 | 标准化架构说明书，补充部署视图、接口位置语义及需求基线、Goal/Todo、审批和检查点等逻辑数据实体；明确待评审设计建议的状态。 | 维护者评审中 |
| 1.2 | 2026-12-09 | 记录维护者批准 T-01 至 T-09，并将任务与会话的领域术语边界列为待澄清事项。 | 技术路线已批准，术语待澄清 |
| 1.3 | 2026-12-09 | 明确 Session 聚合主从 Agent 上下文，Task 在同一 Session 内线性串行，Agent-Counter 作为上下文交互视图；补充 Session、Agent 归属与 Task 顺序的数据关系。 | 后续待澄清并行策略 |
| 1.4 | 2026-12-09 | 明确主 Agent 是不隶属于 Task 的 Session 级协调者；子 Agent 实例同一时刻最多归属一个 Task。Session 内 Task 生命周期是否可重叠待确认。 | 后续说明修正 |
| 1.5 | 2026-12-09 | 记录伪并行模型：不同子 Agent 实例可分别推进多个 Task，主 Agent 负责协调与交付；增加 Task 对共享 Session 事件的引用关系。 | 后续说明修正 |
| 1.6 | 2026-12-09 | 明确 Task 作为上下文切分标记，不持有上下文；主 Agent 保留 Session 级构思上下文，子 Agent 因单个 Task 激活。 | 依据维护者说明更新 |
| 1.7 | 2026-12-10 | 纳入单 Agent 首版边界、Agent Skills/MCP 公共协议、风险确认分类及敏感内容功能延期；同步 Session/Task 上下文术语。 | P-29 至 P-33 已批准 |
| 1.8 | 2026-12-10 | 收敛 Session 归档恢复、Task 上下文事件标记、流程图/涂鸦模型与 Agent 图提案、事件驱动焦点规则。 | P-34 至 P-36 已批准 |
| 1.9 | 2026-12-10 | 固化引用失效重绑定、独立批注排除、焦点时间线展开内容和权限校验。 | P-37 至 P-39 已批准 |
