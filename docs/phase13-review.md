# 第十三阶段独立审核报告

日期：2026-12-02。审核人：WorkBuddy（GLM）。对象：`docs/phase13-login-ui-pages-task.md` 任务书与 `docs/phase13-report.md` 交付报告对应的代码实现。

**结论：通过（PASS）。** 功能实现符合任务书三个模块要求，五条硬性红线全部遵守，测试证据充分。发现 2 项轻微事项，不阻塞验收（见文末）。

---

## 一、代码审查（逐模块）

### 模块 1：体验型登录门禁 — 通过

- `ui-prototype/login-view.js`：双账号 `admin / Lib@2026`（馆长 · 全业务工作台）、`librarian / Book#101`（值班馆员）与任务书一致；`sessionStorage` 键按模式区分（`library_experience_session_v1_real/demo`）；存储禁用时当页仍可登录、刷新重登。
- 账号查询使用 `Object.prototype.hasOwnProperty.call(ACCOUNTS, account)`，可防止 `__proto__` / `constructor` 等原型链账号伪造（DOM 测试也覆盖该场景）。
- 未登录时 `#app-shell` 处于 `hidden + inert + aria-hidden`，业务数据加载严格在登录回调 `startWorkspace()` 之后；登录组件缺失时保持关闭并提示。
- 锁定/退出：清除会话、`abortController` 取消在途请求、关闭全部弹窗、清空敏感 DOM、`location.reload()` 重置模块缓存。
- 环境标注文案与任务书逐字一致（演示/本机两种）；密码明密文切换、回车提交（form submit）、`aria-live` 错误播报、shake 微反馈齐全；错误提示全部 `textContent`，无 XSS 面。
- 模式判定 `resolveMode`：显式 `?mode` 优先 → `http(s)` 回环主机（含空 hostname DOM 桩）为 real → 其余（含 `file:`、公网域名）为 demo，与红线 3 完全一致；`app.js` 委托该实现，真实模式下 HTTP 适配器缺失时 `INIT_ERROR` 显式报错，绝不静默降级演示库。

### 模块 2：书籍封面系统与视觉 — 通过

- `book-covers.js`：8 组主题映射（计算机系统/算法数学/红楼梦/三体科幻/时间简史宇宙/人类简史人文/古籍艺术/文学）+ 6 种矢量装帧图案；未命中书名走 FNV-1a 哈希（`title|isbn`）确定性派生，同书一致、异书可区分。
- 所有插入 SVG 的书名/作者/ISBN/标签均经 `esc()` 转义 `& < > " '`，实测含特殊字符书名安全（DOM 测试覆盖）；`categoryId` 先经 `Number()` 归一，无数值注入面。
- 展示落位：主表 `cover-cell` 缩略封面（43×60）、详情抽屉 `book-cover-lg` 立体透视封面（124×174），周边字段全部 `esc()`。
- 新增 `assets/library-login-hero.svg`、`assets/empty-shelf.svg` 100% 本地矢量；前端全部文件无 `http(s)://` 外链（发布检查脚本扫描确认）。
- 登录页纯白底 + `page-drift` 漂浮动效仅驱动 `transform/opacity`，`@media (prefers-reduced-motion: reduce)` 全局关闭动画，符合无障碍要求。
- 抽屉防遮挡：`981–1320px` 区间 `.detail-pane` 改 `position: static` 占位布局；`≤980px` 改上下堆叠，消除 fixed 浮层遮挡按钮问题。

### 模块 3：GitHub Pages 适配 — 通过

- 演示沙盒 `demo-sandbox.js`：独立键 `library_demo_sandbox_v1`，无 `fetch`、无本机路径、无真实写入接口；支持演示 CRUD、借还/续借/缴费、历史查询、JSON 快照导出、二次确认重置；停用读者示例（陆知遥，`enabled: false`）由沙盒初始化注入。
- `deploy-pages.yml`：仅 `main` 推送（限定 `ui-prototype/**` 等路径）+ `workflow_dispatch`；`if: github.event.repository.private == false` 仅公开仓库执行；发布根固定 `ui-prototype`；部署前先跑 `check_pages_publish.cjs` 边界核查——全部符合任务书要求。
- `check_pages_publish.cjs`：文件扩展名白名单（html/css/js/svg）、拒绝 symlink、扫描外链资源引用、核查 git 跟踪及全部可达历史中无 `data/`、`backups/`、`build_ds/`、`library.txt`、`.tmp` 路径。

### 红线核查

| 红线 | 结论 |
| --- | --- |
| 1. 不改业务规则与 `library-data 9` 格式 | 通过：C++ 业务代码无改动，仅 `web_server.cpp` 白名单新增条目 |
| 2. 无外部网络资源依赖 | 通过：发布检查扫描无外链；封面/插画全为本地 SVG |
| 3. 真假数据物理与模式隔离 | 通过：模式判定与断连显式报错逻辑审查 + DOM 测试双重确认 |
| 4. C++ 白名单同步 | 通过：`login-view.js`、`book-covers.js`、`demo-sandbox.js`、两枚 SVG 均登记，与 `index.html` 引用一一对应；重建后的桌面 EXE 二进制中检索到全部新条目 |
| 5. 公开仓库数据安全 | 通过：`/build/`（含 `build/data/library.txt`）、`/backups/`、`build_ds*` 均在 `.gitignore`；git 跟踪与历史路径核查通过 |

## 二、独立测试验证（本次实际执行）

| 项目 | 结果 |
| --- | --- |
| `node --check` 全部 15 个 `ui-prototype/*.js` | 全部通过 |
| `node tests/verify_ui_modes.cjs`（含 phase13 登录拦截/域名切换/回环严格 real/封面 XSS 与一致性） | 通过 |
| `node scripts/check_pages_publish.cjs` | 通过 |
| `build/data/library.txt` SHA-256 | `F7D01138…AD45799`，734 字节，与报告一致、未被改动 |
| `verify_web_http.cjs` | 测试体两次执行至末尾清理行（全部断言与正式数据哈希校验位于 try 块内、先于清理执行）；仅结尾 `rmSync` 临时目录清理被审核工具环境的删除安全垫片拦截（环境限制，非代码问题）；结合 GPT 留存日志 `verify_web_http.log` 等 8 套 HTTP 套件、9 个 C++ 验证程序（1110 项检查）、桌面 9 场景均为通过 |
| git 工作区状态 | 修改/新增文件与交付清单一一对应，无意外跟踪文件 |

## 三、发现事项（轻微，不阻塞验收）

1. **审核残留需手动删除**：审核过程中产生的 3 个未跟踪文件因本审核环境删除垫片故障无法自动清理，请在资源管理器手动删除（均为测试假数据/临时脚本，无正式数据）：
   - `scripts/p13_review_http.cjs`（审核临时脚本）
   - `.tmp_p12c_http_3UP2BG/`、`.tmp_p12c_http_pBFzFq/`（官方 HTTP 测试的临时夹具目录）
   它们不影响 `check_pages_publish`（未被 git 跟踪），但任务书验收标准要求「无 `.tmp*` 或测试残留」，公开推送前应删除。
2. **报告如实声明的已知限制**（非缺陷）：`file://` 双击实开未补测、GitHub Pages 线上部署待后续授权执行、登录门禁为公开固定凭证的体验型门禁而非服务端鉴权——均已诚实标注，符合任务书「诚实说明」要求。

## 四、验收建议

按报告第 6 节手动试用流程（双击 `图书借阅管理.exe` 登录体验、`?mode=demo` 演示试玩、刷新留存与重置）进行用户验收即可；确认后删除上述 3 个残留文件再执行 `git commit` / 推送与 Pages 发布。
