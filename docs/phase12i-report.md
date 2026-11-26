# 第十二阶段 I 完成报告：四项管理完善合并实施（读者停用与馆藏下架／已有资料修改与分类维护／完整历史查询／手动备份与受控恢复）

依据任务书 [phase12i-task.md](phase12i-task.md)（Codex 规划、Gemini 实现、待 DeepSeek 集中独立审核与用户试用），已完成第十二阶段 I 全部四项管理完善能力、存储格式 `library-data 9`、`X-Library-Data-Generation` 代数锁保护、完整只读历史、备份恢复闭环及前后端接线。

---

## 一、实现与改动清单

### 1. 领域模型、存储格式 `library-data 9` 与加密指纹校验
- 新增 [sha256.h](../src/util/sha256.h) 与 [sha256.cpp](../src/util/sha256.cpp)：纯 C++17 FIPS 180-4 SHA-256 十六进制摘要工具。
- 更新 [reader.h](../src/model/reader.h) 与 [book_copy.h](../src/model/book_copy.h)：新增 `Reader::enabled`（默认 `true`）与 `BookCopy::withdrawn`（默认 `false`）。
- 更新 [library.h](../src/model/library.h) 与 [library.cpp](../src/model/library.cpp)：
  - 新增 `UpdateBookInfoStatus`、`SetCopyWithdrawnStatus`、`RenameReaderStatus`、`SetReaderEnabledStatus`、`BorrowEligibilityStatus::ReaderDisabled`、`BorrowLoanStatus::ReaderDisabled` / `CopyWithdrawn`、`RenewalEligibilityStatus::ReaderDisabled`。
  - 在 `CategorySummary`、`CatalogSummary` 与 `CopyAvailability` 增加 `withdrawnCount` / `withdrawn`（`total = borrowed + available + withdrawn`）。
  - 实现 `updateBookInfo`（允许保留自身 ISBN、拒绝同库冲突、无实质变化返回 `changed=false`）、`setCopyWithdrawn`（在借记录拒绝 `CopyOnLoan`）、`updateReaderName`（允许缺手机号老读者改名并完整保留 `legacyContact`）、`setReaderEnabled`。
  - `borrowEligibility` / `renewalEligibility` / `borrowBook` 保证 `InvalidDate` 优先于 `ReaderDisabled`；停用读者禁止借书与续借，仍允许还书、全额缴费、改名与联系方式维护，并完整保留欠费/逾期计数。
  - `restoreFromSnapshot` 启动校验拒绝为已下架副本加载在借记录。
- 更新 [library_store.h](../src/storage/library_store.h) 与 [library_store.cpp](../src/storage/library_store.cpp)：
  - 写入格式升级为 `library-data 9`（馆藏行末尾写入 `0/1` `withdrawn` 标志；读者行末尾写入 `1/0` `enabled` 标志）。
  - 解耦 `kPaymentsAndFineApplicableMinVersion = 8` 与 `kEntityStatusMinVersion = 9`，保持 `v1～v8` 单向兼容读取且保留 `v8` 已有 `fineApplicable` 与 `payments`。
  - 暴露 `read_raw_file`、`save_raw_bytes_atomic` 与 `inspect_library_file`（返回 `FileInspectOutcome` 含文件是否存在、解析结果、SHA-256 与摘要）。

### 2. 查询、序列化、互斥锁与 HTTP 接口
- 更新 [book_catalog.h](../src/query/book_catalog.h)、[book_catalog.cpp](../src/query/book_catalog.cpp)、[book_catalog_json.cpp](../src/query/book_catalog_json.cpp)：扩展 `BookStockState`（区分 `NoCopies`/`Available`/`AllBorrowed`/`AllWithdrawn`/`BorrowedAndWithdrawn`）并输出 `withdrawn`/`withdrawnCount`。
- 更新 [reader_query.h](../src/query/reader_query.h)、[reader_query.cpp](../src/query/reader_query.cpp)、[reader_query_json.cpp](../src/query/reader_query_json.cpp)、[loan_query.h](../src/query/loan_query.h)、[loan_query.cpp](../src/query/loan_query.cpp)、[loan_query_json.cpp](../src/query/loan_query_json.cpp)、[borrowing_statistics.cpp](../src/query/borrowing_statistics.cpp)、[statistics_query_json.cpp](../src/query/statistics_query_json.cpp) 与 [console_menu.cpp](../src/ui/console_menu.cpp)：输出 `enabled`/`readerEnabled`/`copyWithdrawn`、支持 `ReaderDisabled`/`CopyWithdrawn` 状态映射与停用读者筛选。
- 新增 [history_query.h](../src/query/history_query.h)、[history_query.cpp](../src/query/history_query.cpp)、[history_query_json.h](../src/query/history_query_json.h)、[history_query_json.cpp](../src/query/history_query_json.cpp)：只读查阅读者/书籍/馆藏完整生命周期历史（按 `loanId` 倒序，含正常 0 元已还记录、完整 `renewals[]`、与 G 一致的字符串 `*Cents` 金额及 `paymentAllocations[]`）。
- 更新 [library_repository.h](../src/web/library_repository.h) 与 [library_repository.cpp](../src/web/library_repository.cpp)：启动生成唯一进程前缀代号 `<hex>-1`，在 `mutex_` 内核验 `X-Library-Data-Generation` 并提供 `runExclusive`。
- 新增 [management_service.h](../src/web/management_service.h)、[management_service.cpp](../src/web/management_service.cpp)、[backup_service.h](../src/web/backup_service.h)、[backup_service.cpp](../src/web/backup_service.cpp)：实现分类增删改迁、书/馆藏/读者资料修改及停用下架状态维护，及 `<dataDir>/backups/*.libbak` 原字节备份、SHA-256 校验、损坏隔离、`pre-restore-*` 保护副本写入、受控恢复后轮换 `generation`。
- 更新 [book_query_service.cpp](../src/web/book_query_service.cpp)、[reader_service.cpp](../src/web/reader_service.cpp)、[circulation_service.cpp](../src/web/circulation_service.cpp)、[fine_service.cpp](../src/web/fine_service.cpp)、[web_server.cpp](../src/web/web_server.cpp)、[web_main.cpp](../src/web_main.cpp) 与 [CMakeLists.txt](../CMakeLists.txt)：挂载全部 I 阶段只读与写入路由，`/api/health` 返回 `phase: "phase12i"`、`generation` 与 `dataPath`；所有写入 POST 在锁内强制核验 `X-Library-Data-Generation`。

### 3. 前端模块与拦截保护
- 更新 [http-data-access.js](../ui-prototype/http-data-access.js)：维护单调 `generation` 上下文、为所有 POST 自动附带 `X-Library-Data-Generation`、迟到 `/api/health` 与 `409 StaleGeneration` 绝不静默升级或重放旧确认、触发监听器；接入全部阶段 I API。
- 新增 [management-view.js](../ui-prototype/management-view.js)、[history-view.js](../ui-prototype/history-view.js)、[backup-view.js](../ui-prototype/backup-view.js)。
- 更新 [index.html](../ui-prototype/index.html)、[readers-view.js](../ui-prototype/readers-view.js)、[circulation-view.js](../ui-prototype/circulation-view.js)、[fees-view.js](../ui-prototype/fees-view.js)、[statistics-view.js](../ui-prototype/statistics-view.js) 与 [app.js](../ui-prototype/app.js)：新增「历史查询」「备份恢复」导航、全局顶部旧页面代数拦截横幅 `#stale-generation-banner` 与 `#resync-generation-btn` 手动刷新同步、跨页标脏及恢复后全页面 `resetForRestore()`；保持 `?mode=demo` 与 `file://` 隔离。

### 4. 测试与文档更新
- 新增 [verify_management_backup.cpp](../tests/verify_management_backup.cpp)（74 项断言）与 [verify_web_management_backup.cjs](../tests/verify_web_management_backup.cjs)。
- 更新 [verify_store.cpp](../tests/verify_store.cpp)、[verify_start_web.cjs](../tests/verify_start_web.cjs)、[verify_web_http.cjs](../tests/verify_web_http.cjs)、[verify_web_write.cjs](../tests/verify_web_write.cjs)、[verify_web_readers.cjs](../tests/verify_web_readers.cjs)、[verify_web_circulation.cjs](../tests/verify_web_circulation.cjs)、[verify_web_fines.cjs](../tests/verify_web_fines.cjs)、[verify_web_statistics.cjs](../tests/verify_web_statistics.cjs)、[verify_ui_modes.cjs](../tests/verify_ui_modes.cjs)。
- 更新文档：[ui-contract-draft.md](ui-contract-draft.md)、[README.md](../README.md)、[ROADMAP.md](../ROADMAP.md) 及本报告 [phase12i-report.md](phase12i-report.md)。

---

## 二、关键规则、`v9` 兼容与 `generation` 防护说明

1. **`library-data 9` 单向兼容与只读/备份不改写**：
   - 加载 `library-data 1～8` 时默认补齐 `copy.withdrawn = false` 与 `reader.enabled = true`，同时保留 `v8` 借阅 `fineApplicable` 与 `payments`。
   - 只读查询与手动创建备份（`POST /api/backups`）按原始字节拷贝源库并核验 SHA-256，不会触发从旧版向 `v9` 的自动改写；仅当成功执行业务写入或受控恢复并落盘时原子保存为 `library-data 9`。
2. **`X-Library-Data-Generation` 防旧页面误写**：
   - 每次进程启动与每次成功 `restoreBackup` 都会递增并轮换内存 `generation`。
   - 所有 POST 写入口在进入 `LibraryRepository::mutex_` 后核对 `X-Library-Data-Generation`，缺失、陈旧、排队期间已被恢复切换或服务重启前遗留的旧标签页请求统一被 `409 StaleGeneration` 拒绝，绝不改动数据文件。
   - 前端收到迟到 `/api/health` 或 `409 StaleGeneration` 时绝不悄悄覆盖或自动重放未确认请求，而是保持原状并弹出 `#stale-generation-banner`，需管理员点击 `#resync-generation-btn` 手动刷新并同步新代数。

---

## 三、验证结果与覆盖边界（Gemini 自测结果，待 DeepSeek 独立审核）

### 1. C++ 构建与全部 9 项单元测试（于最终代码改动后执行）
- `cmd /c build.cmd`：`[74/74] Linking CXX executable library_web.exe`，`/W4` 零告警，退出码 `0`。
- 总计 `1110` 项检查／断言，`0` 失败：
  - `build\management_backup_verify.exe`：`ALL PHASE 12I C++ MANAGEMENT & BACKUP CHECKS PASSED (74 assertions)`
  - `build\store_verify.exe`：`CHECKS: 262, FAILURES: 0`
  - `build\loan_verify.exe`：`CHECKS: 398，FAILURES: 0`
  - `build\fine_verify.exe`：`CHECKS: 34，FAILURES: 0`
  - `build\statistics_verify.exe`：`CHECKS: 21，FAILURES: 0`
  - `build\reader_query_verify.exe`：`CHECKS: 67，FAILURES: 0`
  - `build\circulation_verify.exe`：`circulation_verify: 86 checks, 0 failures`
  - `build\fine_service_verify.exe`：`ALL PHASE 12G FINE SERVICE C++ CHECKS PASSED (102 assertions)`
  - `build\statistics_service_verify.exe`：`ALL PHASE 12H STATISTICS SERVICE C++ CHECKS PASSED (66 assertions)`

### 2. JS 语法、Node HTTP 集成、DOM 桩回归与探针（于最终代码改动后执行）
- `node --check ui-prototype\*.js`：全部退出码 `0`。
- `node tests\verify_start_web.cjs`：`ALL PHASE 12C LAUNCHER ARGUMENT BOUNDARY TESTS PASSED`
- `node tests\verify_web_http.cjs`：`ALL PHASE 12C HTTP BACKEND CHECKS PASSED (port 23883)`
- `node tests\verify_web_write.cjs`：`ALL PHASE 12D HTTP WRITE, LOCK, CONCURRENCY & PERSISTENCE TESTS PASSED`
- `node tests\verify_web_readers.cjs`：`ALL PHASE 12E HTTP READER CRUD, CONCURRENCY, LOCK & LEGACY COMPAT TESTS PASSED`
- `node tests\verify_web_circulation.cjs`：`ALL PHASE 12F HTTP CIRCULATION, LOCK, CONCURRENCY & PERSISTENCE TESTS PASSED`
- `node tests\verify_web_fines.cjs`：`ALL PHASE 12G HTTP FINES, CONCURRENCY, LOCK & PERSISTENCE TESTS PASSED`
- `node tests\verify_web_statistics.cjs`：`ALL PHASE 12H HTTP STATISTICS, SNAPSHOT, MUTATION SYNC & BOUNDARY TESTS PASSED`
- `node tests\verify_web_management_backup.cjs`：`ALL PHASE 12I WEB MANAGEMENT, HISTORY, BACKUP & GENERATION TESTS PASSED`（包含 Windows 共享锁覆盖失败不改文件/不换代数、损坏/缺失文件恢复、服务端重启旧代拒写等场景）
- `node tests\verify_ui_modes.cjs`：`ALL PHASE 12I UI DATA ACCESS, MANAGEMENT, HISTORY, BACKUP & GENERATION REGRESSIONS PASSED (DOM stub)`
- `node build\_review_phase12f\probe_ui_gaps.cjs`：退出码 `0`（6 项探针校验全部正常）。

### 3. 隔离环境实机浏览器 E2E 复核（`flash` 模型，宿主事实已校验）
- 启动临时实例 `build\library_web.exe --port 33603 --data .tmp_p12i_browser\library.txt`（未触碰正式库），由浏览器子代理验证并通过 `BROWSER_HOST_FACTS`（`visited_origins: http://127.0.0.1:33603`，`blocked_origins: none`，最终截图：[final_step_12.png](file:///C:/Users/%E9%83%AD%E6%99%BA%E8%8D%A3/.gemini/antigravity/brain/148da08e-89bc-4e72-bf1d-c6b84b6fe292/browser_evidence/c3767fae-f431-4b9b-adda-e194c5b07dfe/final_step_12.png)）：
  - 实测分类新增（`"科幻"`）、书目编辑（`《红楼梦（精校版）》`）、在架副本 `#101` 下架与恢复上架、在借副本 `#102` 弹窗展示 `CopyOnLoan` 且确认按钮禁用、读者 `#102` 保留 `QQ:legacy-102` 改名与停用、`借还办理` 选中停用读者时预检阻断 `ReaderDisabled`、重新启用读者、读者 `#101` 与书 `#10` 完整只读历史（含正常已还 `¥0.00` 记录 `#201` 与关联缴费 `#301`）及手动创建 `.libbak` 备份与受控恢复（生成 `pre-restore-*` 并轮换为 `g596fd34568a34042-2`）。
  - HUD/网络记录：`console` 错误 `0`、`pageerror` `0`、意外 HTTP `>= 400` 响应 `0`。
  - 注：上述浏览器实机验证后本喵仅更新了 [app.js](../ui-prototype/app.js) 中 `PAGE_META.books.subtitle` 与 `PAGE_META.readers.subtitle` 两句展示文案，随后再次重跑通过了上述全部 9 项 C++ 测试与全部 9 项 Node 端到端/DOM 回归脚本。

### 4. 正式数据与明确未验证范围
- 临时服务与 `.tmp_p12i_browser` 已彻底清理，无残留后台进程或 `.tmp*` 目录；`build\data` 仅存原文件 `library.txt`（无新增 `backups/`）。
- 正式数据文件 [library.txt](../build/data/library.txt) SHA-256 保持未变：`B1EEAAC944F77B9C75B238F97F2B6D9B7C7865A774D2F3E89B5BEE0E5B7ED26C`。
- 未验证范围：多进程同时写入同一数据文件、真实物理磁盘写满、OS 级掉电断电测试，以及尚未进行的 DeepSeek 独立审核与用户本机试用验收；未执行 `git commit` / `git push`。

---

## 四、交接 DeepSeek 集中独立审核入口清单（阶段 G ＋ H ＋ I 合并）

供 DeepSeek 下一轮集中功能审核（预计输出 `docs/final-functional-review.md`）快速定位核心范围：
- **阶段汇报与契约**：[phase12g-report.md](phase12g-report.md)、[phase12h-report.md](phase12h-report.md)、[phase12i-report.md](phase12i-report.md)、[ui-contract-draft.md](ui-contract-draft.md)。
- **核心新增与改动模块**：[library.cpp](../src/model/library.cpp)、[library_store.cpp](../src/storage/library_store.cpp)、[sha256.cpp](../src/util/sha256.cpp)、[fine_summary.cpp](../src/query/fine_summary.cpp)、[borrowing_statistics.cpp](../src/query/borrowing_statistics.cpp)、[history_query.cpp](../src/query/history_query.cpp)、[library_repository.cpp](../src/web/library_repository.cpp)、[management_service.cpp](../src/web/management_service.cpp)、[backup_service.cpp](../src/web/backup_service.cpp)、[web_server.cpp](../src/web/web_server.cpp)、[http-data-access.js](../ui-prototype/http-data-access.js)、[management-view.js](../ui-prototype/management-view.js)、[history-view.js](../ui-prototype/history-view.js)、[backup-view.js](../ui-prototype/backup-view.js)、[app.js](../ui-prototype/app.js)。
- **重点复核方向**：`library-data 9` 读取兼容性及旧文件不误升级策略、高精度 `*Cents` 金额流转与全额缴费账务原子性、单次快照统计口径、`X-Library-Data-Generation` 在并发/恢复/重启场景下对陈旧页面误写的严格阻断、受控恢复前置 SHA-256 比对与 `pre-restore-*` 保护机制。
