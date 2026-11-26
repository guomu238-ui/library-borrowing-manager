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

#include "model/library.h"
#include "query/book_catalog.h"
#include "query/book_catalog_json.h"
#include "storage/library_store.h"
#include "util/win_utf8.h"

namespace {

bool parseStrictSignedInt(const std::string& raw, int& out) {
    if (raw.empty()) {
        return false;
    }
    std::size_t idx = 0;
    bool negative = false;
    if (raw[0] == '-') {
        negative = true;
        idx = 1;
    } else if (raw[0] == '+') {
        idx = 1;
    }
    if (idx >= raw.size()) {
        return false;
    }
    long long acc = 0;
    for (; idx < raw.size(); ++idx) {
        const char ch = raw[idx];
        if (ch < '0' || ch > '9') {
            return false;
        }
        acc = acc * 10 + (ch - '0');
        if (!negative && acc > std::numeric_limits<int>::max()) {
            return false;
        }
        if (negative && -acc < std::numeric_limits<int>::min()) {
            return false;
        }
    }
    out = static_cast<int>(negative ? -acc : acc);
    return true;
}

struct CliOptions {
    std::optional<std::filesystem::path> dataPath;
    std::string command;
    int scopeCategoryId = 0;
    bool hasScope = false;
    std::string keyword;
    bool hasKeyword = false;
    std::optional<int> bookId;
};

#ifdef _WIN32
bool utf8ToPath(const std::string& utf8, std::filesystem::path& out) {
    return win_utf8::utf8ToPath(utf8, out);
}
#else
bool utf8ToPath(const std::string& utf8, std::filesystem::path& out) {
    out = std::filesystem::path(utf8);
    return true;
}
#endif

bool parseCliArgs(const std::vector<std::string>& args, CliOptions& opts,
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
        if (arg == "--data" || arg.rfind("--data=", 0) == 0) {
            if (opts.dataPath.has_value()) {
                error = "不能重复指定 --data 参数。";
                return false;
            }
            const bool hasInline = (arg.rfind("--data=", 0) == 0);
            const std::string inlineVal = hasInline ? arg.substr(7) : "";
            std::string val;
            if (!takeValue(i, "--data", hasInline, inlineVal, val)) {
                return false;
            }
            if (val.empty()) {
                error = "--data 文件路径不能为空。";
                return false;
            }
            std::filesystem::path converted;
            if (!utf8ToPath(val, converted) || converted.empty()) {
                error = "--data 文件路径包含非法 UTF-8 编码，转换失败。";
                return false;
            }
            opts.dataPath = std::move(converted);
        } else if (arg == "--scope" || arg.rfind("--scope=", 0) == 0) {
            if (opts.hasScope) {
                error = "不能重复指定 --scope 参数。";
                return false;
            }
            const bool hasInline = (arg.rfind("--scope=", 0) == 0);
            const std::string inlineVal = hasInline ? arg.substr(8) : "";
            std::string val;
            if (!takeValue(i, "--scope", hasInline, inlineVal, val)) {
                return false;
            }
            int parsed = 0;
            if (!parseStrictSignedInt(val, parsed)) {
                error = "--scope 必须是有效的整数分类编号。";
                return false;
            }
            opts.scopeCategoryId = parsed;
            opts.hasScope = true;
        } else if (arg == "--keyword" || arg.rfind("--keyword=", 0) == 0) {
            if (opts.hasKeyword) {
                error = "不能重复指定 --keyword 参数。";
                return false;
            }
            if (arg.rfind("--keyword=", 0) == 0) {
                opts.keyword = arg.substr(10);
            } else {
                if (i + 1 >= args.size()) {
                    error = "参数 --keyword 缺少取值。";
                    return false;
                }
                opts.keyword = args[++i];
            }
            opts.hasKeyword = true;
        } else if (arg == "--id" || arg.rfind("--id=", 0) == 0) {
            if (opts.bookId.has_value()) {
                error = "不能重复指定 --id 参数。";
                return false;
            }
            const bool hasInline = (arg.rfind("--id=", 0) == 0);
            const std::string inlineVal = hasInline ? arg.substr(5) : "";
            std::string val;
            if (!takeValue(i, "--id", hasInline, inlineVal, val)) {
                return false;
            }
            int parsed = 0;
            if (!parseStrictSignedInt(val, parsed)) {
                error = "--id 必须是有效的整数书籍编号。";
                return false;
            }
            opts.bookId = parsed;
        } else if (!arg.empty() && arg[0] == '-') {
            error = "不支持的参数选项：" + arg;
            return false;
        } else if (opts.command.empty()) {
            opts.command = arg;
        } else {
            error = "存在多余的位置参数：" + arg;
            return false;
        }
    }

    if (!opts.dataPath.has_value()) {
        error = "必须显式提供 --data <文件路径> 参数。";
        return false;
    }
    if (opts.command.empty()) {
        error = "必须指定查询子命令：categories、books 或 book。";
        return false;
    }
    if (opts.command == "categories") {
        if (opts.hasScope || opts.hasKeyword || opts.bookId.has_value()) {
            error = "categories 子命令不接受 --scope、--keyword 或 --id。";
            return false;
        }
    } else if (opts.command == "books") {
        if (opts.bookId.has_value()) {
            error = "books 子命令不接受 --id 参数。";
            return false;
        }
    } else if (opts.command == "book") {
        if (!opts.bookId.has_value()) {
            error = "book 子命令必须提供 --id <书籍编号>。";
            return false;
        }
        if (opts.hasScope || opts.hasKeyword) {
            error = "book 子命令不接受 --scope 或 --keyword。";
            return false;
        }
    } else {
        error = "未知查询子命令：" + opts.command +
                "（可选：categories、books、book）。";
        return false;
    }
    return true;
}

int runQueryCli(const std::vector<std::string>& args) {
#ifdef _WIN32
    SetConsoleOutputCP(CP_UTF8);
#endif

    CliOptions opts;
    std::string parseError;
    if (!parseCliArgs(args, opts, parseError)) {
        std::cout << query::json::serializeError("InvalidArguments", parseError)
                  << "\n";
        return 1;
    }

    Library library;
    const storage::LoadOutcome loaded =
        storage::load_library(*opts.dataPath, library);
    if (!loaded.ok) {
        if (loaded.fileMissing) {
            std::cout << query::json::serializeError(
                             "FileNotFound",
                             "指定的数据文件不存在：" +
                                 storage::path_to_utf8(*opts.dataPath))
                      << "\n";
        } else {
            std::cout << query::json::serializeError(
                             "InvalidDataFile",
                             loaded.error.empty()
                                 ? "数据文件损坏、无法读取或未通过校验。"
                                 : loaded.error)
                      << "\n";
        }
        return 1;
    }

    if (opts.command == "categories") {
        const query::BookCategoriesOverview overview =
            query::build_book_categories_overview(library);
        std::cout << query::json::serializeCategoriesOverview(overview) << "\n";
        return 0;
    }

    if (opts.command == "books") {
        const query::BookListResult list =
            query::list_books(library, opts.scopeCategoryId, opts.keyword);
        std::cout << query::json::serializeBookList(list) << "\n";
        return list.status == query::BookQueryStatus::Ok ? 0 : 1;
    }

    const query::BookDetailResult detail =
        query::get_book_detail(library, *opts.bookId);
    std::cout << query::json::serializeBookDetail(detail) << "\n";
    return detail.status == query::BookQueryStatus::Ok ? 0 : 1;
}

}  // namespace

#ifdef _WIN32
int wmain(int argc, wchar_t* argv[]) {
    SetConsoleOutputCP(CP_UTF8);
    std::vector<std::string> args;
    args.reserve(static_cast<std::size_t>(argc));
    for (int i = 0; i < argc; ++i) {
        std::string utf8Arg;
        if (!win_utf8::wideToUtf8(argv[i], utf8Arg)) {
            std::cout << query::json::serializeError(
                             "InvalidArguments",
                             "命令行参数包含非法 UTF-16 编码，转换失败。")
                      << "\n";
            return 1;
        }
        args.push_back(std::move(utf8Arg));
    }
    return runQueryCli(args);
}
#else
int main(int argc, char* argv[]) {
    std::vector<std::string> args;
    args.reserve(static_cast<std::size_t>(argc));
    for (int i = 0; i < argc; ++i) {
        args.emplace_back(argv[i] ? argv[i] : "");
    }
    return runQueryCli(args);
}
#endif
