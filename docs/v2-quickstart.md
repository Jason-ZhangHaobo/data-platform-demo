# 新版工作台启动与验收

可先用 GitHub Actions 从干净源码生成客户报表，也可按第 1 节在本机启动交互工作台。案例输入均为项目提供的虚构证券数据。公网试点进度见[当前执行清单](goal-mode-next.md)。

## 从干净检出生成两份客户报表

**想先看成品**，可下载下列 CI 页面中已有成功运行的报表。**要独立复刻**，在仓库开启 Actions 并手动启动一次 CI。GitHub 托管 runner 在新的工作目录检出源码，准备 MySQL 与 Spark，完成数据接入、开发、演练、两批定时计算、接口消费和报表导出。只需 GitHub 账号及相应仓库权限。用自己的 fork 时，先同步包含此导出功能的 `main`，在 fork 的 Actions 页启用工作流。

1. 登录 GitHub，打开仓库的 **Actions → CI**。手动复刻需要对所选仓库有写权限，点击 **Run workflow**，选择 **main** 并运行一次。PR 检查与合并至 `main` 的推送也会运行这份工作流，可直接复用相应结果。[数舵 CI 运行页](https://github.com/Jason-ZhangHaobo/data-platform-demo/actions/workflows/ci.yml) · [GitHub 手动运行说明](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow)
2. 打开这次运行，确认仓库、分支或 PR、提交 SHA 和尝试号。运行编号是页面 URL 中 `/actions/runs/` 后的数字。等待工作流整体显示 **Success**。在 **Lint, test and build** 作业中可查看 **Verify MySQL source ingestion on the runner** 的业务断言。
3. 在成功运行的摘要中下载 **`shuduo-fictional-wealth-reports-<运行编号>-<尝试号>`**。制品保留 7 天，下载需要已登录且对仓库有读权限。解压后用电子表格工具按 UTF-8 打开 `customer-001.csv` 或 `customer-002.csv`。摘要提供两份文件各自的 SHA-256。[GitHub 制品下载说明](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts)
4. 核对业务日 **2026-09-10** 和文件内的脱敏客户。第一份应显示总资产 **1,300.00 元**、持仓 **1,000.00 元**、现金 **300.00 元**。第二份分别是 **700.00 元**、**500.00 元**、**200.00 元**。两份都来自第二批的同一份报表。比较各文件末尾的发布批次、报表运行与持仓快照摘要，应分别相同。[完整五项指标与讲解分工](company-replication-playbook.md#用虚构持仓复刻财富顾问报表)

如用已登录的 GitHub CLI，在需要新运行时执行下面两行。将 `wealth_repo` 替换为自己的 fork 即可在自己的仓库复刻。

```sh
wealth_repo=Jason-ZhangHaobo/data-platform-demo
gh workflow run ci.yml --repo "$wealth_repo" --ref main
```

使用上述命令返回的运行链接。若 CLI 版本未返回链接，执行 `gh run list --repo "$wealth_repo" --workflow ci.yml --branch main --event workflow_dispatch --limit 10 --json databaseId,headSha,createdAt,status,url`，按触发时间、分支与提交 SHA 核对本次记录。已有合格运行可直接从该运行页面进入下载步骤。

```sh
(
  set -eu
  wealth_repo=${wealth_repo:-Jason-ZhangHaobo/data-platform-demo}
  printf '输入本次 CI 运行编号：'
  read -r wealth_run
  gh run watch "$wealth_run" --repo "$wealth_repo" --exit-status
  gh run view "$wealth_run" --repo "$wealth_repo" --json url,headSha,attempt,conclusion
  wealth_attempt=$(gh run view "$wealth_run" --repo "$wealth_repo" --json attempt,status,conclusion \
    --jq 'select(.status == "completed" and .conclusion == "success") | .attempt')
  test -n "$wealth_attempt"
  wealth_dir=$(mktemp -d)
  gh run download "$wealth_run" --repo "$wealth_repo" --dir "$wealth_dir" \
    --name "shuduo-fictional-wealth-reports-$wealth_run-$wealth_attempt"
  shasum -a 256 "$wealth_dir/customer-001.csv" "$wealth_dir/customer-002.csv"
  printf '客户报表目录：%s\n' "$wealth_dir"
)
```

核对输出的两个文件摘要与同一次尝试页面中的 SHA-256。在 Linux 中也可使用 `sha256sum`。运行失败时，先查看失败步骤。若同一运行重新执行，打开新尝试并核对它的制品名。制品过期时可用相应源码新开一次运行，并保留新的运行链接。业务数据来自隔离 MySQL，计算来自真实 Spark，SQL 生成器和审批人使用测试实现。正式云端的模型及授权验收单独记录。

## 1. 启动

当前验证环境：macOS arm64、Node.js 24.19.0、Python 3.12、Java 17、Spark 3.5.9。2026-09-15之前的不可变运行证据仍记录当时的Spark 3.5.7。
在本工作目录执行：

```bash
npm ci
npm run v2:bootstrap
npm run v2:build
npm run v2:dev
```

打开 [本机工作台](http://127.0.0.1:3100/v2/)。
首次安装会下载约 177 MiB Java 和约 303 MiB PySpark；Java 支持断点续传并校验 SHA-256。
macOS arm64 的 JDK 仅放在项目 `.runtime/`，不修改系统 Java。Linux 请提供 Java 17 的 JAVA_HOME。
如默认 Python 不合适，在 bootstrap 前设置 V2_BOOTSTRAP_PYTHON 指向 Python 3.12。

## 2. 无模型也能验证的真实链路

1. 数据开发 → 确认三张合成表和口径 → 查看/编辑参考 SQL。
2. 点击保存建立代码版本；点击运行 SQL，立即得到后台运行状态。
3. 标准数据中 CLIENT-001 总资产为 1,800.00：持仓 1,500.00 + 现金 300.00。
4. 输入版本切换为“客户资产 · 现金变更”，重新运行，客户总资产变为 2,300.00。
5. 切换为“重复持仓”，验证重复输入不会重复累计金额。
   同一 SQL 还会自动核验“同额不同持仓”“仅有现金客户”，不能只满足当前下拉框中的一套数据。
6. 查看验证、日志、运行记录；刷新页面查看已保存版本及后台结果。
7. 导出验证包，核对代码哈希和运行结果。
8. 打开「调度与发布」，选择同一已验证批次，生成交付包。用冻结的样例时刻 `2026-09-11T09:00:00+08:00` 演练，查看测试 SQL、业务日 `2026-09-10` 和执行结果。演练状态与发布状态分别显示。

### 在空目录复刻并读回证据

在项目根目录选择一个可写的本机临时目录。下面从当前 Git 提交提取源码，只复用本机依赖与运行时，不复制任何现有数据库、模型配置或凭证。需先完成第 1 节的安装与构建，并确认源码与前端构建来自同一版本。

```bash
repo="$PWD"
checkout="$(mktemp -d)"
git archive HEAD | tar -xf - -C "$checkout"
cd "$checkout"
mkdir .runtime
ln -s "$repo/node_modules" node_modules
ln -s "$repo/web-dist" web-dist
ln -s "$repo/.runtime/python" .runtime/python
ln -s "$repo/.runtime/java" .runtime/java
umask 077
env -i PATH="$PATH" V2_HOST=127.0.0.1 V2_PORT=3131 V2_LOCAL_DEVELOPMENT=true \
  V2_RELEASE_SCHEDULER_MODE=DISABLED node src/v2/server.mjs
```

另开一个终端进入刚创建的目录，执行：

```bash
node scripts/verify-local-reference.mjs run http://127.0.0.1:3131
```

通过时，脚本记录一个代码版本、一个开发批次、一个八文件交付包及一次文件演练。真实 Spark 的两次运行均核对两位虚构客户的资产和五组回归口径。脚本只在空工作台开始提交，并在每次提交前保存请求编号。响应丢失时保留 `.v2-artifacts/reference-reproduction.json`，按原编号对账。

停止服务后，在原目录用同一启动命令启动新进程，再执行：

```bash
node scripts/verify-local-reference.mjs readback http://127.0.0.1:3131
```

通过时，API、CLI 和 MCP 能读取同一交付包及摘要。原版本、运行与检查点保持一致，`counts.post` 为 `0`。也可在[隔离工作台](http://127.0.0.1:3131/v2/?module=schedules)选择原开发批次，查看交付包与文件演练。此流程的通过范围为本机参考 SQL 与文件演练。

已有留存的基金发布可按[签名基金发布复核](company-replication-playbook.md#复核带-worker-签名的基金发布)交接，离线核对原 SQL、独立断言、签名演练、双批调度及历史授权消费。

### 从本机文件演练继续到发布与消费

在刚通过 `readback` 的同一检出目录，停止只读复核服务，再用同一端口开启本机调度。保留 `.v2-artifacts/reference-reproduction.json` 和 `.data/` 原记录。这个步骤仅处理虚构持仓参考 SQL 演练生成的交付包。

```bash
env -i PATH="$PATH" V2_HOST=127.0.0.1 V2_PORT=3131 V2_LOCAL_DEVELOPMENT=true \
  V2_RELEASE_SCHEDULER_MODE=LOCAL_TIMER node src/v2/server.mjs
```

在同一目录的另一终端运行：

```bash
node scripts/reproduce-local-wealth-release.mjs http://127.0.0.1:3131 --confirm-local-test
```

脚本核对原代码、运行及八文件演练，再对虚构包登记合成测试审阅和批准。两批由本机墙钟调度，使用真实 Spark 执行包内 SQL 并生成监控事件。随后在第一批发布持仓和现金 DAPI 及组合 XAPI，核对全量和分页金额、未授权访问以及应用撤销后的 401，从同一批次生成客户资产报表。

通过时，`.v2-artifacts/reference-wealth-release.json` 保留原包摘要、两批编号、报表与调用编号。三个临时应用各限一个接口，完整令牌只用于本次进程中的调用。若响应丢失，先核对该文件中的请求编号和已有记录。脚本遇到已有发布记录或已有检查点会停止，以保留原批次和应用。停止服务后，按复刻手册的财富案例命令从 SQLite 副本独立核对。[交接与离线核验](company-replication-playbook.md#在新目录走查本机留存证据)

## 3. 配置真实 Data Agent

通过 [阿里云百炼 API Key 页面](https://bailian.console.aliyun.com/cn-beijing/model/settings/api-key) 获取北京地域的模型服务密钥；入口和地域对应关系见 [官方说明](https://help.aliyun.com/zh/model-studio/get-api-key)。
使用专用于本项目的最小模型访问权限，避免复用公司凭证。

推荐：直接进入 [本机模型设置](http://127.0.0.1:3100/v2/?module=settings) → “连接真实模型服务”。
在密码输入框粘贴 API Key，点击“保存到本机”，无需改文件或重启。
该入口仅在回环开发模式开放：写入权限 0600 的本项目 `.env.local`，不回显密钥、不记录到任务中、不自动调用模型。
新版模型卡片变为“已保存，连接未验证”才表示保存生效（未刷新的旧页面显示“已配置，待实测”）。保存不自动调用收费模型，也不代表连接成功。
若出现“未保存”，按具体提示区分空输入、脱敏展示值、云账号 AccessKey、整段配置或中间空白。首尾空白与一对普通引号会自动处理；较长、带分隔符的密钥不再按旧短 Key 规则拒绝。
密钥与服务端点需配套，不能仅从字符串外观判断其是否可调用当前模型；参见 [阿里云官方配置说明](https://www.alibabacloud.com/help/zh/model-studio/get-api-key)。

也可手工将 `.env.v2.example` 复制为 `.env.local`，仅在本机编辑：

```dotenv
DASHSCOPE_API_KEY=
V2_MODEL=qwen3-coder-plus
```

手工改文件后需重启 `npm run v2:dev`。不要把密钥发送到聊天、硬编码到前端源码或提交 Git。
没有凭证时“委托 Agent”明确不可用，不会启用关键词/固定 SQL 的假模型。
配置完成也不代表已验收：仍需真实调用、SQL 执行、结果断言和成功率评测。
当前服务完成过真实 SQL 生成响应后，模型卡片显示“连接已验证”；更换密钥或重启服务后重新核验。此状态不等于业务结果正确或完整 E2E 成功。
已有真实代码生成/报错/自动修正示例，见 [M1 试跑报告](m1-live-agent-report.md)。在开发页审阅最近产物，再查看“验证”与“运行记录”。

### 使用本机模型验证 SQL 开发

在隔离的本机开发环境中，可接入支持 `response_format` JSON Schema 的模型服务。模型服务只监听回环地址并启用 HTTPS，数舵进程用 `NODE_EXTRA_CA_CERTS` 载入这次测试用的证书。用本机服务的访问令牌设置 `DASHSCOPE_API_KEY`，模型名称与服务公布的名称保持一致。实测使用 Qwen3.5-4B 的 Q4_K_M 权重与 llama.cpp b12868。[模型权重](https://huggingface.co/ggml-org/Qwen3.5-4B-GGUF) · [模型服务接口](https://github.com/ggml-org/llama.cpp/blob/b12868/tools/server/README.md)

```dotenv
V2_LOCAL_DEVELOPMENT=true
V2_MODEL_BASE_URL=https://127.0.0.1:9931/v1
V2_MODEL=qwen3.5-4b-local
V2_SQL_MODEL_USE_JSON_SCHEMA=true
V2_SQL_MODEL_TIMEOUT_MS=120000
V2_MODEL_OUTPUT_LIMIT=1900
```

格式约束使用当前登记口径的粒度、字段和来源，保留澄清请求。输出仍由数舵校验并交给独立 Spark 断言。SQL 模型的可选等待时间只接受本机开发模式及回环 HTTPS，范围为 1 至 180 秒。未设置时沿用 60 秒。模型超时保留原记录，用户可从原任务查看失败阶段。

在 Apple Silicon 本机使用「现金变更」冻结样例实测。未启用结构约束时，一次模型结果因需求结构校验失败而停止。原生适配器在 60 秒期限内收到首个 SQL，Spark 执行报错，第二次模型响应超时。新建隔离试验并采用本机 120 秒配置后，Agent 保存首个失败批次，按原错误自动修正，第二个版本通过五组独立回归。两次模型调用记录共 5,022 Token，从委托到开发核验约 137 秒。八份交付文件与成功 SQL 摘要一致，文件演练使用 Spark 3.5.9，约 10 秒后进入待工程师审阅。

若要用本机模型验证登记的基金穿透案例，在同一隔离开发进程设置 `V2_LOCAL_FUND_SQL_STAGES=true`。工作台按所选登记交易日创建任务，模型编写三个 SELECT 阶段，平台编译为可编辑的完整 SQL。此配置只在本机开发的 HTTPS 回环模型地址生效。读取验证结果后可准备同版文件和测试演练。[基金阶段验证](acceptance.md#本机基金-agent-的分阶段-sql-与交付)

验证登记的「股票持仓＋可用现金」时，可在上面的本机 JSON Schema 配置中设置 `V2_LOCAL_STOCK_CASH_SQL_STAGES=true`。模型从 `authorized_positions` 编写四列持仓明细 SELECT。平台按登记口径组合顾问范围、日期、股票筛选、独立现金汇总与补零，生成工作台可审阅的完整 SQL。缺少明细或引用未授权的表时会拒绝执行。实际结果由 Spark 的五组独立断言核验。

设置 `V2_LOCAL_HOLDINGS_SQL_STAGES=true` 可为登记的全品类和股票口径启用同一分层流程。全品类按顾问和交易日读取所有登记品类，现金独立汇总，最终从顾问客户集合关联两份汇总，保留仅有现金的客户。原股票专用配置可继续使用。

从空检出运行同一基金案例的开发、文件演练、双批调度及 DAPI／XAPI，可按[真实模型基金复刻步骤](company-replication-playbook.md#从空项目复刻真实模型的基金链路)导出三份验收文件。

这是本机开发与文件演练证据。正式受邀案例的工程师审阅、发布、监控和 DAPI／XAPI 消费按原编号继续验收。[完整目标清单](goal-acceptance-audit.md)

## 4. 复跑检查

### 独立验收 Python 五案例

在隔离本机环境配置支持 HTTPS 的模型与受限 Python 后，运行 `node scripts/run-python-lifecycle-evaluation.mjs`。可用 `V2_PYTHON_EVAL_OUTPUT_DIR` 指定一个尚不存在的本机目录，保存本轮回执与交付包。使用自己的 HTTPS 回环模型时，经本机环境变量传入地址、模型名和令牌。

评测对五个冻结上下文分别保存实际模型、CPython、文件演练、虚构工程师审阅、两个计时批次及监控。每批从原接口的固定版本实际授权查询，逐行对照该口径独立预期，再记录调用编号、结果摘要及应用撤销后的拒绝。只执行一部分时，报告保留未执行数。本机 Python 结果独立于正式 SQL 20 例。

最新本机复测使用真实 Qwen3.5-4B，五个案例各一次模型调用，共 7,743 Token。五组注册断言、文件演练及每例两个 CPython 批次均通过。DAPI 初次因旧发布请求缺少审阅摘要而停在草稿，修正后沿已保存的五个发布、十个批次完成独立消费复核和应用撤销。续接阶段复用同一代码和批次，未再创建计算任务。此前暴露客户范围、证券去重及重复持仓问题的失败试验保留为本机基线。

```bash
npm run ci
npm run v2:spark-test
npm run v2:runtime-test
npm audit
```

如需有意识地再次产生模型调用并复跑冻结的M1代码阶段评测，可执行：

```bash
npm run v2:m1-eval
```

该命令顺序运行20个真实模型+Spark场景，并把报告写入忽略提交的`.v2-artifacts/evaluations/`；会产生按量模型费用，普通CI不会自动运行。它只报告代码阶段，不能替代完整E2E。

本机历史回放可执行 `npm run v2:e2e:smoke` 先跑 1 例，再执行 `npm run v2:e2e` 跑满 20 例。既有 20/20 报告复用了冻结的 M1 模型产物，每例包含 3 次 Spark 执行。当前真实模型 v3 评测另见[真实完整链路评测](live-lifecycle-evaluation.md)。

| 验证方式 | 证明范围 |
|---|---|
| 本文参考流程 | 已知 SQL 的实际结果、测试与交付文件可复刻 |
| CI 的 `TEST_DOUBLE` | 接口、流程与异常处理 |
| CI 的 MySQL 财富案例 | 真实同步、Spark 开发及文件演练、双批调度与消费、独立报告和单客户 CSV；生成器与审批为测试实现 |
| 历史 M1 产物回放 | 冻结代码的本机生命周期 |
| 真实模型 v3 | 按原任务、版本、发布与消费证据计算当前完成率 |

邀请认证回环预览使用`V2_PREVIEW_ADMIN_PASSWORD`启动`scripts/run-public-auth-preview.mjs`。该模式只用于UI/CSRF/角色测试，临时数据库随进程结束失效，绝不能作为公网地址分享。

进入[本机调度与发布](http://127.0.0.1:3100/v2/?module=schedules)可查看M2a文件演练、M2b摘要审批/计时发布以及M2c批次与恢复监控。页面中的“发布”仅为本机测试版本激活，接口保留`publicDeployed=false`。

进入[本机数据服务](http://127.0.0.1:3100/v2/?module=services)可从成功发布批次创建DAPI、执行查询测试、发布版本、组合XAPI并查看调用日志。创建应用令牌会仅显示一次，平台列表不返回令牌或哈希。

V2 CLI与MCP均使用同一个`/api/v2`：

```bash
npm run v2:cli -- services list --type dapi
npm run v2:cli -- services openapi --type xapi --id <SERVICE_ID>
echo '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"xapi_list","arguments":{}}}' | npm run v2:mcp --silent
```

外部调用令牌只通过`SHUDUO_APP_TOKEN`环境变量提供给CLI/MCP，不放进命令参数或MCP工具参数。旧`dataplatform`命令仍是V1模拟接口。

进入[本机数据源](http://127.0.0.1:3100/v2/?module=sources)查看真实CSV连接、元数据和结构变化；进入[本机离线同步](http://127.0.0.1:3100/v2/?module=sync)查看字段映射、运行证据与落地结果。

```bash
npm run v2:cli -- sources list
npm run v2:cli -- sync list
npm run v2:cli -- sync rows --table raw_positions
```

MCP 对应提供 `source_*`、`sync_*` 与 `ingestion_plan_*` 工具，与 GUI/CLI 使用同一 `/api/v2`。文件源使用仓库虚构 CSV；服务端配置的 MySQL 源从表白名单采集字段，显式启用同步后可做有界全量及快照增量。[MySQL 接入与验收](m4a-ingestion.md)

CI 的模型/执行器边界测试使用明确标注的 TEST_DOUBLE，不计入真实 Agent E2E 成功率。
Spark 检查才运行真正引擎，生成 `.v2-artifacts/spark-acceptance.json`。
后台版本/状态保存在独立 `.data/v2-platform.sqlite`，引擎输入输出在 `.v2-artifacts/`，均不提交 Git。

## 5. 公网上线的下一道门槛

公网验收需逐项核对 FC/OSS/RDS 成本、模型实测、隔离执行、邀请登录、云元数据库与正式 HTTPS。V2 私有部署和构包入口见 [README](../README.md)。构建产物和 CI 结果用于确认可交付的代码版本，环境验证以实际部署和业务证据为准。
操作恢复、版本与 UI 检查结果见 [验收记录](acceptance.md)。
