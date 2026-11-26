# 第十二阶段 D 小修执行报告（phase12d-fix-report）

本轮针对 [phase12d-review.md](file:///d:/c%E7%9B%98%E8%BD%AC%E7%A7%BB/ChatGPT/%E5%9B%BE%E4%B9%A6%E5%80%9F%E9%98%85%E7%AE%A1%E7%90%86%E7%A8%8B%E5%BA%8F/docs/phase12d-review.md) 指出的两个问题与 [phase12d-fix-task.md](file:///d:/c%E7%9B%98%E8%BD%AC%E7%A7%BB/ChatGPT/%E5%9B%BE%E4%B9%A6%E5%80%9F%E9%98%85%E7%AE%A1%E7%90%86%E7%A8%8B%E5%BA%8F/docs/phase12d-fix-task.md) 全部验收要求完成修复、重构编译与全套验证。不涉及 Git 提交与数据格式升级（仍为 `library-data 8`），正式数据文件 `build/data/library.txt` 未被改动。

---

## 一、修复内容摘要

### 1. 阻止单行字段中的内部换行符写坏存储文件（P1）
- **修改文件**：[src/web/book_query_service.cpp](file:///d:/c%E7%9B%98%E8%BD%AC%E7%A7%BB/ChatGPT/%E5%9B%BE%E4%B9%A6%E5%80%9F%E9%98%85%E7%AE%A1%E7%90%86%E7%A8%8B%E5%BA%8F/src/web/book_query_service.cpp)
- **实现细节**：
  - 新增 `validateSingleLineField(...)` 辅助函数，先复用 `text::trim(...)`（按既有规则裁剪首尾 ASCII 空白与全角空格），再校验内部是否残留 `'\n'` 或 `'\r'`。
  - 在 `BookQueryService::createBook` 中最先校验 `title`、`author`、`isbn`，分别拒绝返回 HTTP `400` 及错误码 `InvalidTitle`、`InvalidAuthor`、`InvalidIsbn`；在 `BookQueryService::createBookCopy` 中校验 `location`（`InvalidLocation`）。
  - 校验执行于 `loadFreshLibrary`、互斥锁写操作、缺失文件创建（`createIfMissing=1`）及任何编号分配之前：非法输入绝不落盘、绝不新建缺失文件、绝不消耗后续书籍或馆藏编号。
  - 字面量 `\\n`（两个字符 `\` 与 `n`）、引号 `"`、反斜杠 `\`、中文及普通空格保持可正常保存与重读。
- **前端映射**：[ui-prototype/app.js](file:///d:/c%E7%9B%98%E8%BD%AC%E7%A7%BB/ChatGPT/%E5%9B%BE%E4%B9%A6%E5%80%9F%E9%98%85%E7%AE%A1%E7%90%86%E7%A8%8B%E5%BA%8F/ui-prototype/app.js) 将 `InvalidTitle`、`InvalidAuthor`、`InvalidIsbn`、`InvalidLocation` 映射回对应表单字段行内报错，退回 `'form'` 步骤并完整保留用户已输入值。

### 2. 为前端写请求增加有界超时与防重复兜底（P2）
- **修改文件**：
  - [ui-prototype/http-data-access.js](file:///d:/c%E7%9B%98%E8%BD%AC%E7%A7%BB/ChatGPT/%E5%9B%BE%E4%B9%A6%E5%80%9F%E9%98%85%E7%AE%A1%E7%90%86%E7%A8%8B%E5%BA%8F/ui-prototype/http-data-access.js)：
    - 定义默认写超时 `DEFAULT_WRITE_TIMEOUT_MS = 30000` 及测试配置入口 `window.LibraryHttpDataAccessConfig.writeTimeoutMs` / `options.timeoutMs`。
    - 改写 `postFormJson`：通过 `AbortController` 与单一定时器覆盖**建连发送（`fetch`）至响应体读取完成（`response.text()`）全过程**；无论完成或失败均在统一清理函数内释放定时器与外部 `signal` 监听，避免定时器泄漏。
    - 超时触发 `controller.abort()` 并拒绝为 `WriteTimeout`（`isNetworkError = true`、`isAmbiguousOutcome = true`），且通过状态标记忽略超时后的迟到结果。
  - [ui-prototype/app.js](file:///d:/c%E7%9B%98%E8%BD%AC%E7%A7%BB/ChatGPT/%E5%9B%BE%E4%B9%A6%E5%80%9F%E9%98%85%E7%AE%A1%E7%90%86%E7%A8%8B%E5%BA%8F/ui-prototype/app.js)：
    - 在 `writeModal` 引入单调递增请求序号 `requestSeq`，`closeWriteModal`、`openAddBookModal`、`openAddCopyModal`、`submitConfirmedWrite` 均递增序号，回调严格校验 `reqSeq === writeModal.requestSeq`，彻底隔绝迟到响应劫持新弹窗或覆盖用户新输入。
    - 遇到 `WriteTimeout` 或 `NetworkUncertain` 时切换为 `'ambiguous'` 状态（「保存结果待核对」），明确提示“无法确认此次保存是否已写入磁盘，请刷新列表核对，切勿盲目重复提交”，释放确认弹窗交互，**绝不自动重发写请求**，并保留目标书名/ISBN 等核对线索。

### 3. 文档同步更新
- [docs/ui-contract-draft.md](file:///d:/c%E7%9B%98%E7%9B%9F%E8%BD%AC%E7%A7%BB/ChatGPT/%E5%9B%BE%E4%B9%A6%E5%80%9F%E9%98%85%E7%AE%A1%E7%90%86%E7%A8%8B%E5%BA%8F/docs/ui-contract-draft.md)：补充 `InvalidTitle`、`InvalidAuthor`、`InvalidIsbn`、`InvalidLocation` 错误码与前端 `30000 ms` 写超时（`WriteTimeout`）约束说明。

---

## 二、编译与自动化测试记录

1. **全工程编译（`cmd /c build.cmd`）**：
   - 25/25 目标零报错编译通过，更新生成 `build/library_web.exe`。
2. **JS 语法检查（`node --check`）**：
   - `ui-prototype/app.js`、`ui-prototype/http-data-access.js`、`ui-prototype/data-access.js`、`ui-prototype/reader-picker.js`、`tests/verify_web_write.cjs`、`tests/verify_web_http.cjs`、`tests/verify_start_web.cjs`、`tests/verify_ui_modes.cjs` 全部通过（`JS_SYNTAX_CHECK=OK`）。
3. **HTTP 写接口专项与新增单行边界测试（`node tests/verify_web_write.cjs`）**：
   - 结果：`ALL PHASE 12D HTTP WRITE, LOCK, CONCURRENCY & PERSISTENCE TESTS PASSED`
   - 覆盖：`title`/`author`/`isbn`/`location` 四个字段各自的 `\n`（LF）、`\r`（CR）、`\r\n`（CRLF）及 URL 编码 `%0A` / `%0D%0A` 提交均返回 `400` 对应错误码，文件 SHA-256 与后续顺延编号 `#12` 未受影响；`createIfMissing=1` 且字段含内部换行时返回 `400` 且绝不新建缺失文件；字面量 `\\n`、引号、反斜杠与中文空格在重启服务后与 `library_query.exe` 共读完全一致。
4. **前端适配器与超时交互单元/DOM 桩测试（`node tests/verify_ui_modes.cjs`）**：
   - 结果：`ALL PHASE 12D UI DATA ACCESS, BOUNDARY & WRITE TIMEOUT TESTS PASSED (DOM stub)`（注：本项为 Node VM + DOM 桩环境下的可控超时与交互回归测试，已与真实浏览器联调区分）。
   - 覆盖：`fetch` 永不返回触发 `WriteTimeout`（并中止请求、零重试、清零定时器）；`201` 响应头到达但 `response.text()` 卡死仍触发 `WriteTimeout`；超时后迟到 `201` 在用户关窗/重开新弹窗时被 `requestSeq` 精确拦截不串台；及时 `201` 完成后立即 `clearTimeout` 并稳定停留在 `'书籍保存成功'`；`InvalidTitle` / `InvalidAuthor` / `InvalidIsbn` / `InvalidLocation` 均准确退回 `'form'` 并保留用户已填内容。
5. **其余全量回归（Node + C++ 核心）**：
   - `node tests/verify_web_http.cjs` → `ALL PHASE 12C HTTP BACKEND CHECKS PASSED (port 7265)`
   - `node tests/verify_start_web.cjs` → `ALL PHASE 12C LAUNCHER ARGUMENT BOUNDARY TESTS PASSED`
   - `build/loan_verify.exe` → `CHECKS: 398，FAILURES: 0`
   - `build/store_verify.exe` → `CHECKS: 262, FAILURES: 0`
   - `build/statistics_verify.exe` → `CHECKS: 21，FAILURES: 0`
   - `build/fine_verify.exe` → `CHECKS: 34，FAILURES: 0`
6. **正式数据完整性核对**：
   - `build/data/library.txt` 在测试前后 SHA-256 均为 `6A34B9902816B2898B997038315743870DF357C547FFCDCBBB8A87CCC4844144`，`build/data/*.tmp*` 数量为 `0`。

---

## 三、真实浏览器联调记录

在隔离临时库（不触碰正式 `build/data/library.txt`）上，通过真实浏览器完成以下两组实测（控制台与页面报错均为 `0`）：

1. **真实 `library_web.exe` 持久化测试（`http://127.0.0.1:4187/`）**：
   - 顶部横幅正确显示 `本机真实数据 · 图书/馆藏可录`。
   - 录入含字面量 `\\n` 与引号的新书（书名 `测试\n书名 "引号"`、作者 `作者\n甲`、ISBN `978-7-12d-0001`）与馆藏位置 `东区\n二楼` 均 `201` 保存成功（分配 `#12` 与 `#101`）；整页强制刷新后列表与详情均原样展示。
2. **未改动前端代码的真实 30 秒超时与待核对弹窗测试（临时受控挂起代理 `http://127.0.0.1:4188/`）**：
   - 使用测试代理刻意挂起单次 `POST /api/books` 响应（不修改任何前端代码），提交后按钮立即锁为 `保存中...`；
   - 约 **30.4 秒**后，浏览器真实页面自动中止该 `POST` 请求（`net::ERR_ABORTED`，无任何自动重发），弹窗切换为 **「保存结果待核对」**，展示“无法确认此次保存是否已写入磁盘”与 `978-real-timeout-30s` 核对线索，并解锁 `关闭` 与 `刷新书目列表核对` 按钮；
   - 点击 `刷新书目列表核对` 后弹窗关闭、书目列表刷新成功。
