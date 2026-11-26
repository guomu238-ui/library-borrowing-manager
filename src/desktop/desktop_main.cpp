#define NOMINMAX
#define UNICODE
#define _UNICODE
#include <windows.h>
#include <shellapi.h>
#include <wrl.h>
#ifdef _MSC_VER
#pragma warning(push, 0)
#endif
#include "WebView2.h"
#ifdef _MSC_VER
#pragma warning(pop)
#endif

#include <atomic>
#include <cwctype>
#include <filesystem>
#include <fstream>
#include <iomanip>
#include <memory>
#include <mutex>
#include <sstream>
#include <string>
#include <thread>
#include <vector>

#include "util/sha256.h"
#include "util/win_utf8.h"
#include "web/web_server.h"

using Microsoft::WRL::Callback;
using Microsoft::WRL::ComPtr;
namespace fs = std::filesystem;

namespace {
constexpr UINT kBound = WM_APP + 1;
constexpr UINT kStopped = WM_APP + 2;
constexpr UINT_PTR kStartupTimer = 1;
constexpr UINT_PTR kAutoCloseTimer = 2;
constexpr UINT_PTR kClosingTimer = 3;

fs::path executableDirectory() {
    std::vector<wchar_t> buffer(1024);
    for (;;) {
        const DWORD count = GetModuleFileNameW(nullptr, buffer.data(), static_cast<DWORD>(buffer.size()));
        if (!count) throw std::runtime_error("Cannot determine executable path");
        if (count < buffer.size() - 1) return fs::path(std::wstring(buffer.data(), count)).parent_path();
        buffer.resize(buffer.size() * 2);
    }
}

fs::path projectRoot(const fs::path& exeDir) {
    fs::path candidate = exeDir;
    for (int i = 0; i < 4; ++i) {
        if (fs::exists(candidate / "ui-prototype" / "index.html")) return candidate;
        candidate = candidate.parent_path();
    }
    return exeDir;
}

std::wstring wide(const std::string& utf8) {
    if (utf8.empty()) return {};
    const int count = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, utf8.data(), static_cast<int>(utf8.size()), nullptr, 0);
    if (!count) return L"无法读取错误详情";
    std::wstring result(count, L'\0');
    MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, utf8.data(), static_cast<int>(utf8.size()), result.data(), count);
    return result;
}

unsigned parseUnsigned(const std::wstring& value, unsigned maximum) {
    unsigned result = 0;
    if (value.empty()) throw std::runtime_error("Missing numeric argument");
    for (wchar_t c : value) {
        if (c < L'0' || c > L'9' || result > (maximum - static_cast<unsigned>(c - L'0')) / 10)
            throw std::runtime_error("Invalid numeric argument");
        result = result * 10 + static_cast<unsigned>(c - L'0');
    }
    if (!result || result > maximum) throw std::runtime_error("Numeric argument out of range");
    return result;
}

struct Options {
    fs::path root, data, ui, profile, log;
    int port = 4180;
    unsigned autoCloseMs = 0;
    bool hidden = false;
    bool smoke = false;
};

Options parseOptions() {
    Options options;
    options.root = projectRoot(executableDirectory());
    options.ui = options.root / "ui-prototype";
    options.data = options.root / "build" / "data" / "library.txt";
    options.profile = options.root / "build" / "desktop-profile";
    options.log = options.root / "build" / "desktop.log";
    int argc = 0;
    LPWSTR* argv = CommandLineToArgvW(GetCommandLineW(), &argc);
    if (!argv) throw std::runtime_error("Cannot read command line");
    const std::unique_ptr<void, decltype(&LocalFree)> argsGuard(argv, LocalFree);
    for (int i = 1; i < argc; ++i) {
        const std::wstring key = argv[i];
        if (key == L"--hidden-window") { options.hidden = true; continue; }
        if (key == L"--smoke-test") { options.smoke = true; continue; }
        if (i + 1 >= argc) throw std::runtime_error("Missing option value");
        const std::wstring value = argv[++i];
        if (key == L"--data") options.data = fs::absolute(value).lexically_normal();
        else if (key == L"--ui-root") options.ui = fs::absolute(value).lexically_normal();
        else if (key == L"--profile") options.profile = fs::absolute(value).lexically_normal();
        else if (key == L"--log") options.log = fs::absolute(value).lexically_normal();
        else if (key == L"--port") options.port = static_cast<int>(parseUnsigned(value, 65535));
        else if (key == L"--auto-close-ms") options.autoCloseMs = parseUnsigned(value, 600000);
        else throw std::runtime_error("Unknown option");
    }
    return options;
}

class DesktopApp {
public:
    explicit DesktopApp(Options options) : options_(std::move(options)) {}
    ~DesktopApp() {
        if (backend_.joinable()) { web::requestWebServerStop(); backend_.join(); }
        if (controller_) controller_->Close();
        if (instanceMutex_) { ReleaseMutex(instanceMutex_); CloseHandle(instanceMutex_); }
    }

    int run(HINSTANCE instance) {
        std::error_code ec;
        fs::create_directories(options_.log.parent_path(), ec);
        log_.open(options_.log, std::ios::app);
        record("start");
        const fs::path normalizedData = fs::weakly_canonical(fs::absolute(options_.data), ec);
        std::wstring key = (ec ? options_.data : normalizedData).wstring();
        for (auto& c : key) c = static_cast<wchar_t>(std::towlower(c));
        const std::string keyBytes(reinterpret_cast<const char*>(key.data()), key.size() * sizeof(wchar_t));
        className_ = L"LibraryDesktop_" + wide(sha256::hexDigest(keyBytes).substr(0, 24));
        instanceMutex_ = CreateMutexW(nullptr, TRUE, (L"Local\\" + className_).c_str());
        if (!instanceMutex_ || GetLastError() == ERROR_ALREADY_EXISTS) {
            if (instanceMutex_) { CloseHandle(instanceMutex_); instanceMutex_ = nullptr; }
            record("duplicate_instance");
            if (!options_.smoke) {
                if (HWND existing = FindWindowW(className_.c_str(), nullptr)) {
                    ShowWindow(existing, SW_RESTORE); SetForegroundWindow(existing);
                } else MessageBoxW(nullptr, L"这份数据的图书管理窗口已经运行。", L"图书借阅管理", MB_OK | MB_ICONINFORMATION);
            }
            return 2;
        }
        std::string error;
        if (!web::validateUiRoot(options_.ui, error)) { fail(wide(error)); return 1; }
        fs::create_directories(options_.profile, ec);
        if (ec) { fail(L"无法创建桌面窗口缓存目录。"); return 1; }
        LPWSTR version = nullptr;
        const HRESULT runtime = GetAvailableCoreWebView2BrowserVersionString(nullptr, &version);
        if (version) CoTaskMemFree(version);
        if (FAILED(runtime)) { fail(L"未找到 WebView2 运行环境，无法打开桌面界面。"); return 1; }

        WNDCLASSEXW wc{sizeof(wc)};
        wc.lpfnWndProc = windowProc;
        wc.hInstance = instance;
        wc.hCursor = LoadCursor(nullptr, IDC_ARROW);
        wc.hIcon = LoadIcon(nullptr, IDI_APPLICATION);
        wc.hbrBackground = reinterpret_cast<HBRUSH>(COLOR_WINDOW + 1);
        wc.lpszClassName = className_.c_str();
        if (!RegisterClassExW(&wc)) { fail(L"无法注册桌面窗口。"); return 1; }
        window_ = CreateWindowExW(0, className_.c_str(), L"图书借阅管理", WS_OVERLAPPEDWINDOW,
                                  CW_USEDEFAULT, CW_USEDEFAULT, 1280, 860, nullptr, nullptr, instance, this);
        if (!window_) { fail(L"无法创建桌面窗口。"); return 1; }
        record("window_created");
        if (!options_.hidden) ShowWindow(window_, SW_SHOW);
        startedAt_ = GetTickCount64();
        SetTimer(window_, kStartupTimer, 250, nullptr);
        web::WebServerConfig config;
        config.port = options_.port; config.dataPath = options_.data; config.uiRoot = options_.ui;
        backend_ = std::thread([this, config]() {
            try {
                backendResult_ = web::runWebServer(config, backendError_, [this]() {
                    record("backend_bound");
                    PostMessageW(window_, kBound, 0, 0);
                });
            } catch (const std::exception& error) {
                backendResult_ = 1;
                backendError_ = error.what();
            } catch (...) {
                backendResult_ = 1;
                backendError_ = "本机服务遇到未知错误。";
            }
            backendDone_ = true;
            record("backend_stopped");
            PostMessageW(window_, kStopped, 0, 0);
        });
        MSG msg{};
        while (GetMessageW(&msg, nullptr, 0, 0) > 0) { TranslateMessage(&msg); DispatchMessageW(&msg); }
        if (!backendDone_) web::requestWebServerStop();
        if (backend_.joinable()) backend_.join();
        record("exit");
        return exitCode_;
    }

private:
    void record(const char* event) {
        std::lock_guard<std::mutex> lock(logMutex_);
        if (log_) { log_ << GetCurrentProcessId() << ' ' << GetTickCount64() << ' ' << event << '\n'; log_.flush(); }
    }
    void fail(const std::wstring& message) {
        exitCode_ = 1;
        record("error");
        if (!options_.smoke) MessageBoxW(window_, message.c_str(), L"图书借阅管理 — 启动失败", MB_OK | MB_ICONERROR);
        beginClose();
    }
    void beginClose() {
        if (closing_) return;
        closing_ = true;
        record("close_requested");
        if (window_) { KillTimer(window_, kStartupTimer); KillTimer(window_, kAutoCloseTimer); }
        if (controller_) { controller_->Close(); webview_.Reset(); controller_.Reset(); }
        environment_.Reset();
        if (!backend_.joinable() || backendDone_) { if (window_) DestroyWindow(window_); return; }
        SetWindowTextW(window_, L"图书借阅管理 — 正在完成操作并退出…");
        InvalidateRect(window_, nullptr, TRUE);
        web::requestWebServerStop();
        SetTimer(window_, kClosingTimer, 100, nullptr);
    }
    bool trustedUri(const std::wstring& uri) const {
        return uri.rfind(origin_ + L"/", 0) == 0;
    }
    void initializeWebView() {
        if (closing_) { web::requestWebServerStop(); return; }
        origin_ = L"http://127.0.0.1:" + std::to_wstring(options_.port);
        HRESULT hr = CreateCoreWebView2EnvironmentWithOptions(nullptr, options_.profile.c_str(), nullptr,
            Callback<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler>(
                [this](HRESULT result, ICoreWebView2Environment* environment) -> HRESULT {
                    if (closing_) return S_OK;
                    if (FAILED(result) || !environment) { fail(L"创建桌面界面运行环境失败。"); return S_OK; }
                    environment_ = environment;
                    record("webview_environment_ready");
                    const HRESULT create = environment_->CreateCoreWebView2Controller(window_,
                        Callback<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler>(
                            [this](HRESULT status, ICoreWebView2Controller* controller) -> HRESULT {
                                if (closing_) { if (controller) controller->Close(); return S_OK; }
                                if (FAILED(status) || !controller) { fail(L"创建桌面界面控件失败。"); return S_OK; }
                                controller_ = controller;
                                if (FAILED(controller_->get_CoreWebView2(&webview_))) { fail(L"无法读取桌面界面控件。"); return S_OK; }
                                ComPtr<ICoreWebView2Settings> settings;
                                if (SUCCEEDED(webview_->get_Settings(&settings))) {
                                    settings->put_IsStatusBarEnabled(FALSE);
                                    settings->put_AreDefaultContextMenusEnabled(FALSE);
                                    settings->put_AreDevToolsEnabled(FALSE);
                                }
                                RECT bounds{}; GetClientRect(window_, &bounds); controller_->put_Bounds(bounds);
                                EventRegistrationToken token{};
                                webview_->add_NavigationStarting(Callback<ICoreWebView2NavigationStartingEventHandler>(
                                    [this](ICoreWebView2*, ICoreWebView2NavigationStartingEventArgs* args) -> HRESULT {
                                        LPWSTR uri = nullptr; args->get_Uri(&uri);
                                        const bool allowed = uri && trustedUri(uri);
                                        if (uri) CoTaskMemFree(uri);
                                        if (!allowed) args->put_Cancel(TRUE);
                                        return S_OK;
                                    }).Get(), &token);
                                webview_->add_NewWindowRequested(Callback<ICoreWebView2NewWindowRequestedEventHandler>(
                                    [this](ICoreWebView2*, ICoreWebView2NewWindowRequestedEventArgs* args) -> HRESULT {
                                        args->put_Handled(TRUE);
                                        LPWSTR uri = nullptr; args->get_Uri(&uri);
                                        if (uri && trustedUri(uri) && webview_) webview_->Navigate(uri);
                                        if (uri) CoTaskMemFree(uri);
                                        return S_OK;
                                    }).Get(), &token);
                                webview_->add_NavigationCompleted(Callback<ICoreWebView2NavigationCompletedEventHandler>(
                                    [this](ICoreWebView2*, ICoreWebView2NavigationCompletedEventArgs* args) -> HRESULT {
                                        if (closing_) return S_OK;
                                        BOOL success = FALSE; args->get_IsSuccess(&success);
                                        if (!success) { fail(L"本机界面加载失败，请检查 build/desktop.log 并重新启动。"); return S_OK; }
                                        KillTimer(window_, kStartupTimer);
                                        record("navigation_completed");
                                        if (options_.autoCloseMs) SetTimer(window_, kAutoCloseTimer, options_.autoCloseMs, nullptr);
                                        return S_OK;
                                    }).Get(), &token);
                                record("webview_controller_ready");
                                const HRESULT navigate = webview_->Navigate((origin_ + L"/").c_str());
                                if (FAILED(navigate)) fail(L"无法载入本机图书管理界面。");
                                return S_OK;
                            }).Get());
                    if (FAILED(create)) fail(L"无法启动桌面界面控件。");
                    return S_OK;
                }).Get());
        if (FAILED(hr)) fail(L"无法启动 WebView2 桌面界面。");
    }
    static LRESULT CALLBACK windowProc(HWND window, UINT msg, WPARAM w, LPARAM l) {
        auto* self = reinterpret_cast<DesktopApp*>(GetWindowLongPtrW(window, GWLP_USERDATA));
        if (msg == WM_NCCREATE) {
            self = static_cast<DesktopApp*>(reinterpret_cast<CREATESTRUCTW*>(l)->lpCreateParams);
            self->window_ = window;
            SetWindowLongPtrW(window, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(self));
        }
        if (!self) return DefWindowProcW(window, msg, w, l);
        switch (msg) {
            case kBound: self->initializeWebView(); return 0;
            case kStopped:
                if (!self->closing_) {
                    self->exitCode_ = 1;
                    self->fail(wide(self->backendError_.empty() ? "本机服务意外停止。" : self->backendError_));
                } else DestroyWindow(window);
                return 0;
            case WM_CLOSE: self->beginClose(); return 0;
            case WM_TIMER:
                if (w == kAutoCloseTimer) self->beginClose();
                else if (w == kStartupTimer && GetTickCount64() - self->startedAt_ > 20000)
                    self->fail(L"桌面界面启动超时，请关闭旧实例后重试。");
                else if (w == kClosingTimer) {
                    web::requestWebServerStop();
                    if (self->backendDone_) DestroyWindow(window);
                }
                return 0;
            case WM_SIZE:
                if (self->controller_) { RECT bounds{}; GetClientRect(window, &bounds); self->controller_->put_Bounds(bounds); }
                return 0;
            case WM_MOVE:
                if (self->controller_) self->controller_->NotifyParentWindowPositionChanged();
                break;
            case WM_GETMINMAXINFO: {
                auto* limits = reinterpret_cast<MINMAXINFO*>(l);
                const UINT dpi = GetDpiForWindow(window);
                limits->ptMinTrackSize = {MulDiv(960, static_cast<int>(dpi ? dpi : 96), 96), MulDiv(640, static_cast<int>(dpi ? dpi : 96), 96)};
                return 0;
            }
            case WM_DPICHANGED: {
                const auto* rect = reinterpret_cast<RECT*>(l);
                SetWindowPos(window, nullptr, rect->left, rect->top, rect->right - rect->left, rect->bottom - rect->top, SWP_NOZORDER | SWP_NOACTIVATE);
                return 0;
            }
            case WM_PAINT: {
                PAINTSTRUCT paint{}; HDC dc = BeginPaint(window, &paint); RECT rect{}; GetClientRect(window, &rect);
                FillRect(dc, &rect, reinterpret_cast<HBRUSH>(COLOR_WINDOW + 1));
                if (!self->controller_) DrawTextW(dc, self->closing_ ? L"正在完成操作并退出…" : L"正在启动图书借阅管理…", -1, &rect, DT_CENTER | DT_VCENTER | DT_SINGLELINE);
                EndPaint(window, &paint); return 0;
            }
            case WM_DESTROY: PostQuitMessage(0); return 0;
        }
        return DefWindowProcW(window, msg, w, l);
    }

    Options options_;
    HWND window_ = nullptr;
    HANDLE instanceMutex_ = nullptr;
    std::wstring className_, origin_;
    std::thread backend_;
    std::atomic<bool> backendDone_{false};
    int backendResult_ = 0;
    std::string backendError_;
    bool closing_ = false;
    int exitCode_ = 0;
    ULONGLONG startedAt_ = 0;
    std::mutex logMutex_;
    std::ofstream log_;
    ComPtr<ICoreWebView2Environment> environment_;
    ComPtr<ICoreWebView2Controller> controller_;
    ComPtr<ICoreWebView2> webview_;
};
} // namespace

int WINAPI wWinMain(HINSTANCE instance, HINSTANCE, PWSTR, int) {
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    const HRESULT com = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
    if (FAILED(com)) return 1;
    int result = 1;
    try { DesktopApp app(parseOptions()); result = app.run(instance); }
    catch (const std::exception& error) { MessageBoxW(nullptr, wide(error.what()).c_str(), L"图书借阅管理", MB_OK | MB_ICONERROR); }
    CoUninitialize();
    return result;
}
