# 管理员界面接口草案（ui-contract-draft）

> **草案与阶段状态说明**：第十二阶段 A～H 已完成主栏目查询、写入、借还、费用与统计基础接入；**第十二阶段 I（四项管理完善，已完成接入）** 补充以下固定接口与状态契约：**读者停用与馆藏下架**（持久化 `library-data 9`，单向兼容读取 `v1`～`v8`）、**书目／读者姓名／馆藏元数据修改与分类维护**、**读者／书目／单册完整历史查询**、**手动备份与受控恢复**及 **`X-Library-Data-Generation` 防旧页面误写上下文保护**。通过 `http://127.0.0.1:4180/` 打开工作台时，五大栏目与四项管理完善通过本机 HTTP 接口统一协调；通过 `?mode=demo` 或双击 `file://` 仍可浏览静态演示原型。

## 总体调用层次与约束

后续接入遵循 **`页面 → 数据访问适配 → C++ 业务／查询 → 存储`** 四层结构：

1. **只读优先，先接只读再接写操作**：先由 `src/query/` 与 `query::json` 稳定输出只读契约，后续接入层直接调用对应查询函数替换前端只读适配器；写操作已在第十二阶段 C～I 分阶段接入，仍保持先只读后写入的交付顺序。
2. **最终校验保留在 C++**：即便前端界面禁用某项操作（如已借满、逾期冻结、欠费未结清、尚未开放续借、无未结清费用），后端 C++ 业务层仍必须以系统当前日期作为唯一可信判断重新校验并原子落盘，保存失败时回滚内存并保留原文件。
3. **整数分与空值／可选字段统一约定**：
   - 底层全部金额以 `int64` 整数分（`Cents`）计算；**第十二阶段 G 起，所有新增费用接口的 `*Cents` 字段统一以十进制整数字符串传输**（如 `"30"`，避免前端 JS `Number` 超过 `2^53 - 1` 失真；异常或不可核算时输出 JSON `null`），前端仅在展示层按字符串格式化为 `¥X.XX`。
   - 分类总览顶部只读 `"全部"`（`scopeCategoryId = 0`）与内部系统分类 `kSystemCategoryId`（`1`，`"未分类"`）不混淆；系统内码 `1` 不会出现在普通分类列表中，其下书籍在列表项中固定返回 `categoryLabel: ""`（前端据此不显示普通分类标签）。
   - JSON 可选数值与日期（如 `receivedOn`、`activeLoanId`、`borrowerId`、`dueOn`）在缺失时统一输出 JSON **`null`**；可选文本（如 `location`、`categoryLabel`、`borrowerName`、`keyword`）在未登记或无值时输出空字符串 `""`；布尔字段使用原生 JSON `true` / `false`。
   - 成功统一返回 `{"ok":true, ...}`（退出码 `0`）；失败统一返回 `{"ok":false,"error":{"code":"...","message":"..."}}`（非零退出码 `1`），错误字段绝不混入成功返回对象。

---

## 一、图书与馆藏页（查询 ＋ 新增书籍／新增馆藏 · 第十二阶段 A～D 已落地）

- **命令行只读验证入口**：`library_query.exe --data <数据文件路径> <categories | books | book>`（强制显式 `--data`，仅调用 `storage::load_library` 只读加载，绝不创建/迁移/写回文件，路径缺失报 `FileNotFound`、损坏报 `InvalidDataFile`、参数非法报 `InvalidArguments`）。
- **本机 HTTP 工作台服务（第十二阶段 C～H）**：`library_web.exe [--port 4180] [--data <library.txt>] [--ui-root <ui-prototype>]`（或运行 `start_web.cmd`），仅绑定 `127.0.0.1`（Windows 启用 `SO_EXCLUSIVEADDRUSE`），由**唯一共享 `web::LibraryRepository` 实例与进程内互斥锁**串行协调全部图书、馆藏、读者、借还、费用与统计的加载／原子保存，并开放以下带 `Cache-Control: no-store` 的接口（静态白名单包含 `ui-prototype/readers-view.js`、`ui-prototype/circulation-view.js`、`ui-prototype/fees-view.js`、`ui-prototype/statistics-view.js` 与 `ui-prototype/assets/demo-payment-qr.svg`）：
  - `GET /api/health` -> `200`（`ok: true`, `app: "library-borrowing-manager"`, `phase: "phase12h"`, `mode: "local-workbench"`, `localDate: "YYYY-MM-DD"`；不代表数据文件有效）
  - `GET /api/categories` -> `200` / `503`（对应 `query::build_book_categories_overview`）
  - `GET /api/books?scopeCategoryId=0&keyword=...` -> `200` / `400 InvalidArguments` / `404 CategoryNotFound` / `503 FileNotFound|InvalidDataFile`（对应 `query::list_books`）
  - `GET /api/books/{id}` -> `200` / `400 InvalidArguments` / `404 BookNotFound` / `503`（对应 `query::get_book_detail`）
  - `POST /api/books`（仅接受 `application/x-www-form-urlencoded; charset=UTF-8` 请求体、精确同源 `Origin`/`Host`/`Sec-Fetch-Site`、自定义头 `X-Library-Write: 1`，禁止 URL 查询参数偷渡或重复/未知字段）：
    - 请求字段：`title`、`author`、`isbn`（三者裁剪首尾空白后必须非空且不得包含内部 `\r`/`\n` 换行符，以免破坏 `library-data` 单行存储格式；字面量 `\\n`、引号与反斜杠允许正常保存）、可选 `categoryId`（省略时默认 `1`；传 `0` 报 `400 InvalidArguments`）、可选 `createIfMissing`（`"0"`/`"1"`，默认 `0`；仅在数据文件确认缺失且为 `1` 且字段校验全部通过时新建默认书库并写入第一本书，文件损坏时仍报 `503 InvalidDataFile`）。
    - 成功响应 `201`：`{"ok":true,"createdLibrary":false,"bookId":...,"book":{...}}`（`availability` 初始 `0/0/0`，`stockState: "NoCopies"`，仅在 `storage::save_library` 原子落盘成功后返回）。
    - 失败响应：`400 EmptyTitle|EmptyAuthor|EmptyIsbn|InvalidTitle|InvalidAuthor|InvalidIsbn|InvalidArguments|InvalidContentType`、`403 ForbiddenOrigin|MissingWriteHeader`、`404 CategoryNotFound`、`409 DuplicateIsbn|BookIdExhausted`、`500 SaveFailed`、`503 FileNotFound|InvalidDataFile`。
  - `POST /api/books/{bookId}/copies`（同源边界与请求头约束同上）：
    - 请求字段：`receivedOn`（裁剪空白后空串按未登记 `null` 保存，绝不自动补当天；非空校验 `YYYY-MM-DD`）、`location`（可选，裁剪首尾空白，且不得包含内部 `\r`/`\n` 换行符）。
    - 成功响应 `201`：`{"ok":true,"copyId":...,"bookId":...,"book":{...},"copy":{...}}`。
    - 失败响应：`400 InvalidArguments|InvalidDate|InvalidLocation|InvalidContentType`、`403 ForbiddenOrigin|MissingWriteHeader`、`404 BookNotFound`、`409 CopyIdExhausted`、`500 SaveFailed`、`503 FileNotFound|InvalidDataFile`。
  - 前端写超时保护：`ui-prototype/http-data-access.js` 为所有写请求启用 `AbortController` + 有界超时（默认 `30000 ms`，覆盖建连发送至 `response.text()` 全过程）；超时报 `WriteTimeout`（不明确结果），前端解除卡死并展示“无法确认保存结果，请刷新列表核对”，绝不自动重试写请求。
  - 其余未知 `/api/*` `GET` 返回 `404 NotFound` JSON，其余未开放写路径或方法返回 `405 MethodNotAllowed` JSON（绝不返回 HTML）。

| 操作 / 子命令 | 输入参数 | 结构化返回字段（`ok: true` 时） | 映射 C++ 方法 | 关键失败／边界状态 |
|---|---|---|---|---|
| 分类与全库汇总（`categories`） | 无 | `catalog: { scopeCategoryId: 0, scopeName: "全部", bookCount, copyCount, borrowedCount, availableCount }`；`categories[]: { id, name, bookCount, copyCount, borrowedCount, availableCount }` | `query::build_book_categories_overview(library)` → `query::json::serializeCategoriesOverview(...)`（底层复用 `Library::catalogSummary()`、`Library::categorySummaries()`） | 过滤 `kSystemCategoryId`（不作为普通分类返回），其书籍与副本计入 `catalog`；空普通分类保留且各项为 `0` |
| 范围内浏览与关键词搜索（`books`） | `scopeCategoryId`（`--scope`，默认 `0` 表示全部；正数须为普通分类真实编号）、`keyword`（`--keyword`，可选，裁剪首尾空白并忽略 ASCII 大小写同时匹配书名或作者并集去重） | `scopeCategoryId`, `scopeName`, `keyword`（裁剪后）, `scopeSummary: { bookCount, copyCount, borrowedCount, availableCount }`, `matchedCount`, `items[]: { id, categoryId, categoryLabel, title, author, isbn, availability: { total, borrowed, available }, stockState }` | `query::list_books(library, scopeCategoryId, keyword)` → `query::json::serializeBookList(...)`（底层复用 `booksInScope`、`searchByTitleInScope`、`searchByAuthorInScope`、`copyAvailabilityOf`） | `scopeCategoryId` 不存在、负数或等于 `kSystemCategoryId`（`1`）时返回 `CategoryNotFound`；已有空分类返回 `Ok` 与 `items: []`；`stockState` 取 `"Available"` / `"AllBorrowed"` / `"NoCopies"`；`scopeSummary` 不随 `keyword` 缩小，按 `id` 升序 |
| 单本书及馆藏副本明细（`book`） | `bookId`（`--id`，书籍整数编号） | `book`（同 `items[]` 字段）、`copies[]: { id, bookId, receivedOn (YYYY-MM-DD 或 null), location (字符串，未登记为 ""), onLoan (布尔), activeLoanId (整数或 null), borrowerId (整数或 null), borrowerName (字符串，未借出为 ""), dueOn (YYYY-MM-DD 或 null) }` | `query::get_book_detail(library, bookId)` → `query::json::serializeBookDetail(...)`（底层复用 `findBook`、`copiesOf`、`findActiveLoanByCopy`、`findReader`） | `findBook == nullptr` 时返回 `BookNotFound`；历史已归还记录不使 `onLoan` 为真，还后重借关联新活动借阅；`copies` 按 `id` 升序 |

---

## 二、读者页（第十二阶段 E 已落地查询、新增与联系方式维护）

- **已落地 HTTP 接口（与 `图书与馆藏` 共用同源边界、严格 UTF-8 表单体解析、共享 `LibraryRepository` 互斥锁与 30 秒写超时）**：
  - `GET /api/readers?keyword=...&filter=all|missingPhone|restricted` -> `200` / `400 InvalidArguments` / `503 FileNotFound|InvalidDataFile`：
    - 返回 `{"ok":true,"asOf":"YYYY-MM-DD","keyword":"...","filter":"all|missingPhone|restricted","totalReaders":N,"matchedCount":M,"items":[...]}`。
    - `items[]` 每项含 `id`、`name`、`contact:{hasPhone,phone,phoneLast4,hasEmail,email,hasLegacy,legacyContact}`、`eligibility:{evaluationValid,status,maxActiveLoans,activeCount,overdueCount,unpaidFineCents,canBorrow,errorMessage}`；列表前端展示层仅展示 `尾号 ${phoneLast4}` 或 `手机号待补齐`，详情面板才展示完整手机号。
    - `filter` 为 `all`（默认）/ `missingPhone`（缺手机号兼容记录）/ `restricted`（借阅受限或日期无法判定）；`totalReaders` 固定为全库总人数，不随筛选缩小。
    - 当 `BorrowEligibilityStatus::InvalidDate` 时，`evaluationValid:false`、`status:"InvalidDate"`、`canBorrow:false`、`overdueCount:null`、`unpaidFineCents:null`，前端显式展示“暂无法判定”，绝不伪装成 `0` 欠费或可借。
  - `GET /api/readers/{id}` -> `200` / `400 InvalidArguments` / `404 ReaderNotFound` / `503 FileNotFound|InvalidDataFile`：
    - 返回 `{"ok":true,"asOf":"YYYY-MM-DD","reader":{...},"activeLoans":[{"loanId", "copyId", "bookId", "bookTitle", "borrowedOn", "dueOn", "renewalCount", "displayState"}]}`。当前仅返回实时未归还借阅记录（`Active` / `Overdue` / `InvalidDate`）；详情面板已开放「办理借书」「去还书」「去续借」快捷跳转（进入「借还办理」页后重新拉取实时接口），缴费动作在详情面板保持待接入状态，绝不将真实读者编号交由演示原型处理。
  - `POST /api/readers`（表单字段 `name`、`phone` 必填，`email` 可选/可空）：
    - 先执行单行 CR/LF 校验与严格 UTF-8/NUL 校验，再复用 `Library::addReader` 校验与分配编号并原子落盘；绝不因缺失文件自动建库。
    - 成功响应 `201`：`{"ok":true,"asOf":"YYYY-MM-DD","readerId":...,"reader":{...}}`。
    - 失败响应：`400 EmptyName|InvalidName|EmptyPhone|InvalidPhone|InvalidEmail|InvalidArguments|InvalidContentType`、`403 ForbiddenOrigin|MissingWriteHeader`、`409 ReaderIdExhausted`、`500 SaveFailed`、`503 FileNotFound|InvalidDataFile`。
  - `POST /api/readers/{id}/contact`（表单字段 `phone` 与 `email` **必须同时提交**，禁止 `name`、`id`、`legacyContact` 或借阅字段，缺字段报错绝不当作清空）：
    - 复用 `Library::updateReaderContact` 整体验证与修改（已有手机号拒绝清空、旧缺手机允许保留空或补录、邮箱允许清空、`legacyContact` 原样只读保留、全部借阅与缴费历史不变）。
    - 两字段均未变化时返回 `200` 且 `changed:false`，跳过写盘保持文件字节与时间戳不变；已变化时原子落盘成功后返回 `changed:true`。即使读者的资格判定为 `InvalidDate`，合法联系资料更新依然成功返回 `200` 并如实附带 `evaluationValid:false`。
    - 失败响应：`400 CannotClearPhone|InvalidPhone|InvalidEmail|InvalidArguments|InvalidContentType`、`403`、`404 ReaderNotFound`、`500 SaveFailed`、`503 FileNotFound|InvalidDataFile`。

| 操作 | 输入参数 | 结构化返回字段 | 映射 C++ 方法 | 关键失败／边界状态 |
|---|---|---|---|---|
| 按编号或姓名检索读者（已接入） | `keyword`（纯正整数按编号精确查找；否则按姓名子串查找，去首尾空白并忽略 ASCII 大小写）、`filter`（`all|missingPhone|restricted`）、`asOf`（服务端本地日期） | `totalReaders`、`matchedCount`、`items[]: { id, name, contact, eligibility }` | `query::list_readers`（底层复用 `Library::findReader`、`searchReadersByName`、`borrowEligibility`、`activeLoanCount`） | `InvalidDate` 输出 `evaluationValid:false` 与 `unpaidFineCents:null`，不阻断联系维护；不写数据文件 |
| 查看读者详情与当前未还记录（已接入） | `readerId`、`asOf` | `reader`、`activeLoans[]: { loanId, copyId, bookId, bookTitle, borrowedOn, dueOn, renewalCount, displayState }` | `query::get_reader_detail`（底层复用 `findReader`、`loansOfReader`、`loanDisplayState`、`borrowEligibility`） | `ReaderNotFound` (`404`)；支持跳转真实「借还办理」页，完整历史与缴费动作留下一阶段接入 |

---

## 三、借还办理页（第十二阶段 F 已落地查询、预览、借书、还书与续借）

- **已落地 HTTP 接口（与图书、读者共用同源边界、严格 UTF-8 单表单校验、共享 `LibraryRepository` 互斥锁与 30 秒有界写超时；所有写操作按互斥锁内当日后台日期比对前端确认快照 `expected*`，不一致报 `409 StaleConfirmation` 绝不静默重试）**：
  - `GET /api/loans?readerId=<int>&state=active|all` -> `200` / `400 InvalidArguments` / `404 ReaderNotFound` / `503 FileNotFound|InvalidDataFile`：
    - 返回 `{ ok, asOf, queryType:"reader", state, reader, totalActiveCount, matchedCount, items: [LoanRecordItem] }`。
  - `GET /api/loans?copyId=<int>&state=active` -> `200` / `400 InvalidArguments` / `404 CopyNotFound` / `503 FileNotFound|InvalidDataFile`：
    - 返回 `{ ok, asOf, queryType:"copy", state:"active", copy:{ id, bookId, bookTitle, bookAuthor, location, onLoan }, matchedCount, items: [0 或 1 条 LoanRecordItem] }`（在架未借出时返回 `200` 与 `items:[]`）。
  - `GET /api/loans/{loanId}` -> `200` / `400 InvalidArguments` / `404 LoanNotFound` / `503 FileNotFound|InvalidDataFile`：
    - 返回 `{ ok, asOf, loan: LoanRecordItem, reader, book }`。
  - `GET /api/circulation/borrow-preview?readerId=<int>&copyId=<int>` -> `200` / `400 InvalidArguments` / `404 ReaderNotFound|CopyNotFound` / `503 FileNotFound|InvalidDataFile`：
    - 纯只读资格预览（绝不写盘）：返回 `{ ok, asOf, allowed, reasonCode, reasonMessage, proposedBorrowedOn, proposedDueOn, loanTermDays:30, reader, book, copy }`。
  - `POST /api/loans`（表单字段必填 `readerId`、`copyId`、`expectedAsOf`）：
    - 在互斥锁内校验 `expectedAsOf == today` 后复用 `Library::borrowBook` 与 `storage::save_library` 原子落盘（`library-data 9`）；借出成功后同日可再借同书其余可借副本，且续借不改变排行榜借阅次数。
    - 成功响应 `201`：`{ ok, asOf, loanId, borrowedOn, dueOn, loan, reader, book }`。
    - 失败响应：`400 InvalidArguments|InvalidContentType`、`403 ForbiddenOrigin|MissingWriteHeader`、`404 ReaderNotFound|CopyNotFound`、`409 StaleConfirmation|AlreadyBorrowed|HasOverdue|HasUnpaidFine|HasOverdueAndUnpaidFine|LimitReached|BorrowedBeforePreviousReturn|DueDateOutOfRange|InvalidDate|LoanIdExhausted`、`500 SaveFailed`、`503 FileNotFound|InvalidDataFile`。
  - `POST /api/loans/{loanId}/return`（表单字段必填 `expectedAsOf`、`expectedDueOn`、`expectedRenewalCount`）：
    - 在互斥锁内确认未归还且快照一致后复用 `Library::returnBook` 原子落盘；归还后立即按新状态重新判定读者借阅资格（若存在逾期欠费则阻断后续借书并在界面提示待结清余额）；即使读者含异常未来缴费记录导致 `evaluationValid=false`，只要未触发 `ReturnBeforeBorrow|ReturnBeforeRenewal|ReturnBeforePayment` 仍正常 `200` 归还且不伪造欠费数额。
    - 成功响应 `200`：`{ ok, asOf, loanId, returnedOn, loan, reader, book }`。
    - 失败响应：`400`、`403`、`404 LoanNotFound`、`409 AlreadyReturned|StaleConfirmation|ReturnBeforeBorrow|ReturnBeforeRenewal|ReturnBeforePayment|InvalidDate`、`500 SaveFailed`、`503`。
  - `POST /api/loans/{loanId}/renew`（表单字段必填 `expectedAsOf`、`expectedDueOn`、`expectedRenewalCount`）：
    - 在互斥锁内确认快照一致后复用 `Library::renewLoan` 原子落盘（每笔最多续借 2 次、到期前 15 天窗口 `0..15` 天开放、每次顺延 30 天）。
    - 成功响应 `200`：`{ ok, asOf, loanId, previousDueOn, newDueOn, renewalCount, loan, reader }`。
    - 失败响应：`400`、`403`、`404 LoanNotFound|ReaderNotFound`、`409 AlreadyReturned|StaleConfirmation|RenewalLimitReached|NotYetOpen|ReaderHasOverdue|ReaderHasUnpaidFine|ReaderHasOverdueAndUnpaidFine|InvalidDate|DueDateOutOfRange`、`500 SaveFailed`、`503`。

| 操作 | 输入参数 | 结构化返回字段 | 映射 C++ 方法 | 关键失败／返回状态枚举 |
|---|---|---|---|---|
| 借书预览与办理（已接入） | 预览：`readerId`、`copyId`；提交：`readerId`、`copyId`、`expectedAsOf` | `loanId`、`borrowedOn`、`dueOn`（`+30` 天）、更新后 `loan`/`reader`/`book` | `query::preview_borrow`、`Library::borrowBook` + `storage::save_library` | `StaleConfirmation`、`AlreadyBorrowed`、`HasOverdue`、`HasUnpaidFine`、`HasOverdueAndUnpaidFine`、`LimitReached`、`BorrowedBeforePreviousReturn`、`DueDateOutOfRange`、`InvalidDate`、`LoanIdExhausted` |
| 定位并办理还书（已接入） | 查询：`copyId` 或 `loanId` 或 `readerId`；提交：`loanId`、`expectedAsOf`、`expectedDueOn`、`expectedRenewalCount` | `loanId`、`returnedOn`、`loan`（含 `fine: { fineValid, fineApplicable, overdueDays, accruedCents, paidCents, unpaidCents }`）、`reader`、`book` | `query::find_active_loan_by_copy`、`query::get_loan_detail`、`query::list_loans_by_reader`、`Library::returnBook` | `LoanNotFound`、`AlreadyReturned`、`StaleConfirmation`、`ReturnBeforeBorrow`、`ReturnBeforeRenewal`、`ReturnBeforePayment`、`InvalidDate`；归还与缴费独立 |
| 续借办理（已接入） | 查询：`readerId`；提交：`loanId`、`expectedAsOf`、`expectedDueOn`、`expectedRenewalCount` | `loanId`、`previousDueOn`、`newDueOn`（`+30` 天）、`renewalCount`、`loan.renewal`（含 `daysUntilDue`、`openOn`、`eligible`） | `Library::renewalEligibility`、`Library::renewLoan` | `LoanNotFound`、`ReaderNotFound`、`AlreadyReturned`、`StaleConfirmation`、`RenewalLimitReached`、`NotYetOpen`（`0~15` 天窗口）、`ReaderHasOverdue*`、`InvalidDate`、`DueDateOutOfRange` |

---

## 四、费用页（第十二阶段 G 已落地查询、全库欠费名单与全额缴费登记）

- **已落地 HTTP 接口（与前端 `ui-prototype/fees-view.js` / `ui-prototype/http-data-access.js` 共用）**：
  - `GET /api/readers/{readerId}/fines` -> `200` / `400` / `404 ReaderNotFound` / `503`：
    - 复用 `query::build_reader_fine_summary(library, readerId, today)` 与 `Library::borrowEligibility(readerId, today)`，返回 `asOf`、`evaluationValid`、`calculationStatus`（`"Ok"|"InvalidDate"|"Overflow"`）、`canSettle`、`reader`、`summary`、`items[]`（含 `fineStatus`: `"AccruingUnpaid"|"ReturnedUnpaid"|"Settled"|"ExemptLegacy"|"NoFine"`）、`payments[]`。
    - 所有 `*Cents` 字段均为十进制整数字符串；发生 `InvalidDate` 或 `Overflow` 时仍返回 `200` 并保留 `reader` 身份字段，同时置 `evaluationValid: false`、`canSettle: false`、总额为 `null`。
  - `GET /api/fines/unpaid` -> `200` / `503`：
    - 复用 `query::build_unpaid_fines_overview(library, today)`，返回 `asOf`、`evaluationValid`、`calculationStatus`、`unpaidReaderCount`、`totalUnpaidCents`（十进制整数字符串或 `null`）、`items[]`（含 `readerId`、`readerName`、`hasPhone`/`phone`/`phoneLast4`、`hasEmail`/`email`、`hasLegacy`/`legacyContact`、`overdueCount`、`unpaidCents`）。
  - `POST /api/readers/{readerId}/payments`（同源与 `X-Library-Write: 1` 校验；表单字段严格要求 `expectedAsOf` 与十进制整数字符串 `expectedTotalUnpaidCents`）：
    - 在共享 `LibraryRepository` 互斥锁内读取服务器当日 `paidOn = today` 并按 `query::build_reader_fine_summary` 重算核对；若 `expectedAsOf != today` 或重算未结清总额 `!= expectedTotalUnpaidCents`（`NoUnpaidFine` 在 0 元时优先返回且绝不消耗 `paymentId`），分别返回 `409 StaleConfirmation` / `409 NoUnpaidFine` / `409 InvalidDate` / `409 Overflow` / `409 PaymentIdExhausted`。
    - 校验通过后调用 `Library::settleAllReaderFines` 并由 `storage::save_library` 原子写入 `library-data 9`（保存失败自动回滚并返回 `500 SaveFailed`）；成功返回 `201`，包含 `paymentId`、`paidOn`、`totalCents`（字符串）、`payment`、`fineSummary` 与最新 `reader.eligibility`。
- **确认弹窗演示二维码约定**：确认结算弹窗右侧嵌入 `assets/demo-payment-qr.svg` 并明确标注「演示二维码，不可付款」，仅作收款展示示意，点击或扫码不会自动提交或扣款，须由管理员确认收款后手动点击「已收款，登记结算」提交 POST。

| 操作 | 输入参数 | 结构化返回字段 | 映射 C++ 方法 | 关键失败／一致性约束 |
|---|---|---|---|---|
| 查询读者逾期费用明细与缴费历史（已接入） | `readerId`、`asOf`（服务器当日） | `evaluationValid`、`calculationStatus`、`canSettle`、`reader`、`summary`（`*Cents` 字符串或 `null`）、`items[]`（含 `fineStatus`）、`payments[]` | `query::build_reader_fine_summary(library, readerId, asOf)`、`Library::borrowEligibility(readerId, asOf)` | `ReaderNotFound`（`404`）、`InvalidDate`（`asOf` 早于已登记归还或付款日）、`Overflow`；`fineApplicable == false` 标为 `ExemptLegacy` |
| 查询全库欠费未结清名单（已接入） | `asOf`（服务器当日） | `asOf`、`evaluationValid`、`calculationStatus`、`unpaidReaderCount`、`totalUnpaidCents`（字符串或 `null`）、`items[]` | `query::build_unpaid_fines_overview(library, asOf)` | `InvalidDate`、`Overflow`；按 `unpaidCents` 降序、`readerId` 升序，包含已归还全部书籍但仍欠费的读者 |
| 登记一次全额缴费（已接入） | `readerId`、`expectedAsOf`、`expectedTotalUnpaidCents`（十进制整数字符串） | `paymentId`、`paidOn`、`totalCents`（字符串）、不可修改 `payment`（`allocations`）、`fineSummary`、`reader.eligibility` | `Library::settleAllReaderFines(readerId, paidOn, &outPayment)` + 原子保存 | `ReaderNotFound`（`404`）、`StaleConfirmation`、`NoUnpaidFine`（0 元不创建记录、不消耗编号）、`InvalidDate`、`Overflow`、`PaymentIdExhausted`、`SaveFailed` |

---

## 五、统计页（只读 · 第十二阶段 H 已落地单次快照聚合接口）

- **已落地 HTTP 接口（与前端 `ui-prototype/statistics-view.js` / `ui-prototype/http-data-access.js` 共用）**：
  - `GET /api/statistics?scope=allTime&overdueOnly=0` -> `200` / `400 InvalidArguments` / `503 FileNotFound|InvalidDataFile`（任何 `POST`/`PUT`/`DELETE` 返回 `405 MethodNotAllowed`）：
    - 在共享 `LibraryRepository::read` 互斥锁内单次加载 `Library` 与同一后台当日 `asOf`，同时计算 `Library::activeLoansOverview(asOf, overdueOnly)` 与 `query::build_book_borrow_ranking(lib, asOf, scope)`，确保页面展示来自同一时间切片与同一份快照。
    - 查询参数白名单仅允许 `scope`（省略默认 `"allTime"`，严格仅允许 `"allTime"` | `"last30Days"`）与 `overdueOnly`（省略默认 `"0"`，严格仅允许 `"0"` | `"1"`）；拒绝未知参数（含 `asOf`/`today`）、重复参数、非法值与非法 UTF-8。
    - 返回 JSON 顶层字段：`{ ok: true, asOf: "YYYY-MM-DD", activeOverview: { evaluationValid, status, errorMessage, asOf, overdueOnly, summary: { activeLoanCount, activeReaderCount, overdueLoanCount, overdueReaderCount }, matchedCount, items[], overdueContacts[] }, ranking: { evaluationValid, status, errorMessage, asOf, scope, rangeStart, rangeEnd, matchedBookCount, totalBorrowCount, items[] } }`。
    - `overdueOnly=1` 仅筛选 `activeOverview.items[]` 与 `matchedCount`，四项全库摘要与 `overdueContacts[]` 始终保持全库口径；已缴清费用但尚未归还的逾期记录仍保留在逾期总览与联系名单中；已归还但仍欠费的读者仅属费用页欠费名单，可通过页面跳转按钮前往 `费用 -> 全库欠费名单`。
    - **有效性字段作用域说明（区分于 `/api/fines/*` 与读者 `eligibility`）**：`/api/statistics` 中 `activeOverview.evaluationValid` 与 `ranking.evaluationValid` 仅表示**对应统计区块按借阅日期与服务端 `asOf` 口径是否可计算**（不依赖 `payments[].paidOn`），**不代表全库所有缴费记录日期或每位读者的欠费资格均已通过校验**。若库内仅存在未来付款日期等缴费异常而借阅日期均合法，`/api/statistics` 仍独立保持 `evaluationValid: true`（不因此吞掉在借/排行榜计算），同时 `/api/fines/*` 与对应读者的 `eligibility` 保持 `evaluationValid: false` 并禁止缴费与伪造 `0` 欠费。
    - 当 `status == "InvalidDate"` 时 `evaluationValid` 为 `false`，汇总/区间/计数输出 JSON `null`，绝不伪装成 `0` 或空榜。

| 操作 | 输入参数 | 结构化返回字段 | 映射 C++ 方法 | 关键边界／排序说明 |
|---|---|---|---|---|
| 全库在借与逾期总览 ＋ 联系名单（已接入） | `overdueOnly`（`0` | `1`），`asOf`（服务端当日） | `activeOverview`: `{ evaluationValid, status, asOf, overdueOnly, summary: { activeLoanCount, activeReaderCount, overdueLoanCount, overdueReaderCount }, matchedCount, items[], overdueContacts[] }` | `Library::activeLoansOverview(today, overdueOnly)` | `InvalidDate` 置 `evaluationValid:false` 与 `null`；`items` 按 `dueOn` 升序、`loanId` 升序；`overdueContacts` 按 `readerId` 去重并按 `earliestDueOn` 升序排列 |
| 书籍借阅排行榜（已接入） | `scope`（`allTime` | `last30Days`），`asOf`（服务端当日）；`topOnly` 前端展示截取 | `ranking`: `{ evaluationValid, status, scope, asOf, rangeStart, rangeEnd, matchedBookCount, totalBorrowCount, items: [{ rank, bookId, title, author, borrowCount, availability: { total, borrowed, available } }] }` | `query::build_book_borrow_ranking(library, asOf, scope)` | `InvalidDate` 置 `evaluationValid:false` 与 `null`；最近 30 天 `[asOf - 29, asOf]` 截断至 `0001-01-01`；续借不叠加、归还不扣减、未来日期与零借阅不入榜；按 `borrowCount` 降序、同次数按 `bookId` 升序 |
| 跳转全库欠费名单 | — | 跳转至「费用」页 `unpaid` 页签（重新查询 `GET /api/fines/unpaid`） | `query::build_unpaid_fines_overview(library, asOf)` | 欠费名单与逾期未还名单口径严格区分，统计页不内置缴费写操作 |

---

## 六、第十二阶段 I 新增契约：四项管理完善与上下文代际保护（Phase 12I）

### 0. 上下文 `generation` 保护与 `library-data 9` 状态口径

- **不持久化上下文代际（`X-Library-Data-Generation`）**：
  - 进程每次启动生成唯一非零前缀的 `generation`（如 `<startupHex>-1`），普通业务保存不改变 `generation`；每次受控恢复原子替换成功后递增序号（如 `<startupHex>-2`）。
  - `GET /api/health` 返回 `phase: "phase12i"`、`generation` 与 `dataPath`。
  - **全部 HTTP `POST` 写入口**（新增书籍/馆藏/读者、联系维护、借书/还书/续借、缴费结算、分类与资料修改、停用/下架、备份创建与恢复确认）均须同时校验精确同源、`X-Library-Write: 1` 及请求头 `X-Library-Data-Generation`；后端**必须在取得唯一 `LibraryRepository` 互斥锁之后、读取/修改之前**核对 `expectedGeneration == currentGeneration`，不匹配或缺失返回 `409 StaleGeneration`（`POST` 允许无表单字段如 `/api/backups` 传入空体）。
  - 前端收到 `StaleGeneration` 或在后续检查发现代际变化时，严禁静默换上新代际继续提交旧确认，必须立即使旧选择、表单与确认框失效并提示重新同步刷新工作台；迟到 `/api/health` 回执不得使前端 `generation` 回退。
- **实体状态与馆藏口径（`library-data 9`）**：
  - `Reader.enabled`（默认 `true`）与 `BookCopy.withdrawn`（默认 `false`）随 `library-data 9` 持久化；单向兼容读取 `v1`～`v8` 并保留 `v8` 的 `fineApplicable` 与 `payments` 语义，严禁加载 `withdrawn == true` 且存在未还借阅的新旧快照。
  - 全库、分类与单书馆藏汇总新增 `withdrawnCount` / `withdrawn`，恒满足 `total = borrowed + available + withdrawn`；`stockState` 明确区分 `"NoCopies"`、`"Available"`、`"AllBorrowed"`（全部在借、无下架）、`"AllWithdrawn"`（全部下架、无在借）、`"BorrowedAndWithdrawn"`（既有在借又有下架且无可用册）。
  - `BorrowEligibilityStatus` 新增 `ReaderDisabled`（停用后禁借、禁续，但保留精确在借/逾期/欠费数额且仍可还书、缴费、改资料、查历史；日期异常仍优先报 `InvalidDate`）；`BorrowLoanStatus` 新增 `ReaderDisabled`、`CopyWithdrawn`；`RenewalEligibilityStatus` 新增 `ReaderDisabled`。

### 1. 已有资料修改与分类维护（均带 `X-Library-Data-Generation` 与乐观快照核对）

| 接口 | 表单字段 | 成功响应 | 主要错误码 |
|---|---|---|---|
| `POST /api/categories` | `name` | `201 { ok, categoryId, category }` | `400 EmptyName|InvalidName`, `409 DuplicateName|ReservedName|CategoryIdExhausted|StaleGeneration` |
| `POST /api/categories/{id}/rename` | `name`, `expectedName` | `200 { ok, changed, category }` | `400 EmptyName|InvalidName`, `404 NotFound`, `409 SystemCategory|DuplicateName|ReservedName|StaleConfirmation|StaleGeneration` |
| `GET /api/categories/{id}/delete-impact` | 无 | `200 { ok, categoryId, exists, isSystem, name, bookCount, copyCount, canDelete, availableTargets:[{id,name,isSystem}] }` | `404 NotFound`, `503 FileNotFound|InvalidDataFile` |
| `POST /api/categories/{id}/delete` | `targetCategoryId`, `expectedBookCount`, `expectedCopyCount` | `200 { ok, deletedCategoryId, targetCategoryId, migratedBookCount, migratedCopyCount }` | `404 NotFound|TargetNotFound`, `409 SystemCategory|TargetIsSource|StaleConfirmation|StaleGeneration` |
| `POST /api/books/{bookId}/update` | `title`, `author`, `isbn`, `categoryId`, `expectedTitle`, `expectedAuthor`, `expectedIsbn`, `expectedCategoryId` | `200 { ok, changed, book }` | `400 EmptyTitle|EmptyAuthor|EmptyIsbn|InvalidTitle|InvalidAuthor|InvalidIsbn`, `404 BookNotFound|CategoryNotFound`, `409 DuplicateIsbn|StaleConfirmation|StaleGeneration` |
| `POST /api/copies/{copyId}/update` | `receivedOn`, `location`, `expectedReceivedOn`, `expectedLocation` | `200 { ok, changed, copy, book }` | `400 InvalidDate|InvalidLocation`, `404 CopyNotFound`, `409 StaleConfirmation|StaleGeneration` |
| `POST /api/copies/{copyId}/status` | `withdrawn` (`0`/`1`), `expectedWithdrawn` | `200 { ok, changed, copy, book }` | `404 CopyNotFound`, `409 CopyOnLoan|StaleConfirmation|StaleGeneration` |
| `POST /api/readers/{readerId}/rename` | `name`, `expectedName` | `200 { ok, asOf, changed, reader }` | `400 EmptyName|InvalidName`, `404 ReaderNotFound`, `409 StaleConfirmation|StaleGeneration` |
| `POST /api/readers/{readerId}/status` | `enabled` (`0`/`1`), `expectedEnabled` | `200 { ok, asOf, changed, reader }` | `404 ReaderNotFound`, `409 StaleConfirmation|StaleGeneration` |

### 2. 完整历史查询（只读、固定排序按借阅编号降序 `loanIdDesc`、整数分使用 G 的字符串契约）

- `GET /api/history/readers/{readerId}` -> `200 { ok, asOf, sortRule:"loanIdDesc", reader, summary:{totalLoans,activeLoans,overdueLoans,returnedLoans,totalPayments}, items:[HistoryLoanItem], payments:[PaymentItem] }` | `404 ReaderNotFound`
- `GET /api/history/books/{bookId}` -> `200 { ok, asOf, sortRule:"loanIdDesc", book, copies:[BookCopyDetailItem], summary:{totalLoans,activeLoans,overdueLoans,returnedLoans}, items:[HistoryLoanItem] }` | `404 BookNotFound`
- `GET /api/history/copies/{copyId}` -> `200 { ok, asOf, sortRule:"loanIdDesc", book, copy:BookCopyDetailItem, summary:{totalLoans,activeLoans,overdueLoans,returnedLoans}, items:[HistoryLoanItem] }` | `404 CopyNotFound`
- `HistoryLoanItem` 包含：`loanId`、`readerId`、`readerName`、`readerEnabled`、`copyId`、`copyWithdrawn`、`bookId`、`bookTitle`、`bookAuthor`、`bookIsbn`、`copyLocation`、`borrowedOn`、`dueOn`、`returnedOn`、`displayState`、`daysDelta`、`renewalCount`、`maxRenewals`、`renewals[]`、`fine:{fineValid,fineApplicable,overdueDays,accruedCents,paidCents,unpaidCents,errorMessage}`（`*Cents` 为十进制字符串或 `null`）、`paymentAllocations:[{paymentId,paidOn,amountCents,paymentTotalCents}]`。

### 3. 手动备份与受控恢复（均在唯一 `LibraryRepository` 互斥锁内协调）

- **静态白名单新增**：`/management-view.js`、`/history-view.js`、`/backup-view.js`（或分模块挂载于 `ui-prototype/` 并同步纳入 `kStaticWhitelist` 与测试）。
- `GET /api/backups` -> `200 { ok, asOf, generation, dataPath, backupDir, currentFile:{state:"Valid|Invalid|Missing", sha256, sizeBytes, errorMessage, formatVersion, summary}, items:[{id, fileName, kind:"manual|preRestore", createdAt, sizeBytes, sha256, valid, restorable, formatVersion, summary, errorMessage}] }`（即使正式库缺失或损坏仍返回 `200` 以便受控恢复）。
- `POST /api/backups`（空表单体 + `X-Library-Data-Generation`）：读取并校验当前正式库，原字节无损复制至 `backups/<backupId>.libbak` 并回读核对 SHA-256，不覆盖已有备份，不为备份改写/迁移原库 -> `201 { ok, asOf, generation, backup }` | `409 StaleGeneration` | `503 FileNotFound|InvalidDataFile` | `500 BackupFailed`。
- `GET /api/backups/{backupId}/preview`：`backupId` 仅允许 `[A-Za-z0-9_-]{1,64}` 且规范化路径严格限定于 `backups` 根目录内 -> `200 { ok, asOf, generation, dataPath, backup, currentFile, warningMessage }` | `400 InvalidBackupId` | `404 BackupNotFound` | `409 InvalidBackupFile`。
- `POST /api/backups/{backupId}/restore`（必填 `expectedAsOf`、`expectedBackupSha256`、`expectedCurrentState`、`expectedCurrentSha256` + `X-Library-Data-Generation`）：
  - 锁内依次校验：代际一致、`expectedAsOf == today`、备份存在有效且 SHA-256 未变、当前库状态与 SHA-256 未变；
  - 若当前正式库存在（含已损坏文件），先写出并回读校验 `pre-restore-*` 保护副本（失败即中止，绝不破坏当前文件）；
  - 通过原子替换保存备份内容为 `library-data 9`，保存失败不改原件且**不递增 `generation`**；成功后递增 `generation` 并返回 `200 { ok, asOf, previousGeneration, generation, restoredFromBackupId, preRestoreBackupId, summary }`。
  - 错误码：`400 InvalidBackupId|InvalidArguments`、`404 BackupNotFound`、`409 StaleGeneration|StaleConfirmation|InvalidBackupFile`、`500 BackupFailed|SaveFailed`。
