# 第十二阶段 G/H/I 集中审核后小修完成报告（R-1 / R-2 / O-1）

依据小修任务书 [phase12i-minor-fix-task.md](phase12i-minor-fix-task.md) 与集中审核报告 [phase12hi-deepseek-review.md](phase12hi-deepseek-review.md)，已完成 **R-1 控制台下架展示**、**R-2 前端未知费用／资格防卫** 与 **O-1 统计与费用有效性作用域边界说明**，并完成定向编译、隔离夹具控制台验证、未来缴费日期接口验证及 DOM/模式回归验证。本轮未修改模型、存储或后端业务规则，未引入第三方依赖、未触碰正式库或备份目录、未执行 `git commit` / `git push` 或 EXE 桌面封装。

---

## 一、改动清单

1. **R-1 控制台下架数量与单册状态完整展示**：[src/ui/console_menu.cpp](../src/ui/console_menu.cpp)
   - `availabilityNote`：明确区分「零馆藏（`本馆暂未收藏`）」「全部下架（`当前全部馆藏已下架`）」「全部借出（`当前暂无可借馆藏`）」与「在借加部分下架（`当前暂无可借馆藏，已全部借出或下架`）」，不再误把全下架标为暂无可借或与全借出混淆。
   - `availabilitySummary`：复用 `CopyAvailability.withdrawn`，统一输出 `馆藏 N 册，已借出 B 册，可借 A 册，已下架 W 册`（满足 `total = borrowed + available + withdrawn`）。
   - `scopeSummaryOf`：补充累加 `summary.withdrawnCount += availability.withdrawn`。
   - `copyDisplayLine`：先判 `copy.withdrawn`（`已下架`），再判 `library.isCopyOnLoan(copy.id)`（`已借出`/`可借`），与 `printCopyDetail` 口径一致。
   - 同步覆盖所有手写汇总拼接入口：`ConsoleMenu::listCategories`（「全部」总览与各普通分类）、`ConsoleMenu::printBorrowResults`（范围头汇总）、`ConsoleMenu::chooseBorrowScope`（可选分类摘要）、`borrowByBookFlow`（全部下架文案区分 + 手动选中已下架副本拦截）、`quickBorrowFlow`（输入已下架副本编号优先拦截并标 `已下架，暂不可借阅`，不标 `可借`）与 `borrowingRankingFlow`（排行榜附带库存补充 `已下架 N 册`）。
2. **R-2 未知费用与停用／异常资格前端防卫**：
   - [ui-prototype/reader-picker.js](../ui-prototype/reader-picker.js)：新增 `isEligibilityDeterminable(elig)`，先核验 `elig` 存在、`evaluationValid !== false`、`status` 非 `InvalidDate`/`ReaderNotFound`，且 `unpaidFineCents` 与 `overdueCount` 均为有效数值。在 `primaryBadge`（覆盖 `fee`、`renew`、`borrow` 三模式）与 `renderSelectedStatus` 中对未知／无效状态统一输出 `badge-warn` + `暂无法判定 / 费用待核对`（列表与选中区完全一致）；有效 0 欠费但 `ReaderDisabled` 时输出中性 `badge-neutral`（`已停用 · 费用 ¥0.00`）与 `reader-picker.js` 的 `已停用（不可续借）`，绝不使用绿色 `badge-ok` 或假 `¥0.00`。
   - [ui-prototype/app.js](../ui-prototype/app.js)：新增 `isEligibilityDeterminable` 与 `eligibilityCalloutClass`，修复演示模式 `renderReaderDetailPanel`、`buildBorrowDownstreamHtml` 与 `buildRenewDownstreamHtml`（不再以 `overdueCount > 0 || unpaidFineCents > 0` 或 `null > 0` 落入 `callout-ok` 绿色正常，并避免空金额落入 `api.formatYuan(null)` 产生假 `¥0.00`），同时 `eligibilityBadge` 兼容 `ReaderDisabled` 与异常态。
   - [ui-prototype/circulation-view.js](../ui-prototype/circulation-view.js)：修复 `buildRenewListHtml` 读者摘要横幅，仅 `evaluationValid !== false && canBorrow && status === 'Ok' && overdueCount === 0 && unpaidFineCents === 0` 时渲染 `callout-ok`，`ReaderDisabled`、逾期、欠费与异常态分别渲染 `callout-danger` / `callout-warn`。
   - [ui-prototype/fees-view.js](../ui-prototype/fees-view.js)：使身份卡顶部徽章与资格提示框同时约束 `elig.status === 'Ok' && overdueCount === 0 && unpaidFineCents === 0`。
3. **O-1 统计有效性 vs 费用有效性作用域明确化**：
   - [docs/ui-contract-draft.md](ui-contract-draft.md)：补充说明 `/api/statistics` 的 `activeOverview.evaluationValid` 与 `ranking.evaluationValid` 仅代表对应区块按借阅日期与 `asOf` 口径可计算（不依赖 `payments[].paidOn`），不代表全库缴费日期与读者欠费资格已全部通过校验。
   - [ui-prototype/statistics-view.js](../ui-prototype/statistics-view.js)：在概览说明中明确标注本页统计不代替「费用」页对缴费时间与欠费资格的核验。
4. **定向回归补充**：
   - [tests/verify_ui_modes.cjs](../tests/verify_ui_modes.cjs)：新增 `testMinorFixR2PickerAndEligibilityGuards()`，覆盖 `InvalidDate+null`、缺少 `evaluationValid` 但金额 `null`、有效 0 元无逾期、有效正欠费、有效 0 元仍逾期、停用但 0 欠费、`O-1` 统计说明文案以及演示路径详情／借书／续借资格提示框。

---

## 二、控制台修改前后输出对比（R-1）

### 修复前（审核实测与修改前源码）
- 书目摘要（`src/ui/console_menu.cpp:35-37`）：`馆藏 2 册，已借出 1 册，可借 0 册（当前暂无可借馆藏）`（未显示 `已下架 1 册`，用户看 `2 - 1 != 0` 无法解释差额；全下架与全借出同为 `当前暂无可借馆藏`）。
- 范围汇总（`listCategories` `console_menu.cpp:627-640`、`printBorrowResults` `:1570-1573`、`chooseBorrowScope` `:1618-1620`、`borrowingRankingFlow` `:2584-2587`）：未统计或输出 `withdrawnCount` / `withdrawn`。
- 单册展示与快捷借书（`copyDisplayLine` `:106-108`、`quickBorrowFlow` `:1756-1761`）：只在 `isCopyOnLoan` 之间二选一，会把已下架且未在借的副本显示为 `馆藏编号 102（可借）` 或 `快捷借书：... 馆藏编号 102，可借（...）`。

### 修复后实测（隔离 `v9` 夹具，运行于临时副本 `.tmp_p12i_minor\library_app.exe`）
```text
当前数据：书籍 4 种，馆藏 6 册，读者 1 位，借阅记录 2 条。
  [1] 《混合下架与在借书》 作者: 甲  ISBN: 978-1-1  分类：测试类  | 馆藏 2 册，已借出 1 册，可借 0 册，已下架 1 册（当前暂无可借馆藏，已全部借出或下架）
  [2] 《全部下架书》 作者: 乙  ISBN: 978-2-2  分类：测试类  | 馆藏 2 册，已借出 0 册，可借 0 册，已下架 2 册（当前全部馆藏已下架）
  [3] 《正常全可借书》 作者: 丙  ISBN: 978-3-3  分类：测试类  | 馆藏 2 册，已借出 0 册，可借 2 册，已下架 0 册
  [4] 《零馆藏书》 作者: 丁  ISBN: 978-4-4  分类：测试类  | 馆藏 0 册，已借出 0 册，可借 0 册，已下架 0 册（本馆暂未收藏）
  全部：4 种书，馆藏 6 册，已借出 1 册，可借 2 册，已下架 3 册
  [2] 测试类：4 种书，馆藏 6 册，已借出 1 册，可借 2 册，已下架 3 册
馆藏编号 102，所属书籍《混合下架与在借书》，分类：测试类，入库日期：2026-01-02，存放位置：A2，状态：已下架。
  馆藏编号 101（已借出），入库日期：2026-01-01，存放位置：A1
  馆藏编号 102（已下架），入库日期：2026-01-02，存放位置：A2
输入馆藏编号（输入 0 返回）: 快捷借书：《混合下架与在借书》，馆藏编号 102 已下架，暂不可借阅（入库日期：2026-01-02，存放位置：A2）。
  1. [书籍 1] 《混合下架与在借书》 作者：甲  | 成功借阅 1 次  | 当前馆藏状态：总 2 册，已借出 1 册，可借 0 册，已下架 1 册（当前暂无可借馆藏，已全部借出或下架）
  2. [书籍 3] 《正常全可借书》 作者：丙  | 成功借阅 1 次  | 当前馆藏状态：总 2 册，已借出 0 册，可借 2 册，已下架 0 册
```

---

## 三、异常与正常徽章／提示框对照表（R-2）

| 场景分类 | 输入条件 | 修复前（`fee` 选择器 / 续借提示） | 修复后（列表与选中区严格一致） |
| --- | --- | --- | --- |
| `InvalidDate` + `null` 金额 | `evaluationValid: false, status: "InvalidDate", unpaidFineCents: null, overdueCount: null` | 列表掉入绿牌「无未结清费用」，与选中摘要「暂无法判定」矛盾；续借横幅落入 `callout-ok` | 选择器：`badge-warn`「暂无法判定 / 费用待核对」，选中区「未结清 暂无法判定 / 待核对」；提示框：`callout-warn`/`callout-danger`，无 `¥0.00` |
| 明确/隐含无效字段 | `status: "Ok", unpaidFineCents: null`（无 `evaluationValid`） | `null > 0` 为假，误报绿色「无未结清费用」/ 绿色 `callout-ok` | 先判 `typeof === 'number'`，`null` 按不可判定处理：`badge-warn`「暂无法判定 / 费用待核对」 |
| 有效 0 元且无逾期 | `evaluationValid: true, status: "Ok", canBorrow: true, unpaidFineCents: 0, overdueCount: 0` | `badge-ok`「无未结清费用」 | 保持 `badge-ok`「无未结清费用」，正常可借提示框保持 `callout-ok` |
| 有效正欠费 | `evaluationValid: true, unpaidFineCents: 350` | `badge-danger`「未结清 ¥3.50」 | `badge-danger`「未结清 ¥3.50」，提示框 `callout-danger` |
| 有效 0 元但仍逾期 | `evaluationValid: true, unpaidFineCents: 0, overdueCount: 1` | `badge-warn`「今日已结清（仍逾期）」 | `badge-warn`「今日已结清（仍逾期 1 册）」，提示框 `callout-danger`（禁止绿色正常） |
| 停用但费用可核算为 0 | `evaluationValid: true, status: "ReaderDisabled", unpaidFineCents: 0, overdueCount: 0` | 费用列表落入绿牌「无未结清费用」；真实/演示续借落入 `callout-ok` | `fee` 列表：`badge-neutral`「已停用 · 费用 ¥0.00」；`renew` 列表：`badge-danger`「已停用（不可续借）」；详情／借还／续借提示框均为 `callout-danger` |

---

## 四、O-1 统计有效性 vs 费用有效性验证

- 语义边界：`/api/statistics` 中的 `activeOverview.evaluationValid` 与 `ranking.evaluationValid` 仅校验借阅日期相对 `asOf` 是否合法，不检 `payments[].paidOn`；`/api/fines/*` 与 `reader.eligibility` 需进一步检核付款日期与整数溢出。因此当库中存在未来付款日期记录而借阅日期合法时，两者可呈现不同 `evaluationValid`，前端统计页不把自身 `evaluationValid: true` 解释为“财务或欠费均正常”。
- 隔离未来付款夹具（`payments 1`: `2099-01-01`，`loans 2`: 1 在借 + 1 已还）对接 `build\library_web.exe` 实测输出：
  ```json
  {"finesUnpaidValid":false,"finesStatus":"InvalidDate","readerEligibilityValid":false,"readerUnpaidCents":null,"statsOverviewValid":true,"statsRankingValid":true,"statsActiveLoans":1,"statsTotalBorrows":2}
  ```
  - 同一夹具下 `/api/fines/unpaid` 与 `/api/readers/10/fines` 保持 `evaluationValid: false`（总额与待缴人数 `null`，不伪造 `0`、禁止缴费），同时 `/api/statistics` 保留独立在借 1 册与总借阅 2 次计算并展示作用域提示。

---

## 五、实际执行命令、正式数据哈希与验证边界

1. **编译构建**：
   - `Remove-Item -Force -ErrorAction SilentlyContinue build\.ninja_deps,build\.ninja_log; cmd /c build.cmd` -> `[74/74] Linking CXX executable library_web.exe`（`/W4` 零告警，退出码 `0`）。
2. **JS 语法、DOM 桩模式与探针**：
   - `ui-prototype\*.js` 全部执行 `node --check`：退出码 `0`。
   - `node tests\verify_ui_modes.cjs`：`ALL PHASE 12I UI DATA ACCESS, MANAGEMENT, HISTORY, BACKUP, GENERATION & MINOR FIX R-2/O-1 REGRESSIONS PASSED (DOM stub)`，退出码 `0`。
   - `node build\_review_phase12f\probe_ui_gaps.cjs`：6 项探针校验全部正常，退出码 `0`。
3. **隔离夹具控制台（R-1）与未来缴费 HTTP（O-1）实测**：
   - 使用 `.tmp_p12i_minor\library_app.exe` 与 `build\library_web.exe` 隔离夹具跑通上述全部 R-1 与 O-1 场景断言，退出码 `0`，测试完毕已清除 `.tmp_p12i_minor`。
4. **正式数据文件 SHA-256 校验**：
   - 修改前：`B1EEAAC944F77B9C75B238F97F2B6D9B7C7865A774D2F3E89B5BEE0E5B7ED26C`
   - 修改后：`B1EEAAC944F77B9C75B238F97F2B6D9B7C7865A774D2F3E89B5BEE0E5B7ED26C`
   - 注：正式文件哈希保持一致仅证明正式数据未受改动，不替代任何功能测试。
5. **未重新执行与未验证边界声明**：
   - 本轮仅改动控制台显示层与前端展示/文档契约，未修改核心模型、存储或 HTTP 写入业务规则，故本轮**未重新执行** 9 项 C++ 单元套件及全部 9 个 Node HTTP 端到端套件（该部分基线仍见 [phase12i-report.md](phase12i-report.md) 与 [phase12hi-deepseek-review.md](phase12hi-deepseek-review.md)）。
   - 本轮修改后**未重新运行真实浏览器端到端与原生 IME 交互**（DOM 桩验证不等同于真实浏览器）；多进程并发写、真实磁盘写满、强杀 `.tmp` 崩溃组合、时区/DST 及后续便携 EXE 桌面封装验收仍属于未验证范围。
