#define CPPHTTPLIB_FORM_URL_ENCODED_PAYLOAD_MAX_LENGTH (2 * 1024 * 1024)
#ifdef _MSC_VER
#pragma warning(push, 0)
#endif
#include "httplib.h"
#ifdef _MSC_VER
#pragma warning(pop)
#endif

#include "web/web_server.h"

#include <atomic>
#include <csignal>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <limits>
#include <mutex>
#include <sstream>
#include <string>
#include <unordered_set>
#include <vector>

#include "query/book_catalog_json.h"
#include "query/borrowing_statistics.h"
#include "query/loan_query.h"
#include "query/reader_query.h"
#include "storage/library_store.h"
#include "util/date.h"
#include "util/text.h"
#include "util/win_utf8.h"
#include "web/backup_service.h"
#include "web/book_query_service.h"
#include "web/circulation_service.h"
#include "web/cover_service.h"
#include "web/fine_service.h"
#include "web/library_repository.h"
#include "web/management_service.h"
#include "web/reader_service.h"
#include "web/statistics_service.h"

namespace web {

namespace {

constexpr const char* kJsonMime = "application/json; charset=utf-8";

struct StaticWhitelistEntry {
    const char* routePattern;
    const char* exactUrlPath;
    const char* relativeFile;
    const char* contentType;
};

constexpr StaticWhitelistEntry kStaticWhitelist[] = {
    {R"(/login-view\.js)", "/login-view.js", "login-view.js", "application/javascript; charset=utf-8"},
    {R"(/book-covers\.js)", "/book-covers.js", "book-covers.js", "application/javascript; charset=utf-8"},
    {R"(/demo-sandbox\.js)", "/demo-sandbox.js", "demo-sandbox.js", "application/javascript; charset=utf-8"},
    {R"(/assets/library-login-hero\.svg)", "/assets/library-login-hero.svg", "assets/library-login-hero.svg", "image/svg+xml; charset=utf-8"},
    {R"(/assets/empty-shelf\.svg)", "/assets/empty-shelf.svg", "assets/empty-shelf.svg", "image/svg+xml; charset=utf-8"},
    {"/", "/", "index.html", "text/html; charset=utf-8"},
    {R"(/index\.html)", "/index.html", "index.html", "text/html; charset=utf-8"},
    {R"(/styles\.css)", "/styles.css", "styles.css", "text/css; charset=utf-8"},
    {R"(/mock-data\.js)", "/mock-data.js", "mock-data.js",
     "application/javascript; charset=utf-8"},
    {R"(/data-access\.js)", "/data-access.js", "data-access.js",
     "application/javascript; charset=utf-8"},
    {R"(/http-data-access\.js)", "/http-data-access.js", "http-data-access.js",
     "application/javascript; charset=utf-8"},
    {R"(/reader-picker\.js)", "/reader-picker.js", "reader-picker.js",
     "application/javascript; charset=utf-8"},
    {R"(/readers-view\.js)", "/readers-view.js", "readers-view.js",
     "application/javascript; charset=utf-8"},
    {R"(/circulation-view\.js)", "/circulation-view.js", "circulation-view.js",
     "application/javascript; charset=utf-8"},
    {R"(/fees-view\.js)", "/fees-view.js", "fees-view.js",
     "application/javascript; charset=utf-8"},
    {R"(/statistics-view\.js)", "/statistics-view.js", "statistics-view.js",
     "application/javascript; charset=utf-8"},
    {R"(/management-view\.js)", "/management-view.js", "management-view.js",
     "application/javascript; charset=utf-8"},
    {R"(/history-view\.js)", "/history-view.js", "history-view.js",
     "application/javascript; charset=utf-8"},
    {R"(/backup-view\.js)", "/backup-view.js", "backup-view.js",
     "application/javascript; charset=utf-8"},
    {R"(/app\.js)", "/app.js", "app.js", "application/javascript; charset=utf-8"},
    {R"(/assets/demo-payment-qr\.svg)", "/assets/demo-payment-qr.svg",
     "assets/demo-payment-qr.svg", "image/svg+xml; charset=utf-8"},
};

std::atomic<httplib::Server*> gActiveServer{nullptr};
std::mutex gServerControlMutex;

void handleStopSignal(int) {
    httplib::Server* svr = gActiveServer.load();
    if (svr != nullptr) {
        svr->stop();
    }
}

#ifdef _WIN32
BOOL WINAPI handleConsoleCtrl(DWORD ctrlType) {
    switch (ctrlType) {
        case CTRL_C_EVENT:
        case CTRL_BREAK_EVENT:
        case CTRL_CLOSE_EVENT:
        case CTRL_SHUTDOWN_EVENT: {
            httplib::Server* svr = gActiveServer.load();
            if (svr != nullptr) {
                svr->stop();
            }
            return TRUE;
        }
        default:
            return FALSE;
    }
}
#endif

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

bool parseStrictPositiveInt(const std::string& raw, int& out) {
    return parseStrictSignedInt(raw, out) && out > 0;
}

bool parseStrictNonNegativeSize(const std::string& raw, std::size_t& out) {
    if (raw.empty()) {
        return false;
    }
    std::int64_t val = 0;
    if (!parseStrictNonNegativeInt64(raw, val)) {
        return false;
    }
    out = static_cast<std::size_t>(val);
    return true;
}

bool parseStrictBinaryFlag(const std::string& raw, bool& out) {
    if (raw == "0") {
        out = false;
        return true;
    }
    if (raw == "1") {
        out = true;
        return true;
    }
    return false;
}

bool readBinaryFile(const std::filesystem::path& filePath, std::string& outBytes) {
    std::ifstream in(filePath, std::ios::binary);
    if (!in.is_open()) {
        return false;
    }
    std::ostringstream buffer;
    buffer << in.rdbuf();
    if (!in.good() && !in.eof()) {
        return false;
    }
    outBytes = buffer.str();
    return true;
}

void setJsonResponse(httplib::Response& res, int statusCode,
                     const std::string& body) {
    res.status = statusCode;
    res.set_header("Cache-Control", "no-store");
    res.set_content(body, kJsonMime);
}

void setJsonErrorResponse(httplib::Response& res, int statusCode,
                          const std::string& code,
                          const std::string& message) {
    setJsonResponse(res, statusCode, query::json::serializeError(code, message));
}

bool isApiPath(const std::string& path) {
    return path == "/api" || path.rfind("/api/", 0) == 0;
}

bool isValidUtf8Text(const std::string& value) {
    if (value.find('\0') != std::string::npos) {
        return false;
    }
#ifdef _WIN32
    std::filesystem::path tmp;
    return win_utf8::utf8ToPath(value, tmp);
#else
    return true;
#endif
}

std::string expectedOriginForConfig(const WebServerConfig& config) {
    if (config.port == 80) {
        return "http://" + config.host;
    }
    return "http://" + config.host + ":" + std::to_string(config.port);
}

bool isExpectedHostHeader(const std::string& hostHeader,
                          const WebServerConfig& config) {
    const std::string lower = text::toLowerAscii(hostHeader);
    const std::string expectedPort =
        config.host + ":" + std::to_string(config.port);
    if (lower == expectedPort) {
        return true;
    }
    return config.port == 80 && lower == config.host;
}

bool validateWriteRequestBoundary(const httplib::Request& req,
                                  const WebServerConfig& config,
                                  httplib::Response& res,
                                  std::string& expectedGenerationOut,
                                  std::size_t maxBodyBytes = 65536) {
    expectedGenerationOut.clear();
    if (req.body.size() > maxBodyBytes) {
        setJsonErrorResponse(
            res, 413, "PayloadTooLarge",
            "请求体过大，超出当前写接口允许的长度限制。");
        return false;
    }
    if (req.get_header_value_count("Host") != 1 ||
        !isExpectedHostHeader(req.get_header_value("Host"), config)) {
        setJsonErrorResponse(res, 403, "ForbiddenOrigin",
                             "写请求的主机头不在本机服务允许范围内。");
        return false;
    }

    if (req.get_header_value_count("Origin") != 1 ||
        text::toLowerAscii(req.get_header_value("Origin")) !=
            expectedOriginForConfig(config)) {
        setJsonErrorResponse(
            res, 403, "ForbiddenOrigin",
            "写请求必须携带与本服务精确同源的 Origin 头，拒绝跨域或外部提交。");
        return false;
    }

    if (req.has_header("Sec-Fetch-Site") &&
        text::toLowerAscii(req.get_header_value("Sec-Fetch-Site")) !=
            "same-origin") {
        setJsonErrorResponse(res, 403, "ForbiddenOrigin",
                             "写请求来源站点校验未通过。");
        return false;
    }

    if (req.get_header_value_count("X-Library-Write") != 1 ||
        req.get_header_value("X-Library-Write") != "1") {
        setJsonErrorResponse(res, 403, "MissingWriteHeader",
                             "写请求缺少必需的自定义确认请求头 X-Library-Write: 1。");
        return false;
    }

    if (req.target.find('?') != std::string::npos) {
        setJsonErrorResponse(
            res, 400, "InvalidArguments",
            "写接口仅从请求体读取参数，不允许附加 URL 查询参数。");
        return false;
    }

    const std::string contentType =
        text::toLowerAscii(req.get_header_value("Content-Type"));
    const std::string expectedPrefix = "application/x-www-form-urlencoded";
    if (contentType.rfind(expectedPrefix, 0) != 0) {
        setJsonErrorResponse(
            res, 400, "InvalidContentType",
            "写接口仅接受 application/x-www-form-urlencoded; charset=UTF-8 请求体。");
        return false;
    }

    // 不在锁外提前放行或提前报错：将请求头携带的代际原样交由仓库互斥锁内原子核对。
    if (req.has_header("X-Library-Data-Generation") &&
        req.get_header_value_count("X-Library-Data-Generation") == 1) {
        expectedGenerationOut = req.get_header_value("X-Library-Data-Generation");
    }
    return true;
}

bool validateRawKeyValueSegments(const std::string& rawText,
                                 std::size_t parsedCount,
                                 const char* kindLabel,
                                 std::string& errorOut) {
    errorOut.clear();
    std::size_t rawSegments = 0;
    if (!rawText.empty()) {
        std::size_t start = 0;
        while (start <= rawText.size()) {
            const std::size_t amp = rawText.find('&', start);
            const std::size_t segLen = (amp == std::string::npos)
                                           ? (rawText.size() - start)
                                           : (amp - start);
            if (segLen == 0) {
                errorOut = std::string(kindLabel) + "包含空分段。";
                return false;
            }
            const std::string seg = rawText.substr(start, segLen);
            if (seg.find('=') == std::string::npos) {
                errorOut = std::string(kindLabel) + "字段缺少 '=' 分隔符。";
                return false;
            }
            ++rawSegments;
            if (amp == std::string::npos) {
                break;
            }
            start = amp + 1;
        }
    }
    if (parsedCount != rawSegments) {
        errorOut = std::string(kindLabel) + "包含重复或无效字段。";
        return false;
    }
    return true;
}

bool parseStrictFormBody(
    const std::string& body,
    const std::unordered_set<std::string>& allowedKeys,
    httplib::Params& formOut,
    std::string& errorOut) {
    formOut.clear();
    errorOut.clear();

    // 先检查原始表单分段结构，避免 httplib 对完全相同 k=v 的去重掩盖重复字段，
    // 解码仍全部交由 httplib::detail::parse_query_text 完成。
    httplib::detail::parse_query_text(body, formOut);
    if (!validateRawKeyValueSegments(body, formOut.size(), "表单请求体",
                                     errorOut)) {
        return false;
    }

    for (const auto& entry : formOut) {
        if (allowedKeys.find(entry.first) == allowedKeys.end()) {
            errorOut = "包含不支持的表单字段：" + entry.first;
            return false;
        }
        if (formOut.count(entry.first) > 1) {
            errorOut = "不能重复提交字段：" + entry.first;
            return false;
        }
        if (!isValidUtf8Text(entry.second)) {
            errorOut = "字段 " + entry.first + " 包含非法 UTF-8 编码或空字符。";
            return false;
        }
    }
    return true;
}

}  // namespace

bool validateUiRoot(const std::filesystem::path& uiRoot, std::string& error) {
    std::error_code ec;
    if (!std::filesystem::exists(uiRoot, ec) ||
        !std::filesystem::is_directory(uiRoot, ec)) {
        error = "前端目录不存在或不是有效目录：" + storage::path_to_utf8(uiRoot);
        return false;
    }

    for (const StaticWhitelistEntry& entry : kStaticWhitelist) {
        const std::filesystem::path filePath =
            uiRoot / std::filesystem::path(entry.relativeFile);
        if (!std::filesystem::exists(filePath, ec) ||
            !std::filesystem::is_regular_file(filePath, ec)) {
            error = "前端白名单文件缺失：" + storage::path_to_utf8(filePath);
            return false;
        }
    }
    return true;
}

void requestWebServerStop() {
    std::lock_guard<std::mutex> lock(gServerControlMutex);
    if (auto* server = gActiveServer.load()) {
        server->stop();
    }
}

int runWebServer(const WebServerConfig& config, std::string& error,
                 const std::function<void()>& onBound) {
    if (!validateUiRoot(config.uiRoot, error)) {
        return 1;
    }

    LibraryRepository repository(config.dataPath);
    BookQueryService bookService(repository);
    CoverService coverService(repository);
    ReaderService readerService(repository);
    CirculationService circulationService(repository);
    FineService fineService(repository);
    StatisticsService statisticsService(repository);
    ManagementService managementService(repository);
    BackupService backupService(repository);
    httplib::Server server;
    server.set_payload_max_length(2 * 1024 * 1024);

#ifdef _WIN32
    // Windows 下显式禁用 SO_REUSEADDR 并启用 SO_EXCLUSIVEADDRUSE，
    // 防止同端口二次启动时静默抢占或混绑。
    server.set_socket_options([](socket_t sock) {
        httplib::set_socket_opt(sock, SOL_SOCKET, SO_REUSEADDR, 0);
        int exclusive = 1;
        ::setsockopt(sock, SOL_SOCKET, SO_EXCLUSIVEADDRUSE,
                     reinterpret_cast<const char*>(&exclusive),
                     sizeof(exclusive));
    });
#endif

    // 仅放行显式列出的 ui-prototype 前端必需文件，不挂载仓库根目录或 data/build。
    for (const StaticWhitelistEntry& entry : kStaticWhitelist) {
        const std::filesystem::path filePath =
            config.uiRoot / std::filesystem::path(entry.relativeFile);
        const std::string exactUrlPath = entry.exactUrlPath;
        const std::string contentType = entry.contentType;

        server.Get(entry.routePattern,
                   [filePath, exactUrlPath, contentType](
                       const httplib::Request& req, httplib::Response& res) {
                       if (req.path != exactUrlPath) {
                           res.status = 404;
                           res.set_content("Not Found",
                                           "text/plain; charset=utf-8");
                           return;
                       }
                       std::string content;
                       if (!readBinaryFile(filePath, content)) {
                           res.status = 404;
                           res.set_content("Static asset unavailable",
                                           "text/plain; charset=utf-8");
                           return;
                       }
                       res.status = 200;
                       res.set_header("Cache-Control", "no-store");
                       res.set_content(content, contentType);
                   });
    }

    server.Get("/api/health",
               [&bookService](const httplib::Request&, httplib::Response& res) {
                   const HttpQueryResult result = bookService.getHealth();
                   setJsonResponse(res, result.statusCode, result.body);
               });

    server.Get("/api/categories",
               [&bookService](const httplib::Request&, httplib::Response& res) {
                   const HttpQueryResult result =
                       bookService.getCategoriesOverview();
                   setJsonResponse(res, result.statusCode, result.body);
               });

    server.Get("/api/books", [&bookService](const httplib::Request& req,
                                             httplib::Response& res) {
        if (req.get_param_value_count("scopeCategoryId") > 1) {
            setJsonErrorResponse(res, 400, "InvalidArguments",
                                 "不能重复指定 scopeCategoryId 参数。");
            return;
        }
        if (req.get_param_value_count("keyword") > 1) {
            setJsonErrorResponse(res, 400, "InvalidArguments",
                                 "不能重复指定 keyword 参数。");
            return;
        }

        int scopeCategoryId = 0;
        if (req.has_param("scopeCategoryId")) {
            const std::string rawScope = req.get_param_value("scopeCategoryId");
            if (!parseStrictSignedInt(rawScope, scopeCategoryId)) {
                setJsonErrorResponse(
                    res, 400, "InvalidArguments",
                    "scopeCategoryId 必须是合法整数，收到：" + rawScope);
                return;
            }
        }

        std::string keyword;
        if (req.has_param("keyword")) {
            keyword = req.get_param_value("keyword");
        }

        const HttpQueryResult result =
            bookService.getBooks(scopeCategoryId, keyword);
        setJsonResponse(res, result.statusCode, result.body);
    });

    server.Get("/api/books/covers",
               [&coverService](const httplib::Request& req,
                               httplib::Response& res) {
                   if (!req.params.empty()) {
                       setJsonErrorResponse(
                           res, 400, "InvalidArguments",
                           "封面映射查询接口不接受多余查询参数。");
                       return;
                   }
                   const HttpQueryResult result = coverService.listCovers();
                   setJsonResponse(res, result.statusCode, result.body);
               });

    server.Get(R"(/api/books/([^/]+)/cover)",
               [&coverService](const httplib::Request& req,
                               httplib::Response& res) {
                   const std::string rawId = req.matches[1].str();
                   int bookId = 0;
                   if (!parseStrictPositiveInt(rawId, bookId)) {
                       setJsonErrorResponse(
                           res, 400, "InvalidArguments",
                           "书籍编号必须是严格正整数，收到：" + rawId);
                       return;
                   }
                   std::string bytes;
                   std::string contentType;
                   HttpQueryResult err;
                   if (!coverService.getBookCoverImage(bookId, bytes,
                                                       contentType, err)) {
                       setJsonResponse(res, err.statusCode, err.body);
                       return;
                   }
                   res.status = 200;
                   res.set_header("Cache-Control", "no-store");
                   res.set_header("X-Content-Type-Options", "nosniff");
                   res.set_content(bytes, contentType);
               });

    server.Get(R"(/api/books/([^/]+))",
               [&bookService](const httplib::Request& req,
                              httplib::Response& res) {
                   const std::string rawId = req.matches[1].str();
                   int bookId = 0;
                   if (!parseStrictSignedInt(rawId, bookId)) {
                       setJsonErrorResponse(
                           res, 400, "InvalidArguments",
                           "书籍编号必须是合法整数，收到：" + rawId);
                       return;
                   }
                   const HttpQueryResult result = bookService.getBookDetail(bookId);
                   setJsonResponse(res, result.statusCode, result.body);
               });

    server.Get("/api/readers", [&readerService](const httplib::Request& req,
                                                httplib::Response& res) {
        for (const auto& entry : req.params) {
            if (entry.first != "keyword" && entry.first != "filter") {
                setJsonErrorResponse(res, 400, "InvalidArguments",
                                     "不支持的读者查询参数：" + entry.first);
                return;
            }
        }
        if (req.get_param_value_count("keyword") > 1) {
            setJsonErrorResponse(res, 400, "InvalidArguments",
                                 "不能重复指定 keyword 参数。");
            return;
        }
        if (req.get_param_value_count("filter") > 1) {
            setJsonErrorResponse(res, 400, "InvalidArguments",
                                 "不能重复指定 filter 参数。");
            return;
        }

        std::string keyword;
        if (req.has_param("keyword")) {
            keyword = req.get_param_value("keyword");
            if (!isValidUtf8Text(keyword)) {
                setJsonErrorResponse(res, 400, "InvalidArguments",
                                     "关键词包含非法 UTF-8 编码或空字符。");
                return;
            }
        }

        query::ReaderFilter filter = query::ReaderFilter::All;
        if (req.has_param("filter")) {
            const std::string rawFilter = req.get_param_value("filter");
            if (rawFilter.empty() || rawFilter == "all") {
                filter = query::ReaderFilter::All;
            } else if (rawFilter == "missingPhone") {
                filter = query::ReaderFilter::MissingPhone;
            } else if (rawFilter == "restricted") {
                filter = query::ReaderFilter::Restricted;
            } else {
                setJsonErrorResponse(res, 400, "InvalidArguments",
                                     "无效的读者筛选条件：" + rawFilter);
                return;
            }
        }

        const HttpQueryResult result =
            readerService.listReaders(keyword, filter);
        setJsonResponse(res, result.statusCode, result.body);
    });

    server.Get(R"(/api/readers/([^/]+))",
               [&readerService](const httplib::Request& req,
                                httplib::Response& res) {
                   const std::string rawId = req.matches[1].str();
                   int readerId = 0;
                   if (!parseStrictSignedInt(rawId, readerId)) {
                       setJsonErrorResponse(
                           res, 400, "InvalidArguments",
                           "读者编号必须是合法整数，收到：" + rawId);
                       return;
                   }
                   const HttpQueryResult result =
                       readerService.getReaderDetail(readerId);
                   setJsonResponse(res, result.statusCode, result.body);
               });

    // 写接口：严格同源 + 自定义头 + 仅解析 UTF-8 表单请求体。
    server.Post("/api/books", [&bookService, &config](const httplib::Request& req,
                                                      httplib::Response& res) {
        std::string expectedGen;
        if (!validateWriteRequestBoundary(req, config, res, expectedGen)) {
            return;
        }

        static const std::unordered_set<std::string> kAllowedBookKeys{
            "title", "author", "isbn", "categoryId", "createIfMissing"};
        httplib::Params form;
        std::string formErr;
        if (!parseStrictFormBody(req.body, kAllowedBookKeys, form, formErr)) {
            setJsonErrorResponse(res, 400, "InvalidArguments", formErr);
            return;
        }

        CreateBookInput input;
        input.expectedGeneration = expectedGen;
        auto itTitle = form.find("title");
        if (itTitle != form.end()) {
            input.title = itTitle->second;
        }
        auto itAuthor = form.find("author");
        if (itAuthor != form.end()) {
            input.author = itAuthor->second;
        }
        auto itIsbn = form.find("isbn");
        if (itIsbn != form.end()) {
            input.isbn = itIsbn->second;
        }

        auto itCategory = form.find("categoryId");
        if (itCategory != form.end()) {
            int parsedCat = 0;
            if (!parseStrictSignedInt(itCategory->second, parsedCat)) {
                setJsonErrorResponse(
                    res, 400, "InvalidArguments",
                    "categoryId 必须是合法整数：" + itCategory->second);
                return;
            }
            input.categoryId = parsedCat;
        }

        auto itCreate = form.find("createIfMissing");
        if (itCreate != form.end()) {
            if (itCreate->second == "1") {
                input.createIfMissing = true;
            } else if (itCreate->second == "0") {
                input.createIfMissing = false;
            } else {
                setJsonErrorResponse(
                    res, 400, "InvalidArguments",
                    "createIfMissing 只能为 0 或 1：" + itCreate->second);
                return;
            }
        }

        const HttpQueryResult result = bookService.createBook(input);
        setJsonResponse(res, result.statusCode, result.body);
    });

    server.Post(
        R"(/api/books/([^/]+)/copies)",
        [&bookService, &config](const httplib::Request& req,
                                httplib::Response& res) {
            std::string expectedGen;
            if (!validateWriteRequestBoundary(req, config, res, expectedGen)) {
                return;
            }

            const std::string rawId = req.matches[1].str();
            int bookId = 0;
            if (!parseStrictSignedInt(rawId, bookId)) {
                setJsonErrorResponse(
                    res, 400, "InvalidArguments",
                    "书籍编号必须是合法整数，收到：" + rawId);
                return;
            }

            static const std::unordered_set<std::string> kAllowedCopyKeys{
                "receivedOn", "location"};
            httplib::Params form;
            std::string formErr;
            if (!parseStrictFormBody(req.body, kAllowedCopyKeys, form, formErr)) {
                setJsonErrorResponse(res, 400, "InvalidArguments", formErr);
                return;
            }

            CreateCopyInput input;
            input.expectedGeneration = expectedGen;
            input.bookId = bookId;
            auto itDate = form.find("receivedOn");
            if (itDate != form.end()) {
                input.rawReceivedOn = itDate->second;
            }
            auto itLocation = form.find("location");
            if (itLocation != form.end()) {
                input.location = itLocation->second;
            }

            const HttpQueryResult result = bookService.createBookCopy(input);
            setJsonResponse(res, result.statusCode, result.body);
        });

    server.Post(
        "/api/readers",
        [&readerService, &config](const httplib::Request& req,
                                  httplib::Response& res) {
            std::string expectedGen;
            if (!validateWriteRequestBoundary(req, config, res, expectedGen)) {
                return;
            }

            static const std::unordered_set<std::string> kAllowedReaderKeys{
                "name", "phone", "email"};
            httplib::Params form;
            std::string formErr;
            if (!parseStrictFormBody(req.body, kAllowedReaderKeys, form,
                                     formErr)) {
                setJsonErrorResponse(res, 400, "InvalidArguments", formErr);
                return;
            }

            CreateReaderInput input;
            input.expectedGeneration = expectedGen;
            auto itName = form.find("name");
            if (itName != form.end()) {
                input.name = itName->second;
            }
            auto itPhone = form.find("phone");
            if (itPhone != form.end()) {
                input.phone = itPhone->second;
            }
            auto itEmail = form.find("email");
            if (itEmail != form.end()) {
                input.email = itEmail->second;
            }

            const HttpQueryResult result = readerService.createReader(input);
            setJsonResponse(res, result.statusCode, result.body);
        });

    server.Post(
        R"(/api/readers/([^/]+)/contact)",
        [&readerService, &config](const httplib::Request& req,
                                  httplib::Response& res) {
            std::string expectedGen;
            if (!validateWriteRequestBoundary(req, config, res, expectedGen)) {
                return;
            }

            const std::string rawId = req.matches[1].str();
            int readerId = 0;
            if (!parseStrictSignedInt(rawId, readerId)) {
                setJsonErrorResponse(
                    res, 400, "InvalidArguments",
                    "读者编号必须是合法整数，收到：" + rawId);
                return;
            }

            static const std::unordered_set<std::string> kAllowedContactKeys{
                "phone", "email"};
            httplib::Params form;
            std::string formErr;
            if (!parseStrictFormBody(req.body, kAllowedContactKeys, form,
                                     formErr)) {
                setJsonErrorResponse(res, 400, "InvalidArguments", formErr);
                return;
            }

            auto itPhone = form.find("phone");
            auto itEmail = form.find("email");
            if (itPhone == form.end() || itEmail == form.end()) {
                setJsonErrorResponse(
                    res, 400, "InvalidArguments",
                    "联系方式更新必须同时提交 phone 和 email 字段，缺字段不能当作清空操作。");
                return;
            }

            UpdateReaderContactInput input;
            input.expectedGeneration = expectedGen;
            input.readerId = readerId;
            input.phone = itPhone->second;
            input.email = itEmail->second;

            const HttpQueryResult result =
                readerService.updateReaderContact(input);
            setJsonResponse(res, result.statusCode, result.body);
        });

    server.Get("/api/loans", [&circulationService](const httplib::Request& req,
                                                   httplib::Response& res) {
        for (const auto& entry : req.params) {
            if (entry.first != "readerId" && entry.first != "copyId" &&
                entry.first != "state") {
                setJsonErrorResponse(res, 400, "InvalidArguments",
                                     "不支持的借阅查询参数：" + entry.first);
                return;
            }
        }
        if (req.get_param_value_count("readerId") > 1 ||
            req.get_param_value_count("copyId") > 1 ||
            req.get_param_value_count("state") > 1) {
            setJsonErrorResponse(res, 400, "InvalidArguments",
                                 "查询参数不允许重复指定。");
            return;
        }

        const bool hasReader = req.has_param("readerId");
        const bool hasCopy = req.has_param("copyId");
        if (hasReader == hasCopy) {
            setJsonErrorResponse(
                res, 400, "InvalidArguments",
                "必须且只能指定 readerId 或 copyId 其中一项，不开放无条件全库扫描。");
            return;
        }

        std::string stateRaw = req.has_param("state") ? req.get_param_value("state")
                                                    : "active";
        if (stateRaw.empty()) {
            stateRaw = "active";
        }

        if (hasReader) {
            int readerId = 0;
            const std::string rawId = req.get_param_value("readerId");
            if (!parseStrictSignedInt(rawId, readerId) || readerId <= 0) {
                setJsonErrorResponse(res, 400, "InvalidArguments",
                                     "readerId 必须是严格正整数：" + rawId);
                return;
            }
            query::LoanListStateFilter filter =
                query::LoanListStateFilter::Active;
            if (stateRaw == "active") {
                filter = query::LoanListStateFilter::Active;
            } else if (stateRaw == "all") {
                filter = query::LoanListStateFilter::All;
            } else {
                setJsonErrorResponse(res, 400, "InvalidArguments",
                                     "无效的 state 参数（仅支持 active 或 all）：" +
                                         stateRaw);
                return;
            }
            const HttpQueryResult result =
                circulationService.listLoansByReader(readerId, filter);
            setJsonResponse(res, result.statusCode, result.body);
            return;
        }

        if (stateRaw != "active") {
            setJsonErrorResponse(res, 400, "InvalidArguments",
                                 "按 copyId 查询仅支持 state=active。");
            return;
        }
        int copyId = 0;
        const std::string rawCopyId = req.get_param_value("copyId");
        if (!parseStrictSignedInt(rawCopyId, copyId) || copyId <= 0) {
            setJsonErrorResponse(res, 400, "InvalidArguments",
                                 "copyId 必须是严格正整数：" + rawCopyId);
            return;
        }
        const HttpQueryResult result =
            circulationService.findActiveLoanByCopy(copyId);
        setJsonResponse(res, result.statusCode, result.body);
    });

    server.Get(R"(/api/loans/([^/]+))",
               [&circulationService](const httplib::Request& req,
                                     httplib::Response& res) {
                   const std::string rawId = req.matches[1].str();
                   int loanId = 0;
                   if (!parseStrictSignedInt(rawId, loanId) || loanId <= 0) {
                       setJsonErrorResponse(
                           res, 400, "InvalidArguments",
                           "借阅编号必须是严格正整数，收到：" + rawId);
                       return;
                   }
                   const HttpQueryResult result =
                       circulationService.getLoanDetail(loanId);
                   setJsonResponse(res, result.statusCode, result.body);
               });

    server.Get("/api/circulation/borrow-preview",
               [&circulationService](const httplib::Request& req,
                                     httplib::Response& res) {
                   for (const auto& entry : req.params) {
                       if (entry.first != "readerId" && entry.first != "copyId") {
                           setJsonErrorResponse(
                               res, 400, "InvalidArguments",
                               "不支持的借书预检参数：" + entry.first);
                           return;
                       }
                   }
                   if (req.get_param_value_count("readerId") != 1 ||
                       req.get_param_value_count("copyId") != 1) {
                       setJsonErrorResponse(
                           res, 400, "InvalidArguments",
                           "借书预检必须且只能各传一次 readerId 与 copyId。");
                       return;
                   }
                   int readerId = 0;
                   int copyId = 0;
                   const std::string rawReader = req.get_param_value("readerId");
                   const std::string rawCopy = req.get_param_value("copyId");
                   if (!parseStrictSignedInt(rawReader, readerId) ||
                       readerId <= 0 ||
                       !parseStrictSignedInt(rawCopy, copyId) || copyId <= 0) {
                       setJsonErrorResponse(
                           res, 400, "InvalidArguments",
                           "readerId 与 copyId 均须为严格正整数。");
                       return;
                   }
                   const HttpQueryResult result =
                       circulationService.previewBorrow(readerId, copyId);
                   setJsonResponse(res, result.statusCode, result.body);
               });

    server.Post(
        "/api/loans",
        [&circulationService, &config](const httplib::Request& req,
                                       httplib::Response& res) {
            std::string expectedGen;
            if (!validateWriteRequestBoundary(req, config, res, expectedGen)) {
                return;
            }
            static const std::unordered_set<std::string> kAllowedBorrowKeys{
                "readerId", "copyId", "expectedAsOf"};
            httplib::Params form;
            std::string formErr;
            if (!parseStrictFormBody(req.body, kAllowedBorrowKeys, form,
                                     formErr)) {
                setJsonErrorResponse(res, 400, "InvalidArguments", formErr);
                return;
            }

            auto itReader = form.find("readerId");
            auto itCopy = form.find("copyId");
            auto itAsOf = form.find("expectedAsOf");
            if (itReader == form.end() || itCopy == form.end() ||
                itAsOf == form.end()) {
                setJsonErrorResponse(
                    res, 400, "InvalidArguments",
                    "借书确认必须完整提交 readerId、copyId 与 expectedAsOf。");
                return;
            }

            BorrowBookInput input;
            input.expectedGeneration = expectedGen;
            if (!parseStrictSignedInt(itReader->second, input.readerId) ||
                input.readerId <= 0 ||
                !parseStrictSignedInt(itCopy->second, input.copyId) ||
                input.copyId <= 0) {
                setJsonErrorResponse(
                    res, 400, "InvalidArguments",
                    "readerId 与 copyId 必须为严格正整数。");
                return;
            }
            if (!date_util::tryParse(itAsOf->second, input.expectedAsOf)) {
                setJsonErrorResponse(res, 400, "InvalidArguments",
                                     "expectedAsOf 日期格式无效：" +
                                         itAsOf->second);
                return;
            }

            const HttpQueryResult result = circulationService.borrowBook(input);
            setJsonResponse(res, result.statusCode, result.body);
        });

    auto registerLoanMutationRoute =
        [&circulationService, &config](
            httplib::Server& srv, const char* pattern, bool isRenew) {
            srv.Post(
                pattern,
                [&circulationService, &config, isRenew](
                    const httplib::Request& req, httplib::Response& res) {
                    std::string expectedGen;
                    if (!validateWriteRequestBoundary(req, config, res,
                                                      expectedGen)) {
                        return;
                    }
                    const std::string rawId = req.matches[1].str();
                    int loanId = 0;
                    if (!parseStrictSignedInt(rawId, loanId) || loanId <= 0) {
                        setJsonErrorResponse(
                            res, 400, "InvalidArguments",
                            "借阅编号必须是严格正整数，收到：" + rawId);
                        return;
                    }

                    static const std::unordered_set<std::string>
                        kAllowedSnapshotKeys{"expectedAsOf", "expectedDueOn",
                                             "expectedRenewalCount"};
                    httplib::Params form;
                    std::string formErr;
                    if (!parseStrictFormBody(req.body, kAllowedSnapshotKeys,
                                             form, formErr)) {
                        setJsonErrorResponse(res, 400, "InvalidArguments",
                                             formErr);
                        return;
                    }

                    auto itAsOf = form.find("expectedAsOf");
                    auto itDue = form.find("expectedDueOn");
                    auto itRen = form.find("expectedRenewalCount");
                    if (itAsOf == form.end() || itDue == form.end() ||
                        itRen == form.end()) {
                        setJsonErrorResponse(
                            res, 400, "InvalidArguments",
                            "操作确认必须同时提交 expectedAsOf、expectedDueOn 与 expectedRenewalCount。");
                        return;
                    }

                    date_util::Date parsedAsOf{};
                    date_util::Date parsedDue{};
                    int parsedRenewCount = 0;
                    if (!date_util::tryParse(itAsOf->second, parsedAsOf) ||
                        !date_util::tryParse(itDue->second, parsedDue) ||
                        !parseStrictSignedInt(itRen->second,
                                              parsedRenewCount) ||
                        parsedRenewCount < 0) {
                        setJsonErrorResponse(res, 400, "InvalidArguments",
                                             "确认单快照日期或续借次数字段格式无效。");
                        return;
                    }

                    if (isRenew) {
                        RenewLoanInput input;
                        input.expectedGeneration = expectedGen;
                        input.loanId = loanId;
                        input.expectedAsOf = parsedAsOf;
                        input.expectedDueOn = parsedDue;
                        input.expectedRenewalCount =
                            static_cast<std::size_t>(parsedRenewCount);
                        const HttpQueryResult result =
                            circulationService.renewLoan(input);
                        setJsonResponse(res, result.statusCode, result.body);
                    } else {
                        ReturnLoanInput input;
                        input.expectedGeneration = expectedGen;
                        input.loanId = loanId;
                        input.expectedAsOf = parsedAsOf;
                        input.expectedDueOn = parsedDue;
                        input.expectedRenewalCount =
                            static_cast<std::size_t>(parsedRenewCount);
                        const HttpQueryResult result =
                            circulationService.returnLoan(input);
                        setJsonResponse(res, result.statusCode, result.body);
                    }
                });
        };
    registerLoanMutationRoute(server, R"(/api/loans/([^/]+)/return)", false);
    registerLoanMutationRoute(server, R"(/api/loans/([^/]+)/renew)", true);

    server.Get(R"(/api/readers/([^/]+)/fines)",
               [&fineService](const httplib::Request& req,
                              httplib::Response& res) {
                   if (!req.params.empty()) {
                       setJsonErrorResponse(
                           res, 400, "InvalidArguments",
                           "读者费用查询接口不接受多余查询参数。");
                       return;
                   }
                   const std::string rawId = req.matches[1].str();
                   int readerId = 0;
                   if (!parseStrictSignedInt(rawId, readerId) || readerId <= 0) {
                       setJsonErrorResponse(
                           res, 400, "InvalidArguments",
                           "读者编号必须是严格正整数，收到：" + rawId);
                       return;
                   }
                   const HttpQueryResult result =
                       fineService.getReaderFines(readerId);
                   setJsonResponse(res, result.statusCode, result.body);
               });

    server.Get("/api/fines/unpaid",
               [&fineService](const httplib::Request& req,
                              httplib::Response& res) {
                   if (!req.params.empty()) {
                       setJsonErrorResponse(
                           res, 400, "InvalidArguments",
                           "全库欠费名单接口不接受多余查询参数。");
                       return;
                   }
                   const HttpQueryResult result = fineService.getUnpaidOverview();
                   setJsonResponse(res, result.statusCode, result.body);
               });

    server.Post(
        R"(/api/readers/([^/]+)/payments)",
        [&fineService, &config](const httplib::Request& req,
                                httplib::Response& res) {
            std::string expectedGen;
            if (!validateWriteRequestBoundary(req, config, res, expectedGen)) {
                return;
            }
            const std::string rawId = req.matches[1].str();
            int readerId = 0;
            if (!parseStrictSignedInt(rawId, readerId) || readerId <= 0) {
                setJsonErrorResponse(
                    res, 400, "InvalidArguments",
                    "读者编号必须是严格正整数，收到：" + rawId);
                return;
            }

            static const std::unordered_set<std::string> kAllowedPaymentKeys{
                "expectedAsOf", "expectedTotalUnpaidCents"};
            httplib::Params form;
            std::string formErr;
            if (!parseStrictFormBody(req.body, kAllowedPaymentKeys, form,
                                     formErr)) {
                setJsonErrorResponse(res, 400, "InvalidArguments", formErr);
                return;
            }

            auto itAsOf = form.find("expectedAsOf");
            auto itCents = form.find("expectedTotalUnpaidCents");
            if (itAsOf == form.end() || itCents == form.end()) {
                setJsonErrorResponse(
                    res, 400, "InvalidArguments",
                    "全额缴费确认必须同时提交 expectedAsOf 与 expectedTotalUnpaidCents。");
                return;
            }

            SettleFinesInput input;
            input.expectedGeneration = expectedGen;
            input.readerId = readerId;
            if (!date_util::tryParse(itAsOf->second, input.expectedAsOf)) {
                setJsonErrorResponse(
                    res, 400, "InvalidArguments",
                    "expectedAsOf 日期格式无效：" + itAsOf->second);
                return;
            }
            if (!parseStrictNonNegativeInt64(itCents->second,
                                             input.expectedTotalUnpaidCents)) {
                setJsonErrorResponse(
                    res, 400, "InvalidArguments",
                    "expectedTotalUnpaidCents 必须为非负十进制整数分字符串（禁止负号、小数或科学计数法）。");
                return;
            }

            const HttpQueryResult result = fineService.settleReaderFines(input);
            setJsonResponse(res, result.statusCode, result.body);
        });

    server.Get("/api/statistics",
               [&statisticsService](const httplib::Request& req,
                                    httplib::Response& res) {
                   const std::size_t qPos = req.target.find('?');
                   if (qPos != std::string::npos) {
                       const std::string rawQuery = req.target.substr(qPos + 1);
                       std::string queryErr;
                       if (!validateRawKeyValueSegments(
                               rawQuery, req.params.size(), "查询参数",
                               queryErr)) {
                           setJsonErrorResponse(res, 400, "InvalidArguments",
                                                queryErr);
                           return;
                       }
                   }
                   for (const auto& entry : req.params) {
                       if (entry.first != "scope" &&
                           entry.first != "overdueOnly") {
                           setJsonErrorResponse(
                               res, 400, "InvalidArguments",
                               "不支持的统计查询参数：" + entry.first);
                           return;
                       }
                   }
                   if (req.get_param_value_count("scope") > 1) {
                       setJsonErrorResponse(res, 400, "InvalidArguments",
                                            "不能重复指定 scope 参数。");
                       return;
                   }
                   if (req.get_param_value_count("overdueOnly") > 1) {
                       setJsonErrorResponse(
                           res, 400, "InvalidArguments",
                           "不能重复指定 overdueOnly 参数。");
                       return;
                   }

                   query::RankingScope scope = query::RankingScope::AllTime;
                   if (req.has_param("scope")) {
                       const std::string rawScope = req.get_param_value("scope");
                       if (!isValidUtf8Text(rawScope)) {
                           setJsonErrorResponse(
                               res, 400, "InvalidArguments",
                               "scope 包含非法 UTF-8 编码或空字符。");
                           return;
                       }
                       if (rawScope == "allTime") {
                           scope = query::RankingScope::AllTime;
                       } else if (rawScope == "last30Days") {
                           scope = query::RankingScope::Last30Days;
                       } else {
                           setJsonErrorResponse(
                               res, 400, "InvalidArguments",
                               "scope 仅支持 allTime 或 last30Days，收到：" +
                                   rawScope);
                           return;
                       }
                   }

                   bool overdueOnly = false;
                   if (req.has_param("overdueOnly")) {
                       const std::string rawOverdue =
                           req.get_param_value("overdueOnly");
                       if (!isValidUtf8Text(rawOverdue)) {
                           setJsonErrorResponse(
                               res, 400, "InvalidArguments",
                               "overdueOnly 包含非法 UTF-8 编码或空字符。");
                           return;
                       }
                       if (rawOverdue == "0") {
                           overdueOnly = false;
                       } else if (rawOverdue == "1") {
                           overdueOnly = true;
                       } else {
                           setJsonErrorResponse(
                               res, 400, "InvalidArguments",
                               "overdueOnly 仅支持 0 或 1，收到：" +
                                   rawOverdue);
                           return;
                       }
                   }

                   const HttpQueryResult result =
                       statisticsService.getStatistics(scope, overdueOnly);
                   setJsonResponse(res, result.statusCode, result.body);
               });

    // ---- 第十二阶段 I：历史查询 / 资料修改与分类维护 / 读者启停 / 馆藏上下架 / 备份恢复 ----
    server.Get(R"(/api/history/readers/([^/]+))",
               [&managementService](const httplib::Request& req,
                                    httplib::Response& res) {
                   if (!req.params.empty()) {
                       setJsonErrorResponse(
                           res, 400, "InvalidArguments",
                           "读者历史查询接口不接受多余查询参数。");
                       return;
                   }
                   int readerId = 0;
                   if (!parseStrictPositiveInt(req.matches[1].str(), readerId)) {
                       setJsonErrorResponse(
                           res, 400, "InvalidArguments",
                           "读者编号必须是严格正整数，收到：" +
                               req.matches[1].str());
                       return;
                   }
                   const HttpQueryResult result =
                       managementService.getReaderHistory(readerId);
                   setJsonResponse(res, result.statusCode, result.body);
               });

    server.Get(R"(/api/history/books/([^/]+))",
               [&managementService](const httplib::Request& req,
                                    httplib::Response& res) {
                   if (!req.params.empty()) {
                       setJsonErrorResponse(
                           res, 400, "InvalidArguments",
                           "书籍历史查询接口不接受多余查询参数。");
                       return;
                   }
                   int bookId = 0;
                   if (!parseStrictPositiveInt(req.matches[1].str(), bookId)) {
                       setJsonErrorResponse(
                           res, 400, "InvalidArguments",
                           "书籍编号必须是严格正整数，收到：" +
                               req.matches[1].str());
                       return;
                   }
                   const HttpQueryResult result =
                       managementService.getBookHistory(bookId);
                   setJsonResponse(res, result.statusCode, result.body);
               });

    server.Get(R"(/api/history/copies/([^/]+))",
               [&managementService](const httplib::Request& req,
                                    httplib::Response& res) {
                   if (!req.params.empty()) {
                       setJsonErrorResponse(
                           res, 400, "InvalidArguments",
                           "馆藏历史查询接口不接受多余查询参数。");
                       return;
                   }
                   int copyId = 0;
                   if (!parseStrictPositiveInt(req.matches[1].str(), copyId)) {
                       setJsonErrorResponse(
                           res, 400, "InvalidArguments",
                           "馆藏编号必须是严格正整数，收到：" +
                               req.matches[1].str());
                       return;
                   }
                   const HttpQueryResult result =
                       managementService.getCopyHistory(copyId);
                   setJsonResponse(res, result.statusCode, result.body);
               });

    server.Get(R"(/api/categories/([^/]+)/delete-impact)",
               [&managementService](const httplib::Request& req,
                                    httplib::Response& res) {
                   if (!req.params.empty()) {
                       setJsonErrorResponse(
                           res, 400, "InvalidArguments",
                           "分类删除影响查询不接受多余查询参数。");
                       return;
                   }
                   int categoryId = 0;
                   if (!parseStrictPositiveInt(req.matches[1].str(),
                                               categoryId)) {
                       setJsonErrorResponse(
                           res, 400, "InvalidArguments",
                           "分类编号必须是严格正整数，收到：" +
                               req.matches[1].str());
                       return;
                   }
                   const HttpQueryResult result =
                       managementService.getCategoryDeleteImpact(categoryId);
                   setJsonResponse(res, result.statusCode, result.body);
               });

    server.Post(
        "/api/categories",
        [&managementService, &config](const httplib::Request& req,
                                      httplib::Response& res) {
            std::string expectedGen;
            if (!validateWriteRequestBoundary(req, config, res, expectedGen)) {
                return;
            }
            static const std::unordered_set<std::string> kAllowedKeys{"name"};
            httplib::Params form;
            std::string formErr;
            if (!parseStrictFormBody(req.body, kAllowedKeys, form, formErr)) {
                setJsonErrorResponse(res, 400, "InvalidArguments", formErr);
                return;
            }
            CreateCategoryInput input;
            input.expectedGeneration = expectedGen;
            auto itName = form.find("name");
            if (itName != form.end()) {
                input.name = itName->second;
            }
            const HttpQueryResult result =
                managementService.createCategory(input);
            setJsonResponse(res, result.statusCode, result.body);
        });

    server.Post(
        R"(/api/categories/([^/]+)/rename)",
        [&managementService, &config](const httplib::Request& req,
                                      httplib::Response& res) {
            std::string expectedGen;
            if (!validateWriteRequestBoundary(req, config, res, expectedGen)) {
                return;
            }
            int categoryId = 0;
            if (!parseStrictPositiveInt(req.matches[1].str(), categoryId)) {
                setJsonErrorResponse(
                    res, 400, "InvalidArguments",
                    "分类编号必须是严格正整数，收到：" + req.matches[1].str());
                return;
            }
            static const std::unordered_set<std::string> kAllowedKeys{
                "name", "expectedName"};
            httplib::Params form;
            std::string formErr;
            if (!parseStrictFormBody(req.body, kAllowedKeys, form, formErr)) {
                setJsonErrorResponse(res, 400, "InvalidArguments", formErr);
                return;
            }
            auto itName = form.find("name");
            auto itExp = form.find("expectedName");
            if (itName == form.end() || itExp == form.end()) {
                setJsonErrorResponse(
                    res, 400, "InvalidArguments",
                    "分类改名必须完整提交 name 与 expectedName。");
                return;
            }
            RenameCategoryInput input;
            input.expectedGeneration = expectedGen;
            input.categoryId = categoryId;
            input.name = itName->second;
            input.expectedName = itExp->second;
            const HttpQueryResult result =
                managementService.renameCategory(input);
            setJsonResponse(res, result.statusCode, result.body);
        });

    server.Post(
        R"(/api/categories/([^/]+)/delete)",
        [&managementService, &config](const httplib::Request& req,
                                      httplib::Response& res) {
            std::string expectedGen;
            if (!validateWriteRequestBoundary(req, config, res, expectedGen)) {
                return;
            }
            int categoryId = 0;
            if (!parseStrictPositiveInt(req.matches[1].str(), categoryId)) {
                setJsonErrorResponse(
                    res, 400, "InvalidArguments",
                    "分类编号必须是严格正整数，收到：" + req.matches[1].str());
                return;
            }
            static const std::unordered_set<std::string> kAllowedKeys{
                "targetCategoryId", "expectedBookCount", "expectedCopyCount"};
            httplib::Params form;
            std::string formErr;
            if (!parseStrictFormBody(req.body, kAllowedKeys, form, formErr)) {
                setJsonErrorResponse(res, 400, "InvalidArguments", formErr);
                return;
            }
            auto itTarget = form.find("targetCategoryId");
            auto itBooks = form.find("expectedBookCount");
            auto itCopies = form.find("expectedCopyCount");
            if (itTarget == form.end() || itBooks == form.end() ||
                itCopies == form.end()) {
                setJsonErrorResponse(
                    res, 400, "InvalidArguments",
                    "删除分类必须完整提交 targetCategoryId、expectedBookCount 与 expectedCopyCount。");
                return;
            }
            DeleteCategoryInput input;
            input.expectedGeneration = expectedGen;
            input.categoryId = categoryId;
            if (!parseStrictSignedInt(itTarget->second, input.targetCategoryId) ||
                input.targetCategoryId < 0 ||
                !parseStrictNonNegativeSize(itBooks->second,
                                            input.expectedBookCount) ||
                !parseStrictNonNegativeSize(itCopies->second,
                                            input.expectedCopyCount)) {
                setJsonErrorResponse(res, 400, "InvalidArguments",
                                     "目标分类编号或影响数量参数格式无效。");
                return;
            }
            const HttpQueryResult result =
                managementService.deleteCategory(input);
            setJsonResponse(res, result.statusCode, result.body);
        });

    server.Post(
        R"(/api/books/([^/]+)/update)",
        [&managementService, &config](const httplib::Request& req,
                                      httplib::Response& res) {
            std::string expectedGen;
            if (!validateWriteRequestBoundary(req, config, res, expectedGen)) {
                return;
            }
            int bookId = 0;
            if (!parseStrictPositiveInt(req.matches[1].str(), bookId)) {
                setJsonErrorResponse(
                    res, 400, "InvalidArguments",
                    "书籍编号必须是严格正整数，收到：" + req.matches[1].str());
                return;
            }
            static const std::unordered_set<std::string> kAllowedKeys{
                "title",         "author",         "isbn",
                "categoryId",    "expectedTitle",  "expectedAuthor",
                "expectedIsbn",  "expectedCategoryId"};
            httplib::Params form;
            std::string formErr;
            if (!parseStrictFormBody(req.body, kAllowedKeys, form, formErr)) {
                setJsonErrorResponse(res, 400, "InvalidArguments", formErr);
                return;
            }
            auto itTitle = form.find("title");
            auto itAuthor = form.find("author");
            auto itIsbn = form.find("isbn");
            auto itCat = form.find("categoryId");
            auto itExpTitle = form.find("expectedTitle");
            auto itExpAuthor = form.find("expectedAuthor");
            auto itExpIsbn = form.find("expectedIsbn");
            auto itExpCat = form.find("expectedCategoryId");
            if (itTitle == form.end() || itAuthor == form.end() ||
                itIsbn == form.end() || itCat == form.end() ||
                itExpTitle == form.end() || itExpAuthor == form.end() ||
                itExpIsbn == form.end() || itExpCat == form.end()) {
                setJsonErrorResponse(
                    res, 400, "InvalidArguments",
                    "修改书目必须完整提交新资料字段与 expected* 确认快照。");
                return;
            }
            UpdateBookInput input;
            input.expectedGeneration = expectedGen;
            input.bookId = bookId;
            input.title = itTitle->second;
            input.author = itAuthor->second;
            input.isbn = itIsbn->second;
            input.expectedTitle = itExpTitle->second;
            input.expectedAuthor = itExpAuthor->second;
            input.expectedIsbn = itExpIsbn->second;
            if (!parseStrictSignedInt(itCat->second, input.categoryId) ||
                !parseStrictSignedInt(itExpCat->second,
                                      input.expectedCategoryId)) {
                setJsonErrorResponse(res, 400, "InvalidArguments",
                                     "分类编号必须是合法整数。");
                return;
            }
            const HttpQueryResult result = managementService.updateBook(input);
            setJsonResponse(res, result.statusCode, result.body);
        });

    server.Post(
        R"(/api/books/([^/]+)/cover)",
        [&coverService, &config](const httplib::Request& req,
                                 httplib::Response& res) {
            std::string expectedGen;
            if (!validateWriteRequestBoundary(req, config, res, expectedGen,
                                              1800000)) {
                return;
            }
            int bookId = 0;
            if (!parseStrictPositiveInt(req.matches[1].str(), bookId)) {
                setJsonErrorResponse(
                    res, 400, "InvalidArguments",
                    "书籍编号必须是严格正整数，收到：" + req.matches[1].str());
                return;
            }
            static const std::unordered_set<std::string> kAllowedKeys{
                "mode", "presetId", "imageBase64"};
            httplib::Params form;
            std::string formErr;
            if (!parseStrictFormBody(req.body, kAllowedKeys, form, formErr)) {
                setJsonErrorResponse(res, 400, "InvalidArguments", formErr);
                return;
            }
            auto itMode = form.find("mode");
            if (itMode == form.end()) {
                setJsonErrorResponse(res, 400, "InvalidArguments",
                                     "缺少封面模式字段 mode。");
                return;
            }
            SetBookCoverInput input;
            input.expectedGeneration = expectedGen;
            input.bookId = bookId;
            input.mode = itMode->second;
            auto itPreset = form.find("presetId");
            if (itPreset != form.end()) {
                input.presetId = itPreset->second;
            }
            auto itImg = form.find("imageBase64");
            if (itImg != form.end()) {
                input.imageBase64 = itImg->second;
            }
            const HttpQueryResult result = coverService.setBookCover(input);
            setJsonResponse(res, result.statusCode, result.body);
        });

    server.Post(
        R"(/api/copies/([^/]+)/update)",
        [&managementService, &config](const httplib::Request& req,
                                      httplib::Response& res) {
            std::string expectedGen;
            if (!validateWriteRequestBoundary(req, config, res, expectedGen)) {
                return;
            }
            int copyId = 0;
            if (!parseStrictPositiveInt(req.matches[1].str(), copyId)) {
                setJsonErrorResponse(
                    res, 400, "InvalidArguments",
                    "馆藏编号必须是严格正整数，收到：" + req.matches[1].str());
                return;
            }
            static const std::unordered_set<std::string> kAllowedKeys{
                "receivedOn", "location", "expectedReceivedOn",
                "expectedLocation"};
            httplib::Params form;
            std::string formErr;
            if (!parseStrictFormBody(req.body, kAllowedKeys, form, formErr)) {
                setJsonErrorResponse(res, 400, "InvalidArguments", formErr);
                return;
            }
            auto itDate = form.find("receivedOn");
            auto itLoc = form.find("location");
            auto itExpDate = form.find("expectedReceivedOn");
            auto itExpLoc = form.find("expectedLocation");
            if (itDate == form.end() || itLoc == form.end() ||
                itExpDate == form.end() || itExpLoc == form.end()) {
                setJsonErrorResponse(
                    res, 400, "InvalidArguments",
                    "修改馆藏必须同时提交 receivedOn、location 与 expected* 字段。");
                return;
            }
            UpdateCopyInput input;
            input.expectedGeneration = expectedGen;
            input.copyId = copyId;
            input.rawReceivedOn = itDate->second;
            input.location = itLoc->second;
            input.expectedRawReceivedOn = itExpDate->second;
            input.expectedLocation = itExpLoc->second;
            const HttpQueryResult result = managementService.updateCopy(input);
            setJsonResponse(res, result.statusCode, result.body);
        });

    server.Post(
        R"(/api/copies/([^/]+)/status)",
        [&managementService, &config](const httplib::Request& req,
                                      httplib::Response& res) {
            std::string expectedGen;
            if (!validateWriteRequestBoundary(req, config, res, expectedGen)) {
                return;
            }
            int copyId = 0;
            if (!parseStrictPositiveInt(req.matches[1].str(), copyId)) {
                setJsonErrorResponse(
                    res, 400, "InvalidArguments",
                    "馆藏编号必须是严格正整数，收到：" + req.matches[1].str());
                return;
            }
            static const std::unordered_set<std::string> kAllowedKeys{
                "withdrawn", "expectedWithdrawn"};
            httplib::Params form;
            std::string formErr;
            if (!parseStrictFormBody(req.body, kAllowedKeys, form, formErr)) {
                setJsonErrorResponse(res, 400, "InvalidArguments", formErr);
                return;
            }
            auto itW = form.find("withdrawn");
            auto itExpW = form.find("expectedWithdrawn");
            if (itW == form.end() || itExpW == form.end()) {
                setJsonErrorResponse(
                    res, 400, "InvalidArguments",
                    "馆藏上下架必须同时提交 withdrawn 与 expectedWithdrawn。");
                return;
            }
            SetCopyWithdrawnInput input;
            input.expectedGeneration = expectedGen;
            input.copyId = copyId;
            if (!parseStrictBinaryFlag(itW->second, input.withdrawn) ||
                !parseStrictBinaryFlag(itExpW->second, input.expectedWithdrawn)) {
                setJsonErrorResponse(res, 400, "InvalidArguments",
                                     "withdrawn 与 expectedWithdrawn 仅允许 0 或 1。");
                return;
            }
            const HttpQueryResult result =
                managementService.setCopyWithdrawn(input);
            setJsonResponse(res, result.statusCode, result.body);
        });

    server.Post(
        R"(/api/readers/([^/]+)/rename)",
        [&managementService, &config](const httplib::Request& req,
                                      httplib::Response& res) {
            std::string expectedGen;
            if (!validateWriteRequestBoundary(req, config, res, expectedGen)) {
                return;
            }
            int readerId = 0;
            if (!parseStrictPositiveInt(req.matches[1].str(), readerId)) {
                setJsonErrorResponse(
                    res, 400, "InvalidArguments",
                    "读者编号必须是严格正整数，收到：" + req.matches[1].str());
                return;
            }
            static const std::unordered_set<std::string> kAllowedKeys{
                "name", "expectedName"};
            httplib::Params form;
            std::string formErr;
            if (!parseStrictFormBody(req.body, kAllowedKeys, form, formErr)) {
                setJsonErrorResponse(res, 400, "InvalidArguments", formErr);
                return;
            }
            auto itName = form.find("name");
            auto itExp = form.find("expectedName");
            if (itName == form.end() || itExp == form.end()) {
                setJsonErrorResponse(
                    res, 400, "InvalidArguments",
                    "读者改名必须同时提交 name 与 expectedName。");
                return;
            }
            RenameReaderInput input;
            input.expectedGeneration = expectedGen;
            input.readerId = readerId;
            input.name = itName->second;
            input.expectedName = itExp->second;
            const HttpQueryResult result = managementService.renameReader(input);
            setJsonResponse(res, result.statusCode, result.body);
        });

    server.Post(
        R"(/api/readers/([^/]+)/status)",
        [&managementService, &config](const httplib::Request& req,
                                      httplib::Response& res) {
            std::string expectedGen;
            if (!validateWriteRequestBoundary(req, config, res, expectedGen)) {
                return;
            }
            int readerId = 0;
            if (!parseStrictPositiveInt(req.matches[1].str(), readerId)) {
                setJsonErrorResponse(
                    res, 400, "InvalidArguments",
                    "读者编号必须是严格正整数，收到：" + req.matches[1].str());
                return;
            }
            static const std::unordered_set<std::string> kAllowedKeys{
                "enabled", "expectedEnabled"};
            httplib::Params form;
            std::string formErr;
            if (!parseStrictFormBody(req.body, kAllowedKeys, form, formErr)) {
                setJsonErrorResponse(res, 400, "InvalidArguments", formErr);
                return;
            }
            auto itEn = form.find("enabled");
            auto itExp = form.find("expectedEnabled");
            if (itEn == form.end() || itExp == form.end()) {
                setJsonErrorResponse(
                    res, 400, "InvalidArguments",
                    "读者启停必须同时提交 enabled 与 expectedEnabled。");
                return;
            }
            SetReaderEnabledInput input;
            input.expectedGeneration = expectedGen;
            input.readerId = readerId;
            if (!parseStrictBinaryFlag(itEn->second, input.enabled) ||
                !parseStrictBinaryFlag(itExp->second, input.expectedEnabled)) {
                setJsonErrorResponse(res, 400, "InvalidArguments",
                                     "enabled 与 expectedEnabled 仅允许 0 或 1。");
                return;
            }
            const HttpQueryResult result =
                managementService.setReaderEnabled(input);
            setJsonResponse(res, result.statusCode, result.body);
        });

    server.Get("/api/backups",
               [&backupService](const httplib::Request& req,
                                httplib::Response& res) {
                   if (!req.params.empty()) {
                       setJsonErrorResponse(
                           res, 400, "InvalidArguments",
                           "备份列表接口不接受多余查询参数。");
                       return;
                   }
                   const HttpQueryResult result = backupService.listBackups();
                   setJsonResponse(res, result.statusCode, result.body);
               });

    server.Post("/api/backups",
                [&backupService, &config](const httplib::Request& req,
                                          httplib::Response& res) {
                    std::string expectedGen;
                    if (!validateWriteRequestBoundary(req, config, res,
                                                      expectedGen)) {
                        return;
                    }
                    static const std::unordered_set<std::string> kAllowedKeys{};
                    httplib::Params form;
                    std::string formErr;
                    if (!parseStrictFormBody(req.body, kAllowedKeys, form,
                                             formErr)) {
                        setJsonErrorResponse(res, 400, "InvalidArguments",
                                             formErr);
                        return;
                    }
                    const HttpQueryResult result =
                        backupService.createBackup(expectedGen);
                    setJsonResponse(res, result.statusCode, result.body);
                });

    server.Get(R"(/api/backups/([^/]+)/preview)",
               [&backupService](const httplib::Request& req,
                                httplib::Response& res) {
                   if (!req.params.empty()) {
                       setJsonErrorResponse(
                           res, 400, "InvalidArguments",
                           "恢复预览接口不接受多余查询参数。");
                       return;
                   }
                   const HttpQueryResult result =
                       backupService.previewRestore(req.matches[1].str());
                   setJsonResponse(res, result.statusCode, result.body);
               });

    server.Post(
        R"(/api/backups/([^/]+)/restore)",
        [&backupService, &config](const httplib::Request& req,
                                  httplib::Response& res) {
            std::string expectedGen;
            if (!validateWriteRequestBoundary(req, config, res, expectedGen)) {
                return;
            }
            static const std::unordered_set<std::string> kAllowedKeys{
                "expectedAsOf", "expectedBackupSha256",
                "expectedCurrentState", "expectedCurrentSha256"};
            httplib::Params form;
            std::string formErr;
            if (!parseStrictFormBody(req.body, kAllowedKeys, form, formErr)) {
                setJsonErrorResponse(res, 400, "InvalidArguments", formErr);
                return;
            }
            auto itAsOf = form.find("expectedAsOf");
            auto itBackupSha = form.find("expectedBackupSha256");
            auto itCurState = form.find("expectedCurrentState");
            auto itCurSha = form.find("expectedCurrentSha256");
            if (itAsOf == form.end() || itBackupSha == form.end() ||
                itCurState == form.end() || itCurSha == form.end()) {
                setJsonErrorResponse(
                    res, 400, "InvalidArguments",
                    "受控恢复必须完整提交 expectedAsOf、expectedBackupSha256、expectedCurrentState 与 expectedCurrentSha256。");
                return;
            }
            RestoreBackupInput input;
            input.expectedGeneration = expectedGen;
            input.backupId = req.matches[1].str();
            if (!date_util::tryParse(itAsOf->second, input.expectedAsOf)) {
                setJsonErrorResponse(
                    res, 400, "InvalidArguments",
                    "expectedAsOf 日期格式无效：" + itAsOf->second);
                return;
            }
            input.expectedBackupSha256 = itBackupSha->second;
            input.expectedCurrentState = itCurState->second;
            input.expectedCurrentSha256 = itCurSha->second;
            const HttpQueryResult result = backupService.restoreBackup(input);
            setJsonResponse(res, result.statusCode, result.body);
        });

    // 未知的 /api/* GET 路径与所有错误响应：保证 /api/* 始终返回 JSON 错误，不返回 HTML。
    server.Get(R"(/api/.*)",
               [](const httplib::Request& req, httplib::Response& res) {
                   setJsonErrorResponse(res, 404, "NotFound",
                                        "未知的接口路径：" + req.path);
               });

    server.set_error_handler(
        [](const httplib::Request& req, httplib::Response& res) {
            if (!res.body.empty()) {
                return;
            }
            if (isApiPath(req.path)) {
                if (req.method != "GET" && req.method != "HEAD") {
                    setJsonErrorResponse(
                        res, 405, "MethodNotAllowed",
                        "不支持对该接口执行 " + req.method + " 请求。");
                    return;
                }
                setJsonErrorResponse(res, 404, "NotFound",
                                     "未知的接口路径：" + req.path);
                return;
            }
            res.set_content("Not Found", "text/plain; charset=utf-8");
        });

    if (!server.is_valid()) {
        error = "HTTP 路由注册无效，服务未能初始化。";
        return 1;
    }

    if (!server.bind_to_port(config.host, config.port)) {
        error = "端口绑定失败，无法独占监听 " + config.host + ":" +
                std::to_string(config.port) + "（端口可能已被占用）。";
        return 1;
    }

    {
        std::lock_guard<std::mutex> lock(gServerControlMutex);
        gActiveServer.store(&server);
    }
    std::signal(SIGINT, handleStopSignal);
    std::signal(SIGTERM, handleStopSignal);
#ifdef _WIN32
    SetConsoleCtrlHandler(handleConsoleCtrl, TRUE);
#endif

    std::cout << "READY http://" << config.host << ":" << config.port << "/"
              << std::endl;

    if (onBound) {
        onBound();
    }

    const bool ok = server.listen_after_bind();

#ifdef _WIN32
    SetConsoleCtrlHandler(handleConsoleCtrl, FALSE);
#endif
    std::signal(SIGINT, SIG_DFL);
    std::signal(SIGTERM, SIG_DFL);
    {
        std::lock_guard<std::mutex> lock(gServerControlMutex);
        gActiveServer.store(nullptr);
    }

    if (!ok) {
        error = "HTTP 服务监听过程中异常退出。";
        return 1;
    }
    return 0;
}

}  // namespace web
