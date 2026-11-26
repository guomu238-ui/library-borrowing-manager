# 最终审核与独立桌面窗口交付

本轮由用户明确要求 Codex 最后审核并直接完成 EXE 封装。结果：相关自动化检查通过，未发现新的阻塞问题；已生成项目根目录 `图书借阅管理.exe`。未提交、推送或发布 GitHub 版本。

## 最终业务复核

读取 Gemini 的 `phase12i-minor-fix-report.md` 并检查当前源码，确认下架数量/状态统一展示，以及 InvalidDate/null 金额不再显示为绿色正常或无欠费；统计与费用有效性范围已有明确说明。

实际执行：

- 全新 `build/review-final` 编译全部 74 个步骤，退出码0，无 MSVC warning C/error C/LNK 告警。
- 9 个 C++ 验证程序：loan 398、store 262、statistics 21、fine 34、reader_query 67、circulation 86、fine_service 102、statistics_service 66、management_backup 74，总计 **1110 项，0失败**。
- 六个业务 HTTP 套件针对上述独立构建通过：图书/馆藏写入、读者、借还、费用、统计、管理/历史/备份恢复及 generation。测试使用隔离库，含真实文件锁回滚、并发与旧格式兼容。
- 完整 `verify_ui_modes.cjs` 通过（包括最终 Minor R-2/O-1 回归），性质为 Node DOM 桩/适配器测试。
- 独立控制台夹具包含一册在借、一册下架，实际输出“馆藏2册、已借出1册、可借0册、已下架1册”；夹具查询前后字节不变。

日志及审核脚本在 `build/_final_review/`。HTTP 审核包装器只切换到独立构建、隐藏自建进程并检查清理路径；没有修改原业务测试或直接读写正式库。没有以旧报告代替本轮执行结果，也没有重复浏览器协议访问来绕过此前页面工具限制。

## 桌面实现

- 新增 Win32 GUI 入口 `src/desktop/desktop_main.cpp`，使用本机已有 WebView2 Runtime 和固定版本 SDK `Microsoft.Web.WebView2 1.0.4370.26` 的 x64 静态加载器；SDK 来源、包 SHA-256 和许可证见 `third_party/webview2/README.txt` 与 LICENSE.txt。
- 此 Windows EXE 将同一套现有 HTTP 服务运行在程序内线程中，不启动独立 console/server EXE，不使用 ShellExecute 打开外部浏览器。GUI 子系统不弹终端；窗口固定中文标题、可缩放/最小化，支持高 DPI。
- 在独占绑定 127.0.0.1:4180 成功后才创建 WebView；占用端口会明确失败，不误接其他服务。同数据路径的命名互斥量阻止重复桌面实例；不宣称阻止其他控制台进程同时写文件。
- 窗口导航限制在自己托管的本机地址，新窗口请求由宿主处理而不跳到 Edge；无浏览器地址栏/标签页。WebView 缓存单独放 `build/desktop-profile`。
- 扩展 WebServer 的可选就绪回调与进程内停止方法，停止指针访问由生命周期互斥锁协调。关闭窗口先关闭 WebView、停止监听，再等待请求处理线程退出；不强杀后端、不公开 HTTP 关机接口，不操作其他实例。
- 根目录 EXE 自动定位同项目 `ui-prototype` 与 `build/data/library.txt`；共享原业务数据与 backups，避免复制出第二套不一致的账。移动时保留整个项目结构，非单文件独立分发包。
- CMake 桌面目标可选，普通构建不受 SDK 选项影响；`build-desktop.cmd` 在单独目录以 /MT 构建，`scripts/package_desktop.ps1` 只复制最终 EXE 到根目录，未写业务数据。

官方参考：[Win32 WebView2 入门](https://learn.microsoft.com/en-us/microsoft-edge/webview2/get-started/win32)、[运行环境分发](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution)。本轮未安装全局软件、改系统权限或浏览器配置。

## 桌面集成实测

`python tests/verify_desktop.py`：**9 个场景通过**，材料见 `build/_desktop_verify/run-tq9ucttp/`。

1. PE 子系统为 Windows GUI。
2. 真实 Win32 窗口创建、程序内服务绑定、WebView2 环境/控制器创建及导航完成事件均成功。
3. 同数据第二实例退出码2，原实例继续运行。
4. 通过该桌面进程的 API 新增隔离书目、馆藏、读者及借阅，正常退出后端/端口释放。
5. 重启同一隔离库后实体与借阅仍保留，generation 更新，读取不改数据字节。
6. 被占用端口退出码1，未创建 WebView 控制器，未连接其他服务。
7. 缺失 UI 资源退出码1，数据未变。
8. 保持一个自建 HTTP 请求未完成时发起原生关闭流程，进程等待该处理结束才退出，未强制结束，端口最终释放、数据未变。
9. 正式项目数据哈希保持一致。

集成测试的自动关闭调用与 WM_CLOSE 使用同一退出流程；测试没有使用浏览器 DOM 读取或模拟真实用户逐页点击。默认窗口的实际浏览、字体/滚动及微软拼音组合输入仍留用户本机试用，不将导航成功等同所有页面视觉验收。WebView2 自身会有正常运行时子进程，不等同打开独立 Edge 浏览器窗口。

## 数据与交付位置

- 入口：项目根目录 `图书借阅管理.exe`。
- 数据：`build/data/library.txt`；审核与集成测试前后 SHA-256 均为 `B1EEAAC944F77B9C75B238F97F2B6D9B7C7865A774D2F3E89B5BEE0E5B7ED26C`。
- 支持文件：`ui-prototype/` 与本项目数据目录；不要只移动 EXE。
- 未新增实测多进程并发写、真实磁盘写满、强杀瞬间.tmp恢复及全球时区/DST。原有计费与日期语义未改，这些范围继续明示，不影响本轮已证明的正常桌面启动/退出及数据保存路径。

当前交付为本机可运行桌面版，下一步为用户独立窗口试用；版本整理/上传仍按用户另行指示。
