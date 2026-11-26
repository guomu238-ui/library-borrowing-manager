# 第十二阶段 F 完成报告：网页真实借书、还书与续借（phase12f）

## 一、交付摘要

已完成 `docs/phase12f-task.md` 规定的全部真实借书、还书与续借闭环开发，未触及范围外项目（费用结算写操作、网页费用/统计业务页、预约、登录、分类管理、`git commit`/`push` 及正式数据文件 `build/data/library.txt`）。

### 1. C++ 核心查询与 JSON 序列化层
- 新增 [loan_query.h](file:///d:/c盘转移/ChatGPT/图书借阅管理程序/src/query/loan_query.h) 与 [loan_query.cpp](file:///d:/c盘转移/ChatGPT/图书借阅管理程序/src/query/loan_query.cpp)：抽取不依赖 HTTP 的只读查询 DTO 与预览计算，提供 `build_loan_record_item`、`list_loans_by_reader`、`find_active_loan_by_copy`、`get_loan_detail`、`preview_borrow`，直接复用 `Library::borrowEligibility`、`Library::renewalEligibility`、`fine::calculateLoanFine`、`query::build_reader_summary` 与 `query::get_book_detail`。遇 `InvalidDate` / 溢出 / 超额付款时显式标注 `fineValid = false` 或 `evaluationValid = false`，绝不输出误导性金额。
- 更新 [book_catalog_json.h](file:///d:/c盘转移/ChatGPT/图书借阅管理程序/src/query/book_catalog_json.h) / [book_catalog_json.cpp](file:///d:/c盘转移/ChatGPT/图书借阅管理程序/src/query/book_catalog_json.cpp) 与 [reader_query_json.h](file:///d:/c盘转移/ChatGPT/图书借阅管理程序/src/query/reader_query_json.h) / [reader_query_json.cpp](file:///d:/c盘转移/ChatGPT/图书借阅管理程序/src/query/reader_query_json.cpp) 导出对象拼接函数，并新增 [loan_query_json.h](file:///d:/c盘转移/ChatGPT/图书借阅管理程序/src/query/loan_query_json.h) / [loan_query_json.cpp](file:///d:/c盘转移/ChatGPT/图书借阅管理程序/src/query/loan_query_json.cpp) 输出纯 UTF-8 JSON（可选日期/数值缺失统一为 `null`）。

### 2. 共享仓库、借还应用服务与 HTTP 路由层
- 扩展 [library_repository.h](file:///d:/c盘转移/ChatGPT/图书借阅管理程序/src/web/library_repository.h) 与 [library_repository.cpp](file:///d:/c盘转移/ChatGPT/图书借阅管理程序/src/web/library_repository.cpp)：增加可注入测试级 `DateProvider`，在唯一互斥锁内同步求值当次 `today`；同步适配 [book_query_service.cpp](file:///d:/c盘转移/ChatGPT/图书借阅管理程序/src/web/book_query_service.cpp) 与 [reader_service.cpp](file:///d:/c盘转移/ChatGPT/图书借阅管理程序/src/web/reader_service.cpp)，并将 `GET /api/health` 的 `phase` 升级为 `phase12f`、`mode` 为 `local-workbench`。正式二进制入口绝不开放外部伪造日期参数或接口。
- 新增 [circulation_service.h](file:///d:/c盘转移/ChatGPT/图书借阅管理程序/src/web/circulation_service.h) 与 [circulation_service.cpp](file:///d:/c盘转移/ChatGPT/图书借阅管理程序/src/web/circulation_service.cpp)：共用唯一 `web::LibraryRepository` 实例与锁协调以下真实读写，并在锁内先校验确认单快照（`expectedAsOf`、`expectedDueOn`、`expectedRenewalCount`），不一致返回 `409 StaleConfirmation`：
  - `GET /api/loans?readerId=<int>&state=active|all`
  - `GET /api/loans?copyId=<int>&state=active`
  - `GET /api/loans/{loanId}`
  - `GET /api/circulation/borrow-preview?readerId=<int>&copyId=<int>`
  - `POST /api/loans`（复用 `Library::borrowBook` 与 `storage::save_library` 原子落盘 `library-data 8`）
  - `POST /api/loans/{loanId}/return`（复用 `Library::returnBook`，与缴费解耦，返回后实时重算欠费与资格）
  - `POST /api/loans/{loanId}/renew`（复用 `Library::renewLoan`，守卫 0～15 天窗口与最多 2 次上限）
- 更新 [web_server.cpp](file:///d:/c盘转移/ChatGPT/图书借阅管理程序/src/web/web_server.cpp) 与 [CMakeLists.txt](file:///d:/c盘转移/ChatGPT/图书借阅管理程序/CMakeLists.txt)：将 `/circulation-view.js` 纳入静态白名单，挂载上述 6 条借还/续借端点（沿用严格 `Origin`/`Host`/`Sec-Fetch-Site`、`X-Library-Write: 1`、严格表单键值对校验），并注册 `circulation_verify` 测试可执行文件。

### 3. 前端模块与跨页联动
- 扩展 [http-data-access.js](file:///d:/c盘转移/ChatGPT/图书借阅管理程序/ui-prototype/http-data-access.js)：新增 `listLoansByReader`、`findActiveLoanByCopy`、`getLoanDetail`、`previewBorrow`、`borrowLoan`、`returnLoan`、`renewLoan`（保留 `30000 ms` 有界写超时与 `WriteTimeout`/`NetworkUncertain` 不重发约定）。
- 扩展 [reader-picker.js](file:///d:/c盘转移/ChatGPT/图书借阅管理程序/ui-prototype/reader-picker.js)：让 `createReaderPicker` 支持 `asyncSearch`、`initialItem`、`itemsById` 缓存与 `searchingText`，保持同步演示模式完好。
- 新增 [circulation-view.js](file:///d:/c盘转移/ChatGPT/图书借阅管理程序/ui-prototype/circulation-view.js)：实现实盘「借书」「还书（按副本／借阅号／读者）」「续借」三合一工作台、共享确认弹窗（防连击提交、`409 StaleConfirmation` 引导刷新不静默重试、`WriteTimeout`/`NetworkUncertain` 结果未明提醒）、无 `AbortController` 仍成立的递增序号与活跃页守卫（`selectionSeq`、`postSaveSeq`、`previewSeq`、`lookupSeq`、`listSeq`、`isPageActive()`），以及缺库/损坏库显式提示。
- 更新 [index.html](file:///d:/c盘转移/ChatGPT/图书借阅管理程序/ui-prototype/index.html)、[readers-view.js](file:///d:/c盘转移/ChatGPT/图书借阅管理程序/ui-prototype/readers-view.js) 与 [app.js](file:///d:/c盘转移/ChatGPT/图书借阅管理程序/ui-prototype/app.js)：顶部切换为 `本机真实数据 · 图书/读者/借还可用`；「图书与馆藏」「读者」详情面板新增实盘快捷跳转（`去借出此册`、`办理借书`、`去还书`、`去续借`，跳转时向后台重新拉取最新数据）；完成借还写盘或新增书籍/馆藏/读者维护后互相标脏并自动刷新；「费用」「统计」在真实模式下维持「Phase 12F 暂未接入真实读写」隔离占位，不将任何真实 ID 送入模拟流程。
- 同步更新契约与项目说明：[ui-contract-draft.md](file:///d:/c盘转移/ChatGPT/图书借阅管理程序/docs/ui-contract-draft.md)、[README.md](file:///d:/c盘转移/ChatGPT/图书借阅管理程序/README.md)、[ROADMAP.md](file:///d:/c盘转移/ChatGPT/图书借阅管理程序/ROADMAP.md)。

---

## 二、自动化与实机浏览器验证记录

### 1. 全量编译与静态检查
- `cmd /c build.cmd`（MSVC 19.44 / C++17 `/utf-8 /W4` / Ninja）：全部 43 个构建步骤通过，零错误。
- `node --check` 检查 `http-data-access.js`、`reader-picker.js`、`readers-view.js`、`circulation-view.js`、`app.js` 全部通过。

### 2. C++ 核心与服务端单测（共 868 项检查，0 失败）
- `build\loan_verify.exe`：`CHECKS: 398，FAILURES: 0`
- `build\store_verify.exe`：`CHECKS: 262, FAILURES: 0`
- `build\statistics_verify.exe`：`CHECKS: 21，FAILURES: 0`
- `build\fine_verify.exe`：`CHECKS: 34，FAILURES: 0`
- `build\reader_query_verify.exe`：`CHECKS: 67, FAILURES: 0`
- [tests/verify_circulation_service.cpp](file:///d:/c盘转移/ChatGPT/图书借阅管理程序/tests/verify_circulation_service.cpp)（`build\circulation_verify.exe`）：`circulation_verify: 86 checks, 0 failures`（覆盖可控时钟续借 16/15/0/-1 天边界、2 次上限、排行榜次数不被续借增加、跨日与并发 `StaleConfirmation`、同日还后重借、含未来缴费记录 `InvalidDate` 读者归还与 `ReturnBeforeBorrow` 拦截、以及 5 线程跨模块并发不丢写）。

### 3. Node.js HTTP 接口与前端 DOM 桩回归（全部通过）
- [tests/verify_ui_modes.cjs](file:///d:/c盘转移/ChatGPT/图书借阅管理程序/tests/verify_ui_modes.cjs)：`ALL PHASE 12F UI DATA ACCESS, CIRCULATION MODULE & RACE TESTS PASSED (DOM stub)`（包含有／无 `AbortController` 两种环境下借书、续借、还书、`409 StaleConfirmation`、`WriteTimeout` 防连击、跨页脏刷新、模式隔离及演示回归）。
- [tests/verify_start_web.cjs](file:///d:/c盘转移/ChatGPT/图书借阅管理程序/tests/verify_start_web.cjs)：`ALL PHASE 12C LAUNCHER ARGUMENT BOUNDARY TESTS PASSED`
- [tests/verify_web_http.cjs](file:///d:/c盘转移/ChatGPT/图书借阅管理程序/tests/verify_web_http.cjs)：`ALL PHASE 12C HTTP BACKEND CHECKS PASSED`
- [tests/verify_web_write.cjs](file:///d:/c盘转移/ChatGPT/图书借阅管理程序/tests/verify_web_write.cjs)：`ALL PHASE 12D HTTP WRITE, LOCK, CONCURRENCY & PERSISTENCE TESTS PASSED`
- [tests/verify_web_readers.cjs](file:///d:/c盘转移/ChatGPT/图书借阅管理程序/tests/verify_web_readers.cjs)：`ALL PHASE 12E HTTP READER CRUD, CONCURRENCY, LOCK & LEGACY COMPAT TESTS PASSED`
- [tests/verify_web_circulation.cjs](file:///d:/c盘转移/ChatGPT/图书借阅管理程序/tests/verify_web_circulation.cjs)：`ALL PHASE 12F HTTP CIRCULATION, LOCK, CONCURRENCY & PERSISTENCE TESTS PASSED`（涵盖安全头 `403`/`400`/`404`/`409`、借出减库存/上限 3/重复借出拦截、旧借阅号归还不误还新借阅、`NotYetOpen` 与续借锁后重试、全部三类写接口真实 Windows 文件锁 `500 SaveFailed` 与解锁重试、同进程跨模块并发、缺失与损坏文件保护、`v6` 升级 `v8` 及重启持久化）。

### 4. 隔离实例真实浏览器（Chromium）端到端验收
- 在独立临时目录运行 `build\library_web.exe --port 4189`，经浏览器交互完成并核实：
  1. 首页进入实盘工作台（`本机真实数据 · 图书/读者/借还可用`，`服务器日期：2026-11-26`），从 `#1《深入理解计算机系统》` 详情页点击 `馆藏 #101`「去借出此册」自动预填并选中 `#1 林清音` 后成功借出（生成借阅 `#202`，`2026-11-26 → 2026-12-26`）。
  2. 切换至「图书与馆藏」确认 `#101` 已更新为 `已借出`，切换至「读者」确认 `#1 林清音` 为 `1 / 3 册`，并从 `#2 陈明远` 的 `#201` 点击「去续借」成功完成续借（`2026-12-06 → 2027-01-05`，`1 / 2`，`NotYetOpen`，按钮自动禁用）。
  3. 切到「还书 → 按馆藏副本编号」输入 `101` 查询并归还借阅 `#202` 成功，弹出绿色已还提示且无未结清费用。
  4. 「费用」「统计」保持 `Phase 12F 暂未接入真实读写` 隔离占位；整页刷新后 `#101` 恢复 `可借`、`#201` 保留 `1 / 2` 次续借状态，桌面视口 `1440x900` 下无控制台报错、无意外 4xx/5xx、无横向溢出或按钮遮挡；验收后已停止临时服务并删除临时目录。
- **正式数据文件完整性确认**：`build\data\library.txt` 的 SHA-256 保持 **`B1EEAAC944F77B9C75B238F97F2B6D9B7C7865A774D2F3E89B5BEE0E5B7ED26C`**，全程未修改。

---

## 三、第十二阶段 F 小修记录（按 `docs/phase12f-fix-task.md`）

本轮严格只调整前端脚本与测试回归（未改动任何 C++ 后端或存储代码，未扩展费用支付/统计、未提交推送、未触碰正式数据文件）：

### 1. 三项前端修复
1. **输入文本与 DOM 节点稳定保留**：
   - 改造 [circulation-view.js](file:///d:/c盘转移/ChatGPT/图书借阅管理程序/ui-prototype/circulation-view.js) 将动态结果拆分为独立局部更新槽（`#real-circ-date-badge`、`#real-borrow-copy-slot`、`#real-borrow-preview-slot`、`#real-return-notice-slot`、`#real-return-result-slot`、`#real-renew-list-slot`）；并在 [app.js](file:///d:/c盘转移/ChatGPT/图书借阅管理程序/ui-prototype/app.js) 中让 `updateLocalDate` 直接局部刷新顶部日期条。
   - 在读者／书籍选择器 `onSelectionChange(null)` 及 `#real-return-query-input` 编辑／组合输入回调中仅清除已选 ID 与旧预览/查询结果，不再清空 `*Query`、不再触发整页 `contentPane.innerHTML` 或选择器挂载节点重建；区分显式点击“清空”按钮与普通编辑/组合输入。
   - 扩展 [reader-picker.js](file:///d:/c盘转移/ChatGPT/图书借阅管理程序/ui-prototype/reader-picker.js) 增加 `syncSelectedItem(item)`，仅在对应 `selectedId` 仍有效且未处于组合输入时局部同步展示文字，并保护 `document.removeEventListener` 调用。
2. **还书成功清晰区分本笔欠费与读者整体欠费／资格**：
   - 在 [circulation-view.js](file:///d:/c盘转移/ChatGPT/图书借阅管理程序/ui-prototype/circulation-view.js) 提取统一辅助函数 `summarizeReturnOutcome(result, snapshot)`，同时依据 `result.loan.fine` 与 `result.reader.eligibility` 分别渲染「本笔借阅欠费」「读者整体欠费」「当前借阅资格」。
   - 当读者存在其他未结清欠费、另有逾期未还、已满上限或日期异常时，绝不输出“无未结清逾期费用”或“可以继续借阅”；本笔／整体日期异常时分别展示「待核对」而不展示假 `¥0.00`，且保留「还书成功」保存回执。
3. **还书查询随上下文切换／输入编辑即时失效**：
   - 抽出 `invalidateReturnLookupState()` 与 `isReturnContextMatching(seq, mode, targetId)`：切换 `byCopy`/`byLoan`/`byReader`、离开还书页签、修改 `#real-return-query-input`（`input` / `compositionstart`）或清空读者选择时，立即推进请求世代 `lookupSeq`、中止旧请求并清空 `lookupResult` 与 `selectedLoanId`（使确认归还按钮立即失效）；响应与错误回调必须同时校验 `seq`、当前模式与目标 ID 一致，禁用 `AbortController` 时同样生效。
   - 将 `#real-return-lookup-form` 提交收口到 `circulationModule.handleSubmit` 与 [app.js](file:///d:/c盘转移/ChatGPT/图书借阅管理程序/ui-prototype/app.js) 统一委托处理。

### 2. 本轮修复后实测结果与验证边界
- **JS 语法检查**：`node --check` 检查 `http-data-access.js`、`reader-picker.js`、`readers-view.js`、`circulation-view.js`、`app.js` 与 `tests/verify_ui_modes.cjs` 全部通过。
- **独立复现探针**：运行 `node build/_review_phase12f/probe_ui_gaps.cjs`，全部 6 条输出均验证通过：
  - `reader`/`book` 的 `input` 与 `compositionstart` 均返回 `contentPaneReplaced: false`、`rewriteCount: 0`、输入值保留；
  - 本笔 0 元但整体欠 `1.50` 元场景：`modalUsesReaderTotal: true`、`pageClaimsNoDebt: false`；
  - `byLoan` 未完成即切换 `byReader`：`newModeVisible: true`、`oldLoanStillActionable: false`。
- **永久 DOM 桩回归（[verify_ui_modes.cjs](file:///d:/c盘转移/ChatGPT/图书借阅管理程序/tests/verify_ui_modes.cjs)）**：`ALL PHASE 12F UI DATA ACCESS, CIRCULATION MODULE & FIX REGRESSIONS PASSED (DOM stub)`，新增 `testPickerInputPreservationAndStability`（4 类选择器在 `input`/`compositionstart` 下不重写 `contentPane` 与挂载节点、保持输入 DOM 节点身份与文本、`clear` 显式清空、禁用 `AbortController` 组合期迟到防恢复）、`testReturnFineAndEligibilitySummaryCases`（覆盖 6 类正常/多册逾期/仅欠费无在借/先缴仍有逾期/日期异常/完全干净归还）与 `testReturnLookupContextInvalidation`（在启用与禁用 `AbortController` 下覆盖延迟成功、延迟失败、快速换读者与修改编号未提交失效）。
- **验证边界与正式数据哈希**：本轮修复未修改 C++ 源码，上述前端输入节点与竞态测试为 Node DOM 桩与事件回调回归，未在本轮修后额外操作原生系统级中文 IME 或重跑浏览器点击；修复前后正式文件 `build\data\library.txt` SHA-256 均保持 **`B1EEAAC944F77B9C75B238F97F2B6D9B7C7865A774D2F3E89B5BEE0E5B7ED26C`**。

