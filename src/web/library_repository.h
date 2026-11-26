#pragma once

#include <cstdint>
#include <filesystem>
#include <functional>
#include <mutex>
#include <optional>
#include <string>

#include "util/date.h"

class Library;

namespace web {

struct HttpQueryResult {
    int statusCode = 200;
    std::string body;
};

enum class WriteDecision {
    Commit,
    NoChange,
    Abort,
};

// 获取本机当前系统日期与 YYYY-MM-DD 文本（默认日期提供者；正式入口不提供伪造日期参数）。
date_util::Date currentLocalDate();
std::string currentLocalDateString();

// 现有持久化格式按物理行存储：先裁剪首尾普通／全角空白（与既有规则一致），
// 再拒绝内部仍残留 CR/LF 的多行文本；普通反斜杠+n ("\\n") 原样保留不受影响。
bool validateSingleLineField(const std::string& rawValue,
                             const char* errorCode,
                             const char* fieldLabel,
                             HttpQueryResult& errOut);

// 唯一的数据文件访问与事务协调对象：收敛数据文件路径、进程内互斥锁与当前日期提供器，
// 由图书、馆藏、读者、借还、续借等应用服务共享同一实例。
// 每次读／写均在获得互斥锁后加载全新局部 Library 并取得当次操作日期：
// 只读操作绝不写盘；写操作仅在明确变更后经 storage::save_library 原子替换成功再返回，失败则丢弃。
class LibraryRepository {
public:
    using DateProvider = std::function<date_util::Date()>;

    explicit LibraryRepository(std::filesystem::path dataPath);
    LibraryRepository(std::filesystem::path dataPath, DateProvider dateProvider);

    const std::filesystem::path& dataPath() const noexcept { return dataPath_; }
    date_util::Date currentDate() const;
    std::string currentGeneration() const;

    HttpQueryResult read(
        const std::function<HttpQueryResult(const Library&,
                                            const date_util::Date&)>& readerFn)
        const;

    HttpQueryResult write(
        bool allowMissingCreate,
        const std::function<WriteDecision(Library& lib,
                                          const date_util::Date& today,
                                          bool createdLibrary,
                                          HttpQueryResult& errOut)>& mutateFn,
        const std::function<HttpQueryResult(const Library& savedLib,
                                            const date_util::Date& today,
                                            bool createdLibrary)>& serializeFn,
        const std::optional<std::string>& expectedGeneration = std::nullopt);

    // 在同一把仓库互斥锁下执行受控底层事务（用于原始字节备份、预览对比与受控恢复）。
    // 若传入 expectedGeneration，则在持锁后立刻核对；成功替换后再调用 rotateGenerationFn 更新代际。
    HttpQueryResult runExclusive(
        const std::optional<std::string>& expectedGeneration,
        const std::function<HttpQueryResult(
            const std::filesystem::path& dataPath,
            const date_util::Date& today,
            const std::string& currentGeneration,
            const std::function<std::string()>& rotateGenerationFn)>& fn);

private:
    std::string currentGenerationUnlocked() const;
    std::string rotateGenerationUnlocked();
    bool checkGenerationUnlocked(
        const std::optional<std::string>& expectedGeneration,
        HttpQueryResult& errOut) const;

    bool loadFreshLibrary(::Library& target,
                          bool allowMissingCreate,
                          bool& fileMissingOut,
                          HttpQueryResult& errOut) const;

    std::filesystem::path dataPath_;
    DateProvider dateProvider_;
    std::string generationPrefix_;
    std::uint64_t generationCounter_ = 1;
    mutable std::mutex mutex_;
};

}  // namespace web
