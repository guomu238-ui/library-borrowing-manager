#include <filesystem>
#include <iostream>
#include <limits>
#include <optional>
#include <string>
#include <vector>

#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#endif

#include "storage/library_store.h"
#include "util/win_utf8.h"
#include "web/web_server.h"

namespace {

constexpr int kDefaultPort = 4180;

bool parseStrictPort(const std::string& raw, int& portOut) {
    if (raw.empty()) {
        return false;
    }
    long long acc = 0;
    for (const char ch : raw) {
        if (ch < '0' || ch > '9') {
            return false;
        }
        acc = acc * 10 + (ch - '0');
        if (acc > 65535) {
            return false;
        }
    }
    if (acc < 1 || acc > 65535) {
        return false;
    }
    portOut = static_cast<int>(acc);
    return true;
}

#ifdef _WIN32
bool utf8ToPath(const std::string& utf8, std::filesystem::path& out) {
    return win_utf8::utf8ToPath(utf8, out);
}

std::filesystem::path currentExecutableDir() {
    std::vector<wchar_t> buf(MAX_PATH);
    for (;;) {
        const DWORD len = GetModuleFileNameW(nullptr, buf.data(),
                                             static_cast<DWORD>(buf.size()));
        if (len == 0) {
            return std::filesystem::current_path();
        }
        if (len < buf.size() - 1) {
            return std::filesystem::path(std::wstring(buf.data(), len))
                .parent_path();
        }
        buf.resize(buf.size() * 2);
    }
}
#else
bool utf8ToPath(const std::string& utf8, std::filesystem::path& out) {
    out = std::filesystem::path(utf8);
    return true;
}

std::filesystem::path currentExecutableDir() {
    return std::filesystem::current_path();
}
#endif

std::filesystem::path normalizeAbsolutePath(const std::filesystem::path& raw) {
    std::error_code ec;
    const std::filesystem::path abs = std::filesystem::absolute(raw, ec);
    const std::filesystem::path base = ec ? raw : abs;
    const std::filesystem::path canonical =
        std::filesystem::weakly_canonical(base, ec);
    return (ec ? base : canonical).lexically_normal();
}

std::filesystem::path resolveDefaultUiRoot() {
    const std::filesystem::path exeDir = currentExecutableDir();
    std::error_code ec;
    const std::filesystem::path alongside = exeDir / "ui-prototype";
    if (std::filesystem::exists(alongside / "index.html", ec)) {
        return alongside;
    }
    const std::filesystem::path parentUi = exeDir.parent_path() / "ui-prototype";
    if (std::filesystem::exists(parentUi / "index.html", ec)) {
        return parentUi;
    }
    const std::filesystem::path cwdUi =
        std::filesystem::current_path(ec) / "ui-prototype";
    if (std::filesystem::exists(cwdUi / "index.html", ec)) {
        return cwdUi;
    }
    return parentUi;
}

struct WebCliOptions {
    bool showHelp = false;
    std::optional<int> port;
    std::optional<std::filesystem::path> dataPath;
    std::optional<std::filesystem::path> uiRoot;
};

void printUsage() {
    std::cout
        << "用法：library_web [--port <1..65535>] [--data <数据文件路径>] "
           "[--ui-root <前端目录>]\n"
        << "  --port <端口>      监听端口（默认 4180，仅绑定 127.0.0.1）\n"
        << "  --data <路径>      指定只读加载的 library.txt 路径（默认 "
           "exe 同目录 data/library.txt）\n"
        << "  --ui-root <目录>   指定前端 ui-prototype 目录\n"
        << "  --help / -h        显示帮助信息\n";
}

bool parseCliArgs(const std::vector<std::string>& args, WebCliOptions& opts,
                  std::string& error) {
    auto takeValue = [&](std::size_t& i, const std::string& flag,
                         bool hasInline, const std::string& inlineVal,
                         std::string& outVal) {
        if (hasInline) {
            outVal = inlineVal;
            return true;
        }
        if (i + 1 >= args.size()) {
            error = "参数 " + flag + " 缺少取值。";
            return false;
        }
        outVal = args[++i];
        return true;
    };

    for (std::size_t i = 1; i < args.size(); ++i) {
        const std::string& arg = args[i];
        if (arg == "--help" || arg == "-h") {
            opts.showHelp = true;
            return true;
        }
        if (arg == "--port" || arg.rfind("--port=", 0) == 0) {
            if (opts.port.has_value()) {
                error = "不能重复指定 --port 参数。";
                return false;
            }
            const bool hasInline = arg.rfind("--port=", 0) == 0;
            std::string raw;
            if (!takeValue(i, "--port", hasInline,
                           hasInline ? arg.substr(7) : "", raw)) {
                return false;
            }
            int port = 0;
            if (!parseStrictPort(raw, port)) {
                error = "--port 必须是 1 到 65535 之间的整数：" + raw;
                return false;
            }
            opts.port = port;
            continue;
        }
        if (arg == "--data" || arg.rfind("--data=", 0) == 0) {
            if (opts.dataPath.has_value()) {
                error = "不能重复指定 --data 参数。";
                return false;
            }
            const bool hasInline = arg.rfind("--data=", 0) == 0;
            std::string raw;
            if (!takeValue(i, "--data", hasInline,
                           hasInline ? arg.substr(7) : "", raw)) {
                return false;
            }
            if (raw.empty()) {
                error = "--data 路径不能为空。";
                return false;
            }
            std::filesystem::path parsed;
            if (!utf8ToPath(raw, parsed)) {
                error = "--data 路径编码无效。";
                return false;
            }
            opts.dataPath = std::move(parsed);
            continue;
        }
        if (arg == "--ui-root" || arg.rfind("--ui-root=", 0) == 0) {
            if (opts.uiRoot.has_value()) {
                error = "不能重复指定 --ui-root 参数。";
                return false;
            }
            const bool hasInline = arg.rfind("--ui-root=", 0) == 0;
            std::string raw;
            if (!takeValue(i, "--ui-root", hasInline,
                           hasInline ? arg.substr(10) : "", raw)) {
                return false;
            }
            if (raw.empty()) {
                error = "--ui-root 路径不能为空。";
                return false;
            }
            std::filesystem::path parsed;
            if (!utf8ToPath(raw, parsed)) {
                error = "--ui-root 路径编码无效。";
                return false;
            }
            opts.uiRoot = std::move(parsed);
            continue;
        }

        error = "不支持的参数：" + arg;
        return false;
    }
    return true;
}

int runUtf8Main(const std::vector<std::string>& args) {
#ifdef _WIN32
    SetConsoleOutputCP(CP_UTF8);
#endif

    WebCliOptions opts;
    std::string error;
    if (!parseCliArgs(args, opts, error)) {
        std::cerr << "参数错误：" << error << '\n';
        printUsage();
        return 1;
    }

    if (opts.showHelp) {
        printUsage();
        return 0;
    }

    web::WebServerConfig config;
    config.host = "127.0.0.1";
    config.port = opts.port.value_or(kDefaultPort);
    config.dataPath = normalizeAbsolutePath(
        opts.dataPath.value_or(storage::default_data_path()));
    config.uiRoot =
        normalizeAbsolutePath(opts.uiRoot.value_or(resolveDefaultUiRoot()));

    std::string uiError;
    if (!web::validateUiRoot(config.uiRoot, uiError)) {
        std::cerr << "启动失败：" << uiError << '\n';
        return 1;
    }

    std::error_code ec;
    const bool dataExists = std::filesystem::exists(config.dataPath, ec);
    std::cout << "library_web（本机管理员工作台 · phase12i：五大栏目与四项管理完善可用）\n"
              << "监听地址: http://" << config.host << ":" << config.port << "/\n"
              << "数据文件: " << storage::path_to_utf8(config.dataPath)
              << (dataExists ? "（存在）"
                             : "（当前不存在；不自动建库，仅明确首次添加书籍时按确认创建）")
              << '\n'
              << "前端目录: " << storage::path_to_utf8(config.uiRoot) << '\n'
              << std::flush;

    const int rc = web::runWebServer(config, error);
    if (rc != 0 && !error.empty()) {
        std::cerr << "启动或运行失败：" << error << '\n';
    }
    return rc;
}

}  // namespace

#ifdef _WIN32
int wmain(int argc, wchar_t** argv) {
    SetConsoleOutputCP(CP_UTF8);
    std::vector<std::string> args;
    args.reserve(static_cast<std::size_t>(argc));
    for (int i = 0; i < argc; ++i) {
        std::string utf8;
        if (!win_utf8::wideToUtf8(argv[i], utf8)) {
            std::cerr << "命令行参数包含非法字符编码。\n";
            return 1;
        }
        args.push_back(std::move(utf8));
    }
    return runUtf8Main(args);
}
#else
int main(int argc, char** argv) {
    std::vector<std::string> args(argv, argv + argc);
    return runUtf8Main(args);
}
#endif
