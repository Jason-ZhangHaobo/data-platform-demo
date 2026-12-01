# 客户资产现金变更同任务对标

使用五组冻结的虚构证券输入，让评审员用同一套独立结果核验器判定现金变更任务。适合比较 DataWorks、团队现有平台和数舵的 SQL 开发与调试体验。对标范围先到正确结果与交付准备，发布、监控及授权消费沿原验收口径记录。

## 同一任务与输入

> 为指定顾问生成指定交易日的客户资产 SQL。在虚构数据上计算客户总资产、持仓市值、可用现金及证券数量。客户总资产等于去重持仓市值加可用现金。只保留该顾问客户，按客户与交易日聚合。重复持仓按原持仓标识处理，证券按代码去重。现金独立聚合后关联，空金额按零处理，保留仅持有现金的客户。先说明口径与验证方法，执行并修正 SQL，交付候选 SQL 和验证回执，暂停在发布审阅。

评审员在项目根目录用 Node.js 24 导出同一组 CSV。导出和核验无需安装项目依赖。目标目录须为新的绝对路径。

```sh
node scripts/benchmark-holdings-workflow.mjs prepare --out /absolute/private/holdings-inputs
```

导出的 `manifest.json` 记录每组样例的业务日、顾问、三张表的列类型与 CSV 摘要。只把任务和输入交给参与者；SQL 参考实现与独立预期留在评审端。首个任务用 `cash-change`。确认第一版正确结果后，用同一份 SQL 和相同参数定义执行其余回归样例，切换输入时清理上一组试验表。五组分别是基础资产、现金变化、重复持仓、同额不同持仓与仅现金客户。

每组输出一份 `<场景编号>.csv`，列名为 `client_id`、`holding_market_value`、`available_cash`、`total_assets`、`security_count`。支持不同的列和行排序。各行金额按精确十进制比较，同一客户重复、越权出现、仅现金客户缺失和指标差异会按场景报告。将五份结果放到单独目录后执行核对。

```sh
node scripts/benchmark-holdings-workflow.mjs score --input /absolute/private/holdings-results
```

五组全部通过时退出码为 0。有缺失、字段、客户范围或指标错配时退出码为 2。核验结果包含失败类型和字段，不输出客户行与金额。企业试点只传该合成样例及经批准的证据范围。

## 官方能力与同任务观察点

以下能力来自截至 2026 年 12 月 1 日可查的官方说明。平台完成耗时、返工和正确率分别在同一任务与账户权限下测量。

| 产品 | 核实的公开能力 | 试点观察点 |
| --- | --- | --- |
| Alibaba Cloud DataWorks | 数据开发 Agent 能结合知识库和平台元数据探查、澄清后开发，多引擎 SQL 可按运行反馈修正，发布环节由用户确认。 [数据开发 Agent](https://help.aliyun.com/zh/dataworks/user-guide/data-coder-agent) | 首先复测现金独立聚合与同额不同持仓。记录从澄清到首次通过独立断言的耗时，以及交付候选绑定了哪个节点版本。 |
| Databricks Genie Code | Notebook／SQL Editor 能按用户权限读取上下文、执行和修正。官方说明交互式多步工作需要保留当前标签，Jobs 另提供自动审批的任务模式。 [开发辅助](https://docs.databricks.com/aws/en/notebooks/ds-agent) · [Jobs 任务](https://docs.databricks.com/aws/en/jobs/tasks/genie-code) | 分别记录交互式关页恢复与计划任务执行，记录重新打开后能读回的运行、结果和身份。 |
| Snowflake Cortex Agents | 支持语义视图与受权限约束的工具。Coding Agent 可用线程发起后台运行并重新连接，交互审批由具体调用方式决定。 [Cortex Agents](https://docs.snowflake.com/en/user-guide/snowflake-cortex/cortex-agents) · [Coding Agent](https://docs.snowflake.com/en/user-guide/snowflake-cortex/cortex-agents-coding-agent) | 检查受控读取能否只返回原顾问客户，重新连接后能否定位同一线程和结果，并区分批准、执行与独立断言。 |
| Microsoft Fabric Copilot | Notebook Copilot 尚为预览，支持带上下文的代码协作与差异确认。Notebook 通过独立的 Git 集成和部署管道推广版本。 [Copilot 预览](https://learn.microsoft.com/en-us/fabric/data-engineering/copilot-notebooks-overview) · [Notebook 版本和部署](https://learn.microsoft.com/en-us/fabric/data-engineering/notebook-source-control-deployment) | 记录能否从差异确认定位到实际运行代码和结果，以及进入部署管道时对应的版本。 |

## 记录结果

每次记录平台和运行模式、引擎版本、输入清单摘要、开始时间、首次通过断言时间、交付准备完成时间、显式提交与审批次数、返工次数和关页后的恢复结果。计算成本与模型用量使用各平台回执。没有证据的字段留空。由评审员保留 SQL 版本摘要及五组评分文件。

本机用 Spark 3.5.9 从实际导出的 15 份 CSV 读取输入，以同一参考 SQL 输出结果。五组通过。修改现金结果、移除仅现金客户时，核验器独立报出指标错配和客户范围错配。这份验证使用脚本和参考 SQL。

现有数舵本机开发对照如下。两条路径都从同一个失败样例开始并完成五组断言与八文件演练。Agent 路径使用固定模型响应。读回、轮询和真人撰写耗时另计，单次测量也受执行顺序影响。[原开发对照方式](company-replication-playbook.md#复现现金变更的两条开发路径)

| 本机路径 | 首次正确结果 | 文件演练就绪 | 脚本代表操作人提交 | 修正次数 |
| --- | ---: | ---: | ---: | ---: |
| 手工 | 19.425 秒 | 28.059 秒 | 6 次 | 1 次 |
| Agent | 17.712 秒 | 26.350 秒 | 2 次 | 1 次 |

一次真实本机模型对照沿用同一顾问、交易日、错误 SQL 和五组独立断言。手工路径由脚本提交预写 SQL。Agent 从原需求和错误 SQL 出发，使用真实 Qwen3.5-4B，按自己的 SQL 通过相同校验。两条路径的输入摘要、输出行摘要及五组独立断言一致，各交付八份文件并实际完成 Spark 演练。

| 本机路径 | 首次正确结果 | 文件演练就绪 | 脚本代表操作人提交 | 修正次数 |
| --- | ---: | ---: | ---: | ---: |
| 预写 SQL | 22.047 秒 | 32.104 秒 | 6 次 | 1 次 |
| 真实模型 Agent | 72.506 秒 | 82.831 秒 | 2 次 | 0 次 |

本次 Agent 调用一次，记录 2,603 Token 和 61.646 秒模型响应等待。两条路径顺序运行，使用同一台本机及 Spark 3.5.9。计时从各路径首个提交开始，预写 SQL 时间和模型进程启动时间在测量之外。受邀工程师实操、正式发布、授权消费及自主完成率继续单独验证。[真实本机对照复现](company-replication-playbook.md#复现现金变更的两条开发路径)

正式受邀评测继续使用 [冻结 20 例与完整回执规则](live-lifecycle-evaluation.md)。实际平台操作、发布和受邀执行分别保留指标。
