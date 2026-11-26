#pragma once

#include <optional>
#include <string>

#include "storage/library_store.h"
#include "util/date.h"
#include "web/library_repository.h"

namespace web {

struct RestoreBackupInput {
    std::string backupId;
    date_util::Date expectedAsOf{};
    std::string expectedBackupSha256;
    std::string expectedCurrentState;   // "Valid" | "Invalid" | "Missing"
    std::string expectedCurrentSha256;  // "MISSING" 或 64 位小写 hex
    std::optional<std::string> expectedGeneration;
    // 仅供 C++ 单元测试注入最后替换阶段失败（HTTP 路由绝不传此字段）。
    storage::SaveFailurePoint saveFailurePoint = storage::SaveFailurePoint::None;
};

// 手动备份与受控恢复服务：共享同一 LibraryRepository 互斥锁；
// 备份对当前有效库作字节一致拷贝而不迁移原文件；恢复前强制校验备份、当前库摘要与写保护副本，
// 且仅在最终原子替换成功后才更新当前进程的 generation 标识。
class BackupService {
public:
    explicit BackupService(LibraryRepository& repository);

    static bool isValidBackupId(const std::string& backupId) noexcept;

    HttpQueryResult listBackups();
    HttpQueryResult createBackup(
        const std::optional<std::string>& expectedGeneration);
    HttpQueryResult previewRestore(const std::string& backupId);
    HttpQueryResult restoreBackup(const RestoreBackupInput& input);

private:
    LibraryRepository& repository_;
};

}  // namespace web
