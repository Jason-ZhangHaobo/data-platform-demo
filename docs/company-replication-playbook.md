# 将“Agent原生数据中台”复刻到成熟企业平台

版本 1.3 · 2026-11-26。用于将数舵 V2 的任务流程、证据和验收方法接入已有企业平台。

本手册只使用虚构证券案例和通用系统代号，不包含公司截图、地址、账号、架构细节或数据。

## 用虚构持仓复刻财富顾问报表

先完成一个可以当场演示的任务。财富顾问需要查看 **2026-09-10** 的客户资产，并向两位客户分别交付报表。GitHub Actions 在一次性环境中检出选定提交，自行建立 MySQL 测试库、生成运行编号、启动 Spark。工程师从运行页下载第二个发布批次的两份客户 CSV，产品经理用下表验收。[运行及下载步骤](v2-quickstart.md#从干净检出生成两份客户报表)

| 里程碑 | Codex 与研发在复刻中执行 | 产品经理或业务负责人核对 | 这一步留下的产物及作用 |
| --- | --- | --- | --- |
| 固定输入 | 从 MySQL 全量同步两笔持仓，再更新源表并做增量同步 | 原批市值 1,500.00 元，更新后为 1,900.00 元；本次取原批次 | 同步回执、字段精度和快照摘要，使旧业务日可以复算 |
| 开发与调试 | Agent 取得登记字段，由合成生成器给出参考 SQL；Spark 执行并运行五组独立断言 | 现金按客户独立汇总；证券代码按客户去重 | SQL 版本、开发运行和断言结果，定位金额差异 |
| 交付与调度 | 生成八文件并实际演练主 SQL、测试 SQL；在测试项目中分别记录文件审阅和双批发布同意 | 代码、测试、部署清单和被冻结的业务日相符；公司试点由实际审阅人批准确切包 | 发布版本、两个定时批次及各自的监控事件，可以按原请求恢复 |
| 接口消费 | 各批发布两个 DAPI 和一个组合 XAPI，通过两个临时应用分别调用、分页核对并撤销 | 每批 15 次独立 HTTP 请求覆盖金额、版本、权限和撤销结果 | 同一批次的接口版本、调用日志和撤销状态，供外部系统接入时对账 |
| 报表交付 | 为两批分别创建报表，复用第二批已核验运行，按客户导出 | 每份 CSV 只出现一位脱敏客户；两份文件都能查到同一发布批次与报表运行 | `customer-001.csv`、`customer-002.csv`，可直接打开核对业务价值 |

可用下表核对两份 CSV 的五项指标。

| 客户 | 总资产 | 持仓市值 | 证券数量 | 资产类别分布 | 行业分布 |
| --- | ---: | ---: | ---: | --- | --- |
| CLI***001 | 1,300.00 元 | 1,000.00 元 | 1 只 | 股票 100% | 金融 100% |
| CLI***002 | 700.00 元 | 500.00 元 | 1 只 | 债券 100% | 公共事业 100% |

现金分别为 300.00 元和 200.00 元，只计入各自的总资产。每个百分比的分母是该客户当日持仓市值。CI 使用真实 MySQL、真实 Spark、固定参考 SQL 的合成生成器，以及隔离库中的虚构审阅和批准。真实模型的自主完成率、公网性能和生产审批应在各自环境另行实测。[报表口径与原批次来源](published-report-creation.md#从-mysql-持仓发布批次生成客户资产分析)

迁入成熟平台时，数据开发负责人对接已有连接器、计算与调度 API，给出与本案例任务、版本、包和批次一一对应的标识。审批负责人把文件审阅和发布同意分别绑定到确切版本，服务负责人把调用记录绑定到接口版本与批次。产品经理保留同一套独立金额和范围断言，用业务方实际操作的耗时、返工及人工接管记录评估试点。

### 演示一次需要业务判断的需求

向 Agent 请求「计算当日股票持仓及现金，并给出年化波动率」。在只有单日快照的试点数据上，产品经理先听到缺少日线数据的问题，再决定补充输入或撤回指标。数舵的复刻案例选择撤回波动率。在受邀对话中用原请求编号追踪答复产生的子任务，测试员断开再打开页面，核对问答、代码版本和原包均可找回。发布验收只使用该版本对应的两批监控和授权接口结果。这条有业务答复的链路单独计分。[对话操作与虚构验收结果](live-lifecycle-evaluation.md#在受邀-sql-对话中答复原问题)

## 从空项目复刻真实模型的基金链路

使用全新检出目录、独立虚构项目、Spark 3.5.9 和本机模型。保存检出提交号，按[本机安装步骤](v2-quickstart.md#1-启动)安装依赖和构建。模型服务按[本机模型设置](v2-quickstart.md#使用本机模型验证-sql-开发)配置，端点使用 HTTPS 回环地址。项目在命令退出时关闭。

在空检出运行完整 CI 时，让其中的 `python3` 使用已安装锁定 SQL 解析器的环境。按默认路径完成项目 bootstrap 后，可执行 `PATH="$PWD/.runtime/python/bin:$PATH" npm run ci`。

以权限为 `0600` 的独立 JSON 文件配置 `baseUrl`、`model`、`apiKey`。其中 `baseUrl` 使用该回环模型的 `/v1` 基础地址。填写本机服务的专用令牌，将文件放在检出目录外。另准备模型证书和一个尚不存在的结果目录。以下命令中的三个路径需要替换。

```sh
NODE_EXTRA_CA_CERTS=/path/to/loopback-ca.pem \
SHUDUO_TEST_FUND_MODEL_CONFIG=/path/to/local-model.json \
SHUDUO_TEST_FUND_OUTPUT_DIR=/path/to/new-fund-evidence \
node --test --test-name-pattern='invited fund consumption serves both original batches' \
  test/v2/public-development-journey.test.mjs
```

在 Linux 上同时设置 Java 17 的 `JAVA_HOME`。可以用 `V2_PYTHON` 指定已装好锁定依赖的 Python。结果目录只接受新路径。命令完成后，先确认 `acceptance.json` 已生成，再读验收结果。

| 文件 | 研发或 Codex 核对 | 产品经理核对 |
| --- | --- | --- |
| `acceptance.json` | 原任务、版本、开发和演练批次、同一发布摘要、两个签名调度结果及重启读回 | 真模型生成后由真实 Spark 完成开发、文件演练和两个发布批次 |
| `delivery-package.json` | 八个文件和不可变包摘要。使用现有交付包 CLI 的 `unpack` 核对原摘要 | 同版 SQL、独立断言、调度和部署清单 |
| `fund-exposures.json` | 每批独立的接口版本、调用编号、分页结果和撤销状态 | 每批 DAPI 返回七条敞口，XAPI 按两个组合返回金额与占比。对照同一业务日和未穿透类别 |

测试项目使用合成审阅与本机签名定时事件，Worker 实际执行 Spark，外部调用通过回环 HTTP。正式站还需由责任人审阅确切包，并用正式环境的调度、监控和授权消费证据完成验收。

空检出实测用已安装的 Java、Python 和 Qwen3.5-4B 运行该案例。业务验证约 93 秒，覆盖开发、文件演练及两个发布批次的四次实际 Spark 和十二次分页成功调用。三份产物已离线核对。[实测记录](acceptance.md#从空检出复刻基金开发与消费)

## 一、先明确复刻的对象

值得复刻的不是“做一个聊天框”，而是以下闭环：

> 用户意图 → 受治理上下文 → Agent计划 → 代码/配置Diff → 隔离执行 → 独立断言 → 版本包 → 审批 → 发布/调度 → 监控/恢复 → DAPI/XAPI授权消费 → 反馈评测

经典中台仍是能力底座。Agent、GUI、CLI和MCP调用同一套版本化API；权限、数据口径、版本和运行证据不会因为入口改变而改变。

公司已有成熟平台时，优先复用已有数据源、计算引擎、调度、元数据、审批、安全和监控。数舵V2提供产品模式、接口契约、验收方法和参考实现，不建议把本机SQLite或样例调度器迁入生产。

## 二、参考架构映射

| 数舵V2概念 | 企业平台应映射到 | 复刻重点 |
|---|---|---|
| Project/Context | 工作空间、项目、环境、数据域 | 每次Agent任务固定项目、环境和业务日期 |
| Auth/Role | 企业SSO、IAM、项目成员、数据权限 | Agent使用发起人的身份，不拥有隐形超级权限 |
| Asset/Metric/Standard/Contract | 元数据目录、指标平台、标准与契约中心 | 给Agent可引用的稳定ID、版本和责任人 |
| CodeRevision | 现有SQL/脚本节点和Git版本 | 模型修改以Diff呈现，旧验证随代码变化失效 |
| ExecutionRun | Hive/Spark/Flink/SQL执行引擎 | 隔离、限时、限资源，保存引擎错误和结果摘要 |
| DeliveryPackage | 调度DAG、参数、资源、部署清单 | 同一摘要绑定代码、测试、日历、依赖和目标环境 |
| Approval/Release | 现有审批、发布中心、调度平台 | 批准精确版本；变更后必须重新审阅 |
| Quality/Security | 质量平台、数据安全、脱敏和审计 | 质量可阻断发布；Agent继承行列权限 |
| DAPI/XAPI | 数据服务/API网关/应用授权 | 参数、版本、Scope、限流、日志和消费血缘同源 |
| Operations | 日志、指标、Trace、告警和工单 | 诊断引用真实证据，确认不等于恢复 |
| AgentTask/Trace/Evaluation | 企业模型网关、Agent编排与评测平台 | 记录每步工具、模型、Token、批准、失败和反馈 |

## 三、两条协作路线

### 数据产品经理路线

1. 选择高频、痛点强、结果可断言的证券任务，不先追求覆盖所有模块。
2. 固化业务口径、输入/输出契约、权限边界、交易日规则和失败标准。
3. 盘点公司现有API、元数据ID、审批、调度和监控接口；标记缺口和负责人。
4. 审阅Agent计划、代码Diff、测试证据和发布摘要；不代替Agent写关键产物。
5. 组织工程师完成同任务手工/Agent对照，收集耗时、点击数、返工、正确率和信任反馈。
6. 根据失败类型排序迭代：上下文缺失、工具缺失、模型错误、执行错误、权限拒绝、体验问题分别处理。
7. 只把有证据的能力带入公司试点；形成培训、制度和推广范围。

### Codex/研发实现路线

1. 把现有平台原子能力封装为版本化API，先补幂等、错误结构、权限和审计。
2. 建立只读上下文工具，再建立草稿/执行/发布等有风险工具；为每类工具定义批准策略。
3. 实现任务状态机和持久化Trace，页面关闭后任务仍可恢复。
4. 将聊天意图、全局任务面板与代码编辑器Diff连通，允许用户随时接管。
5. 建立真实执行和独立断言，不让模型自评或HTTP 200充当完成证据。
6. 按模块接入Agent：先人工/API验收经典能力，再开放相同能力给Agent、CLI和MCP。
7. 建立冻结评测、成本门、发布门和回滚；每次发布同步代码、接口、文档和证据。

## 四、里程碑与产物

| 里程碑 | 生成物 | 为什么重要 | 验收门槛 |
|---|---|---|---|
| R0 现状基线 | 用户旅程、接口盘点、手工耗时、错误分类、数据边界 | 没有基线就无法证明Agent真的赋能 | 同一任务可重复，指标定义一致 |
| R1 原子能力层 | OpenAPI、CLI、MCP工具、资源ID/版本、错误码、审计 | 让人和Agent使用同一能力，避免两套系统 | API与GUI结果一致，越权失败关闭 |
| R2 代码开发Agent | 上下文包、计划、SQL/Python Diff、运行、测试、修复Trace | 首先解决工程师最高频痛点 | 新数据/新口径能生成新结果；失败可解释 |
| R3 调度发布闭环 | DAG、日历、部署清单、摘要审批、版本、批次、回滚 | 从“写代码助手”升级为真实交付助手 | 发布版本与批准/批次/结果一一对应 |
| R4 数据服务消费 | DAPI/XAPI、OpenAPI、应用Scope、限流、日志 | 证明加工结果能被外部系统实际消费 | 授权应用取得实际结果，撤销立即生效 |
| R5 跨模块治理 | 资产/血缘/质量/安全/报表/运维与Agent | 让智能化进入整个平台而非孤岛 | 每模块人工/API/Agent至少1条真实用例 |
| R6 试点评测 | ≥20完整任务、手工对照、反馈、成本和故障演练 | 决定是否扩大投入 | 完整E2E≥85%，失败/救援不删除 |
| R7 规模化 | SSO、HA/DR、容量、SLA、推广和培训 | 从个人验证变成企业产品 | 安全/运维/成本委员会认可，SLA达标 |

## 五、第一条公司试点旅程

建议仍采用“财富顾问查询客户持仓，理解字段后生成资产分析报表”，因为结果可核验、业务价值直观，又能串联开发与消费：

1. 工程师在项目中选择经授权的账户、持仓和现金表，固定业务日期和字段口径。
2. 描述T+1客户资产需求；Agent引用表/字段/指标/交易日规则并生成计划。
3. 编辑器显示SQL Diff；工程师接受、局部修改或拒绝。
4. Agent在隔离Spark环境运行并读取错误，最多限定次数修复。
5. 独立测试检查客户编号、持仓市值、可用现金、口径内总资产及去重证券数量，尤其防止现金因持仓关联重复累计。仅股票持仓加现金的结果应显示该口径。财富顾问报表使用同一发布对应的冻结持仓明细核对两项分布；单独开发分布 SQL 的场景使用各自的字段契约及断言。
6. 生成DAG、部署清单和测试报告；审批人确认不可变摘要。
7. 发布后由真实调度触发；监控时效、质量、资源和失败信号。
8. 生成持仓报表及DAPI，再由XAPI组合持仓与现金；示例外部系统使用自己的应用身份调用。
9. 保存任务Trace和用户反馈，与工程师手工过程比较。

这一条走通前，不建议同时铺开十个业务场景。走通后按基金组合穿透、适当性标签、行情迟到修正和运营报表逐步扩展。

## 六、API、CLI、MCP的产品要求

API是原子能力和治理契约；GUI、CLI、MCP是不同使用入口，不应重新实现业务规则。

- API：稳定资源模型、版本、幂等、Scope、错误码、异步任务、Webhook/轮询、审计。
- GUI：适合非技术用户和复杂审阅，清楚展示上下文、Diff、证据、风险和下一步。
- CLI：适合工程师脚本、CI/CD和批量操作；秘密从环境/凭证库读取，不进入参数历史。
- MCP：适合Agent发现与调用工具；描述必须包含副作用、权限、是否需要批准和返回证据。

验收不是“命令存在”，而是四个入口命中同一资源ID、同一权限判断、同一版本和同一运行记录。

## 七、Agent安全与信任设计

| 风险级别 | 示例 | 默认策略 |
|---|---|---|
| 只读 | 查表结构、血缘、日志摘要、运行状态 | 可自动执行，仍记录Trace |
| 草稿 | 生成SQL、映射、规则、DAG、DAPI定义 | 可自动生成，必须以Diff供审阅 |
| 受控执行 | 运行测试、读取有限样例、创建临时计算 | 在沙箱和预算内自动或一次批准 |
| 环境变更 | 发布、回滚、授权、审批、启动实时任务 | 绑定摘要并明确批准；不能复用旧批准 |
| 高风险/破坏 | 删除、扩大权限、真实生产写入、大额资源 | 默认禁止或双人审批，不支持模糊长期授权 |

模型只获得完成任务所需的最小上下文。业务行、日志原文、客户信息和公司内部资料默认不发送外部模型；若必须外发，先经过分类、脱敏、用户授权和审计。

## 八、评测方法

每条任务固定需求、输入版本、输出契约、目标环境、最大模型和计算预算及成功断言。记录需求理解、代码、调试与独立核验、调度文件、部署文件、精确版本审阅、发布、监控及授权消费。

核心指标：

- 完整E2E完成率，而非SQL编译率；
- 首个正确结果时间、人工操作数、批准数和返工数；
- 断言正确率、权限拒绝正确率、恢复成功率；
- Token、计算和存储成本；
- 用户接受Diff比例、接管率、信任评分和问题归因。

同一任务的有限修正沿用原案例编号。人工代写关键产物记为救援，阻塞、取消和失败保留。当前 [v3 评测](live-lifecycle-evaluation.md)固定 20 例，完整目标至少 17 例自主完成，每例须核对同一版本的结果与授权调用。[历史本机回放](full-lifecycle-evaluation.md)和本手册的保存证据复核各有独立范围。实际公网验收进度以[当前续接清单](goal-mode-next.md)为准。

### 复现现金变更的两条开发路径

在已准备本机 Spark 3.5.9 的项目目录执行。输出路径使用绝对路径，报告只创建一次。

```sh
node scripts/compare-v2-developer-workflows.mjs --out /absolute/private/cash-comparison.json
```

两条路径使用相同的虚构顾问、业务日、原始失败 SQL 和修正后的 SQL。手工开发依次保存与执行两个版本，然后生成交付包、按文件演练。Agent 使用固定模型响应，收到独立断言错误后自行提交一次修正，接着从原任务准备和演练交付。两边都运行实际 Spark，逐行核对两个客户的结果和五组回归，并校验八个交付文件、原代码、业务输入及测试 SQL 的来源身份。

从第一项提交计时，分别记录首次通过断言和完成文件演练。操作数仅包括脚本代表操作人提交的工作流动作，轮询、阅读和人工编写 SQL 耗时独立留空。先跑手工、再跑 Agent，单次数字会受执行顺序和本机负载影响。模型质量、真人操作效率、受邀发布、消费及自主 E2E 须分别验证。

真实模型对照增加 `--live-local-model`，仍使用同一预写 SQL 基线、错误起点、虚构输入及断言。

```sh
node scripts/compare-v2-developer-workflows.mjs --live-local-model \
  --out /absolute/private/cash-comparison-live.json
```

先启动支持结构化 JSON 输出的本机模型。在已保护的运行环境设置 `V2_MODEL_BASE_URL`、`V2_MODEL`、`DASHSCOPE_API_KEY` 和本机 CA。模型地址须为显式端口的 HTTPS 回环 `/v1`，并校验证书。每次最多三次模型请求，拒绝重定向。两条路径用独立临时项目。成功时对照同一输入、独立断言和结果，允许 SQL 不同。模型终止而未通过时保存操作、尝试及模型用量，退出码为 2。正式计分和云端发布按各自验收执行。

若要比较从需求到可用接口的全程，在同一次试验中用各自的原演练包继续完成两批调度和同样的接口验收。最近一次本机配对的显式操作从 31 次降至 27 次，差异均在开发阶段。模型等待、机器用时和真人主动用时应分开解读。[完整配对实测与复现](holdings-workflow-benchmark.md#同一任务从开发到两批消费的实测)

## 九、90天公司试点建议

时间只是上限，可提前完成：

- 第1—2周：R0基线和接口盘点，冻结第一批5个任务。
- 第3—5周：R1原子API与只读/草稿工具，打通SSO和审计。
- 第6—8周：R2代码Agent真实执行、Diff、修复和独立测试。
- 第9—10周：R3调度发布与监控最小闭环。
- 第11—12周：扩充到20条，做手工对照、故障演练和产品复盘。

如果现有平台API完整，可显著提前；若权限、元数据ID或执行接口缺失，先补底座，不用UI演示掩盖。

## 十、交付和复现入口

### 交接资料

先记录源码提交 SHA、评测契约、案例口径和执行环境，再交接下表材料。SQLite 用于验证站留存。企业侧对应材料由项目成员在现有受控存储和审批系统中保留。

| 材料 | 由谁准备 | 工程师接手后检查 |
|---|---|---|
| 输入快照、输出字段、业务日期、独立预期 | 数据产品经理、数据责任人 | 持仓与现金口径、基金组合粒度、T+1 和金额精度 |
| 平台元数据、查询快照、报表快照 | 执行及数据服务工程师 | 每个案例的 `metadata.sqlite`、`business.sqlite`、`reports.sqlite` 是一致的留存副本，可在受保护目录中只读打开 |
| 案例和消费编号 | 执行及数据服务工程师 | 财富案例保留发布、包摘要、原批次、原报表与运行、DAPI/XAPI 调用编号。基金另保留原准备请求、Agent 任务及报表创建请求 |
| 审阅、恢复和权限记录 | 审阅人、运维与安全人员 | 包摘要、原审批、批次监控、调用授权与撤销、未知结果对应的原编号 |

资料包含标识和业务快照时，按授权在受保护目录交接。原始凭证从企业凭证库分配，复核报告只留必要编号、摘要、计数及归因。保持业务版本、报告及分页调用编号原样，遇到缺项回查原记录。

### 交接公网验收与评测状态

公网试点按案例交接原 V3 检查点、确切审阅摘要、完成回执和两个原批次的独立消费计划与报告。计划和报告都保留原发布、固定接口版本、应用撤销及调用摘要。临时定时器和权限的清理回执单独留存。把授权材料保存在受保护目录，保留受校验的原报告路径。

在仓库根目录用当前源码执行只读核验。设置 `V3_CHECKPOINT` 和 `V3_COMPLETION` 为已交接文件的绝对路径。完成回执尚未生成时使用第一条查看原阶段。

```sh
node bin/shuduo.mjs agent v3-run --checkpoint "$V3_CHECKPOINT"
node bin/shuduo.mjs agent v3-run --checkpoint "$V3_CHECKPOINT" --completion-file "$V3_COMPLETION"
```

记录 `expectedCaseCount`、`verifiedCloudCaseCount`、`cases[].checkpointStage` 和 `score.directAutonomousSuccesses`。两批是同一个案例的执行证据。正式公网匹配成功和全链路直接自主计分分别按评测契约核对。实际首屏和网络验收使用独立浏览器记录。 [正式 V3 复核步骤](live-lifecycle-evaluation.md#核验原案例并查看-20-例续接状态) · [正式浏览器验收](acceptance.md)

### 在新目录走查本机留存证据

使用仓库对应源码和 Node.js 24。只读复核直接打开保存库，可在没有运行中的数舵服务和模型凭证时执行。先把授权提供的两组证据存入独立目录，设置 `WEALTH_DIR`、`FUND_DIR` 和尚无同名报告的受保护目录 `ACCEPTANCE_OUT`。命令中的其他变量为交接表所列原编号或 SHA-256。缺少留存库时，先按[本机启动与参考流程](v2-quickstart.md#在空目录复刻并读回证据)准备样例，再按[财富管理原生集成](local-real-spark-service-integration.md)或[基金保存证据复核](acceptance.md#复核已保存的基金-agent-端到端证据)走对应流程。

财富样例也可从洁净检出按[同一文件演练继续发布和消费](v2-quickstart.md#从本机文件演练继续到发布与消费)生成留存材料。先通过本机参考 SQL 与演练读回，再沿同包执行两个本机调度批次。在 `.v2-artifacts/reference-wealth-release.json` 读取 `ids.release`、`packageDigest`、`batches[0].id`、`ids.report`、`ids.reportRun`、`calls.dapi` 和 `calls.xapi`。停止服务后用 SQLite 备份接口导出三份无 WAL 依赖的完整副本。源文件依次为 `.data/v2-platform.sqlite`、`.data/v2-business-services.sqlite`、`.data/v2-reports.sqlite`，交接名为 `metadata.sqlite`、`business.sqlite`、`reports.sqlite`。下方命令对照原发布、两批监控和同批报表，缺失任何一组分页时不通过。

使用本机样例时，可在停止服务后的洁净检出目录运行下列命令。目标必须为尚不存在的新目录。

```sh
export WEALTH_DIR="$PWD/.v2-artifacts/wealth-handoff"
(
  umask 077
  node --input-type=module <<'NODE'
import { backup, DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
const target = process.env.WEALTH_DIR;
mkdirSync(target, { mode: 0o700 });
for (const [source, name] of [['platform', 'metadata'], ['business-services', 'business'], ['reports', 'reports']]) {
  const db = new DatabaseSync('.data/v2-' + source + '.sqlite', { readOnly: true });
  try { await backup(db, join(target, name + '.sqlite')); }
  finally { db.close(); }
}
NODE
)
```

在仓库根目录复核财富管理。两个 DAPI 固定版本分别保存两页，XAPI 保存完整查询和两页调用。

```sh
(
  set -euC
  umask 077
  mkdir -p "$ACCEPTANCE_OUT"
  node scripts/verify-saved-wealth-lifecycle.mjs \
    --metadata "$WEALTH_DIR/metadata.sqlite" --business-snapshots "$WEALTH_DIR/business.sqlite" \
    --report-snapshots "$WEALTH_DIR/reports.sqlite" --release-id "$WEALTH_RELEASE_ID" \
    --package-digest "$WEALTH_PACKAGE_DIGEST" --batch-id "$WEALTH_BATCH_ID" \
    --report-id "$WEALTH_REPORT_ID" --run-id "$WEALTH_REPORT_RUN_ID" \
    --dapi-call-id "$WEALTH_DAPI_CALL_1" --dapi-call-id "$WEALTH_DAPI_CALL_2" \
    --dapi-call-id "$WEALTH_DAPI_CALL_3" --dapi-call-id "$WEALTH_DAPI_CALL_4" \
    --xapi-call-id "$WEALTH_XAPI_CALL_1" --xapi-call-id "$WEALTH_XAPI_CALL_2" \
    --xapi-call-id "$WEALTH_XAPI_CALL_3" > "$ACCEPTANCE_OUT/wealth.json"
)
```

复核基金时，原准备请求和原报表创建请求是两个不同的编号。此例的基金报表和质量回执保存在同一元数据副本。若使用单独的历史元数据库，按[基金报表扩展参数](acceptance.md#加入原报表与质量回执)指定。

```sh
(
  set -euC
  umask 077
  mkdir -p "$ACCEPTANCE_OUT"
  node scripts/verify-saved-fund-lifecycle.mjs --agent \
    --active-metadata "$FUND_DIR/metadata.sqlite" --business-snapshots "$FUND_DIR/business.sqlite" \
    --request-id "$FUND_PREPARATION_ID" --task-id "$FUND_TASK_ID" --release-id "$FUND_RELEASE_ID" \
    --package-digest "$FUND_PACKAGE_DIGEST" --dapi-call-id "$FUND_DAPI_CALL_1" \
    --xapi-call-id "$FUND_XAPI_CALL_1" --xapi-call-id "$FUND_XAPI_CALL_2" \
    --report-request-id "$FUND_REPORT_REQUEST_ID" --report-snapshots "$FUND_DIR/reports.sqlite" \
    > "$ACCEPTANCE_OUT/fund.json"
)
```

两个报告都应返回 `VERIFIED` 和 `LOCAL_SAVED_EVIDENCE`。财富报告核对手工开发、两个真实本机 Spark 批次、原报表两行和七条历史授权回执。基金报告核对模型替身驱动的本机 Spark 过程、原报表七行和三条质量规则的独立计数。缺少基金质量记录时返回 `INCOMPLETE`，退出码为 2。错批次、错版本、缺少分页或证据被改写时，按错误码回查留存资料。归因和环境随报告交接，正式 v3 以真实执行及独立断言计分。

### 复核带 Worker 签名的基金发布

记录生成原证据的应用版本及离线复核器的源码 SHA。离线复核器须支持[签名基金链路](acceptance.md#复核已登记的签名基金链路)，应用部署候选仍按自身的验包和审批记录核对。

在仅复核人员可访问的 `FUND_SIGNED_DIR` 交接三份保存库和原 `.data/fund-signed-receipts/`。保留原件文件名与字节、元数据里的登记关联及原调用编号。原件目录使用 0700，原件文件使用 0600。使用凭证库交接的原验签材料准备 0600 环境文件 `FUND_SIGNED_ENV`，其中提供 `V2_SPARK_EXECUTOR_SECRET`。有自定义队列配置时沿用原运行所需配置。`FUND_PROJECT_ID` 与 `FUND_ACTOR_ID` 分别取原项目和任务所属人。签名场景下各 `FUND_*` 编号取这一组签名留存记录。

```sh
(
  set -euC
  umask 077
  mkdir -p "$ACCEPTANCE_OUT"
  node --env-file "$FUND_SIGNED_ENV" scripts/verify-saved-fund-lifecycle.mjs --agent \
    --project "$FUND_PROJECT_ID" --actor "$FUND_ACTOR_ID" \
    --active-metadata "$FUND_SIGNED_DIR/metadata.sqlite" --business-snapshots "$FUND_SIGNED_DIR/business.sqlite" \
    --request-id "$FUND_PREPARATION_ID" --task-id "$FUND_TASK_ID" --release-id "$FUND_RELEASE_ID" \
    --package-digest "$FUND_PACKAGE_DIGEST" --signed-receipt-root "$FUND_SIGNED_DIR" \
    --test-clock-unit-ms "$FUND_TEST_CLOCK_UNIT_MS" --dapi-call-id "$FUND_DAPI_CALL_1" \
    --xapi-call-id "$FUND_XAPI_CALL_1" --xapi-call-id "$FUND_XAPI_CALL_2" \
    --report-request-id "$FUND_REPORT_REQUEST_ID" --report-snapshots "$FUND_SIGNED_DIR/reports.sqlite" \
    > "$ACCEPTANCE_OUT/fund-signed.json"
)
```

`FUND_TEST_CLOCK_UNIT_MS` 使用原留存刻度。普通本机调度为 1000，本手册走查的隔离样例为 500。报表保存在另一份历史元数据库时，追加 `--history-metadata` 并保留其中的原签名登记。

| 报告字段 | 工程师核对内容 |
| --- | --- |
| `requirement`、`development` | 原需求摘要、输入和断言摘要，以及确切代码版本与原运行 |
| `rehearsal`、`review` | 八文件、测试 SQL、Worker 验签结果、原演练摘要及对应审批记录 |
| `publication`、`consumption` | 原发布的两批调度与成功事件，固定接口版本和撤权后的历史分页 |
| `report`、`quality`、`provenance` | 同批报表和质量独立计数，以及本机、模型来源和评测归因 |

已在不含 `.runtime` 和 `node_modules` 的源码副本中用 Node.js 24.19.0 走查。财富、基金及签名基金报告分别与各自原报告逐字节一致。错批次、缺少质量回执、缺签名原件与错时钟均按对应路径提示。每次交接先核对退出码和报告状态，再归档证据摘要。

### 离线复核冻结持仓链路

在受保护目录 `SYNC_DIR` 交接以下原件。复制 SQLite 前停止写入，并确认 WAL 已完整检查点化，避免把未落盘的历史调用丢在侧文件。使用原任务、原发布和原批准留存的编号。

| 原件 | 校验内容 |
| --- | --- |
| `metadata.sqlite` | 原同步、元数据、Agent 请求、代码、演练、审阅、批准、两批调度与接口版本 |
| `business.sqlite`、`reports.sqlite` | 接口不可变快照、固定报表快照及内容摘要 |
| `positions.csv`、`delivery-package.json` | 原 CSV 字节、冻结字段映射及原八文件 |
| `batch-1-lineage.json`、`batch-2-lineage.json` | 各批报表的原编号、结果和历史授权调用摘要 |

在仓库根目录用 Node.js 24 执行。三个选择量从原留存记录取得，依次为发布编号、原包摘要和 Agent 提交的幂等编号。项目和工程师 ID 与本机默认值不同时，分别传入 `--project` 和 `--actor`。保留原调度刻度，默认每秒 1000 毫秒。

```sh
(
  set -euC
  umask 077
  mkdir -p "$ACCEPTANCE_OUT"
  node scripts/verify-saved-sync-sql-lifecycle.mjs \
    --metadata "$SYNC_DIR/metadata.sqlite" --business-snapshots "$SYNC_DIR/business.sqlite" \
    --report-snapshots "$SYNC_DIR/reports.sqlite" --source-csv "$SYNC_DIR/positions.csv" \
    --package-file "$SYNC_DIR/delivery-package.json" --release-id "$SYNC_RELEASE_ID" \
    --package-digest "$SYNC_PACKAGE_DIGEST" --agent-request-id "$SYNC_AGENT_REQUEST_ID" \
    --lineage "$SYNC_DIR/batch-1-lineage.json" --lineage "$SYNC_DIR/batch-2-lineage.json" \
    > "$ACCEPTANCE_OUT/frozen-holdings.json"
)
```

通过时报告返回 `VERIFIED` 和 `LOCAL_SAVED_EVIDENCE`。复核器在内存重放 CSV 字段映射，检查冻结快照和原开发断言。它核对同包批准、双批监控、完整分页、固定接口版本、撤权历史及两份独立聚合报表，输出必要编号和摘要。缺失或错误的原件以非零退出码终止。两批记录属于同一发布，计分继续按正式 v3 固定案例独立记录。运行复核命令只读留存库，无需运行数舵服务、Spark 或模型。

#### 复刻显式删除后的清仓链路

为同一个原发布准备独立交接目录。留存三份 SQLite 切片、原删除事件 CSV 和原八文件包，从原包下载完整目标快照的输入证明。两批分别保存报表溯源附件和质量回执。元数据切片保留原开发各次尝试、审核、发布、调用、撤销及质检的必要记录和幂等键。仅交接这次发布对应的快照与撤销状态，省去会话、应用令牌及令牌摘要。关闭写入并完成 SQLite 检查点后再交接。

`manifest.json` 记录协议 `shuduo-local-frozen-replication/v1`、范围 `LOCAL_SAVED_EVIDENCE`、原源码提交 `sourceCommit`、`project`、`actor`、`releaseId`、顺序固定的 `batchIds`、`packageDigest`、开发幂等 `requestId` 和 `testClockUnitMs`。`files` 记录下列原件各自的 SHA-256。交接者从已核验的原材料生成清单，将可信的清单摘要随审阅记录传递。

| 材料 | 文件 |
| --- | --- |
| 封存的证据库 | `metadata.sqlite`、`business.sqlite`、`reports.sqlite` |
| 清仓输入和原交付 | `positions.csv`、`input-evidence.json`、`delivery-package.json` |
| 原两批独立附件 | `batch-1-lineage.json`、`batch-2-lineage.json`、`batch-1-quality.json`、`batch-2-quality.json` |

在包含复核器的干净源码目录，用 Node.js 24 执行。结果可重定向到独立的受保护目录。

```sh
node scripts/verify-saved-sync-sql-handoff.mjs \
  --directory "$SYNC_DIR" --manifest-sha256 "$SYNC_HANDOFF_SHA256"
```

先核对清单和文件摘要，再按原编号进行只读整链路复核。清仓样例中 `input.proof.sourceCsvRows` 为 1，`targetRows` 为 0。两位虚构客户仍各保留原现金。离线报告需返回 `VERIFIED`、两批授权消费及报表回执、五项字段来源和两批质量 `PASSED`。在独立目录复核无需原落地库、运行中的服务或模型。恢复持仓后的新 CSV 和错批次附件在原编号下会被拒绝。

#### 核对 MySQL 留存归档

如果交付包绑定 MySQL 持仓归档，交接元数据、业务快照、报表快照和从原包下载的输入证明。下列命令核对输入证明中的原同步回执、字段映射和落地快照，并复核同版本的两批消费和溯源文件。全量和按键增量均沿用原归档验证，源库无需启动。

```sh
(
  set -euC
  umask 077
  mkdir -p "$ACCEPTANCE_OUT"
  node scripts/verify-saved-sync-sql-lifecycle.mjs \
    --metadata "$SYNC_DIR/metadata.sqlite" --input-evidence "$SYNC_DIR/mysql-input-evidence.json" \
    --business-snapshots "$SYNC_DIR/business.sqlite" --report-snapshots "$SYNC_DIR/reports.sqlite" \
    --package-file "$SYNC_DIR/delivery-package.json" --release-id "$SYNC_RELEASE_ID" \
    --package-digest "$SYNC_PACKAGE_DIGEST" --agent-request-id "$SYNC_AGENT_REQUEST_ID" \
    --lineage "$SYNC_DIR/batch-1-lineage.json" --lineage "$SYNC_DIR/batch-2-lineage.json" \
    > "$ACCEPTANCE_OUT/mysql-frozen-holdings.json"
)
```

报告的 `input.proof.sourceType` 为 `SERVER_MYSQL`，`provenance.developmentMode` 保留真实模型或测试替身归因。只有原落地库时，将 `--input-evidence` 替换为 `--landing-snapshots "$SYNC_DIR/landing.sqlite"`。同时提供两种落地材料会拒绝。输入证明与原发布的包编号及元数据核对后才参与完整复核。MySQL 证明范围为原留存归档，实时源库覆盖率由另行验收记录。

交接质量证据时，给同一命令加 `--verify-quality`，并将输出保存为 `frozen-holdings-quality.json`。每批从原平台库读取绑定原资产、批次、发布版本、同步快照和输出摘要的质量回执。复核器按同一版本规则用原批次输出独立重算通过与失败计数。有单独交接的质量回执 JSON 时，对每份追加 `--quality-receipt "$SYNC_DIR/batch-1-quality.json"`，最多两份。文件按其批次编号比对原库，顺序不限。未交接单独文件时仍可复核库内回执。

| 退出码 | 质量复核结果 |
| --- | --- |
| `0` | 两批质量均通过，报告为 `VERIFIED` |
| `1` | 任一已保存规则失败时，报告为 `FAILED`。证据缺项、错批或摘要不符等校验错误单独写入标准错误 |
| `2` | 至少一批暂无已保存质量检测，且其余已保存规则通过。报告为 `PENDING`，每批状态仍可单独查看 |

保存诊断输出后再根据退出码决定是否继续。此复核证明冻结批次及三条既定质量规则，对正式 v3 评测的计分沿用原合同。

#### 单独交接授权消费与分页

交接调用历史时，沿用原发布、原包和原任务编号。将同时点保存的元数据与业务快照副本放在 `SYNC_DIR`，文件名为 `metadata.sqlite` 和 `business.sqlite`，再将原 `positions.csv` 与 `delivery-package.json` 放在同一目录。若接口已换版，元数据需包含原应用、原调用以及换版后的版本状态。报表或质量材料可单独交接。

```sh
(
  set -euC
  umask 077
  mkdir -p "$ACCEPTANCE_OUT"
  node scripts/verify-saved-sync-sql-lifecycle.mjs --consumption-only \
    --metadata "$SYNC_DIR/metadata.sqlite" --business-snapshots "$SYNC_DIR/business.sqlite" \
    --source-csv "$SYNC_DIR/positions.csv" --package-file "$SYNC_DIR/delivery-package.json" \
    --release-id "$SYNC_RELEASE_ID" --package-digest "$SYNC_PACKAGE_DIGEST" \
    --agent-request-id "$SYNC_AGENT_REQUEST_ID" > "$ACCEPTANCE_OUT/frozen-holdings-consumption.json"
)
```

逐批查看 `status`、`monitorEventId` 和 `versions`。版本行给出原应用、版本状态、总页数和已验证页码。接口换版后的原调用可在 `RETIRED` 版本下查看，当前版本的调用不能补旧版本的缺页。复核 MySQL 时，用 `--input-evidence "$SYNC_DIR/mysql-input-evidence.json"` 替换 CSV 参数。报表和质量材料未交接时，也可用这条命令核对原包、批准、双批监控和消费。

| 退出码 | 消费交接结果 |
| --- | --- |
| `0` | 两批均有齐备的 DAPI 及完整组合 XAPI 分页证据，报告为 `VERIFIED` |
| `1` | 原始档案或编号不符，标准错误返回校验码 |
| `2` | 缺少整批分页证据，报告为 `PENDING`。例如总页数为 2、已验证页码为 `[2]` 时，应查找原应用的第 1 页 |

命令复核已撤销应用的历史授权调用，报告省略业务行和应用令牌。完整链路及报表仍使用前面的完整命令核对。两种本机报告均独立于公网评测。

### 启动真实试点前

| 接手检查 | 执行负责人 | 进入下一步的证据 |
|---|---|---|
| 项目访问、计算和凭证 | 云运维及安全负责人 | 域名与 HTTPS 可信，受邀身份和项目隔离实测通过，Worker 与持久存储就绪。模型凭证由本人在受保护入口交接 |
| 具体版本与执行预算 | 工程师及审批人 | 核对冻结源码、部署和回滚制品、月度账单与预留。部署、模型、计算、发布、消费各按已批准范围执行 |
| 新任务及中断恢复 | 发起人、工程师、运维 | 保留原请求和检查点，关闭浏览器后仍能推进。发生实例变化或回执未知时核对同任务的执行与费用记录 |
| 正式入口和消费 | 产品经理、受邀用户、外部调用方 | 同一版本的真实发布、监控及授权 DAPI/XAPI 独立断言通过。实际 Safari、Chrome 和两种网络分别记录从导航到可操作的时延，首屏目标 3 秒 |

先核对待部署包、现网指纹和原回滚包，再按当前批准验收受邀只读入口。首例开发窗口绑定原请求、已验部署版本、当前账单与受邀会话。进入发布时，工程师按同一代码、独立结果、八文件和演练摘要提交人审，消费方再按原批次核对应用授权及撤销。

可先运行下列计划检查，再按[真实评测合同](live-lifecycle-evaluation.md#实际流程)及[正式入口验收](domain-binding-acceptance.md#正式浏览器首屏验收)准备各自的实际执行范围。

```sh
V2_LIVE_EVALUATION_CASE_LIMIT=20 node scripts/run-live-lifecycle-evaluation.mjs --plan
```

该命令输出固定 20 例、最大资源需求、人工审阅要求及 `willExecute=false`。实际执行从一条已授权用例开始。

### 其他资料

- 需求边界：[PRD](PRD.md)
- 决策与替代关系：[decisions.md](decisions.md)
- 架构：[architecture.md](architecture.md)
- 演进路线与Gap：[second-goal-gap-and-roadmap.md](second-goal-gap-and-roadmap.md)
- 本机启动：[v2-quickstart.md](v2-quickstart.md)
- API契约：[v2-api.md](v2-api.md)
- 云端部署：[v2-cloud-deployment.md](v2-cloud-deployment.md)
- 费用停损：[cost-controls.md](cost-controls.md)
- 全部验收：[acceptance.md](acceptance.md)

最终PPT应把本手册压缩成“总路线 + 产品经理路线 + Codex/研发路线 + 里程碑产物/意义 + 实测证据 + 公司复刻建议”。在公网与最终范围完成或用户明确要求时再生成正式版，避免把中途状态写成最终结论。
