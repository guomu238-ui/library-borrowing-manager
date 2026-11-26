# 第十二阶段 E 执行报告（网页读者管理与持久保存）

本轮按 [phase12e-task.md](file:///d:/c%E7%9B%98%E8%BD%AC%E7%A7%BB/ChatGPT/%E5%9B%BE%E4%B9%A6%E5%80%9F%E9%98%85%E7%AE%A1%E7%90%86%E7%A8%8B%E5%BA%8F/docs/phase12e-task.md) 完成「网页读者管理与持久保存」编码重构、C++／Node／HTTP／DOM 桩全量自动化验证以及真实浏览器端到端联调，未做 Git 提交或推送，未改动正式数据文件 `build/data/library.txt`。

---

## 一、文件清单

### 新增文件
- [src/query/reader_query.h](file:///d:/c%E7%9B%98%E8%BD%AC%E7%A7%BB/ChatGPT/%E5%9B%BE%E4%B9%A6%E5%80%9F%E9%98%85%E7%AE%A1%E7%90%86%E7%A8%8B%E5%BA%8F/src/query/reader_query.h) / [src/query/reader_query.cpp](file:///d:/c%E7%9B%98%E8%BD%AC%E7%A7%BB/ChatGPT/%E5%9B%BE%E4%B9%A6%E5%80%9F%E9%98%85%E7%AE%A1%E7%90%86%E7%A8%8B%E5%BA%8F/src/query/reader_query.cpp)：读者列表、详情、借阅资格 DTO 与实时未还记录只读查询模块（不依赖 HTTP，复用 `findReader`、`searchReadersByName`、`borrowEligibility`、`activeLoanCount`、`loanDisplayState`）。
- [src/query/reader_query_json.h](file:///d:/c%E7%9B%98%E8%BD%AC%E7%A7%BB/ChatGPT/%E5%9B%BE%E4%B9%A6%E5%80%9F%E9%98%85%E7%AE%A1%E7%90%86%E7%A8%8B%E5%BA%8F/src/query/reader_query_json.h) / [src/query/reader_query_json.cpp](file:///d:/c%E7%9B%98%E8%BD%AC%E7%A7%BB/ChatGPT/%E5%9B%BE%E4%B9%A6%E5%80%9F%E9%98%85%E7%AE%A1%E7%90%86%E7%A8%8B%E5%BA%8F/src/query/reader_query_json.cpp)：纯 UTF-8 JSON 序列化（复用 `quoteString` / `serializeError`）。
- [src/web/library_repository.h](file:///d:/c%E7%9B%98%E8%BD%AC%E7%A7%BB/ChatGPT/%E5%9B%BE%E4%B9%A6%E5%80%9F%E9%98%85%E7%AE%A1%E7%90%86%E7%A8%8B%E5%BA%8F/src/web/library_repository.h) / [src/web/library_repository.cpp](file:///d:/c%E7%9B%98%E8%BD%AC%E7%A7%BB/ChatGPT/%E5%9B%BE%E4%B9%A6%E5%80%9F%E9%98%85%E7%AE%A1%E7%90%86%E7%A8%8B%E5%BA%8F/src/web/library_repository.cpp)：唯一共享的数据文件路径与进程内互斥锁事务仓库。
- [src/web/reader_service.h](file:///d:/c%E7%9B%98%E8%BD%AC%E7%A7%BB/ChatGPT/%E5%9B%BE%E4%B9%A6%E5%80%9F%E9%98%85%E7%AE%A1%E7%90%86%E7%A8%8B%E5%BA%8F/src/web/reader_service.h) / [src/web/reader_service.cpp](file:///d:/c%E7%9B%98%E8%BD%AC%E7%A7%BB/ChatGPT/%E5%9B%BE%E4%B9%A6%E5%80%9F%E9%98%85%E7%AE%A1%E7%90%86%E7%A8%8B%E5%BA%8F/src/web/reader_service.cpp)：读者浏览、详情、新增与联系方式维护应用服务（共享 `LibraryRepository`）。
- [ui-prototype/readers-view.js](file:///d:/c%E7%9B%98%E8%BD%AC%E7%A7%BB/ChatGPT/%E5%9B%BE%E4%B9%A6%E5%80%9F%E9%98%85%E7%AE%A1%E7%90%86%E7%A8%8B%E5%BA%8F/ui-prototype/readers-view.js)：真实「读者」页面独立前端模块（含检索筛选、详情防乱序/防过期、`createReader`/`updateContact` 显式动作分发与确认表单、防双击/写超时/`requestSeq` 防护）。
- [tests/verify_reader_query.cpp](file:///d:/c%E7%9B%98%E8%BD%AC%E7%A7%BB/ChatGPT/%E5%9B%BE%E4%B9%A6%E5%80%9F%E9%98%85%E7%AE%A1%E7%90%86%E7%A8%8B%E5%BA%8F/tests/verify_reader_query.cpp)：C++ 读者查询一致性、`InvalidDate` 边界与多线程跨模块并发验证。
- [tests/verify_web_readers.cjs](file:///d:/c%E7%9B%98%E8%BD%AC%E7%A7%BB/ChatGPT/%E5%9B%BE%E4%B9%A6%E5%80%9F%E9%98%85%E7%AE%A1%E7%90%86%E7%A8%8B%E5%BA%8F/tests/verify_web_readers.cjs)：HTTP 读者检索、新增、联系维护、同源/单行/编码校验、真实文件锁失败与解锁重试、跨模块并发与 `v6` 旧资料兼容及升级回归。

### 修改文件
- [CMakeLists.txt](file:///d:/c%E7%9B%98%E8%BD%AC%E7%A7%BB/ChatGPT/%E5%9B%BE%E4%B9%A6%E5%80%9F%E9%98%85%E7%AE%A1%E7%90%86%E7%A8%8B%E5%BA%8F/CMakeLists.txt)：加入 `reader_query.*`、`reader_query_json.*`、`library_repository.*`、`reader_service.*` 及新测试目标 `reader_query_verify`。
- [src/web/book_query_service.h](file:///d:/c%E7%9B%98%E8%BD%AC%E7%A7%BB/ChatGPT/%E5%9B%BE%E4%B9%A6%E5%80%9F%E9%98%85%E7%AE%A1%E7%90%86%E7%A8%8B%E5%BA%8F/src/web/book_query_service.h) / [src/web/book_query_service.cpp](file:///d:/c%E7%9B%98%E8%BD%AC%E7%A7%BB/ChatGPT/%E5%9B%BE%E4%B9%A6%E5%80%9F%E9%98%85%E7%AE%A1%E7%90%86%E7%A8%8B%E5%BA%8F/src/web/book_query_service.cpp)：重构为复用注入的共享 `LibraryRepository`，并将 `/api/health` 阶段更新为 `phase12e`（保持 `mode: "local-workbench"`）。
- [src/web/web_server.cpp](file:///d:/c%E7%9B%98%E8%BD%AC%E7%A7%BB/ChatGPT/%E5%9B%BE%E4%B9%A6%E5%80%9F%E9%98%85%E7%AE%A1%E7%90%86%E7%A8%8B%E5%BA%8F/src/web/web_server.cpp)：创建单一 `LibraryRepository` 同时注入 `BookQueryService` 与 `ReaderService`；挂载 `/readers-view.js` 静态白名单与四个 `/api/readers*` 路由。
- [ui-prototype/http-data-access.js](file:///d:/c%E7%9B%98%E8%BD%AC%E7%A7%BB/ChatGPT/%E5%9B%BE%E4%B9%A6%E5%80%9F%E9%98%85%E7%AE%A1%E7%90%86%E7%A8%8B%E5%BA%8F/ui-prototype/http-data-access.js)：复用既有 `fetchJson` 与带 30 秒超时的 `postFormJson` 暴露 `listReaders`、`getReaderDetail`、`createReader`、`updateReaderContact` 与 `formatYuan`。
- [ui-prototype/index.html](file:///d:/c%E7%9B%98%E8%BD%AC%E7%A7%BB/ChatGPT/%E5%9B%BE%E4%B9%A6%E5%80%9F%E9%98%85%E7%AE%A1%E7%90%86%E7%A8%8B%E5%BA%8F/ui-prototype/index.html) / [ui-prototype/app.js](file:///d:/c%E7%9B%98%E8%BD%AC%E7%A7%BB/ChatGPT/%E5%9B%BE%E4%B9%A6%E5%80%9F%E9%98%85%E7%AE%A1%E7%90%86%E7%A8%8B%E5%BA%8F/ui-prototype/app.js)：在 `app.js` 之前按序加载 `readers-view.js`，接入「读者」路由、详情调度、共享背景弹窗与显式关闭分发，保持借还/费用/统计占位待接入且不传递真实读者编号给演示原型。
- [tests/verify_web_write.cjs](file:///d:/c%E7%9B%98%E8%BD%AC%E7%A7%BB/ChatGPT/%E5%9B%BE%E4%B9%A6%E5%80%9F%E9%98%85%E7%AE%A1%E7%90%86%E7%A8%8B%E5%BA%8F/tests/verify_web_write.cjs)、[tests/verify_web_http.cjs](file:///d:/c%E7%9B%98%E8%BD%AC%E7%A7%BB/ChatGPT/%E5%9B%BE%E4%B9%A6%E5%80%9F%E9%98%85%E7%AE%A1%E7%90%86%E7%A8%8B%E5%BA%8F/tests/verify_web_http.cjs)、[tests/verify_start_web.cjs](file:///d:/c%E7%9B%98%E8%BD%AC%E7%A7%BB/ChatGPT/%E5%9B%BE%E4%B9%A6%E5%80%9F%E9%98%85%E7%AE%A1%E7%90%86%E7%A8%8B%E5%BA%8F/tests/verify_start_web.cjs)、[tests/verify_ui_modes.cjs](file:///d:/c%E7%9B%98%E8%BD%AC%E7%A7%BB/ChatGPT/%E5%9B%BE%E4%B9%A6%E5%80%9F%E9%98%85%E7%AE%A1%E7%90%86%E7%A8%8B%E5%BA%8F/tests/verify_ui_modes.cjs)：同步阶段号、白名单及前端读者/模式/超时自动化测试。
- [docs/ui-contract-draft.md](file:///d:/c%E7%9B%98%E8%BD%AC%E7%A7%BB/ChatGPT/%E5%9B%BE%E4%B9%A6%E5%80%9F%E9%98%85%E7%AE%A1%E7%90%86%E7%A8%8B%E5%BA%8F/docs/ui-contract-draft.md)、[README.md](file:///d:/c%E7%9B%98%E8%BD%AC%E7%A7%BB/ChatGPT/%E5%9B%BE%E4%B9%A6%E5%80%9F%E9%98%85%E7%AE%A1%E7%90%86%E7%A8%8B%E5%BA%8F/README.md)、[ROADMAP.md](file:///d:/c%E7%9B%98%E8%BD%AC%E7%A7%BB/ChatGPT/%E5%9B%BE%E4%B9%A6%E5%80%9F%E9%98%85%E7%AE%A1%E7%90%86%E7%A8%8B%E5%BA%8F/ROADMAP.md)。

---

## 二、共享事务协调说明

`web_server.cpp` 在启动 HTTP 服务时只实例化**唯一一个 `web::LibraryRepository repository(config.dataPath)`**，并分别引用注入 `BookQueryService` 与 `ReaderService`。全部只读查询（`repository_.read(...)`）和全部写入（`repository_.write(...)`）都必须先获取该仓库唯一 `mutex_` 再从磁盘构造全新局部 `Library`；修改仅在返回 `WriteDecision::Commit` 时通过 `storage::save_library` 原子写入后再对外返回 200/201。当 `updateReaderContact` 的新旧手机与邮箱完全相同时返回 `WriteDecision::NoChange`，直接跳过 `storage::save_library`，文件字节与时间戳保持不变；当校验或替换失败时直接丢弃局部对象，原文件与自增编号保持不变。

---

## 三、构建与自动化测试实测结果

在全部代码与文档编辑完成后执行实测（均针对隔离临时夹具）：

1. **全工程编译（`cmd /c build.cmd`）**：34/34 目标零报错编过。
2. **JS 语法检查（`node --check` 10 个脚本）**：通过（`JS_SYNTAX_CHECK=OK`）。
3. **C++ 验证程序全量回归**：
   - `build\loan_verify.exe` → `CHECKS: 398，FAILURES: 0`
   - `build\store_verify.exe` → `CHECKS: 262, FAILURES: 0`
   - `build\statistics_verify.exe` → `CHECKS: 21，FAILURES: 0`
   - `build\fine_verify.exe` → `CHECKS: 34，FAILURES: 0`
   - `build\reader_query_verify.exe` → `CHECKS: 67, FAILURES: 0`（覆盖资格一致性、大小写与正整数查询、早于事件日 `InvalidDate` 不阻断联系更新、四线程跨模块并发读写 `LibraryRepository` 无丢写）
4. **Node HTTP／启动／UI 桩全套测试**：
   - `node tests\verify_web_readers.cjs` → `ALL PHASE 12E HTTP READER CRUD, CONCURRENCY, LOCK & LEGACY COMPAT TESTS PASSED`
     （覆盖空库新增中文/英文含空格/同名读者、重启留存、非法手机/邮箱/单行 CR/LF/NUL/重复字段/缺字段回拒、同名隔离更新、`changed:false` 不写盘、合法新手机+非法邮箱整体回滚、真实 `FileShare.Read` / 文件句柄锁 `SaveFailed` 与解锁重试、同进程并发新增读者+新书+馆藏与改联系+加馆藏不丢写、`v6` 含逾期欠费与 `legacyContact` 补录后不解除限制且升级 `v8` 历史完整、缺失/损坏路径绝不自动建库覆盖、`ReaderIdExhausted` 409）
   - `node tests\verify_web_write.cjs` → `ALL PHASE 12D HTTP WRITE, LOCK, CONCURRENCY & PERSISTENCE TESTS PASSED`
   - `node tests\verify_web_http.cjs` → `ALL PHASE 12C HTTP BACKEND CHECKS PASSED`
   - `node tests\verify_start_web.cjs` → `ALL PHASE 12C LAUNCHER ARGUMENT BOUNDARY TESTS PASSED`
   - `node tests\verify_ui_modes.cjs` → `ALL PHASE 12E UI DATA ACCESS, READERS MODULE & TIMEOUT TESTS PASSED (DOM stub)`
5. **正式数据完整性校验**：
   - `build/data/library.txt` 在测试前后 SHA-256 均为 `B1EEAAC944F77B9C75B238F97F2B6D9B7C7865A774D2F3E89B5BEE0E5B7ED26C`，`build/data` 下 `.tmp*` 残留数为 `0`。

---

## 四、真实浏览器端到端联调与未验证项

### 1. 真实浏览器端到端实测结果（`http://127.0.0.1:4189/`，临时 `v6` 隔离库）
经用户确认改用 `inherit` 模型启动浏览器子代理，在真实浏览器中对临时启动的 `library_web.exe`（含旧缺手机读者 `#101 王五`、`微信号: old_wangwu` 及逾期借阅 `#201`）完成全流程实操验证（全程零 JS 控制台错误）：

1. **首页与栏目切换**：打开 `http://127.0.0.1:4189/` 顶部横幅显示 `本机真实数据 · 图书与读者可用`（`服务器日期：2026-11-26`），点击「读者」后列表正确列出 `#101 王五`、`手机号待补齐`、`旧联系资料，待核实`与`逾期冻结且欠费（1 册逾期 / ¥38.20）`；点击进入详情显示 `#101` 完整资料及当前逾期未还借阅 `借阅 #201 · 馆藏 #100`。
2. **联系方式维护、整单回拒保留与无变化幂等**：
   - 在「补录／修改联系方式」表单内录入 `13812345678` 与非法邮箱 `bad-email-no-domain` 提交后，接口返回 `400` 且弹窗回到表单并定位邮箱行内报错，已输入的 `13812345678` 与 `bad-email-no-domain` 完整保留；
   - 修正为 `wangwu@example.com` 保存成功后，列表仅缩短显示 `尾号 5678`（不在列表区域暴露 11 位全号），详情面板完整展示 `13812345678`、`wangwu@example.com`、只读保留的 `微信号: old_wangwu（旧联系资料，待核实）` 以及原逾期与欠费限制；
   - 原样再次保存时准确显示 `资料未发生变化`。
3. **新增同名读者、提交前取消、查找筛选与持久化升级**：
   - 进入新增确认单后点击返回并取消未写入任何条目（总人数保持 `1`）；随后连续新增两名同名读者 `#102 林知微`（`13900139001`，邮箱留空）与 `#103 林知微`（`13700001003`），按 `林知微` 查找同时显示两条独立编号与尾号 `9001`/`1003`；切换 `当前借阅受限` 仅筛出 `#101`，切回 `全部读者` 恢复 3 条。
   - 整页刷新后回到「读者」页面，3 位读者全部保留；测试结束后检查临时数据文件首行已原子升级写入 `library-data 8`。
4. **未接入栏目与演示隔离**：切换到「借还办理」页面明确展示 `借还办理 · 待接入`（`Phase 12E 暂未接入真实读写`），真实读者编号不会流入演示流程；最终状态截图保存在 [final_step_18.png](file:///C:/Users/%E9%83%AD%E6%99%BA%E8%8D%A3/.gemini/antigravity/brain/148da08e-89bc-4e72-bf1d-c6b84b6fe292/browser_evidence/4d08b1b8-8cd3-4ccf-b2a9-dc55e14d9577/final_step_18.png)。

### 2. 未验证项说明
- 多进程同时写同一文件、真实磁盘写满、桌面手动双击 `start_web.cmd` 打开本机 Edge 以及原生中文输入法（IME）组合输入未在本轮单独实测。

---

## 五、第十二阶段 E 小修：保存后过期刷新竞态修复

针对 [phase12e-review.md](file:///d:/c%E7%9B%98%E8%BD%AC%E7%A7%BB/ChatGPT/%E5%9B%BE%E4%B9%A6%E5%80%9F%E9%98%85%E7%AE%A1%E7%90%86%E7%A8%8B%E5%BA%8F/docs/phase12e-review.md) 与 [phase12e-fix-task.md](file:///d:/c%E7%9B%98%E8%BD%AC%E7%A7%BB/ChatGPT/%E5%9B%BE%E4%B9%A6%E5%80%9F%E9%98%85%E7%AE%A1%E7%90%86%E7%A8%8B%E5%BA%8F/docs/phase12e-fix-task.md) 指出的 P2 问题（新增读者与修改联系方式保存后，延迟完成的列表刷新会无条件启动保存目标的详情请求从而覆盖用户后续选中读者或离开后的上下文），已完成以下前端纯 JS 修复（未改动任何 C++、构建配置与 HTTP 后端源码，亦未引入新阶段功能）：

1. **协调层重构（[ui-prototype/readers-view.js](file:///d:/c%E7%9B%98%E8%BD%AC%E7%A7%BB/ChatGPT/%E5%9B%BE%E4%B9%A6%E5%80%9F%E9%98%85%E7%AE%A1%E7%90%86%E7%A8%8B%E5%BA%8F/ui-prototype/readers-view.js)、[ui-prototype/app.js](file:///d:/c%E7%9B%98%E8%BD%AC%E7%A7%BB/ChatGPT/%E5%9B%BE%E4%B9%A6%E5%80%9F%E9%98%85%E7%AE%A1%E7%90%86%E7%A8%8B%E5%BA%8F/ui-prototype/app.js)）**：
   - 在 `app.js` 注入 `isPageActive()`；在 `readers-view.js` 引入单调递增的选择世代 `selectionSeq` 与保存后刷新世代 `postSaveSeq`，并在选中新读者、清除详情、离开读者页及打开新写操作弹窗时推进对应世代。
   - 抽取新增与修改联系方式共用的 `refreshAfterReaderSave(...)` 协调函数：在列表刷新完成及详情刷新回调等关键节点重新校验 `isRefreshLifecycleCurrent()`（`postSaveSeq`、`selectionSeq`、`isPageActive()` 及当前选中 ID）。任一上下文变化、取消或被取代均立即收口退出，绝不启动旧目标的 `loadReaderDetail(...)`，也不覆盖后续详情或向新弹窗注入警告；同时在 `loadReaders` 与 `loadReaderDetail` 返回前亦叠加 `isPageActive()` 检查，保证在无 `AbortController` 环境下仅靠序号与上下文守卫同样可靠。
2. **新增确定性回归测试（[tests/verify_ui_modes.cjs](file:///d:/c盘转移/ChatGPT/图书借阅管理程序/tests/verify_ui_modes.cjs)）**：
   - 新增 `testPostSaveRefreshRaceGuards()`（分别在**启用 `AbortController`** 与 **`AbortController === undefined`** 两套环境下执行）：覆盖新增与修改联系方式延迟刷新时切选 B、离开读者页再返回选 B、关闭旧弹窗立刻发起新弹窗操作以及正常保存后刷新四类场景；确认原有写超时、刷新失败、A→B 详情乱序、防双击和模式隔离回归保持通过。
3. **本轮小修实测验证结果（均属 DOM 桩／独立探针，非实际浏览器点击）**：
   - `node --check` 全部 10 个脚本通过（`JS_SYNTAX_CHECK=OK`）；
   - `node tests\verify_ui_modes.cjs` 通过（`ALL PHASE 12E UI DATA ACCESS, READERS MODULE & TIMEOUT TESTS PASSED (DOM stub)`）；
   - 复现探针 `node build\_review_phase12e\probe_reader_refresh_race.cjs` 通过：`"action": "create"`（`detailRequests: [102]`）与 `"action": "update"`（`detailRequests: [101, 102]`）均返回 `"preservedSelection": true`、`afterTitle: "读者乙"`；
   - 正式数据 `build/data/library.txt` SHA-256 在本轮修复前后一致为 `B1EEAAC944F77B9C75B238F97F2B6D9B7C7865A774D2F3E89B5BEE0E5B7ED26C`（未变）。
   - 说明：实际浏览器端到端联调截图已完成于本小修前（见第四节）；本次小修仅涉及前端异步竞态收敛，以上修复通过 DOM 桩确定性受控 Promise 与复现探针验证，等待 Codex 复核。
