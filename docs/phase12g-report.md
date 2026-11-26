# 第十二阶段 G 完成报告：网页真实费用查询与全额缴费登记

依据任务书 [phase12g-task.md](phase12g-task.md)（Codex 规划、Gemini 实现、待 DeepSeek 独立审核与用户试用），已完成管理员网页工作台「费用」页与本机 C++ 后台接口的真实读写接入。

---

## 一、实现与改动清单

### 1. 后端查询序列化与服务层（复用唯一共享 `web::LibraryRepository`）
- 新增 [fine_query_json.h](../src/query/fine_query_json.h) 与 [fine_query_json.cpp](../src/query/fine_query_json.cpp)：
  - 提供 `query::json::serializeReaderFineSummary`、`serializeUnpaidFinesOverview`、`serializePaymentSettled`。
  - 复用 `query::build_reader_fine_summary`、`query::build_unpaid_fines_overview` 与 `Library::borrowEligibility` / `Library::settleAllReaderFines`。
  - 新增费用接口中的所有 `*Cents` 字段统一序列化为十进制整数字符串（如 `"30"`、`""` 不输出，正常 `"0"` / `"900719925474099305"`），发生 `InvalidDate` 或 `Overflow` 时仍返回 HTTP `200`、保留 `reader` 身份字段，同时置 `evaluationValid: false`、`canSettle: false` 与总额 `null`。
  - 逐笔计费明细输出明确状态 `fineStatus`：`AccruingUnpaid`、`ReturnedUnpaid`、`Settled`、`ExemptLegacy`、`NoFine`。
- 新增 [fine_service.h](../src/web/fine_service.h) 与 [fine_service.cpp](../src/web/fine_service.cpp)：
  - 实现 `web::parseStrictNonNegativeInt64`（仅接受 `[0-9]+`，拒绝空白、正负号、小数点、科学计数法与 `int64` 溢出）。
  - 实现 `web::FineService::getReaderFines`、`getUnpaidOverview` 与 `settleReaderFines`（复用共享 `LibraryRepository` 互斥锁与锁内 `today`，强制核对 `expectedAsOf == today` 与重算未结清金额一致；0 元余额先于日期比对拦截返回 `409 NoUnpaidFine` 且不消耗 `paymentId`；跨日或金额不一致返回 `409 StaleConfirmation`；`InvalidDate`/`Overflow`/`PaymentIdExhausted` 返回 `409`；写盘失败自动回滚内存并返回 `500 SaveFailed`）。
- 更新 [book_query_service.cpp](../src/web/book_query_service.cpp)：`getHealth()` 的 `phase` 更新为 `"phase12g"`。
- 更新 [web_server.cpp](../src/web/web_server.cpp)：静态资源白名单加入 `/fees-view.js`（既有 `/assets/demo-payment-qr.svg` 保留），挂载 `GET /api/readers/{readerId}/fines`、`GET /api/fines/unpaid` 与 `POST /api/readers/{readerId}/payments`。
- 更新 [web_main.cpp](../src/web_main.cpp)：启动控制台提示更新为 `phase12g：图书/读者/借还/费用可用，统计待接入`。
- 更新 [CMakeLists.txt](../CMakeLists.txt)：将 `src/query/fine_query_json.cpp` 纳入 `library_core`，将 `src/web/fine_service.cpp` 纳入 `library_web`，新增 `fine_service_verify` 测试目标。

### 2. 前端适配器、费用模块与跨页联动
- 更新 [http-data-access.js](../ui-prototype/http-data-access.js)：
  - 新增纯字符串高精度金额工具 `normalizeCentsString`、`compareCentsStrings`、`isPositiveCentsString`、`formatCentsStringYuan`，并升级 `formatYuan` 兼容字符串输入，确保超过 JS 安全整数 `2^53 - 1` 的整数分无损显示、比较与回传。
  - 接入 `getReaderFines`、`getUnpaidFinesOverview` 与 `settleReaderFines`。
- 新增 [fees-view.js](../ui-prototype/fees-view.js)：
  - 提供独立模块 `window.LibraryFeesView`，包含「读者费用明细」与「全库欠费名单」双页签，采用局部槽位（`#real-fee-date-badge`、`#real-fee-unpaid-count-badge`、`#real-fee-detail-slot`、`#real-fee-unpaid-slot`）更新，复用 `LibraryReaderPicker`（支持姓名／编号搜索、同名读者 `#id` 与手机尾号区分、中文输入法 `IME` 期间不重建输入框 DOM 节点）。
  - 确认弹窗嵌入 `assets/demo-payment-qr.svg` 并明确标注「演示二维码，不可付款」，点击/扫码不自动提交，须由管理员点击「已收款，登记结算」发起 POST，带提交防连击锁、`409 StaleConfirmation` 刷新重核、`WriteTimeout` 不自动重发及 `201` 刷新失败保留回执保护，结算后准确提示 `Ok` / `HasOverdue` / `LimitReached` / `InvalidDate`。
- 更新 [index.html](../ui-prototype/index.html)、[app.js](../ui-prototype/app.js)、[readers-view.js](../ui-prototype/readers-view.js)、[circulation-view.js](../ui-prototype/circulation-view.js)：
  - 引入 `fees-view.js` 并挂载 `feesModule`；顶部状态条更新为「本机真实数据 · 图书/读者/借还/费用可用」；真实模式下仅「统计」继续显示「Phase 12G 暂未接入真实读写」。
  - 读者详情与借还页逾期／欠费提示加入 `[data-real-jump-fees-reader]` 直跳按钮；读者联系方式变更、借还写操作与全额缴费互标跨页脏状态并自动刷新；`?mode=demo` 与 `file://` 继续完全隔离。

### 3. 测试与文档更新
- 新增 C++ 单元测试 [verify_fine_service.cpp](../tests/verify_fine_service.cpp)。
- 新增 HTTP 集成与并发/文件锁测试 [verify_web_fines.cjs](../tests/verify_web_fines.cjs)。
- 更新现有测试以适配 `phase12g`、`/fees-view.js` 与费用模块回归：[verify_start_web.cjs](../tests/verify_start_web.cjs)、[verify_web_http.cjs](../tests/verify_web_http.cjs)、[verify_web_write.cjs](../tests/verify_web_write.cjs)、[verify_web_circulation.cjs](../tests/verify_web_circulation.cjs)、[verify_ui_modes.cjs](../tests/verify_ui_modes.cjs)。
- 更新文档：[ui-contract-draft.md](ui-contract-draft.md)、[README.md](../README.md)、[ROADMAP.md](../ROADMAP.md) 及本报告 [phase12g-report.md](phase12g-report.md)。

---

## 二、验证结果与覆盖边界

### 1. C++ 构建与全套验证（于最终代码改动后执行）
- `cmd /c build.cmd`：`[52/52] Linking CXX executable library_web.exe`，退出码 `0`。
- 全部 7 项 C++ 验证程序全部通过（总计 `970` 项断言，`0` 失败）：
  - `build\loan_verify.exe`：`CHECKS: 398，FAILURES: 0`
  - `build\store_verify.exe`：`CHECKS: 262, FAILURES: 0`
  - `build\statistics_verify.exe`：`CHECKS: 21，FAILURES: 0`
  - `build\fine_verify.exe`：`CHECKS: 34，FAILURES: 0`
  - `build\reader_query_verify.exe`：`CHECKS: 67, FAILURES: 0`
  - `build\circulation_verify.exe`：`circulation_verify: 86 checks, 0 failures`
  - `build\fine_service_verify.exe`：`ALL PHASE 12G FINE SERVICE C++ CHECKS PASSED (102 assertions)`（含可控时钟下 10 分/日、应还次日起算、`ExemptLegacy` vs `ReturnedUnpaid`、先缴后还次日续增与 `HasOverdue`、先还后缴、`LimitReached`、0 元不消耗 `paymentId`、跨日 `StaleConfirmation`、> `2^53` 精度与严格解析、`InvalidDate`/`Overflow` 与多线程并发不丢写）。

### 2. JS 语法、Node HTTP/DOM 桩回归与前端探针（于最终改动后执行）
- 对 `ui-prototype/*.js` 执行 `node --check`：全部退出码 `0`。
- `node tests\verify_start_web.cjs`：`ALL PHASE 12C LAUNCHER ARGUMENT BOUNDARY TESTS PASSED`
- `node tests\verify_web_http.cjs`：`ALL PHASE 12C HTTP BACKEND CHECKS PASSED (port 19000)`
- `node tests\verify_web_write.cjs`：`ALL PHASE 12D HTTP WRITE, LOCK, CONCURRENCY & PERSISTENCE TESTS PASSED`
- `node tests\verify_web_readers.cjs`：`ALL PHASE 12E HTTP READER CRUD, CONCURRENCY, LOCK & LEGACY COMPAT TESTS PASSED`
- `node tests\verify_web_circulation.cjs`：`ALL PHASE 12F HTTP CIRCULATION, LOCK, CONCURRENCY & PERSISTENCE TESTS PASSED`
- `node tests\verify_web_fines.cjs`：`ALL PHASE 12G HTTP FINES, CONCURRENCY, LOCK & PERSISTENCE TESTS PASSED`（涵盖同源与参数校验、`v6` 历史已还免追收与只读不改字节、Windows 文件锁 `500 SaveFailed` 回滚与解锁重试迁移 `v8`、重复提交+还书+改联系方式+新增馆藏同进程并发、未来日期 `InvalidDate` 与破损/缺失 `503` 恢复）。
- `node tests\verify_ui_modes.cjs`：`ALL PHASE 12G UI DATA ACCESS, FEES MODULE, PRECISION & FIX REGRESSIONS PASSED (DOM stub)`（含 `900719925474099305` > `2^53` 字符串无损渲染与提交、IME 输入稳定性、演示二维码点击零 POST、`409 StaleConfirmation`/`WriteTimeout`/`refreshWarning`、`Ok`/`HasOverdue`/`LimitReached` 与 `file://` 模式隔离）。
- `node build\_review_phase12f\probe_ui_gaps.cjs`：6 项回归探测均正常（`contentPaneReplaced: false`、`pageClaimsNoDebt: false`、`oldLoanStillActionable: false`）。

### 3. 真实浏览器端到端验收（隔离测试实例）vs 桩环境边界
- **真实浏览器实测（`http://127.0.0.1:54744/` 隔离测试夹具）**：验证了首页横幅「本机真实数据 · 图书/读者/借还/费用可用」、读者 `#101 张伟` 跳转费用账单（`¥0.70` 含在借逾期 `¥0.50` ＋ 已还待缴 `¥0.20`）、「全库欠费名单（2）」点击 `#102 李敏`（`¥0.30`）、确认弹窗加载 `assets/demo-payment-qr.svg`（HTTP `200`，渲染尺寸 `148×148`）及点击二维码卡片不闭合也不发 POST、提交「已收款，登记结算」成功生成缴费 `#1` 并恢复资格、名单减为 `1` 人、输入框「张」不被清空、整页刷新后读者与缴费历史均持久化、以及「统计」仍维持 `Phase 12G 暂未接入真实读写`；全程控制台 `0` 报错、`0` 个 4xx/5xx 响应（快速切页取消产生 5 次预期内 `net::ERR_ABORTED`）。
- **桩/服务层验证边界说明**：超过 `2^53` 整数分（`900719925474099305`）、`409 StaleConfirmation`、`NoUnpaidFine`、未来日期 `InvalidDate`、`Overflow`、`500 SaveFailed`（Windows 文件读锁）与同进程多线程并发由 C++ 服务单测、HTTP 集成测试及 Node DOM 桩验证覆盖，未在真实浏览器中重复构造；正式端跨午夜钟表由服务端本地日期锁死控制。

### 4. 正式数据文件与工作区洁净度
- 正式数据 `build\data\library.txt` `SHA-256` 保持未变：`B1EEAAC944F77B9C75B238F97F2B6D9B7C7865A774D2F3E89B5BEE0E5B7ED26C`。
- 所有临时测试目录（`.tmp_*`）与临时服务进程均已清理，未执行 `git commit` / `git push`。
