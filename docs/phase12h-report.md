# 第十二阶段 H 完成报告：网页真实统计展示

依据任务书 [phase12h-task.md](phase12h-task.md)（Codex 规划、Gemini 实现、待 DeepSeek 独立审核与用户试用），已完成管理员网页工作台「统计」页与本机 C++ 后台只读统计接口的接入与跨页联动。

---

## 一、实现与改动清单

### 1. 后端单一快照序列化与 HTTP 接口
- 新增 [statistics_query_json.h](../src/query/statistics_query_json.h) 与 [statistics_query_json.cpp](../src/query/statistics_query_json.cpp)：
  - 实现 `query::json::serializeStatisticsSnapshot(asOf, overview, ranking, overdueOnly)`，严格序列化 `ok`、`asOf`、`activeOverview` 与 `ranking`。
  - 复用 `Library::activeLoansOverview(today, overdueOnly)` 与 `query::build_book_borrow_ranking(library, today, scope)`。
  - `activeOverview.summary` 始终保留全库四项统计指标（`activeLoanCount`、`activeReaderCount`、`overdueLoanCount`、`overdueReaderCount`），`overdueContacts` 输出完整的 `contact` 对象（含 `hasPhone`、`phone`、`phoneLast4`、`hasEmail`、`email`、`hasLegacy`、`legacyContact`）、`overdueCount` 与 `earliestDueOn`。
  - 当业务口径出现 `InvalidDate` 时仍返回 HTTP `200`，并在对应区块置 `evaluationValid: false` 及 `null` 计数字段，不伪造 `0`。
- 新增 [statistics_service.h](../src/web/statistics_service.h) 与 [statistics_service.cpp](../src/web/statistics_service.cpp)：
  - 实现 `web::StatisticsService::getStatistics(scope, overdueOnly)`，通过唯一共享 `web::LibraryRepository::read(...)` 在单次互斥锁与同一本地日期 `today` 快照下完成状态总览与借阅排行榜计算。
- 更新 [web_server.cpp](../src/web/web_server.cpp)：
  - 静态白名单增加 `/statistics-view.js`。
  - 抽取并复用 `validateRawKeyValueSegments` 对严格原始键值分段进行校验（同时覆盖 POST 表单与 `/api/statistics` 查询串），避免 `httplib` 对完全相同 `k=v` 参数去重。
  - 挂载只读接口 `GET /api/statistics`（支持 `scope=allTime|last30Days` 与 `overdueOnly=0|1`，其余键名、非法值、重复键或非 `GET`/`HEAD` 方法分别返回 `400 InvalidArguments` 或 `405 MethodNotAllowed`；缺失或损坏数据文件返回 `503`）。
- 更新 [book_query_service.cpp](../src/web/book_query_service.cpp)、[web_main.cpp](../src/web_main.cpp) 与 [CMakeLists.txt](../CMakeLists.txt)：
  - `/api/health` 的 `phase` 更新为 `"phase12h"`；控制台启动横幅更新为 `phase12h：图书/读者/借还/费用/统计可用`。
  - 将 `statistics_query_json.cpp` 纳入 `library_core`，`statistics_service.cpp` 纳入 `library_web`，新增 `statistics_service_verify` 测试目标。

### 2. 前端适配器、统计视图与跨页联动
- 更新 [http-data-access.js](../ui-prototype/http-data-access.js)：
  - 新增 `enrichOverdueContact`、`enrichStatisticsSnapshot` 与 `getStatistics({ scope, overdueOnly })`。
- 新增 [statistics-view.js](../ui-prototype/statistics-view.js)：
  - 提供独立模块 `window.LibraryStatisticsView.create(host)`，包含「在借与逾期总览」与「书籍借阅排行榜」双子视图。
  - 在借与逾期总览支持「全部未归还」「仅逾期未还」「逾期联系名单」三切换态及「查看全库欠费名单（前往费用页）」直达入口（`[data-real-jump-fees-unpaid="true"]`），列表行支持直跳书目详情（`[data-real-jump-book-detail]`）、读者详情（`[data-real-jump-reader-detail]`）、去还书（`[data-real-jump-return-loan]`）与查费用（`[data-real-jump-fees-reader]`）。
  - 书籍借阅排行榜支持「累计榜／最近 30 天榜」与「仅前 10 项／全部结果」切换（「仅前 10 项／全部」仅切片显示行，不改动区间入榜种类与合计借阅次数汇总），并内置请求序号防竞态保护。
- 更新 [index.html](../ui-prototype/index.html)、[app.js](../ui-prototype/app.js)、[readers-view.js](../ui-prototype/readers-view.js)、[circulation-view.js](../ui-prototype/circulation-view.js) 与 [fees-view.js](../ui-prototype/fees-view.js)：
  - 引入 `statistics-view.js` 并挂载 `statisticsModule`；顶部横幅更新为「本机真实数据 · 图书/读者/借还/费用/统计可用」。
  - `readersModule.openReaderPreset` 与 `feesModule.openUnpaidPreset` 支持从统计页直跳打开；所有写操作成功（新增书籍、新增馆藏、新增／编辑读者、借书／还书／续借、缴费结算）均标脏 `statisticsModule`，切回「统计」时自动拉取最新快照。
  - `?mode=demo` 与 `file://` 演示模式继续保持隔离。

### 3. 测试与文档更新
- 新增 C++ 单元测试 [verify_statistics_service.cpp](../tests/verify_statistics_service.cpp)。
- 新增 HTTP 集成测试 [verify_web_statistics.cjs](../tests/verify_web_statistics.cjs)。
- 更新现有回归与 UI 测试脚本：[verify_start_web.cjs](../tests/verify_start_web.cjs)、[verify_web_http.cjs](../tests/verify_web_http.cjs)、[verify_web_write.cjs](../tests/verify_web_write.cjs)、[verify_web_circulation.cjs](../tests/verify_web_circulation.cjs)、[verify_web_fines.cjs](../tests/verify_web_fines.cjs)、[verify_ui_modes.cjs](../tests/verify_ui_modes.cjs)。
- 更新文档：[ui-contract-draft.md](ui-contract-draft.md)、[README.md](../README.md)、[ROADMAP.md](../ROADMAP.md) 及本报告 [phase12h-report.md](phase12h-report.md)。

---

## 二、验证结果与覆盖边界（Gemini 自测结果，待 DeepSeek 独立审核）

### 1. C++ 构建与全部 8 项单元测试（于最终代码改动后执行）
- `cmd /c build.cmd`：`[60/60] Linking CXX executable library_web.exe`，退出码 `0`。
- 总计 `1036` 项检查／断言，`0` 失败：
  - `build\store_verify.exe`：`CHECKS: 262, FAILURES: 0`
  - `build\loan_verify.exe`：`CHECKS: 398，FAILURES: 0`
  - `build\fine_verify.exe`：`CHECKS: 34，FAILURES: 0`
  - `build\statistics_verify.exe`：`CHECKS: 21，FAILURES: 0`
  - `build\reader_query_verify.exe`：`CHECKS: 67, FAILURES: 0`
  - `build\circulation_verify.exe`：`circulation_verify: 86 checks, 0 failures`
  - `build\fine_service_verify.exe`：`ALL PHASE 12G FINE SERVICE C++ CHECKS PASSED (102 assertions)`
  - `build\statistics_service_verify.exe`：`ALL PHASE 12H STATISTICS SERVICE C++ CHECKS PASSED (66 assertions)`

### 2. JS 语法、Node HTTP 集成、DOM 桩回归与探针（于最终代码改动后执行）
- `node --check` 检查 `ui-prototype\app.js`、`http-data-access.js`、`readers-view.js`、`circulation-view.js`、`fees-view.js`、`statistics-view.js`：退出码 `0`。
- `node tests\verify_start_web.cjs`：`ALL PHASE 12C LAUNCHER ARGUMENT BOUNDARY TESTS PASSED`
- `node tests\verify_web_http.cjs`：`ALL PHASE 12C HTTP BACKEND CHECKS PASSED (port 8604)`
- `node tests\verify_web_write.cjs`：`ALL PHASE 12D HTTP WRITE, LOCK, CONCURRENCY & PERSISTENCE TESTS PASSED`
- `node tests\verify_web_readers.cjs`：`ALL PHASE 12E HTTP READER CRUD, CONCURRENCY, LOCK & LEGACY COMPAT TESTS PASSED`
- `node tests\verify_web_circulation.cjs`：`ALL PHASE 12F HTTP CIRCULATION, LOCK, CONCURRENCY & PERSISTENCE TESTS PASSED`
- `node tests\verify_web_fines.cjs`：`ALL PHASE 12G HTTP FINES, CONCURRENCY, LOCK & PERSISTENCE TESTS PASSED`
- `node tests\verify_web_statistics.cjs`：`ALL PHASE 12H HTTP STATISTICS, SNAPSHOT, MUTATION SYNC & BOUNDARY TESTS PASSED`
- `node tests\verify_ui_modes.cjs`：`ALL PHASE 12H UI DATA ACCESS, FEES, STATISTICS & FIX REGRESSIONS PASSED (DOM stub)`
- `node build\_review_phase12f\probe_ui_gaps.cjs`：退出码 `0`（6 项探针校验全部正常）。

### 3. 隔离环境实机浏览器 E2E 复核（宿主签名已校验）
- 启动临时实例 `build\library_web.exe --port 52127 --data .tmp_p12h_browser\library.txt`（独立临时测试集，未触碰正式库），由浏览器子代理实测并通过 `BROWSER_HOST_FACTS` 验证（`visited_origins: http://127.0.0.1:52127`，`blocked_origins: none`）：
  - 顶部横幅显示 `本机真实数据 · 图书/读者/借还/费用/统计可用`。
  - 「在借与逾期总览」初始展示 `3 册` / `2 位` / `2 册` / `1 位` 与 3 条未还明细（`#201`、`#202`、`#203`）；切换「仅逾期未还」后明细筛选为 2 条且 4 项 KPI 保持不变；切换「逾期联系名单」仅显示 `#101 旧手机逾期甲`（`微信: old_jia`、`2 册`），已还仍欠费的 `#103 已还欠费丙` 不混入逾期联系表。
  - 点击 `[data-real-jump-fees-unpaid="true"]` 正常直达「费用」全库欠费名单并展示 `#103 已还欠费丙`（`0 册`、`¥0.40`）。
  - 「书籍借阅排行榜」验证 `累计榜`（入榜 `12` 种 / `15` 次，零借阅 `#22` 排除，「仅前 10 项／全部结果」切换 `10` 行 vs `12` 行且汇总不变）与 `最近 30 天榜`（`10` 种 / `11` 次，`#11`、`#12` 排除），并验证点击 `#10 《榜首系统》` 直达「图书与馆藏」详情面板。
  - 通过统计页「去还书」跳往「借还办理」完成借阅 `#201` 归还后，不点手动刷新直接切回「统计」，界面自动刷新为 `2 册` / `2 位` / `1 册` / `1 位` 与 2 条未还明细（`#202`、`#203`）。
  - 全程 `console`/`pageerror` 错误为 `0`，`page.networkRequests()` 中 HTTP `>= 400` 响应为 `0`（注：浏览器 HUD 记录到首屏期间一条取消请求 `GET http://127.0.0.1:52127/api/health -> net::ERR_ABORTED`）。

### 4. 正式数据与收尾状态
- 临时服务与 `.tmp_p12h_browser` 已完全清理，当前无残留 `library_web.exe` 进程或 `.tmp*` 目录。
- 正式数据文件 `build\data\library.txt` 的 SHA-256 保持不变：`B1EEAAC944F77B9C75B238F97F2B6D9B7C7865A774D2F3E89B5BEE0E5B7ED26C`。
- 当前第十二阶段 G 与 H 均处于「Gemini 实现与自测完成、待 DeepSeek 集中独立审核与用户试用」状态，未执行 `git commit` / `git push`。
