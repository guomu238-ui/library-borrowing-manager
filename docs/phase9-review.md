# 第九阶段（书籍借阅排行榜）独立审核报告

- 审核人：DeepSeek（独立审核，不使用 Gemini 的 make_*.py 脚本）
- 审核对象：工作区未提交改动（HEAD `6abc8ac` v0.4.0 之上）
- 结论：**通过**（无 Blocker / Major；2 项 Minor 文档陈旧）
- 审核日期：2026-11-26

## 一、对 Gemini 两条自述的核实（本轮重点）

### 说法 ①「本轮为纯只读统计功能，未修改写盘逻辑；并发写、磁盘写满、强杀残留 .tmp 仍为未验证项」

**成立**，三条独立证据：

1. **文件时间戳**：本轮（01:24 之后）被改的源文件只有 `src/query/borrowing_statistics.h`(01:24:39)、`.cpp`(01:24:42)、`tests/verify_statistics.cpp`(01:24:45)、`CMakeLists.txt`(01:24:51)、`src/ui/console_menu.h`(01:28:08)、`console_menu.cpp`(01:28:15)、`README.md`(01:31:30)、`ROADMAP.md`(01:28:21)。写盘相关文件全部停留在上一轮：`src/storage/library_store.cpp` 11-25 22:43:40、`src/model/library.h` 00:04:08、`src/model/library.cpp` 00:04:13、`src/model/loan.h` 22:41:49、`src/util/date.h` 22:41:47。
2. **新模块无副作用**：`src/query/borrowing_statistics.cpp` 全文 grep `save|iostream|cout|time(|localtime|chrono|fstream|cerr` 零命中；include 仅 `model/library.h`、`util/date.h`、`<algorithm>`、`<unordered_map>`，不依赖 ConsoleMenu 与存储层。菜单 16 流程（`console_menu.cpp:2190-2273`）内无任何 `save` 调用。
3. **实测只读**：v5 / v4 / v3 三档数据各跑「切最近 30 天 → 全部 → 刷新 → 返回」，查询前后文件 SHA256 + 字节大小 + 修改时间全等，且格式头仍为 `library-data 5/4/3`，未升级、未新增字段。

任务书 `docs/phase9-task.md:65` 亦明确「没有新写操作，因此本轮不要求重复全套锁文件、并发和磁盘写满测试；保留原有未验证项，不扩大既有通过结论」。因此该说法既属实也符合约定，**不作为缺陷**。

### 说法 ②「未重跑全部历史旧菜单脚本，按任务书第 10 条仅对借还（菜单 9/10）与菜单 15 作代表性回归，基础规则由 loan_verify 331 项与 store_verify 206 项覆盖」

**成立且合规**：`docs/phase9-task.md:85` 原文即「仅选借还与菜单15作代表回归」。
独立补强：审核方另行用自造夹具实跑菜单 3、9、10、15、16 共 79 项检查全绿（见第三节），代表回归并不等于只测新功能。
残留风险已定位且与本轮无关：`build\_verify\6\make_6.py`、`build\_verify\7\make_7.py` 仍按 phase6b 之前的续借规则（清单见 `docs/phase6b-legacy-scripts-fix.md`，尚未执行），即使重跑也会失败，属既有遗留项。

## 二、功能实现核对（对照 `docs/phase9-task.md` 验收 1～10）

| 验收项 | 结论 | 证据 |
| --- | --- | --- |
| 1 空库/仅零借阅提示、零借阅书不进榜但目录保留 | 通过 | E：空库渲染与「该范围内暂无借阅记录。」；F：`loans 0` 空榜 + 菜单 3 仍列出《零借阅》 |
| 2 多册/同册再借/多读者累加，已还未还均计，归还不减 | 通过 | A：b1 三册共 3 次；K2 借出《零借阅》后立即 +1；K3 归还后次数仍 1，仅馆藏 1/0/1 |
| 3 一条 Loan 含 0/1/2 次续借只计一次 | 通过 | A：b2 两次续借仅 1 次；J2：v4 旧记录两条各计 1 次 |
| 4 同名不同 Book 分开、同次数按 bookId 升序、>10 种截取 | 通过 | A：b1/b3 同名分开；H：12 种 78 次 → 展示前 10（10/12 条）、摘要命中 12 种 78 次；H2 全量 12 条 |
| 5 30 天窗口 today-30 排除、today-29/today 含、today+1 排除；累计亦排除未来 | 通过 | I：30 天榜 [1,3]；I2：累计榜 [1,2,3]（b4 借于 today+1 被排除）；b5 借于 today+5 任何范围均不出现 |
| 6 只按 borrowedOn 筛，不用归还日/续借日/应还日 | 通过 | A：loan1 早借早还仍计入累计；loan5 借于 t-100 但续借事件在窗口内仍不进 30 天榜 |
| 7 切范围次数变、当前库存不变 | 通过 | B/C：同一夹具 30 天榜 [b1=2,b3=1,b6=1] 与累计榜 [b1=3,b3=2,b2=1,b6=1] 的馆藏数完全一致（b1 2/2/0、b3 1/1/0、b2 1/1/0、b6 3/1/2） |
| 8 v1～v5 只读、不升级、不重置续借次数 | 通过 | J：v5/v4/v3 指纹全等且不升级（注：实现侧已无 v1/v2 路径，本轮只做到 v3～v5 实测，v1/v2 由 `store_verify` 的升级用例覆盖） |
| 9 范围/前10/全部/刷新/返回/重入复位/非法输入/空格/EOF | 通过 | C/C2 保留「全部」偏好；D 从菜单 15 返回再进入复位为累计前 10；E 非法选项、半角/全角空格、EOF 均正确 |
| 10 独立构建 + 新增独立统计验证程序 + 代表回归 | 通过 | 构建 0 warning/0 error/0 LNK；`statistics_verify` 21/0；`loan_verify` 331/0、`store_verify` 206/0 未减 |

## 三、独立实测（自写脚本 `build\_audit9\audit9.py`）

- 结果：`CHECKS: 79, FAILURES: 0`（EXIT=0）。全部在隔离目录运行：exe 复制到 `build\_audit9\run\`，数据落 `build\_audit9\run\data\library.txt`，逐例输出 `build\_audit9\out\*.out.txt`，不触碰 `build\data\library.txt`。
- 夹具：7 类分类；6 种书（1/3 同名不同编号、4 零借阅、5 只有未来借阅、6 三册）；9 册馆藏；3 位读者；主夹具 8 条借阅（含早借早还、同册再借、两次续借、未来借阅）。
- 决定性断言：累计榜 `[b1=3, b3=2, b2=1, b6=1]`、摘要「命中 4 种 / 共 7 次」「当前展示：前 10 项（4/4 条）」；30 天榜 `[b1=2, b3=1, b6=1]`、「命中 3 种 / 共 4 次」。
- 与 Gemini 的 21 项 `statistics_verify` 相互独立（我用文本夹具 + 真实进程输入，她用 Library API 直调），两侧口径一致。

## 四、代码审读要点

- `src\query\borrowing_statistics.cpp:8-94`：非法日期 `status=InvalidDate` 早返回；`rangeStart = max(0001-01-01, addDays(asOf,-29))` 仅 30 天范围生效；单次遍历 loans：未归还先计入当前已借出（与日期无关），随后 `compare(borrowedOn, asOf) > 0` 跳过未来借阅、`borrowedOn < rangeStart` 跳过窗口外，再 `++borrowCounts[bookId]` 与 `++totalBorrowCount`；`available = total >= borrowed ? total - borrowed : 0` 有下溢保护；`std::sort` 次数降序 + bookId 升序（稳定、可预期）；`matchedBookCount` 与 `totalBorrowCount` 均在**未截取**的完整结果上统计。无 save、无时钟、无输出。
- `src\ui\console_menu.cpp:2190-2273`：`scope`/`showAll` 为循环内局部变量，故返回主菜单后重入必然复位为「累计 + 前 10」；每轮循环只取一次 `localToday()`，摘要与明细同源同日；`kTopLimit=10` 只影响打印条数；EOF 返回 false 并退出程序，非法选项提示后 continue。
- 口径一致性：菜单 16 的「已借出」与 `library.cpp:586-599` 的 `copyAvailabilityOf`（基于 `isCopyOnLoan`）等价——加载校验 `library.cpp:1200-1229` 禁止同一册馆藏的历史借阅重叠，故「按 loans 直扫」与「按 activeCopy 判断」结果一致。
- 展示层细节：`console_menu.cpp:18-26` `availabilityNote` 对「总 0 册」「可借 0 册」分别给「（本馆暂未收藏）」「（当前暂无可借馆藏）」，与任务书「必须标当前馆藏状态」相符。

## 五、问题清单

- **R-04（Minor，文档陈旧）**：`docs\review-standard.md:63` 仍把「排行榜」列为「未实现项」举例（原文：「未实现项没有被写成已完成（登录、自助、扫码、罚款、预约、排行榜等）」）。排行榜本轮已实现，应删去该项，避免下一阶段审核按错误清单核对。
- **R-05（Minor，文档陈旧）**：`ROADMAP.md:36` 第八阶段段落仍写「等待 DeepSeek 独立审核与用户验收」，而第八阶段审核报告 `docs\phase8-review.md` 已出（结论通过），应改为仅「等待用户验收」。
- **观察（非缺陷）**：若数据文件被手工写入「借出日期晚于统计日、且未归还」的记录，排行榜不会计入其借阅次数（正确），但仍会把它算进「当前已借出」（当前物理状态口径）。UI 无法产生此类数据，任务书未定义该口径，仅记录备查。

## 六、工具链与证据

- 构建：`cmd /c build.cmd` → `BUILD-EXIT=0`；日志 `build\_audit9_build.log` 中 `warning C` 0、`error C` 0、`error LNK` 0。
- 验证程序：`build\loan_verify.exe` 331/0；`build\store_verify.exe` 206/0；`build\statistics_verify.exe` 21/0（三者在最终代码上复跑）。
- 独立脚本：`build\_audit9\audit9.py` 79/0，日志 `build\_audit9\audit9_run.log`（`build\` 已被 `.gitignore` 忽略，不入库）。
- 仓库状态：13 个已改文件 + 9 个未跟踪项（均为本工作流文档），未提交、未推送；正式数据 `build\data\library.txt` 未被本轮审核改动（全程隔离目录，审计前后文件指纹由用例 J 覆盖）。

## 七、未验证项与范围外

- 未验证：系统日期非法时的界面提示（`InvalidDate` 分支有代码覆盖但无法在不改系统时钟的前提下触发）；多进程并发、磁盘写满、强杀残留 `.tmp`（沿用既有未验证项，本轮无新写操作）。
- 范围外：`build\_verify\6\make_6.py`、`build\_verify\7\make_7.py` 仍是 phase6b 前旧断言，需按 `docs\phase6b-legacy-scripts-fix.md` 修复（尚未执行）；v1/v2 格式的只读实测由 `store_verify` 覆盖，本轮未再单独造 v1/v2 夹具。

## 八、文档修复与第二轮复核（2026-11-26 01:50 之后）

Gemini 按 `docs\phase9-doc-fix.md` 完成修复，复核结果：

- `docs\review-standard.md`：第 63 行已删「排行榜」举例；§4 已换为第九阶段专项（标题「以第九阶段为例」，六条检查 + 三个手写场景，口径与任务书一致，无错述）。
- `ROADMAP.md`：第 36/38/61 行状态已改为「已通过 DeepSeek 独立审核，等待用户验收」；第 36 行「其后安排借阅次数排行榜」已改为「借阅次数排行榜已在第九阶段实现」。
- 自检命令全部通过：`grep "预约、排行榜" docs\review-standard.md`、`grep "等待 DeepSeek 独立审核与用户验收" ROADMAP.md`、`grep "其后安排借阅次数排行榜" ROADMAP.md` 均无输出。
- 未越界：`git status --short` 与改动前一致，`src/`、`tests/`、`CMakeLists.txt`、`README.md` 无新改动（仅 review-standard.md 与 ROADMAP.md 的时间戳更新到 01:52）。

第二轮加密复核（新脚本 `build\_audit9\audit9b.py`，24 项 0 失败；连同第一轮 79 项，共 103 项独立检查）：

- 截取边界：恰好 10 种（10/10）、11 种（展示 10 行、摘要 11 种/11 次、标 10/11）、12 种同次数按 bookId 升序且序号连续。
- 旧版本：v4 单次续借文件能加载且只计 1 次（馆藏 1/1/0）、只读不升级；v3 已归还记录计 1 次（馆藏 1/0/1）、只读不写回。
- 渲染与规模：24 汉字书名 + 20 汉字作者完整渲染不破坏文案；1500 条借阅（30 种书各 50 次）摘要「命中 30 种 / 共 1500 次」、前 10 行各 50 次、耗时 < 5s。
- 输入边界：进入菜单 16 后立即 EOF、切 30 天后 EOF 均正常退出；选项 `01`、全角 `２` 被判非法并提示；`" 2 "` 空格包裹可识别。
- 续借口径：菜单 11 续借成功后续借次数 +1、排行榜次数不变、数据仍为 `library-data 5`。
- 重新构建：`build.cmd` 0 warning / 0 error / 0 LNK；`loan_verify` 331/0、`store_verify` 206/0、`statistics_verify` 21/0 复跑通过；正式数据 472B 未被触碰。

**第二轮结论：未发现新缺陷，R-04 / R-05 已修复结案；第九阶段仍为「通过」。**