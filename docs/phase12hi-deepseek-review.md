# 第十二阶段 G/H/I 独立审核报告（DeepSeek）

- 审核时间：2026-11-27 02:55–03:35（Asia/Shanghai）
- 审核对象：`docs/phase12g-report.md`、`docs/phase12h-report.md`、`docs/phase12i-report.md` 所述实现
- 审核人：DeepSeek（独立审核，未修改实现代码、未触碰正式数据）
- 结论：**通过（无 Blocker / Major）**；发现 2 项 Minor（均为显示层不一致，不涉及账务与落盘），另有 2 项观察项与若干未验证项。

## 一、审核方式

1. **源码审读**：`src/web/*`（`library_repository.cpp`、`web_server.cpp`、`backup_service.cpp`）、`src/query/*`（含 `history_query.cpp`、`fine_summary.cpp`、`borrowing_statistics.cpp`、`reader_query.cpp`）、`src/model/library.cpp`、`src/storage/library_store.cpp`。
2. **干净重建**：会话 shell 内原路径构建会被 ninja 的中文路径大小写/编码问题阻断（`FindFirstFileExA(...)` 失败），故经 ASCII 联接 `C:\librev` 全量重配构建 → `[74/74]` 全部成功，warning C=0、error C=0、error LNK=0。
3. **既有验证器复跑**（不采信报告自述，全部实跑）：`store 262/0`、`loan 398/0`、`fine 34/0`、`statistics 21/0`、`reader_query 67/0`、`circulation 86/0`、`fine_service` 102 断言、`statistics_service` 66 断言、`management_backup` 74 断言 = **1110 项 0 失败**，与 Gemini 报告一致。
4. **独立 HTTP 用例**（自写，不复用她的脚本）：`build\_audit12hi\audit_hi.py` 115 项、`audit_hi2.py` 50 项、`audit_hi3.py` 31 项、`audit_hi4.py` 15 项、`audit_hi5.py` 15 项，全部针对 `build\review-ds12g`/`C:\librev\build_ds` 的 `library_web.exe` + 隔离数据目录运行，合计 **226 项 0 失败**。日志与逐例输出留存在 `build\_audit12hi\*.log`。
5. **控制台交叉验证**：用 `library_app.exe` 直接加载 `library-data 9` 夹具，确认控制台可读新格式（菜单 1–17，含菜单 17 逾期费用与缴费）。

## 二、按用户指定高风险点的核查结论

### 1. 数据安全与兼容

| 核查点 | 结论 | 证据 |
| --- | --- | --- |
| 只读查询不升级、不改写 | 成立 | v1/v3/v4/v5/v6/v7 夹具上 GET `books`/`statistics`/`history` 全部 200，文件 SHA-256 + mtime + 版本号前后全等 |
| 手动备份不改源文件 | 成立 | 备份后源文件仍为原版本与同 SHA；`.libbak` 与源文件**逐字节一致**；无 `.tmp` 残留 |
| 损坏备份可识别 | 成立 | 篡改后的 `.libbak` 列表返回 `valid:false, restorable:false` |
| 恢复失败不污染原文件与代数 | 成立 | 目标文件设为只读、以及用 `CreateFileW(share=0)` 独占锁定数据文件两种情形，恢复均失败且文件字节与 `generation` 不变、无 `.tmp` |
| 恢复成功先留保护副本 | 成立 | `pre-restore-*` 的字节 SHA 与恢复前实时文件相同 |
| v1～v8 → v9 单向升级 | 成立 | v7/v8 文件写入一次后升为 `library-data 9`，`payments`、`fineApplicable`、`legacyContact`、续借事件全部保留；v4 单次续借升级后 `renewalCount` 与最终应还日期不变 |
| 旧格式作为备份恢复 | 成立 | 用 v3 文件当备份恢复，目标落盘为 v9 且书籍/馆藏/借阅计数正确 |
| 启动校验拒绝非法组合 | 成立 | v9 文件中「已下架副本上挂未归还借阅」→ `503 InvalidDataFile`；改回未下架后 200 |

### 2. 并发与陈旧页面拦截

| 核查点 | 结论 | 证据 |
| --- | --- | --- |
| 写入在锁内核对代号 | 成立 | 缺失、错误、重复 `X-Library-Data-Generation` 一律 `409 StaleGeneration` 且文件不变；正确代号写入成功 |
| 恢复后轮换代际 | 成立 | 恢复成功后代际变化，旧代号再写 `409 StaleGeneration`，新代号可写；普通业务写不轮换代际 |
| 恢复 vs 写入并发 | 成立 | 两线程并发 → 恰好一个成功，输方为 `StaleGeneration`/`StaleConfirmation`，事后数据可加载、格式 v9、无 `.tmp` |
| 同一副本并发抢借 | 成立 | 两读者并发借同一册 → 一 `201` 一 `409 AlreadyBorrowed`，历史只留一条 |
| 并发手动备份 | 成立 | 两次并发备份都成功，id 唯一、均可恢复 |
| 前端不自动采纳迟到代号 | 成立 | `ui-prototype\http-data-access.js:424-441` 用 `healthSeq` 序号守卫，发现代际不一致时只触发 `onStaleGeneration`，不把旧上下文悄悄换成新代际 |
| 前端不自动重试写提交 | 成立 | `http-data-access.js:405-410` 收到 `StaleGeneration` 仅回调 + 抛错；`app.js:2770-2786` 只显示 `#stale-generation-banner` 提示手动刷新，无任何自动重发 |

### 3. 跨规则优先级与账务闭环

夹具：读者 1 同时满足「已停用」+「存在晚于后台日期的缴费记录（InvalidDate）」+「逾期且欠费」。

| 路径 | 实测结果 | 评价 |
| --- | --- | --- |
| 借书 | `409 InvalidDate`（不是 `ReaderDisabled`/`HasUnpaidFine`） | 优先级符合任务书「InvalidDate 优先」 |
| 借书预检 | 200 + `allowed:false, reasonCode:"InvalidDate"` | 一致 |
| 续借 | `409 InvalidDate` | 一致 |
| 缴费 | `409 InvalidDate`，未写入任何付款记录 | 安全 |
| 还书 | `409 ReturnBeforePayment`（归还日不得早于已登记付款日期） | 防护正确、不落盘 |
| 改名 | 200 `changed:true` | 停用与异常日期都不阻断资料维护 |
| 对照组（日期正常、仅停用） | `409 ReaderDisabled` | 优先级分层清晰 |
| 读者 DTO | `evaluationValid:false` 时 `overdueCount`/`unpaidFineCents` 为 **null**（不再伪造 0） | 与任务书一致 |
| 全库欠费名单 | 200 + `evaluationValid:false, calculationStatus:"InvalidDate"`，`unpaidReaderCount`/`totalUnpaidCents` 为 null、`items:[]` | 不伪造 0 |
| 历史接口 fine 段 | `fineValid:false`、金额 null、`errorMessage` 说明原因 | 一致 |
| `*Cents` 精度 | 全部为十进制整数字符串（含 `search`/名单/明细/分摊） | 成立 |
| 停用读者四路径 | 借书/续借被拦，还书/缴费/改名放行；重启后状态持久 | 成立 |
| 下架副本四路径 | 在借副本禁止下架（`409 CopyOnLoan`）、借出被拦（`409 CopyWithdrawn`）、预检 `CopyWithdrawn`、可恢复上架；`total = borrowed + available + withdrawn` 恒成立 | 成立 |

## 三、问题清单

### Minor

- **R-1 控制台书籍摘要不显示「已下架」，导致数量自相矛盾**
  位置：`src\ui\console_menu.cpp:32-39`（`availabilitySummary`）与借书栏目摘要 `src\ui\console_menu.cpp:628-640`。
  实测：v9 文件中书籍 1 有 2 册（1 册在借、1 册已下架），控制台输出「馆藏 2 册，已借出 1 册，可借 0 册」——`2 − 1 ≠ 0`，用户无法从界面得知差额来自「已下架」；整库摘要同样把已下架计入「馆藏总册数」（`3 册`）。
  影响：仅显示误导，业务规则（借出拦截、库存换算）本身正确；控制台未提供下架入口，此为网页端产生下架后的显示缺口。
  建议：摘要追加「已下架 N 册」，或把 `total` 改为可借口径并在注记中说明。

- **R-2 费用选择器在「无法判定」时仍显示「无未结清费用」**
  位置：`ui-prototype\reader-picker.js:373-382`（`primaryBadge` 的 `mode === 'fee'` 分支）；`ui-prototype\http-data-access.js:718-719` 在 `evaluationValid:false` 时把 `unpaidFineCents` 置为 `null`。
  实测：`null > 0` 为假 → 徽标落到「无未结清费用」；而同组件 `reader-picker.js:399-401` 与 `:471-473` 对同一读者显示「暂无法判定」，同一张卡片自相矛盾。
  影响：显示层误导，不能据此误缴费（后端结算会 `409 InvalidDate`），故列 Minor。同类还有 `ui-prototype\app.js:1397`：读者详情资格提示框在金额为 `null` 时着绿色 `callout-ok`。
  注：该问题最早在第十二阶段 G 审核中提出（P2-1），当时后端返回 0 未能确认；第十二阶段 I 改为返回 `null` 后**现已可稳定复现**。
  建议：`fee` 分支先判 `elig.evaluationValid === false`（或 `unpaidFineCents == null`）→ 返回 `badge-warn` +「暂无法判定」；`app.js:1397` 同理加 `|| detail.eligibility.evaluationValid === false`。

### 观察项（不计问题）

- **O-1 统计接口与欠费接口对「未来日期数据」的处置粒度不同**：同一份含未来缴费记录的夹具，`/api/fines/unpaid` 置 `evaluationValid:false`，而 `/api/statistics` 的 `activeOverview`/`ranking` 仍为 `evaluationValid:true`（它们只依赖借阅日期，不看缴费日期）。数值本身不算错，但两个接口的「有效性」语义不一致，前端若混用可能误导。
- **O-2 控制台没有停用/下架的入口**（仅网页端提供），控制台读者列表已带 `[已停用]` 标记（`console_menu.cpp:1136`），馆藏无对应标记（即 R-1）。

## 四、未验证项（如实记录）

1. 真实浏览器端到端交互未在本轮复跑（Gemini 报告称已做隔离浏览器 E2E；我只做了静态审读 + DOM 桩结论引用），涉及 IME、滚动定位、弹窗焦点。
2. 多进程（而非本进程多线程）并发写同一数据文件、真实磁盘写满、进程被强杀后的 `.tmp` 残留仍属既有未验证项。
3. `library_web.exe` 端口占用、`SO_EXCLUSIVEADDRUSE`、双击启动/单实例行为未在本轮实测。
4. 9 个 node 套件本轮未复跑（第十二阶段 G 时已全量复跑通过；H/I 阶段仅复跑 C++ 验证器 + 自写 HTTP 用例）。
5. 时区/DST 跨越与跨午夜实测仍未覆盖。

## 五、附：本轮工作产物（均为未跟踪/构建目录内）

- `build\_audit12hi\probe.py`、`audit_hi.py`、`audit_hi2.py`、`audit_hi3.py`、`audit_hi4.py`、`audit_hi5.py` 及同名 `.log`
- 隔离数据目录：`build\_audit12hi_work`、`_audit12hi2_work`、`_audit12hi4_work`、`_audit12hi5_work`、`_audit12hi6_work`
- 正式数据 `build\data\library.txt` 全程未触碰（SHA-256 仍为 `B1EEAAC944F77B9C75B238F97F2B6D9B7C7865A774D2F3E89B5BEE0E5B7ED26C`）

## 六、2026-11-27 03:35 复审：Gemini 的 R-1/R-2/O-1 小修复

依据 `docs/phase12i-minor-fix-report.md`（94 行），我独立复验如下。

### 1. 改动范围

- `git status` 已跟踪改动与复审前一致；近 90 分钟 `src/` 下只有 `src/ui/console_menu.cpp`（03:29）变动，`src/web/*` 停在 01:52–01:54、模型/存储在 01:4x → 报告称「未改模型/存储/后端业务规则」成立。
- `git diff --stat -- src/ui/console_menu.cpp` = 708 insertions / 92 deletions（相对 HEAD 的累计量，非本轮单独量）。

### 2. R-1（控制台下架展示）——已修复，实测通过

重建 `cmd /c build_ds_make.cmd` → `[2/2] Linking CXX executable library_app.exe`，EXIT=0。隔离夹具 `build/_audit12hi7_work`（v9、4 书 6 册：101 在借 / 102 下架 / 201、202 下架 / 301、302 可借；读者张三；loan1=101）实测：

| 场景 | 输出 |
| --- | --- |
| 菜单 3 混合书 | `馆藏 2 册，已借出 1 册，可借 0 册，已下架 1 册（当前暂无可借馆藏，已全部借出或下架）` |
| 菜单 3 全下架书 | `可借 0 册，已下架 2 册（当前全部馆藏已下架）` |
| 菜单 3 正常书 / 零馆藏 | `已下架 0 册` / `（本馆暂未收藏）` |
| 借书范围头 | `当前范围：全部（书籍 4 种，馆藏 6 册，已借出 1 册，可借 2 册，已下架 3 册）` |
| 快捷借书下架副本 102 | `快捷借书：《混合下架与在借书》，馆藏编号 102 已下架，暂不可借阅（入库日期未登记，存放位置：A2）。` |
| 菜单 14 详情 | `馆藏编号 102，…，状态：已下架。` |
| 菜单 16 排行榜 | `当前馆藏状态：总 2 册，已借出 1 册，可借 0 册，已下架 1 册（…）` |

回归：正常副本 301 借阅成功，写回仍为 `library-data 9`。原 R-1 的「馆藏 2 / 已借出 1 / 可借 0 而不提下架」不自洽已消除。

### 3. R-2（前端资格/费用不可判定）——已修复，源码与桩测试通过

- `ui-prototype/reader-picker.js:373-383` 新增 `isEligibilityDeterminable`（要求 `evaluationValid !== false`、`status` 非 `InvalidDate`/`ReaderNotFound`、`unpaidFineCents`/`overdueCount` 为有限 number）；`:385-423` 徽章不可判定 → `badge-warn`「暂无法判定 / 费用待核对」，并区分欠费 danger、逾期 warn、`ReaderDisabled` neutral、其余 ok。
- `ui-prototype/app.js:394-436` 同款判定 + `eligibilityCalloutClass`（仅 `canBorrow && status==='Ok'` 给 `callout-ok`）+ `eligibilityBadge`；调用点 `:745-753`、`:1238-1239`、`:1438-1439`。
- `ui-prototype/circulation-view.js:1082-1097`、`ui-prototype/fees-view.js:376-387` 的绿色态均收紧为「资格确定 + 可借 + 无欠费」。
- 实测：`node --check` 全部 `ui-prototype/*.js` 通过（0 失败）；`node tests/verify_ui_modes.cjs` → `ALL PHASE 12I … MINOR FIX R-2/O-1 REGRESSIONS PASSED (DOM stub)`，EXIT=0。

### 4. O-1（`evaluationValid` 口径说明）——已补齐

`docs/ui-contract-draft.md:133` 明确 statistics 的 `evaluationValid` 只表示「按借阅日期与 asOf 可计算」，不依赖 `payments[].paidOn`；`ui-prototype/statistics-view.js:198-199` 增加「本页统计不替代费用页对缴费时间与欠费资格的核验」。

### 5. 复审新发现（文档 nit，非本轮引入）

`docs/ui-contract-draft.md:84` 与 `:114` 仍写「原子写入 `library-data 8`」，而 `src/storage/library_store.cpp:29` 是 `constexpr int kFormatVersion = 9;`，同文档 `:146/:153/:188` 也已按 v9 描述。建议一并改为 `library-data 9`。

> **结案（2026-11-27 03:48）**：已按 `docs/phase12i-followup-fix.md` 修复并复核通过——`ui-contract-draft.md` 内 `library-data 8` 残留 0 处、「四项管理完善规划」0 处、`library-data 9` 共 7 处、行数仍 189；`:3` 改为「已完成接入」、`:9` 补「写操作已在第十二阶段 C～I 分阶段接入」；本轮 `src/`、`ui-prototype/`、`tests/`、`CMakeLists.txt` 零改动（最近改动仍为 03:28–03:32 的 R-2/O-1 修复），正式数据仍 640B / `B1EEAAC9…7ED26C`。

### 6. 本轮未复验

真实浏览器 E2E；Gemini 声明未复跑的 9 个 C++ 与 9 个 node 套件（我只重跑 `verify_ui_modes.cjs` 与 JS 语法检查，并重建 `library_app.exe`）。正式数据 `build/data/library.txt` 复查仍为 640B / SHA-256 `B1EEAAC944F77B9C75B238F97F2B6D9B7C7865A774D2F3E89B5BEE0E5B7ED26C`。
