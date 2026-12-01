# 从原交付包下载最小输入证明

## 使用目的

工程师在独立 Agent 的原交付文件区点击“读取原包输入证明”，确认原版本、目标表、目标行数和原批次读取行数，再下载证明 JSON。该文件与原包摘要绑定，独立于八份交付文件，原审阅批准继续绑定确切原包。

CSV 证明包含原输入需用的同步运行、同步配置、采集元数据、源版本、冻结输入和对应留存快照。MySQL 归档另包含原落地回执和核对增量保留仓位所需的历史提交。两类证据都按字段白名单导出。MySQL 证明记录同步请求摘要，省略原请求键、签名及连接配置。文件仍含所选虚构持仓和必要标识，应保存在项目的受保护位置。

原 CSV 不嵌入侧包，因为它可能还有未映射字段。使用者在本机另行提供原 CSV；核验会检查其字节摘要、结构及计数，不用一个 DELETE/增量文件替代完整目标。

## CSV 输入的离线检查

保留同一版本的交付包 JSON、输入证明 JSON 和原 CSV，以及从原审阅版本记录的可信包摘要。

```sh
node scripts/verify-saved-sync-sql-lifecycle.mjs \
  --input-only \
  --input-evidence /path/to/shuduo-input-evidence.json \
  --package-file /path/to/shuduo-delivery-package.json \
  --package-digest <ORIGINAL_SHA256> \
  --source-csv /path/to/original-source.csv \
  --project project-securities-lab \
  --actor local-engineer
```

项目和作者必须对应原包。上述身份是虚构本机示例。`--input-only` 与 `--input-evidence` 同用时只接受输入核验参数，省略 `--metadata` 和 `--landing-snapshots`。

成功结果仍为 `LOCAL_SAVED_INPUT_ONLY`，不表示已经生成代码、发布、调度、消费或完成自主 E2E。缺失、错批、损坏、跨身份或跨项目必须拒绝，不回退当前表或其他包。

## MySQL 归档输入的离线检查

将下载的输入证明 JSON 和确切交付包交给复核人，并从原审阅记录取得可信包摘要。全量和按键增量的 MySQL 留存归档均可凭这两份文件复核输入。

```sh
node scripts/verify-saved-sync-sql-lifecycle.mjs \
  --input-only \
  --input-evidence "$SYNC_DIR/mysql-input-evidence.json" \
  --package-file "$SYNC_DIR/delivery-package.json" \
  --package-digest "$SYNC_PACKAGE_DIGEST"
```

项目或原作者与默认本机示例不同时，传入对应的 `--project` 和 `--actor`。命令独立复核原快照、标准落地回执和必要的历史归档关联，无需整库、源库或 CSV。报告范围为 `LOCAL_SAVED_INPUT_ONLY`。

## 用输入证明复核同一发布

复核完整发布或单独核对授权消费时，可用 `--input-evidence` 代替 `--landing-snapshots`。保留原项目的元数据和业务快照，以及对应模式要求的原包、报表快照和溯源材料。CSV 仍需原始文件。复核器将附件与原发布的包编号和原输入元数据核对，再用原运行与调用记录检查双批结果。[同版链路复核](company-replication-playbook.md#核对-mysql-留存归档)

## API、CLI 与 MCP

- `GET /api/v2/delivery/packages/:id/input-evidence?packageDigest=<SHA256>`：沿用原包所有权、原版本和本机回环边界；只接受唯一完整摘要。
- `node bin/shuduo.mjs delivery input-evidence --id <PACKAGE_UUID> --package-digest <SHA256>`：输出同一份 JSON，可保存到项目自己的受保护文件。
- MCP 工具 `delivery_input_evidence`：只读，参数 `packageId`、`packageDigest`，不创建任务或授予权限。

CSV 协议为 `shuduo-sync-input-evidence/v1`，MySQL 为 `shuduo-mysql-sync-input-evidence/v1`。两者结构化证明的大小上限均为 3 MiB。离线原 CSV 上限为 5,000,000 字节。GUI 读取并核对结构、范围及内容摘要后才允许下载。失败清除旧材料，切换版本后只接收当前包的回执。

`evidenceHash` 用于内容完整性检查，协议保留 `immutableAuditVerified:false`、`sourceCsvIncluded:false`、`fullLifecycleE2E:false`。离线检查同时使用原包内容和可信原包摘要。CSV 来源还须提供原文件，MySQL 来源核对原留存归档及其落地证明。

## 兼容与验收

当前表、旧归档全量和新物化来源均可使用最小记录；旧全量 CSV 重放保持。新物化来源要求确切留存目标；旧全量若本来未留存快照，只能依原 CSV 重放核对，不补造历史归档。

本机实际 API/CLI/MCP 核对相同输出，覆盖零行清仓、旧来源、额外字段、嵌套对象、缺快照、摘要/项目/作者失配。导出不会运行模型、Spark、准备制品、审阅或发布。实际 Chrome 已下载文件并用该文件执行离线 CLI，桌面/420px、失败后下载撤下和原八文件保留已分别验证。Safari 下载方式复用原生 Blob 保存和文本备用，正式 Safari/公网验收仍单列，不以本机 Chrome 代替。

真实本机模型和 Spark 阶段留存的 MySQL 全量样本在 API、CLI、MCP 和 Chrome 390px 下载得到同一证明。用该证明和确切原包复现了此前从 SQLite 核验得到的原回执。增量夹具核对上一提交中的保留仓位，去掉必要历史记录或改写落地回执后会拒绝。

## 先在 Agent 内核验

原交付区也可直接[核验原包输入](package-input-check.md)，由后端按来源读取原登记 CSV 或 MySQL 原留存归档，返回只读输入回执。证明材料下载与直接核验分别记录。
