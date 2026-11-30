# M3：DAPI/XAPI 数据服务

日期：2026-09-14。当前范围为本机、虚构证券数据和单项目开发身份；不是公网或生产数据服务。

## 已实现链路

1. 从状态为SUCCEEDED、由墙上时钟调度、发布且独立断言通过的Spark批次选择结果。
2. 将客户资产结果写入独立业务SQLite快照；同一快照ID不能对应不同内容，十进制金额保持字符串两位精度。
3. DAPI声明返回字段、client_id可选参数、分页、超时和每分钟限流；实际查询后保存测试结果摘要。
4. 只有当前配置哈希存在成功测试才能发布；新版本与历史版本不可变，支持版本切换。
5. XAPI固定2—5个已发布DAPI的精确版本，首版按client_id声明式合并，不执行任意代码。
6. OpenAPI 3.1描述Bearer、参数、200/401/403/429/504响应。
7. 应用授权令牌仅显示一次，平台只存哈希；相同幂等请求不重复发令牌，丢失后撤销并重建。
8. 外部调用保存服务版本、应用、参数、状态码、耗时、行数和结果摘要，不记录令牌。
9. GUI、共享V2客户端、`shuduo` CLI与`shuduo-mcp`使用同一`/api/v2`资源；旧V1接口继续明确为模拟。
10. Data Agent读取已发布资源摘要，生成DAPI/XAPI方案；后端验证资源ID、版本、字段、超时和限流，人工应用后只创建草稿。

## 同任务受邀消费窗口

`SERVICE_CONSUMPTION_ONLY` 是默认关闭的分阶段验收范围。服务端同时要求受保护私有服务后端，缺失时启动失败，不能落入通用管理路由。`V2_PUBLIC_SERVICE_PLAN` 固定任务、包摘要、源发布批次、两个DAPI、组合XAPI和唯一应用名称；开始/结束时间最多相隔两小时。具体运行值保存在私有配置，禁止写入本文件或公开仓库。

管理员可按计划创建首次草稿、执行查询测试并发布其配置摘要；应用可授予计划内已发布服务的子集。界面默认授权持仓DAPI与组合XAPI，现金DAPI不单独授权。版本新增/切换、其他任务、邀请、代码及计算入口在这一范围内关闭；GUI与可信内部转发都执行相同检查。DAPI来源在实际消费前仍核对原任务/包/批次，XAPI固定引用本计划两个DAPI的已发布版本。

临时应用持久记录`expiresAt`，每次Bearer调用都校验到期状态，不能因移除窗口配置而成为长期凭证。创建响应不明时按原幂等键查询，响应仅返回原应用且`token:null`；本阶段不能换键补发，先撤销原应用并停止消费。窗口到期后指定管理员仍能撤销本阶段应用；服务端只读恢复后使用原阶段清理方案。历史成功调用可在应用撤销/到期后继续对照，但不证明应用当前有效。

XAPI查询的`service.steps`返回实际`alias`、`dapiId`、`dapiVersionId`，独立消费者可核对组合使用的确切版本。`scripts/verify-service-consumer.mjs`读取0600计划及令牌文件；未带`--execute`时只做本机计划验证。执行分为`consume`与外层撤销后的`revoked`，共用原期限和写前计数，最多40请求，未知结果不自动重试。其预期数据须来自独立业务断言；验收报告不包含令牌、响应行或认证头。鉴权与参数阶段拒绝由消费者报告留证，服务内部成功、限流及执行失败写入调用日志；两类证据不能混称。

本机HTTP/持久化、独立消费者协议测试和UI夹具均使用合成证券输入。当前实际部署与同任务云端消费是否完成，以受保护续接记录为准。

## 同源服务 Agent（2026-11-05）

精确发布交接支持普通本机原生任务的 [同源服务 Agent 规划](source-bound-service-agent.md)：按当前成功批次与固定 DAPI 版本生成并应用草稿，保留原请求恢复及来源失效时的只读历史。它与下文的消费者验收分别执行，不会因规划完成自动提升外部验收结论。

## V2 外部断言报告的来源绑定（2026-11-05）

原消费者继续执行独立业务预期、分页、授权、限流和撤销检查，不另建执行器。`SERVICE_CONSUMER_V2` 增加冻结来源：任务、代码版本/摘要、开发运行、业务口径、交付包、发布及成功发布批次，并记录 DAPI／XAPI 固定版本和配置摘要。来源声明不是授权；真实执行仍须当前批准、有效凭证、原固定窗口和请求额度。

确切审阅发布的两个批次和同包监控必须同时核验，私有数据服务才接受该来源。首例可用 [原发布批次消费核验](live-lifecycle-evaluation.md#核对两个原发布批次的授权消费) 核对同一应用的原 DAPI 与 XAPI 结果。V2 的 `privateFixture:true` 仅在 `testOnly:true` 和本机 HTTP 回环地址下使用，保留本机报告及 `MATCHED_ONLY`。

使用现有受保护文件作只读核对：

```sh
node scripts/verify-service-consumer.mjs \
  --plan /private/consumer-plan.json \
  --expected-source /private/frozen-source.json \
  --bind-evidence /private/task-evidence.json
```

`frozen-source.json` 是执行前确认的来源对象；`task-evidence.json` 是同一来源的受治理 API 回读。报告位置取自 `plan.reportFile`。四个文件都必须为当前用户所有、0600、非符号链接的普通文件。这种模式不读取令牌、不发请求、不写文件或评测状态；与 `--execute`、`--token-file`、`--phase` 混用会直接拒绝。旧窗口已结束仍可核对历史文件，不能借此继续执行旧计划。

V2 仍从受保护计划读取独立 `expectedRows`，不得从服务响应反推预期。报告只保存预期摘要、来源和必要固定版本，不保存预期行、响应行、令牌、认证头或原始查询参数。每个请求先记录目标、预期状态及查询摘要，再发一次 GET；只有成功响应通过断言后才记录实际版本证明、行摘要和调用编号摘要。未授权探测的目标元数据只是计划声明，403不能证明那个版本被读取过。两个 DAPI 都授权时仍可明确声明第四个未授权服务，不缩小原验证能力。

`responseDigest` 覆盖数据与分页；新增 `rowsDigest` 只覆盖数据行，与平台 `call.resultHash` 使用同一递归排序对象键的摘要口径。两者不能混比。平台消费投影的 `entry.source` 由已核验不可变清单及发布批次产生，包含代码和开发来源；`sourceVersions` 记录 XAPI 固定的两个 DAPI 版本，`call.configHash` 来自实际内部回查。

若同一服务已有后续查询，可从原报告的成功 XAPI 请求取 `callIdDigest`，在固定任务、包摘要和发布编号的证据 GET 上增加 `call_id_digest`。CLI 对应 `services task-evidence --call-id-digest`，MCP 参数为 `callIdDigest`。回读仍核对当前发布版本、调用归属、应用授权和同源快照；找不到对应记录时返回待核验。读取后沿用同一个 V2 绑定器核对外部断言。

纯函数 `bindExternalConsumption({expectedSource, plan, report, taskEvidence})` 不读文件、不发请求。它核对 V2 计划和完整两阶段报告、独立预期、目标 XAPI/固定子版本及同一实际调用；调用摘要必须匹配平台回执，不用另一条最近调用代替。非目标接口可来自同发布的另一个成功批次，目标 XAPI 及其子版本仍须属于原精确批次。调用超出原固定窗口时无法自动确认，不引入跨机器逐毫秒假设，也不自动重试。

| 结论 | 含义 |
|---|---|
| `MATCHED` | 私有测试范围的原生来源、HTTP消费者报告与平台回执一致，可列为外部验收候选 |
| `MATCHED_ONLY` | 本机或人工来源的报告绑定一致，不能升级为真实原生云端完成 |
| `UNMATCHED` | 来源、请求、版本、时序或调用无法对应；保留具体固定原因码 |
| `INELIGIBLE` | 旧 V1、未执行计划或显式合成证据，不能迁移为 V2 外部验收 |

所有结论的 `verificationScope` 都是 `REPORT_AND_PLATFORM_RECEIPT_CONSISTENCY`，`externalSystemVerified`、`agentIndependentE2E`、`publicDeployed` 保持false。即使文件互相一致，也不能单凭文件声明认证真实运行环境；实际验收仍须结合原执行、原接口和独立业务预期。现有内部消费报告和旧评测契约不会因此被改写。

## 历史本机证据

- 源发布批次：`7b1e764d-b655-4c14-a315-becf000a6123`，Spark3.5.7、调度触发、结果验证通过。
- 持仓DAPI：`fcff08ca-fef1-446a-ab76-ccdb3afef90f`，V1 `031f1214-d479-401e-9e7c-142020216de1`；CLIENT-001返回持仓市值1500.00、证券数2。
- 现金DAPI：`a964e250-b316-4b52-ab85-aa4c1e4c20f1`，V1 `c3ba30c0-ec91-4439-8863-7ea6e03421a0`；CLIENT-001返回现金300.00、总资产1800.00。
- 已发布XAPI：`a4427ed5-269e-40e1-abb5-322edede5169`，V1 `aa6baa72-6e40-4475-adeb-d6af2a615a51`，固定上述两个DAPI版本。
- 示例外部系统调用持仓DAPI得到CLIENT-001实际结果；调用XAPI得到CLIENT-002持仓750.00、证券数1、现金200.00、总资产950.00。
- 调用记录：DAPI `32348c2b-b0f2-4f0a-9de2-9c41ffa6729d`、XAPI `07736af6-6638-4b7f-a83c-a63550dec939`，均为V1、HTTP200、1行、约1ms。
- 验收应用`5f1d36b1-7d83-48ec-ac53-b6bad530dd4f`的明文令牌临时文件已删除，应用随后标记REVOKED，未留下无法管理的有效权限。
- 真实Data Agent方案`a20fe4a8-3e24-41f1-9df7-24e8d8306556`正确引用两条DAPI精确版本，模型qwen3-coder-plus，输入1185、输出223、合计1408 Token。
- 人工应用为XAPI草稿`7a941077-87fe-4e1d-b463-3cf8a93b3367`，路径`advisor-portfolio-insight`；遵照方案未测试、未发布、未发令牌。
- V2 CLI实际读取两条DAPI及已发布XAPI OpenAPI；V2 MCP通过`xapi_list`读取一条已发布和一条草稿XAPI，均未访问V1模拟路径。

## 版本、限流与浏览器收尾证据

- 持仓DAPI创建V2 `e3a83484-9d19-45b6-a64f-897b049e099b`，增加完整资产字段并设置1000ms超时、2次/分钟限流；实际测试`9c56989e-bca8-49e0-a156-843d26823684`通过后发布。
- 临时最小权限应用`9ae79227-0519-401e-862c-5fde0bd3682b`连续调用V2：CLIENT-001与CLIENT-002成功，第三次真实返回HTTP429和`RATE_LIMITED`；调用日志分别为`d837fc13-b379-4934-b142-33708d9fe271`、`b29f78b2-98c6-4d4b-a993-0dc7fcb92c01`、`93d4dee1-64a5-4cee-a819-6119be469cb8`。
- 验收后服务切回稳定V1 `031f1214-d479-401e-9e7c-142020216de1`；临时应用撤销，含明文令牌的临时文件删除且不可恢复。
- 浏览器实际切换到已发布XAPI，OpenAPI面板展开并显示正确端点；“实际查询测试”返回1行。
- 精确有效视口1280与768下`document.scrollWidth===innerWidth`；1280为目录+编辑器双栏，768为单栏，无页面级横向溢出。控制台警告/错误为0。
- 浏览器发现DAPI查询定义显示字面`\\n`，修复为真实换行并重新构建；不能只凭截图忽略可读性问题。

## 自动测试与当前边界

针对性测试覆盖独立业务快照、精度、参数分页、DAPI/XAPI版本、OpenAPI、一次性令牌、最小授权、撤销、持久化限流、超时、日志、模拟源拒绝、Agent方案约束以及CLI/MCP同源API。

全量CI为92/92通过，V2页面构建通过。本机M3已验收；超时由受控延迟执行器验证，当前真实SQLite查询约1—2ms，没有伪造线上慢查询。

云端数据库、受邀身份、公网端点、多实例限流一致性和生产密钥管理仍属于后续门槛；本机M3不能替代这些验收。

## 按审阅版本签发并恢复原凭证请求

在已发布的客户资产接口选择「仅指定客户」后，签发面板显示拟授权的线上版本。签发事务检查实际线上版本和版本配置摘要。如果版本已变更，服务返回 `409 APPLICATION_GRANT_VERSION_CHANGED`，应用记录保持原样。页面刷新目录后显示新版本，保留原客户与脱敏字段供重新审阅。

`POST /api/v2/data-services/applications` 可用 `expectedVersionGrants` 提交服务 UUID 到所审阅版本 UUID 的映射。映射须与 `serviceIds` 一一对应，需同时传 UUID 格式的 `Idempotency-Key`。受控试点仍沿各自的冻结授权合同。CLI 使用 `shuduo apps create --expected-versions SERVICE_ID=VERSION_ID --request-id UUID`，MCP `service_application_create` 接受 `expectedVersionGrants` 和 `requestId`。

首次签发响应丢失时，在原工作台选择「查看原签发结果」，或以原账号调用 `GET /api/v2/data-services/applications/requests/{requestId}`、`shuduo apps request --request-id UUID`、MCP `service_application_request`。回查显示应用编号、授权版本、状态和时间，令牌、客户编号、脱敏字段及令牌哈希不进入回执。原请求已受理时沿用原应用。浏览器只保留请求、服务与版本编号供刷新后恢复。原凭证仍有效但令牌遗失时，先撤销原凭证，再按审阅流程发起新的申请。

## 为同一客户一次授权多个接口

在数据服务工作台选中已发布的客户资产 DAPI 或 XAPI，将「客户范围」设为「仅指定客户」。在「同批次接口」下按需勾选持仓 DAPI、组合 XAPI 等服务。当前接口默认选中，其他接口逐项选择，列表显示每项的已发布版本。客户编号和脱敏字段适用于所选接口。未勾选的 DAPI 不获得直接调用权限，即使 XAPI 内部固定引用该 DAPI。

签发时，服务端检查所有所选版本及其所属发布批次和冻结快照。原版本已换版时需要重新核对，跨批次的审阅申请返回 `409 CUSTOMER_ACCESS_MIXED_BATCHES`。API、CLI 和 MCP 继续使用同一组 `serviceIds` 与 `expectedVersionGrants`。凭证只签发一次，原请求回查可核对全部授权版本。撤销后所有获授权的直接调用均失效。冻结消费试点仍使用原已批准的接口范围。
