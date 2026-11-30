# M4b：实时事件处理、Checkpoint与恢复

实时同步支持仓库内虚构行情的 JSONL 逐事件处理，以及可选的本机 Kafka / Flink 保存点验收。两种作业共用实时任务与监控接口。

## 本机真实 Kafka 与 Flink 保存点

独立验收程序使用 Java 17、Kafka 4.1.2、Flink 1.20.5 和 Kafka SQL Connector 3.4.0。在回环启动一台临时 Kafka Broker 和嵌入式 Flink 集群，使用仓库的虚构行情。Flink SQL 以事件编号去重，过滤非正价格，按每只证券最高序号更新行情。输出按证券代码写入 Kafka，开启事务写入，验收客户端按 `read_committed` 读取。[Flink Kafka 事务输出](https://nightlies.apache.org/flink/flink-docs-release-1.20/docs/connectors/table/upsert-kafka/#consistency-guarantees) · [Kafka 快速开始](https://kafka.apache.org/41/getting-started/quickstart/)

在第 4 条输入落地后停止原作业并保存状态。在 Kafka 追加一条已处理事件、一条低序号行情、一条负价格行情和两条相同的新行情。用原保存点启动另一份作业。Broker 确认输入偏移连续，共 9 条。输出保留原 4 条已提交更新且只追加 1 条。独立程序按源事件复算三条最新行情，逐字段核对。该过程有真实保存点、两个不同的 Flink 作业编号及事务消费证据。[Flink 保存点](https://nightlies.apache.org/flink/flink-docs-release-1.20/docs/ops/state/savepoints/)

在仓库根目录用以下命令复跑。指定已有 Java 17 和 Maven 3.9，默认在所选运行目录缓存 Maven 依赖，可通过 `MAVEN_BIN` 指定 Maven 路径。脚本为本次运行创建独立目录，退出后可查看 `run/evidence.json`、`engine.log`、Broker 日志和原保存点。

```sh
mkdir -p -m 700 .runtime/realtime-lab
JAVA_HOME=/absolute/path/to/jdk17 bash scripts/realtime-lab/run.sh .runtime/realtime-lab
```

## 在数舵实时任务中启动引擎验收

先完成一次上述脚本以准备 Maven 依赖，然后在常用本机 V2 启动命令前设置 `V2_LOCAL_KAFKA_FLINK_ENABLED=true`、`JAVA_HOME` 和 `SHUDUO_REALTIME_MAVEN_REPO`。后两项使用绝对路径，Maven 缓存默认为前一步运行目录中的 `maven-repo`。可用 `MAVEN_BIN` 指定 Maven 3.9。任务由本机控制面离线调用 Maven，所需依赖从已准备的缓存读取。

打开「数据同步 → 实时同步」，选择「证券行情 · Kafka / Flink」，点击「启动本机验收」。返回运行编号后可关闭页面。同一详情读回 Kafka 实际输入条数、事务输出条数、两个 Flink 作业及各自保存点摘要、最终行情和运行记录。当前运行失败时保留上次已核验结果。相同幂等编号只返回原运行。CLI 和 MCP 复用已有实时任务启动、状态与保存点工具。[接口约定](v2-api.md)

该任务使用本机隔离的 Kafka 与 Flink 和受控虚构输入。可用时监控返回 `kafkaFlinkLocalReady`，表示可以发起本机运行。每次运行拥有独立引擎进程和保存点。生产连接和公网权限另行验收。

### 从进程异常退出前的检查点恢复

在本机工作台加设 `V2_LOCAL_KAFKA_FLINK_CHECKPOINT_CRASH=true`，再选择「启动异常恢复验收」。也可给复跑脚本追加 `--checkpoint-crash`。两种入口都使用同一受控虚构输入。

验收进程以 Flink REST 的 `COMPLETED` 状态核对原作业的周期检查点，保存编号及元数据摘要。Kafka 确认接收偏移 4 后，验收程序只终止本次启动的 Flink 子进程。确认退出码 137、原检查点摘要和原事务输出后，保持同一 Broker，从原检查点启动另一个 Flink 作业。恢复统计须给出相同编号和路径，之后只允许追加一次有效更新。[Flink 检查点](https://nightlies.apache.org/flink/flink-docs-release-1.20/docs/ops/state/checkpoints/) · [Flink REST](https://nightlies.apache.org/flink/flink-docs-release-1.20/docs/ops/rest_api/#jobs-jobid-checkpoints)

此处按原作业的完成记录确认检查点类型。Flink 的 `NO_CLAIM` 恢复会把外部状态按类保存点属性载入，原路径、编号及元数据摘要可用来比对读回的确切状态。[Flink 1.20.5 恢复实现](https://github.com/apache/flink/blob/release-1.20.5/flink-runtime/src/main/java/org/apache/flink/runtime/checkpoint/CheckpointCoordinator.java#L1749) · [状态属性](https://github.com/apache/flink/blob/release-1.20.5/flink-runtime/src/main/java/org/apache/flink/runtime/checkpoint/CheckpointProperties.java#L286)

详情、CLI 和 MCP 显示原检查点及恢复后保存点。任务详情的 `engineEvidence.checkpointRecovery` 保存原编号、实际恢复编号、退出码、退出前 Kafka 偏移和已提交条数。从异常模式重放旧保存点模式的启动请求时，服务返回幂等冲突。该方案针对本机故障验收，实际集群的自动重启和高可用仍需核验。

### 双分区 Watermark 与事件时间窗口

本机工作台设置 `V2_LOCAL_KAFKA_FLINK_WINDOW_CRASH=true` 后选择「启动双分区验收」。复跑脚本对应参数为 `--window-crash`。此模式使用两个实际 Kafka 分区，以 UTC 事件时间聚合十秒窗口，每个分区的 Watermark 取观测到的最大事件时间减两秒。按证券输出窗口事件数和成交量。输出主题启用 Kafka 事务，验收以 `read_committed` 读取。[跨分区 Watermark](https://nightlies.apache.org/flink/flink-docs-release-1.20/docs/connectors/table/kafka/#source-per-partition-watermarks) · [Flink SQL 滚动窗口](https://nightlies.apache.org/flink/flink-docs-release-1.20/docs/dev/table/sql/queries/window-tvf/#tumble)

分区 0 先推进，分区 1 含乱序事件。Kafka 已确认两边各读取两条，输出仍为零。慢分区推进后，第一个窗口产生两条证券结果，其中包含先到八秒、后到四秒的乱序输入。随后从实际周期检查点恢复新 Flink 作业，将失败前 Kafka 已接收的分区 0 偏移 2 纳入第二个窗口。第三个窗口提交后，再核对已关闭窗口及 Kafka 输出前缀，确认迟到行情未改写结果。最终两分区共 11 条输入，输出 6 条，涉及 3 个窗口、2 只证券。

任务详情与 `shuduo streams jobs` 的 `engineEvidence.windowRows` 返回窗口结果。MCP 可使用 `stream_job_list` 读同一回执。此处仍为本机单 Broker，生产多实例、分区变化及持续运行另行验收。

### 三 Broker 的 Kafka Leader 切换

本机工作台设置 `V2_LOCAL_KAFKA_FLINK_BROKER_CRASH=true` 后选择「启动副本切换验收」。复跑脚本对应参数为 `--broker-crash`。在同一台机器的回环网络启动三个隔离 Broker，输入与输出主题配置三个副本，最低同步副本数为两个，禁用非同步副本当选。输入使用 `acks=all`。[Kafka 副本与写入确认](https://kafka.apache.org/41/configuration/topic-configs/#min.insync.replicas)

两分区窗口共用上面的事件时间口径。核对切换前的两条已提交窗口结果后，发送分区 0 的偏移 2。收到 Kafka 确认后只终止本次验收启动的当前 Leader。Kafka Admin 必须从原主题读到新 Leader 和两个存活同步副本。同一个 Flink 作业继续处理，验收重读原输出前缀并对照后续四条结果。退出前的最后一笔已确认输入计入第二个窗口，最终六条结果分别通过独立断言。

任务详情返回 `engineEvidence.brokerFailover`，包含切换前后 Leader、同步副本数、退出码以及切换前最后一个已确认偏移。保存点仍来自同一个 Flink 作业。验收只覆盖同一主机上的单 Broker 故障，跨主机高可用与两个以上 Broker 同时故障另行验收。

### 从本机 Kafka 持续读取行情窗口

在可信本机测试 Kafka 预建 `shuduo-live-quotes`（1 至 8 个输入分区）与 `shuduo-live-windows`（1 个输出分区）。生产者在输入主题写虚构证券 `SEC-DEMO-001` 或 `SEC-DEMO-002`，使用 `security_code`、UTC 毫秒 `event_ms` 和整数 `volume`。

启用正常的本机 Kafka/Flink 配置，再设置 `V2_LOCAL_KAFKA_FLINK_LIVE_BOOTSTRAP=127.0.0.1:9092`。可选多个以逗号分隔的数字回环地址。既有工作台提供「启动持续窗口」与「停止」。运行时先锁定各输入分区的起始偏移，再从这些偏移读取后续写入。页面只显示本次作业通过 Kafka 事务提交的数据。浏览器关闭不会中断后台作业，控制面保存当前结果累计值和最近 24 条窗口记录。[Kafka 起始偏移](https://nightlies.apache.org/flink/flink-docs-release-1.20/docs/connectors/table/kafka/#start-reading-position)

点击「停止」后等待真实 Flink 保存点。成功时状态为「已停止」并显示摘要，读取失败或超时会保留上一次结果并标记停止未确认。CLI 和 MCP 沿用原任务查询，同一作业的进度及保存点分别从 `liveWindow` 和 `checkpoints` 回读。[Flink 停止与保存点](https://nightlies.apache.org/flink/flink-docs-release-1.20/docs/ops/state/savepoints/#stopping-a-job-with-savepoint)

真实本机验收预先送入两条历史记录，再在作业运行后分两次各送四条，其中第二次在关页后发送。历史记录被起始偏移排除，两个时段共四条提交结果经独立复算一致。重开浏览器后单次停止，原作业的保存点经摘要核对。该模式的生产认证和跨主机高可用仍待验收。

### 从原持续窗口保存点继续

最近一次运行已确认停止，并保存了启动计划及保存点摘要时，可在实时任务点击「从保存点继续」。CLI 使用 `shuduo streams recover --id JOB_ID --live-source-run-id RUN_ID`，MCP 使用 `stream_job_recover` 的 `liveSourceRunId`。请求只给原运行编号，服务从受保护的原运行目录核对启动计划和保存点。

新 Flink 作业继续使用原 Kafka 集群、输入与输出主题标识和原事务会话。启动前验证 SQL 摘要和输入分区，启动后从 Flink 恢复回执核对保存点。新运行展示接续后提交的窗口；原运行的记录和保存点保留。恢复使用 Flink 默认的 NO_CLAIM 策略。[Flink 保存点所有权](https://nightlies.apache.org/flink/flink-docs-release-1.20/docs/ops/state/savepoints/#claim-mode)

本机验收在停止首个作业后重启数舵，并在停止间隔送入四条事件。新作业恢复原未闭窗口并提交两条结果，成交量为 6 和 9。独立 Kafka 消费者确认总共六条，前四条的内容与顺序保持一致。该验收使用同一持续运行的本机 Kafka Broker。

### 从资产目录核对停止窗口

已确认停止的本机 Kafka／Flink 运行可在资产目录中查看为「实时窗口快照」。每个原运行单独保存资产身份，原批与续接批各有自己的行数、保存点和证据摘要。血缘显示真实 Kafka 输入与窗口字段之间的关系。若父级快照也通过证据核对，显示原保存点到续接运行的血缘。

新窗口运行停止后，将本次 Kafka 事务提交结果原子保存为 `committed-windows.jsonl`。终态回执记录实际行数、字节数及 SHA-256，界面仍显示最近 24 条。每个运行最多留存 10,000 行和 2 MiB。超限时保留停止记录和保存点，终态回执标记归档超过上限。

读取时对照实际窗口 SQL、原计划、终态回执及保存点。归档还须通过完整行数、摘要、唯一窗口及最近窗口核对。旧回执仍可使用原本完整保留的最多 24 条。运行中、证据缺失或没有完整提交结果的批次继续保留任务记录，资产目录只提供通过核对的快照。完整快照复用指标、质量和报表入口，无需重启引擎。

使用原本机保存记录复核了 4 条原始窗口与 2 条续接窗口。资产详情可由设备内工作台、`shuduo assets show --id stream-window:RUN_ID` 和 MCP `asset_detail` 读取。独立副本上的质量规则核验了两条原续接成交量，原库文件保持原样。

完整归档另用隔离的实际 Kafka／Flink 运行验收。原批提交 32 条，续接保存点后提交 8 条。独立 Kafka 消费者读取的 40 条与两份资产快照逐条一致，原批归档和摘要保持原样。

实时工作台将归档回执与最近窗口预览分别显示。当前运行及历史停止记录各自提供「查看本次窗口资产」。打开前读取对应资产，核对原任务、运行编号、保存点和完整行数。归档超限时保留最近窗口与保存点提示。资产核对暂未通过时，可在同一运行重试读取。桌面与 390 像素视口使用原 32／8 条留存窗口通过验收，读取未启动新作业。

## 实现语义

### 从归档接入已提交的 MySQL 事务

Debezium 的初始快照和后续日志归档分别准备。初始快照核对首尾标记及相同日志位置；日志批次须包含同一连接器和登记库表的事务起止、事件顺序和行数。保留日志文件、偏移、行号组成的精确序号。当前接入虚构证券持仓七字段、稳定持仓主键及完整行记录。用连接器字符串模式保留两位金额小数，支持日期的 ISO 文本或历元天数。[Debezium MySQL 事务与源字段](https://debezium.io/documentation/reference/3.4/connectors/mysql.html)

```sh
shuduo sync prepare-cdc --source-config journal-source.json --archive seed.jsonl --kind SNAPSHOT --out-file cdc_seed.csv
shuduo sync prepare-cdc --source-config journal-source.json --archive changes.jsonl --kind CHANGES --out-file cdc_delta.csv
```

配置须含 `epochId`、`connectorName`、`database`、`table`、`logPrefix`。归档中的每行是连接器 JSON 的 payload 或事务边界。输出文件只在完整校验后创建，命令记录归档及 CSV 摘要、原位置和计数。可把两个 CSV 作为登记源，先用初始批次建立新目标，再用相同变更代号和主键映射执行后续批次。原始归档由操作者留存，不能从目标行反推日志。[事务落地和历史快照](csv-changelog.md)

既有应用按行应用更新和删除，保存墓碑、原批次快照和幂等回执。验收由实际 MySQL、Debezium Engine 和本机 SQLite 完成，覆盖提交前回滚、两笔提交、应用重启和重复回放。当前接入的是已归档批次，持续抓取、连接器偏移托管、跨故障切换和生产资源另行验收。[Debezium Engine](https://debezium.io/documentation/reference/stable/development/engine.html)

#### 以持久检查点续接归档

```sh
shuduo sync apply-cdc --source-config journal-source.json --archive seed.jsonl --kind SNAPSHOT \
  --fixture-dir /absolute/registered-sources --target-table journal_positions --checkpoint /absolute/cdc-checkpoint.json
```

目标须从新表起步。检查点绑定本机 API、库表、变更代号、源目录和目标。后续用同一个检查点、同一配置及 `--kind CHANGES` 应用按位点递增的已完整归档事务。命令先保存原请求编号，再登记文件及原版本并执行。目标若已由别的批次推进，服务端拒绝提交到错误的上游。

若应用后的响应丢失，使用同一归档重跑命令。命令先读取原请求，已落地时直接找回原批次，待核对时保留同一编号。另一归档到达时须先完成在途批次，已完成归档只读回当前检查点，不重新写入。检查点和源目录须留在同一本机项目，保留版本化源文件以供原快照核对。

实际采集验收用相同的 Debezium 位点和模式历史文件重开采集器，读取关闭期间提交的 MySQL 事务。完整的空事务边界单独计数，只有含业务行的事务可以组成待落地批次。生产连接器的托管和自动唤醒仍待验收。[Debezium 位点与模式历史](https://debezium.io/documentation/reference/3.4/development/engine.html)

1. 实时源和事件日志版本保存行数与内容SHA-256；只允许合成目录普通JSONL，拒绝任意路径与符号链接。
2. 行情事件严格校验event_id、sequence、security_code、UTC event_time、正价格和非负成交量，不接受额外字段。
3. 独立状态库保存已处理事件、按证券最新状态和Checkpoint；event_id重复只计重复数，不重复更新。
4. Checkpoint每N个源offset保存事件数、重复数、Watermark、源前缀摘要和状态摘要。
5. 运行后台逐条处理并持续保存offset、延迟和吞吐；启动接口先返回运行号，页面刷新可恢复记录。
6. 故障保留已处理事件和最近Checkpoint，并创建开放告警。恢复日志在Checkpoint之前必须逐字一致，否则拒绝跳过。
7. 合法恢复从`lastOffset+1`继续；成功后告警关联recoveryRunId并解除。
8. 同一幂等键重放原运行；本机预算模式同时只运行一个实时任务。

## 实际本机证据

- 实时源`30a21430-0cdc-48fd-808d-1b38a8de3d64`，V1 `82e0b7e9-c6f0-480e-a5b8-d1439a2832b8`，6行，第三行价格-1.00为受控故障。
- 任务`b2a4de4f-d15c-44cd-9742-686d09bf5047`：目标realtime_quotes，每2个offset做Checkpoint，允许2秒乱序。
- 首次运行`82e2e00d-f808-4fc2-b1b7-d62eba75259a`处理2个事件，在offset2以INVALID_QUOTE_PRICE失败；Checkpoint`cf9dc417-b2de-43ec-bf24-df7209c2c35c`停在offset1，事件数2。
- 告警`d04c5796-8537-4606-97f0-040bc8e226e5`记录失败offset和错误码。
- 修正V2 `38463510-ff54-413a-af91-7a8387f21384`保持Checkpoint前两行一致，将价格修正为10.20。
- 恢复运行`0d66632e-6890-4fee-a8bd-3f05cd209f3d`从offset2开始，处理3个新事件、识别1个重复事件，最终唯一事件5、证券状态3、Checkpoint总数3。
- 最终SEC-DEMO-001=10.20、SEC-DEMO-002=101.80、SEC-DEMO-003=20.00；Watermark=2026-09-14T09:30:02Z，状态摘要`580a91a4…3b99`。
- 失败告警已以恢复运行ID解除；监控为1个CAUGHT_UP任务、1次失败运行、0开放/1已恢复告警。

## 测试与待办

11项实时/Agent针对性测试覆盖事件契约、真实fixture、Checkpoint失败恢复、重复事件、前缀冲突、停止、服务重启中断、路径/符号链接、V2 API公开只读边界、Agent人工应用和模型输入边界；与5项接口回归组合运行16/16。全量`npm run ci`为116/116，源码检查与两个前端构建通过。

## Data Agent与多端证据

- 真实模型方案`51b93236-d1e0-4b2c-a80e-0e434266a65a`使用`qwen3-coder-plus`，508 Token；只接收实时源摘要和固定事件契约，未发送事件行。
- 后端把方案重新绑定源`30a21430-0cdc-48fd-808d-1b38a8de3d64`的V2版本并生成配置摘要`56e5fdf…ca7f`；人工应用为任务`c3d20a2b-c40a-478c-a3ac-e2638a43db5d`时运行数为0。
- GUI显式启动后，运行`d445ee9a-8837-4476-8595-88d8f3ceb991`用265ms消费6行：5个唯一事件、1个重复、3个Checkpoint、3只证券最新状态，Watermark为`2026-09-14T09:30:02Z`。
- `shuduo` CLI与`shuduo-mcp`覆盖实时源、版本、任务、启动/停止、恢复、状态、Checkpoint、监控和Agent方案，调用同一`/api/v2/streams`资源；旧V1命令不计入证据。
- 工作台显示事件日志已连接，Kafka/Flink/公网未连接；有效1280与768宽度均无页面级横向溢出，窄屏仍可选择任务和启动。

以上 JSONL 记录属于 M4b 本机首版。生产 Kafka / Flink、外部 Schema Registry、真实 CDC、生产检查点存储及多实例恢复另行验收。
