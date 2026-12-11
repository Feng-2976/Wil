# Wil 首版详细设计说明书

| 文档属性 | 内容 |
| --- | --- |
| 文档编号 | WIL-DD-001 |
| 版本 | 0.3 |
| 状态 | 详细设计基线，自审完成；实现验证项见第 10 节 |
| 适用范围 | Windows 首个可用版本 |
| 更新日期 | 2026-12-10 |

## 1. 依据与设计边界

本文细化 [WIL-SRS-001 2.6](../specs/wil-v1-software-requirements-specification.md)、[WIL-ARCH-001 1.9](wil-v1-architecture-design.md) 与 [WIL-DEC-001 1.3](../decisions/wil-v1-scope-technology-governance-proposal.md)。首版采用单 Agent 执行验证，每个活动 Run 绑定一个 Agent 实例。通用 Agent、需求 Agent 和验收 Agent 是用户可分别选择的职责配置，不组成自动委派团队。

所有 Agent loop、上下文组装、任务编排、工具调度、权限与恢复逻辑均由 Wil 实现。SQLite、Electron、Code OSS、LSP、MCP SDK 和模型 SDK 只承担各自的存储、桌面、语言服务、协议传输或 API 绑定职责，不接管 Agent 执行控制。

模型提供方凭据仅经独立凭据接口提供给 Model Adapter，不进入 Prompt、ContextEvent、Artifact、普通环境变量或 Executor 子进程。MCP OAuth 凭据采用相同隔离原则。首版不实现敏感内容自动检测，因此用户明确发送到模型的内容仍按其选择的模型提供方处理。

本文将已批准要求标为“基线”，将具体实现形状标为“设计建议”。Schema 迁移工具、运行时校验库、MCP SDK 版本、模型事件落盘策略和性能目标须经原型验证后锁定，不作为已批准决议。

## 2. 核心领域模型

### 2.1 实体职责

| 实体 | 职责 | 首版约束 |
| --- | --- | --- |
| Session | 持久化连续交互及其上下文事件，提供恢复边界。 | 新 Session 不继承旧 Session 内容。归档只改变列表可见状态。 |
| AgentInstance | Session 中一个具体 Agent 上下文流及运行身份。 | 首版每个 Run 只绑定一个实例。未来的 parent/child 关系保留字段。 |
| Agent-Counter | 与 Session 上下文交互的多模态工作区视图。 | 绑定 `sessionId`，可选聚焦 `agentInstanceId`；它不是 Agent、Session 或上下文存储实体。 |
| Task | 用户委派工作的交付生命周期、需求基线和工作流状态。 | 不拥有、不复制上下文。其 `taskId` 只是对相关事件流片段的可选标记。 |
| Run | Agent 在 Task 或 Session 交互中的一次执行尝试。 | Task 执行 Run 必须绑定一个 Agent 实例；Run 重试使用新 ID 并关联前次 Run。 |
| Operation | 一次模型或工具请求的逻辑操作。 | 工具重试创建新的 Attempt，不复用执行结果未知的副作用请求。 |
| Attempt | Operation 的单次启动、执行和终态记录。 | 记录执行器确认、权限快照和结果状态。 |
| ContextEvent | Session/Agent 上下文中的一条不可变事件。 | 事件正文存一次，`taskId` 可空。Task 标签不代表 Agent 隶属或内容所有权。 |
| ContextReference | 指向捕获快照及来源定位的引用。 | 归属 Session 或 Agent 上下文，可带可选 Task 标记。 |
| Artifact | 截图、图片、涂鸦、命令大输出和验收附件等大对象。 | 数据库只存索引、哈希、MIME、长度和相对路径。 |

### 2.2 关系与基数

```mermaid
erDiagram
    SESSION ||--o{ AGENT_INSTANCE : contains
    SESSION ||--o{ TASK : sequences
    SESSION ||--o{ CONTEXT_EVENT : records
    SESSION ||--o{ CONTEXT_REFERENCE : owns
    AGENT_INSTANCE ||--o{ RUN : executes
    AGENT_INSTANCE ||--o{ CONTEXT_EVENT : emits
    TASK ||--o{ RUN : tracks
    TASK ||--o{ TASK_CONTEXT_MARK : scopes
    CONTEXT_EVENT ||--o{ TASK_CONTEXT_MARK : marked_by
    RUN ||--o{ OPERATION : creates
    OPERATION ||--o{ ATTEMPT : retries
    ATTEMPT ||--|| PERMISSION_SNAPSHOT : uses
    TASK ||--o{ REQUIREMENT_REVISION : versions
    TASK ||--o{ WORKFLOW_REVISION : configures
    TASK ||--o{ EVIDENCE : verifies
    CONTEXT_EVENT ||--o{ CONTEXT_REFERENCE : points_to
    ARTIFACT ||--o{ CONTEXT_REFERENCE : snapshots
    ARTIFACT ||--o{ EVIDENCE : supports
```

首版由用户选定的单个 Agent 配置执行 Task，不自动创建 Agent 团队。目标架构的主 Agent 仅负责 Session 级协调，不隶属于 Task；每个子 Agent 实例同一时刻最多隶属于一个 Task，不同子 Agent 可分别推进不同 Task。Session 内 Task 的 `sequenceNumber` 表示创建顺序，不构成全局互斥锁。

### 2.3 逻辑 Schema 建议

下表以逻辑字段描述持久化契约，不规定 SQLite 最终列类型或迁移实现。所有时间使用 UTC ISO-8601，所有外部载荷须经运行时 Schema 校验。

| 表 | 主字段 | 约束与索引 |
| --- | --- | --- |
| `session` | `session_id`、`root_agent_instance_id`、`status`、`revision`、`created_at`、`updated_at`、`archived_at`、`last_event_sequence` | `status` 为 `active` 或 `archived`；恢复沿用原 ID。归档不更新 Task/Run 状态。 |
| `agent_instance` | `agent_instance_id`、`session_id`、`parent_agent_instance_id`、`role_profile_id`、`lifecycle_state`、`permission_revision` | 外键指向唯一 Session；parent 可空；首版每个 Run 恰绑定一个 Agent 实例。 |
| `task` | `task_id`、`session_id`、`sequence_number`、`control_state`、`revision`、`active_requirement_revision_id`、`workflow_revision_id`、`created_at`、`completed_at` | `(session_id, sequence_number)` 唯一；不包含上下文正文、引用快照或事件副本。 |
| `run` | `run_id`、`session_id`、`task_id?`、`agent_instance_id`、`status`、`attempt_number`、`based_on_run_id?`、`started_at`、`ended_at` | Task Run 的 `task_id` 必填；Session-only 对话 Run 可为空。首版一个 Run 一个 Agent。 |
| `context_event` | `event_id`、`session_id`、`sequence`、`agent_instance_id?`、`run_id?`、`task_id?`、`event_type`、`source`、`occurred_at`、`payload_json?`、`artifact_id?` | `(session_id, sequence)`、`(session_id, event_id)` 唯一；`task_id` 仅表示事件产生时的 Task 归属；事件正文或大产物只存一次。 |
| `task_context_mark` | `session_id`、`task_id`、`event_id`、`marked_at`、`marked_by` | 唯一键为 `(task_id, event_id)`；对 Task 与事件建立同 Session 复合外键；只表达明确建立的范围关联，不复制事件正文。 |
| `task_agent_assignment` | `assignment_id`、`task_id`、`agent_instance_id`、`assigned_at`、`released_at?` | 目标团队模型；首版不创建委派关系。有效归属按 Agent 实例施加唯一约束。 |
| `requirement_revision` | `requirement_revision_id`、`task_id`、`revision_number`、`status`、`content_json`、`content_hash`、`created_by`、`approved_at?` | `(task_id, revision_number)` 唯一；批准绑定精确修订和哈希。 |
| `workflow_revision` | `workflow_revision_id`、`task_id`、`based_on_revision_id?`、`revision_number`、`definition_json`、`change_reason` | 系统硬门槛不进入可编辑阶段列表；修订不覆盖历史版本。 |
| `user_instruction` | `instruction_id`、`task_id`、`queue_position`、`content_revision`、`content`、`state`、`claimed_by_run_id?` | 同一 Task 队列位置唯一；领取、锁定和版本更新使用短事务。 |
| `goal_revision` / `todo_item` | 任务 ID、版本、内容、顺序、状态 | Todo 保持有序可编辑列表，不引入首版 Todo 状态机。 |
| `permission_grant` | `grant_id`、`agent_instance_id`、`parent_grant_id?`、`revision`、`capabilities_json`、`resource_scope_json`、`changed_by` | 每次升级、降级和级联收回均留事件；父级恢复不自动恢复后代。 |
| `permission_snapshot` | `snapshot_id`、`agent_instance_id`、`permission_revision`、`effective_scope_json`、`captured_at` | 工具启动提交时生成且不可变；受权限控制的 Attempt 唯一引用该快照。 |
| `approval` | `approval_id`、`session_id`、`task_id?`、`approval_type`、`subject_id`、`scope_hash`、`decision`、`resolved_by`、`resolved_at` | 仅对摘要中的操作、目标和范围有效，不扩展通用权限。 |
| `operation` / `attempt` | Operation ID、Run ID、工具名、side-effect class；Attempt ID、序号、执行器状态、结果摘要 | Operation 与 Attempt 分表；启动不确定时不自动重放副作用。 |
| `context_reference` | `reference_id`、`session_id`、`agent_instance_id?`、`task_id?`、`snapshot_artifact_id`、`locator_json`、`locator_state` | Snapshot 不可变；状态为 `valid`、`stale`、`ambiguous`、`deleted` 或 `snapshot_only`。 |
| `canvas_revision` | `canvas_revision_id`、`session_id`、`agent_instance_id`、`task_id?`、`schema_version`、`document_json`、`revision` | 只保存版本化节点、边、向量笔迹与 Artifact 引用；新提案不覆盖用户现有修订。 |
| `evidence` | `evidence_id`、`task_id`、`requirement_revision_id`、`workspace_revision_id`、`artifact_id?`、`result_state` | 需求、工作区修订和实际运行可追溯；代码变化使证据失效时标记需复核。 |
| `artifact` | `artifact_id`、`relative_path`、`sha256`、`mime_type`、`byte_length`、`retention_class` | 文件先临时写入并校验哈希，再原子发布并登记；数据库不存本机绝对路径。 |

**实现约束**对每个 Session 的事件以单写者事务分配递增序号；事件正文可为空，大文本或多模态内容放入 Artifact。数据库采用参数化查询；不把 JSON 字段直接拼成 SQL。`task_context_mark` 通过包含 `session_id` 的复合外键阻止跨 Session 关联。活动中的 `task_agent_assignment` 以部分唯一索引约束同一 Agent 同时最多归属一个 Task。物理索引、级联删除策略和 schema migration 版本可采用成熟轻量实现，不单独引入重型抽象。

## 3. 状态与生命周期

### 3.1 Session

Session 创建时分配稳定 ID，建立根 Agent 实例和 Counter 视图。每条用户/Agent 交互、工具活动或上下文引用写入 Session 事件流。新建 Session 不复制旧 Session 内容。恢复时读取 Session 快照和 `last_event_sequence` 后继续订阅。归档只设置 `archived_at` 并从默认列表隐藏，不暂停、结束或删除 Task/Run；恢复归档沿用原 ID 和事件序号。

### 3.2 Task 委派与确认门槛

1. 用户先在 Session 中构思。此时只写 Session/Agent 事件，`task_id` 为空。
2. 用户明确委派，或接受 Agent 的委派提议后，Runtime 用幂等 `requestId` 创建 Task，并写入一条 Task 范围的委派事件作为工作入口。Agent 可将构思整理为该委派说明，但构思阶段的历史事件不会自动进入 Task 上下文；用户或 Agent 明确标记的事件通过 `task_context_mark` 关联，正文保持在原 Session/Agent 事件流中。
3. Agent 澄清并提交需求修订。用户批准确切版本和哈希前，工具策略只允许只读分析及需求编辑。
4. 批准后，按可定制 `WorkflowRevision` 推进实现和验证。Agent 每次读写、工具调用和证据结果写为 Session 事件，可选关联 `task_id`。
5. Agent 提交验收报告后 Task 进入 `awaiting_user_acceptance`。用户要求返工时创建新 WorkflowRevision 并复核受影响证据；用户接受则保存不可变验收快照，Task 进入 `completed`。

需求批准、权限审批和风险确认分别建模，任何一种批准不能代替另两种。Task 阶段不可删除需求确认和最终用户验收门槛。Task 标记只用于界定和检索相关上下文，不建立 Agent 隶属关系，也不意味着把历史对话复制到新 Agent 实例。

### 3.3 状态枚举建议

| 状态域 | 状态 | 转移约束 |
| --- | --- | --- |
| Session | `active`、`archived` | archive/unarchive 仅更新可见性；不驱动 Task/Run 状态。 |
| Task | `clarifying`、`awaiting_requirement_approval`、`active`、`pausing`、`paused`、`awaiting_user_decision`、`awaiting_user_acceptance`、`completed`、`ended` | 完成只能由用户接受交付触发；结束后禁止新 Run。 |
| Operation | `queued`、`dispatching`、`starting`、`running`、`cancel_requested`、`succeeded`、`failed`、`cancelled`、`unknown` | `unknown` 必须先查询或要求用户核实，不能把未知当失败后重跑。 |
| Attempt | `created`、`prepared`、`launch_committed`、`started`、`terminal` | 一次尝试仅有一个终态；恢复操作不复用旧 Attempt。 |
| ContextReference | `valid`、`stale`、`ambiguous`、`deleted`、`snapshot_only` | 失效不更改快照；改绑必须由用户选择候选并记事件。 |

Task 控制状态转移固定如下；工作流阶段是可定制的版本化有向图，不得改变这些控制门槛。

| 当前状态 | 命令或事件 | 下一状态 |
| --- | --- | --- |
| `clarifying` | 提交需求基线 | `awaiting_requirement_approval` |
| `awaiting_requirement_approval` | 用户要求修改 / 用户批准 | `clarifying` / `active` |
| `active` | 用户暂停 / 风险或权限待决 / 提交交付 / 用户结束 | `pausing` / `awaiting_user_decision` / `awaiting_user_acceptance` / `ended` |
| `pausing` | 所有相关操作结束或确认取消 / 用户结束 | `paused` / `ended` |
| `paused` | 用户恢复 / 用户结束 | `active` / `ended` |
| `awaiting_user_decision` | 用户作出决定 / 用户结束 | `active` / `ended` |
| `awaiting_user_acceptance` | 用户要求返工 / 用户接受 / 用户结束 | `active` / `completed` / `ended` |

`task.interrupt` 只中断当前模型响应或工具操作，不改变 Task 控制状态；已有改动保留并记录。`completed` 和 `ended` 为终态。工作流阶段变更创建修订，不重写运行历史。失败可在安全且幂等时建立新 Attempt；副作用结果未知时先核对。

### 3.4 暂停、中断与结束

首版每个 Task 仅有一个 Agent Run。暂停事务先设置 Task `pausing` 和调度屏障，然后向可取消 Operation 请求取消。所有操作确认结束或取消后写检查点并转为 `paused`。不支持取消的操作继续运行时保持 `pausing`，显示操作身份和最新可靠状态，不强制终止、不回滚。用户可改选中断当前响应，或结束任务并保留未决状态。断连后状态未知的操作在恢复时通过 Executor `query` 核对。

恢复按以下顺序执行：恢复 Run/Task 快照，核对 `unknown` Operation 与工作区版本，读取最新已批准需求和待处理指令，重新构建上下文，再解除调度屏障。待处理指令在领取前允许编辑、排序和撤回；领取与锁定在同一事务提交。

## 4. Agent Loop 与上下文组装

### 4.1 Loop 轮次

1. Runtime 载入 Session、Task、Run、当前需求修订和暂停/结束状态。
2. 检查当前队列中是否有用户高优先级指令、风险确认或需求基线变化。
3. Context Builder 按来源和版本组装 Prompt，并记录所选事件 ID、Skill ID、引用快照和预算裁剪摘要。
4. Model Adapter 发起一轮请求并流式投影响应；模型只能产生消息或结构化 ToolRequest。
5. Schema Validator 校验 ToolRequest。Policy Engine 先判断需求门槛和当前授权，再执行 P-32 风险分级。
6. 需确认的请求持久化 Approval 后停止该操作；允许的请求生成 Operation/Attempt，并经 Tool Dispatcher 执行。
7. 结果、Artifact、ContextEvent 和 Task 状态变化在一次数据库事务中提交；外部副作用不在数据库事务中执行。
8. 无工具请求时，Agent 产出需求、总结或证据报告；交付进入待用户验收，不直接完成 Task。

首版逐个执行同一 Run 中的工具请求，按模型返回顺序保序。工具级并行调度留给原型测量后评审。该限序是减少首版状态竞争的实现建议，不更改未来多个 Agent/Task 的伪并行目标。

### 4.2 上下文优先级

| 顺序 | 内容 | 装载规则 |
| --- | --- | --- |
| 1 | Wil 硬性安全规则与 Agent 全局行为约束 | 每轮固定注入，不可被 Skill 覆盖。 |
| 2 | 仓库 `AGENTS.md` 和适用的已批准规约 | 根据仓库层级和路径范围读取，保留来源及版本。 |
| 3 | 当前已批准需求基线、Goal、最新 Todo 和工作流阶段 | Task Run 必须使用相同版本；修改后重新核验。 |
| 4 | 当前用户消息和明确 Task 指令 | 保持原始来源及时间顺序。 |
| 5 | 当前 Session/Agent 相关事件、引用快照和画布语义 | Task Run 默认装载 Task 范围的委派事件、当前已批准需求及标记为该 Task 的内容，不检索未标记的构思历史；保留事件 ID，不复制全历史。 |
| 6 | Skill 元数据、激活的 `SKILL.md` 正文及按需参考资源 | 元数据目录低成本装载；正文在匹配后装载；资源按正文引用读取。Skill 不得更改权限策略。 |
| 7 | 最近操作、焦点和证据摘要 | 截断时先裁剪低优先级旧摘要，记录被省略的事件范围。 |

Context Package 是单轮推理的可重建输入，不作为 Task 的上下文副本持久化。Task Run 的标记内容通过 `task_context_mark` 查询原事件，且仅限同一 Session；委派前构思历史不因 Session 归属而自动注入。审计记录保存被选中的 ID、内容哈希和版本，不默认存储模型完整隐含推理。新 Session 不跨 Session 检索历史，除非用户显式创建引用。

## 5. 工具权限和风险判定

### 5.1 单次操作授权

有效权限为 Agent 当前授权、父级有效权限、用户/系统上限和 Executor 实际隔离能力的交集。首版没有实际子 Agent 委派，但持久化授权模型保留父级约束以供权限策略测试替身验证。Agent 不能自行升级授权。

每个受权限控制的工具 Operation 启动前按工具声明计算资源范围，例如文件相对路径、命令类型、域名、MCP server/tool ID。权限快照在 `launch.commit` 提交时冻结并关联 Attempt。权限变化与启动提交经 Runtime 单写入队列排序：`launch.commit` 先提交的操作沿用快照直至该次交互结束；权限变化先提交时，待启动操作必须按新授权重新计算或拒绝。模型生成请求自身不授予工具能力，也不适用工具权限快照。

### 5.2 权限审批与风险确认

| 检查 | 条件 | 结果 |
| --- | --- | --- |
| Task 门槛 | 需求未获用户批准、Task 已暂停/结束、等待另一项确认 | 拒绝或等待；不得派发写入操作。 |
| 权限策略 | 工具超出 Agent 有效能力或资源范围 | 进入权限审批；批准仅覆盖审批摘要中的操作和资源，仍受用户/系统上限限制。 |
| 风险策略 | 操作属于 P-32 必须请示类别 | 保存具体风险确认请求；用户明确确认后只对该计划/修订生效。 |
| 执行隔离 | Executor 无法执行被要求的资源限制 | 拒绝启动并报告隔离能力不足。 |

同一操作可能同时触发权限审批与风险确认，需分别满足后才能启动。内置风险分类与权限策略不得由 MCP 描述或 Skill frontmatter 覆盖。

### 5.3 操作登记与重放

执行顺序固定为：写入 Operation 意图及 Attempt -> 确认策略 -> Executor `prepare` -> Runtime 串行复核当前权限修订和 Task 状态 -> 提交带权限快照的 `launch.commit` -> Executor 启动 -> 写入结果事件和产物索引。`launch.commit` 是操作获准启动的线性化点。权限变更和启动提交由同一 Runtime 命令队列排序，变更先提交时，旧权限快照不能启动；启动先提交时，该次操作沿用快照直至终止。Executor 在 prepare 阶段不得产生外部副作用。SQLite 事务不跨越网络请求、模型等待、进程运行或大附件流。提交后进程状态未知时，Runtime 先 query；无法确认则记录 `unknown` 并保持待核对，不自动重复副作用操作。

## 6. 模块接口

### 6.1 Workbench 与 Runtime 消息

命令信封沿用架构稿的版本化协议，Session 交互命令始终需要 `sessionId`，Task 相关命令可带 `taskId` 和 expected revisions。`requestId` 是幂等键。消息边界先做 Schema 校验，再执行业务授权；不认识的协议主版本拒绝，兼容的小版本按显式迁移策略处理。

事件信封至少包含 `eventId`、`sessionId`、Session 内单调递增 `sequence`、时间、`source`、事件类型。`taskId`、`agentInstanceId`、`runId`、`operationId` 和 Artifact 可选。事件与状态变化同一 SQLite 事务提交后才发送给 UI。UI 通过 `(sessionId, sequence)` 续传，游标过期时先取快照再接事件流。

核心命令分组如下：

| 领域 | 命令 |
| --- | --- |
| Session | `session.create`、`session.resume`、`session.archive`、`session.unarchive` |
| Task/需求 | `task.create`、`requirement.submit`、`requirement.approve`、`phase.revise`、`delivery.accept` |
| 控制 | `task.pause`、`task.resume`、`task.interrupt`、`task.end` |
| 指令 | `instruction.enqueue`、`instruction.update`、`instruction.reorder`、`instruction.withdraw` |
| 授权/确认 | `permission.change`、`approval.resolve`、`risk.resolve` |
| 上下文 | `reference.capture`、`reference.rebind`、`task.context.mark`、`task.context.unmark`、`canvas.commit`、`skill.configure`、`mcp.configure` |

### 6.2 Tool Dispatcher 与 Executor

`ToolRequest` 包含稳定的工具名、结构化参数、Task/Run 关联、资源范围提示和预期副作用等级。模型不得提交执行器进程路径、权限快照或任意可信 shell IPC。Shell 工具通过 Wil 注册的命令接口创建；最终路径规范化和资源限制在 Executor 启动边界复核。

Executor Named Pipe 消息使用版本、`operationId`、`attemptId` 和命令类型。`prepare` 校验工作目录、可执行描述、参数、环境策略 ID、超时和资源范围，但不启动进程；`launch.commit` 携带不可变授权快照和一次性提交 ID。Executor 按提交 ID 幂等处理，`prepared` 或 `accepted` 均不代表进程已启动。收到真实启动确认后才进入 `started`。`cancel` 返回 requested/confirmed/unknown，未确认取消不得标为已取消。输出按分块 Artifact 保存，事件保留序号、流类型、字节数、哈希和截断标志。

### 6.3 Workspace 与 LSP

`WorkspacePort` 提供 `read(uri, version)`、`resolveSymbol(query)` 和 `applyWorkspaceEdit(edit, expectedVersions)`。范围使用 0 起始行与 UTF-16 字符索引，LSP 适配器负责位置编码转换。跨文件编辑整组 compare-and-swap，任意目标版本冲突则不应用部分编辑，返回冲突清单。Agent 产生差异先写入编辑缓冲区/工作区事务，再形成可审阅变更。

### 6.4 Skill 和 MCP

Skill Registry 接受用户明确配置的目录，不运行集中式市集服务。发现只解析名称和描述；激活时加载 `SKILL.md` 正文，资源路径规范化后限制在 Skill 根目录内。`allowed-tools` 作为外部元数据展示或记录，不授予权限。脚本只能通过工具注册表和常规审批启动。

MCP Adapter 实现 P-31 指定版本及兼容路径，首版核心能力为 `tools/list` / `tools/call`、`resources/list` / `resources/read`、`prompts/list` / `prompts/get`。stdio 子进程和 Streamable HTTP 远端连接分别配置。远程 OAuth 凭据经系统安全凭据存储；不得写入 SQLite、Skill 目录、Task 日志或普通环境快照。服务器返回内容标明来源，不直接执行其建议。

## 7. 存储事务和故障恢复

### 7.1 原子事务边界

| 操作 | 单事务写入 |
| --- | --- |
| 新建 Task | Task、Task 范围的委派事件、初始需求草稿、Session 序号事件、初始工作流修订。 |
| 标记 Task 上下文 | `task_context_mark` 关联、Task revision、Session 序号事件；不改写原 `context_event` 正文。 |
| 批准需求 | 精确需求修订状态、批准者/时间、Task revision、ContextEvent。 |
| 领取指令 | 队列顺序、指令版本、claimed 状态、Run 关联及事件。 |
| 启动工具 | Operation、Attempt、幂等 requestId、dispatching 事件；launch commit 时另行写入权限快照、权限修订及提交 ID。 |
| 完成工具 | Attempt 终态、Artifact 索引、操作事件、Task revision 和焦点投影输入。 |
| 接受交付 | 用户验收版本、证据集合哈希、Task completed 状态、不可变接受事件。 |

事务中不等待模型、Executor、网络或大文件写入。Artifact 先写临时文件，完成长度/哈希校验后原子替换，再提交数据库索引；崩溃遗留临时文件由启动清理器按“未被引用且超过安全时限”回收。

### 7.2 启动恢复

1. Runtime 获取数据目录单实例锁并检查 SQLite/WAL 完整性。
2. 载入 Session/Task/Run 快照和最后 Event sequence。
3. 对所有 `dispatching`、`starting` 或 `running` Operation 向 Executor 查询；结果未知的副作用操作进入待核对。
4. 校验 Artifact 哈希；损坏或缺失时将关联引用/证据标为不可用，不伪造内容。
5. 若 Task 处于 `pausing`，继续恢复其暂停屏障；若上次 Task 为活动态，则恢复为等待用户或可继续状态的规则需由原型安全验证确认，不自动重放操作。
6. 发布恢复完成事件，UI 以快照和 Event 游标重建 Counter、焦点与 Task 状态。

## 8. 用户界面与交互状态

### 8.1 Agent-Counter

Counter 是 Session 交互视图，顶部标示 Session 身份和活动状态；内容流按 AgentInstance 展示来源，Task 作为可选范围标记呈现。用户可切换 Session、聚焦 Agent 上下文、引用编辑器/网页/终端/日志/图片，并进入画布。Counter 不复制事件正文，也不通过“聚焦”改变 Agent 权限或 Task 归属。

### 8.2 Task 工作区

Task 视图展示目标、需求修订、工作流阶段、Goal/Todo、引用标记、运行状态、操作和证据。Task 只显示其事件标记切片，提供跳转回 Session 原始上下文的入口。交付区明确区分“Agent 已提交”和“用户已接受”。

### 8.3 焦点与时间线

活动卡片默认显示 `eventType`、`source`、对象、时间、运行状态、Task 标记和内容可用性。展开时显示事件创建时捕获的文本/附件预览，不刷新网页、不重读文件、不重放命令。权限变更后再次展开必须重新授权。焦点摘要由最近一个仍活动的 operation 和 Agent 自述状态生成，明确标注两种来源。

### 8.4 引用与画布状态

引用状态区分有效、过期、歧义、来源删除和仅快照。过期时展示快照及候选来源，用户确认前不修改 locator。Canvas 的保存创建新 revision；Agent 提案采用独立 revision，用户接受或编辑后才成为当前 revision。独立批注对象不在首版模型中。

## 9. 验收矩阵映射

| 设计区域 | 最低验证 |
| --- | --- |
| Task 门槛 | 未批准需求时对写文件、运行命令、MCP 工具调用分别拦截。 |
| Task 上下文范围 | 新建 Task 不自动带入构思历史；显式标记后可从同 Session 原事件定位内容，正文只存一份；未标记的构思事件不进入 Task 检索结果，跨 Session 标记被存储约束拒绝。 |
| 权限与启动竞态 | 交错提交权限降级与 `launch.commit`，验证先提交者决定该 Attempt 能否按对应修订启动；启动提交前发生降级时不得以旧快照启动。 |
| IPC 幂等 | 重放同一 requestId 不创建重复 Task、Approval 或外部操作。 |
| Event 恢复 | 多窗口断连后按 Session sequence 续传；游标过期走快照；taskId 可空。 |
| 上下文预算 | Skill metadata 先于正文；只加载激活 Skill 所需资源；裁剪日志内容但保留来源 ID。 |
| 权限级联 | 三级权限树使用策略测试替身验证级联降权和历史权限快照；产品 Run 仍单 Agent。 |
| MCP/Skill | P-31 两个协议版本、两种传输和 Office Skills 四项样例；越权声明不能授予权限。 |
| 引用重绑定 | 文件版本变化、DOM 候选歧义、来源删除时保留快照，只有用户操作能改 locator。 |
| Session 生命周期 | 归档再恢复保留 ID、事件序号和 Task 状态；新 Session 无旧事件注入。 |
| Pause/recovery | 不可取消工具维持 pausing；进程断连时标 unknown，不重放副作用；恢复后先核验。 |

## 10. 实现前验证项

以下不阻止详细设计，但在对应代码实现前须通过原型或实现评审：

1. SQLite 驱动、迁移工具、备份/恢复方案和 SQLite 单写入锁行为。
2. Runtime/Workbench IPC 的 JSON Schema 校验库和协议兼容策略。
3. 当前 MCP SDK 对 `2026-07-28` 与 `2025-11-25` 的实际支持、HTTP OAuth 回调及凭据库接入。
4. Code OSS 工作区编辑缓冲区与磁盘版本的一致性，以及多文件编辑原子呈现能力。
5. Windows Job Object/ConPTY 的取消确认、子进程退出及断连恢复能力。
6. 图片/日志 Artifact 配额、清理生命周期、备份策略和加密选项。
7. 具体 UI 布局、无障碍键盘操作和至少十次同类任务的效能基线。

## 修订记录

| 版本 | 日期 | 变更说明 | 状态 |
| --- | --- | --- | --- |
| 0.1 | 2026-12-10 | 基于 WIL-SRS-001、WIL-ARCH-001 和 WIL-DEC-001 形成首版领域 Schema、状态转移、Runtime 接口、事务恢复与 UI 交互初稿。 | 维护者评审中 |
| 0.2 | 2026-12-10 | 澄清首版单 Agent 与目标主从 Agent 边界；将 Task 上下文标记建模为独立关联，禁止默认纳入委派前构思历史。 | 自审中 |
| 0.3 | 2026-12-10 | 自审收敛任务控制转移、同 Session 上下文外键与权限降级/启动的线性化协议；明确轻量实现边界和原型验证项。 | 详细设计基线 |
