#include "web/library_repository.h"

#include <chrono>
#include <cstdio>
#include <ctime>
#include <random>
#include <utility>

#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#endif

#include "model/library.h"
#include "query/book_catalog_json.h"
#include "storage/library_store.h"
#include "util/text.h"

namespace web {

namespace {

std::string buildStartupGenerationPrefix() {
    std::random_device rd;
    const std::uint64_t r1 = static_cast<std::uint64_t>(rd());
    const std::uint64_t r2 = static_cast<std::uint64_t>(rd());
    const auto ticks = static_cast<std::uint64_t>(
        std::chrono::steady_clock::now().time_since_epoch().count());
    std::uint64_t pid = 0;
#ifdef _WIN32
    pid = static_cast<std::uint64_t>(GetCurrentProcessId());
#endif
    const std::uint64_t mixed =
        ((r1 << 32) ^ r2) ^ (ticks * 0x9e3779b97f4a7c15ULL) ^ (pid << 17);
    char buf[32];
    std::snprintf(buf, sizeof(buf), "g%016llx",
                  static_cast<unsigned long long>(mixed ? mixed : 1ULL));
    return std::string(buf);
}

}  // namespace

date_util::Date currentLocalDate() {
    const std::time_t now = std::time(nullptr);
    std::tm local{};
#ifdef _WIN32
    localtime_s(&local, &now);
#else
    localtime_r(&now, &local);
#endif
    date_util::Date date{};
    date.year = local.tm_year + 1900;
    date.month = local.tm_mon + 1;
    date.day = local.tm_mday;
    return date;
}

std::string currentLocalDateString() {
    return date_util::format(currentLocalDate());
}

bool validateSingleLineField(const std::string& rawValue,
                             const char* errorCode,
                             const char* fieldLabel,
                             HttpQueryResult& errOut) {
    const std::string trimmed = text::trim(rawValue);
    if (trimmed.find('\n') != std::string::npos ||
        trimmed.find('\r') != std::string::npos) {
        errOut.statusCode = 400;
        errOut.body = query::json::serializeError(
            errorCode,
            std::string(fieldLabel) + "必须是单行文本，不能包含换行符（CR/LF）。");
        return false;
    }
    return true;
}

LibraryRepository::LibraryRepository(std::filesystem::path dataPath)
    : LibraryRepository(std::move(dataPath), &currentLocalDate) {}

LibraryRepository::LibraryRepository(std::filesystem::path dataPath,
                                     DateProvider dateProvider)
    : dataPath_(std::move(dataPath)),
      dateProvider_(dateProvider ? std::move(dateProvider) : &currentLocalDate),
      generationPrefix_(buildStartupGenerationPrefix()) {}

date_util::Date LibraryRepository::currentDate() const {
    return dateProvider_();
}

std::string LibraryRepository::currentGenerationUnlocked() const {
    return generationPrefix_ + "-" + std::to_string(generationCounter_);
}

std::string LibraryRepository::rotateGenerationUnlocked() {
    ++generationCounter_;
    return currentGenerationUnlocked();
}

std::string LibraryRepository::currentGeneration() const {
    std::lock_guard<std::mutex> lock(mutex_);
    return currentGenerationUnlocked();
}

bool LibraryRepository::checkGenerationUnlocked(
    const std::optional<std::string>& expectedGeneration,
    HttpQueryResult& errOut) const {
    if (!expectedGeneration.has_value()) {
        return true;
    }
    const std::string actual = currentGenerationUnlocked();
    if (expectedGeneration->empty() || *expectedGeneration != actual) {
        errOut.statusCode = 409;
        errOut.body = query::json::serializeError(
            "StaleGeneration",
            "页面数据上下文已过期（后台可能已执行数据恢复或已重新启动），"
            "已拦截本次写入，请刷新页面并重新选择操作。");
        return false;
    }
    return true;
}

bool LibraryRepository::loadFreshLibrary(Library& target,
                                         bool allowMissingCreate,
                                         bool& fileMissingOut,
                                         HttpQueryResult& errOut) const {
    fileMissingOut = false;
    const storage::LoadOutcome outcome = storage::load_library(dataPath_, target);
    if (outcome.ok) {
        return true;
    }

    if (outcome.fileMissing) {
        fileMissingOut = true;
        if (allowMissingCreate) {
            return true;
        }
        errOut.statusCode = 503;
        errOut.body = query::json::serializeError(
            "FileNotFound",
            "数据文件不存在：" + storage::path_to_utf8(dataPath_));
        return false;
    }

    // 文件存在但损坏／不可读：即便带有 createIfMissing 也绝不允许按空库覆盖。
    errOut.statusCode = 503;
    errOut.body = query::json::serializeError(
        "InvalidDataFile",
        outcome.error.empty() ? "数据文件读取或校验失败。" : outcome.error);
    return false;
}

HttpQueryResult LibraryRepository::read(
    const std::function<HttpQueryResult(const Library&,
                                        const date_util::Date&)>& readerFn)
    const {
    std::lock_guard<std::mutex> lock(mutex_);
    Library tempLibrary;
    bool fileMissing = false;
    HttpQueryResult err;
    if (!loadFreshLibrary(tempLibrary, false, fileMissing, err)) {
        return err;
    }
    const date_util::Date today = currentDate();
    return readerFn(tempLibrary, today);
}

HttpQueryResult LibraryRepository::write(
    bool allowMissingCreate,
    const std::function<WriteDecision(Library& lib,
                                      const date_util::Date& today,
                                      bool createdLibrary,
                                      HttpQueryResult& errOut)>& mutateFn,
    const std::function<HttpQueryResult(const Library& savedLib,
                                        const date_util::Date& today,
                                        bool createdLibrary)>& serializeFn,
    const std::optional<std::string>& expectedGeneration) {
    std::lock_guard<std::mutex> lock(mutex_);
    HttpQueryResult err;
    if (!checkGenerationUnlocked(expectedGeneration, err)) {
        return err;
    }
    Library tempLibrary;
    bool createdLibrary = false;
    if (!loadFreshLibrary(tempLibrary, allowMissingCreate, createdLibrary, err)) {
        return err;
    }

    // 获得事务互斥锁并完成加载后统一取一次后台日期，用于确认校验与核心业务写盘。
    const date_util::Date today = currentDate();
    const WriteDecision decision =
        mutateFn(tempLibrary, today, createdLibrary, err);
    if (decision == WriteDecision::Abort) {
        return err;
    }

    if (decision == WriteDecision::Commit) {
        std::string saveError;
        if (!storage::save_library(dataPath_, tempLibrary, saveError)) {
            return HttpQueryResult{
                500, query::json::serializeError(
                         "SaveFailed",
                         saveError.empty() ? "保存数据文件失败。" : saveError)};
        }
    }

    return serializeFn(tempLibrary, today,
                       decision == WriteDecision::Commit && createdLibrary);
}

HttpQueryResult LibraryRepository::runExclusive(
    const std::optional<std::string>& expectedGeneration,
    const std::function<HttpQueryResult(
        const std::filesystem::path& dataPath,
        const date_util::Date& today,
        const std::string& currentGeneration,
        const std::function<std::string()>& rotateGenerationFn)>& fn) {
    std::lock_guard<std::mutex> lock(mutex_);
    HttpQueryResult err;
    if (!checkGenerationUnlocked(expectedGeneration, err)) {
        return err;
    }
    const date_util::Date today = currentDate();
    const std::string currentGen = currentGenerationUnlocked();
    auto rotateFn = [this]() { return rotateGenerationUnlocked(); };
    return fn(dataPath_, today, currentGen, rotateFn);
}

}  // namespace web
