# 第十二阶段 F：Codex 独立审核

最新结论：下述初审发现的 3 处 P2 前端问题已修复，并通过 Codex 修后独立复核。本阶段代码及相关自动化审核通过，可以进入用户本机试用；实际浏览器和原生 IME 验证边界继续如实保留。

初审结论（历史）：真实借还/续借后端和持久化主体已落实，独立构建、868 项 C++ 检查与受影响接口回归全部通过。另行补测发现 3 处 P2 前端问题，修复前不标记本阶段整体验收完成。Codex 未修改功能源码、未提交或推送。

## 本次实际执行的验证

- 全新 `build/review-phase12f` 配置与构建，43/43 步骤成功，MSVC warning C / error C / LNK 告警计数 0。
- loan_verify 398、store_verify 262、statistics_verify 21、fine_verify 34、reader_query_verify 67、circulation_verify 86，合计 **868 项，0 失败**。
- `tests/verify_web_circulation.cjs`、`verify_web_readers.cjs`、`verify_web_write.cjs` 均针对上述独立构建的后台通过。覆盖借/还/续真实写入、Windows 文件锁失败回滚与解锁重试、重启保存、同册竞争借出、旧 loanId 不误还后续借阅、跨模块并发与旧库兼容等。
- `tests/verify_ui_modes.cjs` 通过，属于 DOM 桩/适配器回归；相关 5 个 UI JS 和该测试的语法检查均通过。
- 源码核对：图书、读者与借还服务注入同一 LibraryRepository；持锁加载后取得一次操作日期；借还续调用核心业务函数，原子保存后回复。跨日及续借快照变化被拒绝；正式入口不接受测试日期。

命令和日志位于 `build/_review_phase12f/`：`build-review.cmd`、六个 C++ 日志、三个 HTTP 日志、`ui.log`。HTTP 包装器仅重定向测试二进制到独立构建，保留正式文件监控，并校验清理边界/隐藏测试子进程。C++ 测试的 TEMP/TMP 指向本审核目录内的隔离临时目录。

## 发现 1（P2）：重新输入会重建选择器并丢掉文字

位置：`ui-prototype/circulation-view.js` 读者选择回调约 1013–1017 行、书籍选择回调约 1056–1062 行；同样的处理也存在于还书/续借读者回调。

选择器普通 input 先调用 onQueryChange 保存新文字，再调用 onSelectionChange(null) 清除原选择。页面回调又把 query 清空，并调用 notifyPageUpdated；renderPage 随后替换整个 contentPane.innerHTML，销毁重建所有选择器。compositionstart 清除旧选择时也触发这个整页重建。

独立 DOM 桩补测：已选择读者/书籍后输入 `New Query`，两种输入框各发生 1 次 contentPane 替换，重新渲染的 input value 都是空串；触发 compositionstart 时同样重建并清空。原输入节点被移除，实际浏览器存在焦点丢失及中文组合输入被打断的问题。这里验证的是 JS 事件与 DOM 替换路径，未声称完成实际 OS 输入法实测。

应清除旧业务 ID/预览而保留正在输入的文本和节点；局部更新派生内容，避免用恢复焦点来掩盖组合输入中节点被删除。

## 发现 2（P2）：还书后的欠费提示只看本笔，没有看读者总欠费

位置：`ui-prototype/circulation-view.js` 约 1281–1304 行与 1530–1552 行。

成功弹窗的“归还后欠费”和页面的“无未结清逾期费用”都只依据 result.loan.fine；没有用服务端已返回的 result.reader.eligibility 说明读者整体欠费及限制。

独立 HTTP 补测：同一读者有逾期借阅 #201 和正常借阅 #203，归还 #203 后响应 200，本笔 unpaidCents=0，读者 total unpaidFineCents=100，状态 HasOverdueAndUnpaidFine，canBorrow=false。后端正确保留 1 元欠费及限制。

独立 DOM 桩另用“本笔 0 元、读者整体 1.50 元”的响应验证，成功页仍输出“无未结清逾期费用”，弹窗未展示读者整体 1.50 元。管理员会收到误导性的结清提示。这不意味着后端放行了借书；问题在展示和资格说明。

需要明确区分“本笔借阅未结清费用”和“读者全部未结清费用/借阅资格”，尤其归还正常书、仅归还一本逾期书、先缴后还及异常日期场景。

## 发现 3（P2）：切换还书查找方式未使旧查询失效

位置：`ui-prototype/circulation-view.js` 约 1664–1671 行。

切换 byCopy/byLoan/byReader 时只改变 lookupMode 并清空结果，没有推进 lookupSeq、中止旧请求或清理 lookupLoading。旧查询返回后仍通过当前 seq 检查，恢复旧 lookupResult 和 selectedLoanId。

独立复现：按借阅号查询 #501，将其响应延迟；切到“按读者查在借”；放行旧 #501 响应。最终页面顶部已显示新的读者选择器，下面却重新显示旧 #501 的待还详情与可用“确认归还”按钮。旧查询仍可操作，违反上下文切换后旧结果失效的要求。

修改馆藏/借阅号文本时也应明确使旧目标及确认入口失效，不能输入已变而确认按钮继续绑定上次结果；同时按发现 1 保留输入节点。

## 证据与处理

- `build/_review_phase12f/probe_ui_gaps.cjs`、`ui-gap-results.json`：上述页面行为的受控 DOM 桩补测。
- `build/_review_phase12f/probe_return_debt.cjs`、`return-debt-result.json`、`return-debt-response.json`：独立后台与隔离库的真实 API 还书结果。只访问业务 API，没有打开原型页面。
- 修复要求见 [phase12f-fix-task.md](phase12f-fix-task.md)。三项集中于前端，不要求重写后端或引入新阶段功能。

正式 `build/data/library.txt` 审核前后 SHA-256 相同：`B1EEAAC944F77B9C75B238F97F2B6D9B7C7865A774D2F3E89B5BEE0E5B7ED26C`。

Gemini 报告的 Chromium 点击验收属于 Gemini 的验证，本次独立验证为源码、C++、HTTP、DOM 桩与适配器测试。未独立实际点击浏览器、启动桌面 Edge 或操作原生 IME；多进程写和真实磁盘写满仍不纳入通过范围。文件锁失败测试不等同磁盘写满实测。

## 三项修复后的独立复核

对照初审保存的 `build/_review_phase12f/source-hashes.json`，本轮被修改的原有文件只有 `app.js`、`circulation-view.js`、`reader-picker.js` 及 `tests/verify_ui_modes.cjs`；src 下文件未变化。本次未重复全量 C++ 构建和 868 项核心检查，上轮后端验证继续有效。

源码确认：

- 选择器编辑仅清除业务 ID/预览，保留 query；普通异步状态改为更新副本、预览、还书结果、续借列表等局部区域。后台日期更新只刷新顶栏，不重建整个工作台。syncSelectedItem 在组合输入或当前 ID 不匹配时不改输入。
- 新增 summarizeReturnOutcome，同时使用本笔费用和读者整体资格，在成功弹窗及完成提示中明确区分；已归还成功不被摘要异常改成保存失败。
- invalidateReturnLookupState 在模式/输入变化时清除结果、selectedLoanId、加载/错误并推进序号；响应和错误再次核对模式、目标编号与请求世代，无 AbortController 时也不恢复旧目标。

实际重新执行：

1. 原 `probe_ui_gaps.cjs`：四个输入/compositionstart 场景不再替换 contentPane；整体 1.50 元显示正确；旧查找结果不再出现。注意该旧探针对输入读取的是 HTML 默认 value 属性，对结果检查的是旧整页字符串，不单独据此宣称输入值和局部区域完全正确。
2. 为消除上述探针边界，新增独立 `build/_review_phase12f_fix/audit_fixes.cjs`：**11 个场景，0 失败**。借书读者/书籍各对普通 input、compositionstart，在启用/禁用 AbortController 下检查祖先替换次数 0、实际 input.value 保留、节点身份保持、借出按钮禁用；直接检查新的成功提示区域确实展示整体 1.50 元及借阅受限；检查切换查找方式后旧响应不产生归还按钮，程序调用旧确认入口也无法打开弹窗。结果见 `audit-results.json`。
3. 完整 `tests/verify_ui_modes.cjs`：`ALL PHASE 12F UI DATA ACCESS, CIRCULATION MODULE & FIX REGRESSIONS PASSED (DOM stub)`。新增测试覆盖四类选择器、DOM 替换销毁陷阱、显式清空、组合输入迟到结果、六类还书费用/资格摘要，以及两种 AbortController 环境中的查找切换/编号编辑/迟到成功和失败。
4. 5 个 UI JS 与该测试的 `node --check` 全部通过。日志 `build/_review_phase12f_fix/ui.log`。

本轮源码、原探针及额外场景复核未发现新阻塞项。正式数据 SHA-256 仍为 `B1EEAAC944F77B9C75B238F97F2B6D9B7C7865A774D2F3E89B5BEE0E5B7ED26C`。以上为 Node DOM 桩/事件与源码验证，不等同实际 Edge/原生输入法操作，也不改写为修后已完成实际浏览器点击验收。未改功能源码、未提交/推送，等待用户本机试用。
