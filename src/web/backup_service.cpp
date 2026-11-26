#include "web/backup_service.h"

#include <algorithm>
#include <chrono>
#include <cstdio>
#include <ctime>
#include <filesystem>
#include <sstream>
#include <string>
#include <system_error>
#include <vector>

#include "query/book_catalog_json.h"
#include "storage/library_store.h"

namespace web {

namespace {

constexpr const char* kBackupExtension = ".libbak";

std::filesystem::path resolveBackupDir(const std::filesystem::path& dataPath) {
    const std::filesystem::path parent = dataPath.parent_path();
    return parent.empty() ? std::filesystem::path("backups")
                          : (parent / "backups");
}

bool resolveSafeBackupFile(const std::filesystem::path& backupsDir,
                           const std::string& backupId,
                           std::filesystem::path& fileOut) {
    fileOut.clear();
    if (!BackupService::isValidBackupId(backupId)) {
        return false;
    }
    const std::filesystem::path dirNorm = backupsDir.lexically_normal();
    const std::filesystem::path candidate =
        (dirNorm / (backupId + kBackupExtension)).lexically_normal();
    if (candidate.parent_path() != dirNorm ||
        candidate.extension() != kBackupExtension ||
        candidate.stem().string() != backupId) {
        return false;
    }
    fileOut = candidate;
    return true;
}

std::string formatFileTimeLocal(const std::filesystem::path& p) {
    std::error_code ec;
    const auto ftime = std::filesystem::last_write_time(p, ec);
    if (ec) {
        return "";
    }
    const auto sysNow = std::chrono::system_clock::now();
    const auto fileNow = std::filesystem::file_time_type::clock::now();
    const auto sysTime = std::chrono::system_clock::to_time_t(
        std::chrono::time_point_cast<std::chrono::system_clock::duration>(
            sysNow + (ftime - fileNow)));
    std::tm local{};
#ifdef _WIN32
    localtime_s(&local, &sysTime);
#else
    localtime_r(&sysTime, &local);
#endif
    char buf[32];
    std::snprintf(buf, sizeof(buf), "%04d-%02d-%02d %02d:%02d:%02d",
                  local.tm_year + 1900, local.tm_mon + 1, local.tm_mday,
                  local.tm_hour, local.tm_min, local.tm_sec);
    return std::string(buf);
}

std::string generateUniqueBackupId(const std::filesystem::path& backupsDir,
                                   const char* prefix) {
    const std::time_t now = std::time(nullptr);
    std::tm local{};
#ifdef _WIN32
    localtime_s(&local, &now);
#else
    localtime_r(&now, &local);
#endif
    char stamp[32];
    std::snprintf(stamp, sizeof(stamp), "%04d%02d%02d-%02d%02d%02d",
                  local.tm_year + 1900, local.tm_mon + 1, local.tm_mday,
                  local.tm_hour, local.tm_min, local.tm_sec);

    for (unsigned int seq = 1; seq < 100000; ++seq) {
        char seqBuf[16];
        std::snprintf(seqBuf, sizeof(seqBuf), "%03u", seq);
        const std::string candidateId =
            std::string(prefix) + "-" + stamp + "-" + seqBuf;
        const std::filesystem::path target =
            backupsDir / (candidateId + kBackupExtension);
        std::filesystem::path tempTarget = target;
        tempTarget += ".tmp";
        std::error_code ec1;
        std::error_code ec2;
        if (!std::filesystem::exists(target, ec1) && !ec1 &&
            !std::filesystem::exists(tempTarget, ec2) && !ec2) {
            return candidateId;
        }
    }
    return "";
}

std::size_t countActiveLoans(const Library& lib) {
    std::size_t active = 0;
    for (const Loan& loan : lib.loans()) {
        if (!loan.returnedOn.has_value()) {
            ++active;
        }
    }
    return active;
}

void appendLibraryCountsJson(std::ostringstream& out, const Library& lib) {
    out << "{\"categories\":" << lib.categories().size()
        << ",\"books\":" << lib.books().size()
        << ",\"copies\":" << lib.copies().size()
        << ",\"readers\":" << lib.readers().size()
        << ",\"loans\":" << lib.loans().size()
        << ",\"activeLoans\":" << countActiveLoans(lib)
        << ",\"payments\":" << lib.payments().size() << '}';
}

struct BackupItemInfo {
    std::string id;
    std::string fileName;
    std::string kind;
    std::string createdAt;
    std::size_t sizeBytes = 0;
    std::string sha256;
    bool valid = false;
    bool restorable = false;
    int formatVersion = 0;
    std::size_t categories = 0;
    std::size_t books = 0;
    std::size_t copies = 0;
    std::size_t readers = 0;
    std::size_t loans = 0;
    std::size_t activeLoans = 0;
    std::size_t payments = 0;
    std::string errorMessage;
};

BackupItemInfo inspectBackupEntry(const std::string& id,
                                  const std::filesystem::path& filePath) {
    BackupItemInfo info;
    info.id = id;
    info.fileName = filePath.filename().u8string();
    info.kind = (id.rfind("pre-restore-", 0) == 0) ? "preRestore" : "manual";
    info.createdAt = formatFileTimeLocal(filePath);

    const storage::FileInspectOutcome inspected =
        storage::inspect_library_file(filePath);
    info.sizeBytes = inspected.sizeBytes;
    info.sha256 = inspected.sha256;
    info.formatVersion = inspected.formatVersion;
    info.valid = inspected.ok;
    info.restorable = inspected.ok;
    if (inspected.ok) {
        info.categories = inspected.library.categories().size();
        info.books = inspected.library.books().size();
        info.copies = inspected.library.copies().size();
        info.readers = inspected.library.readers().size();
        info.loans = inspected.library.loans().size();
        info.activeLoans = countActiveLoans(inspected.library);
        info.payments = inspected.library.payments().size();
    } else {
        info.errorMessage =
            (info.kind == "preRestore")
                ? ("恢复前原文件（未通过校验，不可用于恢复）：" + inspected.error)
                : (inspected.error.empty() ? "备份文件损坏或未通过校验。"
                                           : inspected.error);
    }
    return info;
}

void appendBackupItemJson(std::ostringstream& out, const BackupItemInfo& item) {
    out << "{\"id\":" << query::json::quoteString(item.id)
        << ",\"fileName\":" << query::json::quoteString(item.fileName)
        << ",\"kind\":" << query::json::quoteString(item.kind)
        << ",\"createdAt\":" << query::json::quoteString(item.createdAt)
        << ",\"sizeBytes\":" << item.sizeBytes
        << ",\"sha256\":" << query::json::quoteString(item.sha256)
        << ",\"valid\":" << (item.valid ? "true" : "false")
        << ",\"restorable\":" << (item.restorable ? "true" : "false")
        << ",\"formatVersion\":";
    if (item.formatVersion > 0) {
        out << item.formatVersion;
    } else {
        out << "null";
    }
    out << ",\"summary\":";
    if (item.valid) {
        out << "{\"categories\":" << item.categories
            << ",\"books\":" << item.books
            << ",\"copies\":" << item.copies
            << ",\"readers\":" << item.readers
            << ",\"loans\":" << item.loans
            << ",\"activeLoans\":" << item.activeLoans
            << ",\"payments\":" << item.payments << '}';
    } else {
        out << "null";
    }
    out << ",\"errorMessage\":" << query::json::quoteString(item.errorMessage)
        << '}';
}

void appendCurrentFileSnapshotJson(std::ostringstream& out,
                                   const storage::FileInspectOutcome& cur,
                                   std::string& stateOut,
                                   std::string& shaOut) {
    if (!cur.exists) {
        stateOut = "Missing";
        shaOut = "MISSING";
        out << "{\"state\":\"Missing\",\"sha256\":\"MISSING\""
            << ",\"sizeBytes\":0,\"formatVersion\":null,\"summary\":null"
            << ",\"errorMessage\":"
            << query::json::quoteString(
                   cur.error.empty()
                       ? "当前正式数据文件不存在，无原文件可留存，恢复将直接重建。"
                       : cur.error)
            << '}';
        return;
    }
    if (!cur.ok) {
        stateOut = "Invalid";
        shaOut = cur.sha256;
        out << "{\"state\":\"Invalid\",\"sha256\":"
            << query::json::quoteString(cur.sha256)
            << ",\"sizeBytes\":" << cur.sizeBytes
            << ",\"formatVersion\":";
        if (cur.formatVersion > 0) {
            out << cur.formatVersion;
        } else {
            out << "null";
        }
        out << ",\"summary\":null,\"errorMessage\":"
            << query::json::quoteString(
                   cur.error.empty() ? "当前数据文件已损坏，未通过校验。"
                                     : cur.error)
            << '}';
        return;
    }

    stateOut = "Valid";
    shaOut = cur.sha256;
    out << "{\"state\":\"Valid\",\"sha256\":"
        << query::json::quoteString(cur.sha256)
        << ",\"sizeBytes\":" << cur.sizeBytes
        << ",\"formatVersion\":" << cur.formatVersion
        << ",\"summary\":";
    appendLibraryCountsJson(out, cur.library);
    out << ",\"errorMessage\":\"\"}";
}

bool createVerifiedCopyFile(const std::filesystem::path& srcFile,
                            const std::filesystem::path& dstFile,
                            const std::string& expectedSha256,
                            std::string& errorOut) {
    std::string srcBytes;
    std::string srcSha;
    if (!storage::read_raw_file(srcFile, srcBytes, srcSha, errorOut)) {
        return false;
    }
    if (!expectedSha256.empty() && srcSha != expectedSha256) {
        errorOut = "源文件校验摘要在复制过程中发生变化。";
        return false;
    }
    if (!storage::save_raw_bytes_atomic(dstFile, srcBytes, errorOut)) {
        return false;
    }
    std::string verifyBytes;
    std::string verifySha;
    if (!storage::read_raw_file(dstFile, verifyBytes, verifySha, errorOut) ||
        verifyBytes != srcBytes || verifySha != srcSha) {
        std::error_code ignored;
        std::filesystem::remove(dstFile, ignored);
        errorOut = "写入副本后的回读一致性复核失败，已清理未完成副本。";
        return false;
    }
    return true;
}

}  // namespace

BackupService::BackupService(LibraryRepository& repository)
    : repository_(repository) {}

bool BackupService::isValidBackupId(const std::string& backupId) noexcept {
    if (backupId.empty() || backupId.size() > 64) {
        return false;
    }
    for (const char ch : backupId) {
        const bool ok = (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') ||
                        (ch >= '0' && ch <= '9') || ch == '-' || ch == '_';
        if (!ok) {
            return false;
        }
    }
    return true;
}

HttpQueryResult BackupService::listBackups() {
    return repository_.runExclusive(
        std::nullopt,
        [](const std::filesystem::path& dataPath, const date_util::Date& today,
           const std::string& currentGeneration,
           const std::function<std::string()>&) {
            const std::filesystem::path backupsDir = resolveBackupDir(dataPath);
            const storage::FileInspectOutcome currentInspect =
                storage::inspect_library_file(dataPath);

            std::vector<BackupItemInfo> items;
            std::error_code ec;
            if (std::filesystem::exists(backupsDir, ec) &&
                std::filesystem::is_directory(backupsDir, ec)) {
                for (const auto& entry :
                     std::filesystem::directory_iterator(backupsDir, ec)) {
                    if (ec) {
                        break;
                    }
                    std::error_code regEc;
                    if (!entry.is_regular_file(regEc) || regEc) {
                        continue;
                    }
                    const std::filesystem::path p = entry.path();
                    if (p.extension() != kBackupExtension) {
                        continue;
                    }
                    const std::string id = p.stem().string();
                    if (!isValidBackupId(id)) {
                        continue;
                    }
                    items.push_back(inspectBackupEntry(id, p));
                }
            }

            std::sort(items.begin(), items.end(),
                      [](const BackupItemInfo& a, const BackupItemInfo& b) {
                          if (a.createdAt != b.createdAt) {
                              return a.createdAt > b.createdAt;
                          }
                          return a.id > b.id;
                      });

            std::ostringstream out;
            out << "{\"ok\":true,\"asOf\":"
                << query::json::quoteString(date_util::format(today))
                << ",\"generation\":"
                << query::json::quoteString(currentGeneration)
                << ",\"dataPath\":"
                << query::json::quoteString(storage::path_to_utf8(dataPath))
                << ",\"backupDir\":"
                << query::json::quoteString(storage::path_to_utf8(backupsDir))
                << ",\"currentFile\":";
            std::string dummyState;
            std::string dummySha;
            appendCurrentFileSnapshotJson(out, currentInspect, dummyState,
                                          dummySha);
            out << ",\"items\":[";
            for (std::size_t i = 0; i < items.size(); ++i) {
                if (i > 0) out << ',';
                appendBackupItemJson(out, items[i]);
            }
            out << "]}";
            return HttpQueryResult{200, out.str()};
        });
}

HttpQueryResult BackupService::createBackup(
    const std::optional<std::string>& expectedGeneration) {
    return repository_.runExclusive(
        expectedGeneration,
        [](const std::filesystem::path& dataPath, const date_util::Date& today,
           const std::string& currentGeneration,
           const std::function<std::string()>&) {
            const storage::FileInspectOutcome currentInspect =
                storage::inspect_library_file(dataPath);
            if (!currentInspect.exists) {
                return HttpQueryResult{
                    503, query::json::serializeError(
                             "FileNotFound",
                             "当前正式数据文件不存在，无法创建有效备份：" +
                                 storage::path_to_utf8(dataPath))};
            }
            if (!currentInspect.ok) {
                return HttpQueryResult{
                    503, query::json::serializeError(
                             "InvalidDataFile",
                             "当前数据文件未通过校验，拒绝作为常规有效备份保存：" +
                                 currentInspect.error)};
            }

            const std::filesystem::path backupsDir = resolveBackupDir(dataPath);
            std::error_code dirEc;
            std::filesystem::create_directories(backupsDir, dirEc);
            if (dirEc) {
                return HttpQueryResult{
                    500, query::json::serializeError(
                             "BackupFailed",
                             "无法创建备份目录：" +
                                 storage::path_to_utf8(backupsDir))};
            }

            const std::string backupId =
                generateUniqueBackupId(backupsDir, "backup");
            std::filesystem::path backupFile;
            if (!resolveSafeBackupFile(backupsDir, backupId, backupFile)) {
                return HttpQueryResult{
                    500, query::json::serializeError("BackupFailed",
                                                     "无法分配唯一备份标识。")};
            }

            std::string copyErr;
            if (!createVerifiedCopyFile(dataPath, backupFile,
                                        currentInspect.sha256, copyErr)) {
                return HttpQueryResult{
                    500, query::json::serializeError("BackupFailed",
                                                     "备份写入失败：" + copyErr)};
            }

            const BackupItemInfo createdInfo =
                inspectBackupEntry(backupId, backupFile);
            if (!createdInfo.valid) {
                std::error_code ignored;
                std::filesystem::remove(backupFile, ignored);
                return HttpQueryResult{
                    500, query::json::serializeError(
                             "BackupFailed",
                             "备份创建后复核失败，已清理无效产物。")};
            }

            std::ostringstream out;
            out << "{\"ok\":true,\"asOf\":"
                << query::json::quoteString(date_util::format(today))
                << ",\"generation\":"
                << query::json::quoteString(currentGeneration) << ",\"backup\":";
            appendBackupItemJson(out, createdInfo);
            out << '}';
            return HttpQueryResult{201, out.str()};
        });
}

HttpQueryResult BackupService::previewRestore(const std::string& backupId) {
    if (!isValidBackupId(backupId)) {
        return HttpQueryResult{
            400, query::json::serializeError(
                     "InvalidBackupId",
                     "备份标识包含非法字符或越界路径，仅允许字母、数字、- 与 _。")};
    }

    return repository_.runExclusive(
        std::nullopt,
        [&backupId](const std::filesystem::path& dataPath,
                    const date_util::Date& today,
                    const std::string& currentGeneration,
                    const std::function<std::string()>&) {
            const std::filesystem::path backupsDir = resolveBackupDir(dataPath);
            std::filesystem::path backupFile;
            if (!resolveSafeBackupFile(backupsDir, backupId, backupFile)) {
                return HttpQueryResult{
                    400, query::json::serializeError("InvalidBackupId",
                                                     "备份路径校验失败。")};
            }
            std::error_code exEc;
            if (!std::filesystem::exists(backupFile, exEc) || exEc ||
                !std::filesystem::is_regular_file(backupFile, exEc)) {
                return HttpQueryResult{
                    404, query::json::serializeError(
                             "BackupNotFound",
                             "未找到指定的受控备份：" + backupId)};
            }

            const BackupItemInfo info = inspectBackupEntry(backupId, backupFile);
            if (!info.valid) {
                return HttpQueryResult{
                    409, query::json::serializeError(
                             "InvalidBackupFile",
                             "所选备份未通过完整校验，禁止恢复：" +
                                 info.errorMessage)};
            }

            const storage::FileInspectOutcome currentInspect =
                storage::inspect_library_file(dataPath);

            std::ostringstream out;
            out << "{\"ok\":true,\"asOf\":"
                << query::json::quoteString(date_util::format(today))
                << ",\"generation\":"
                << query::json::quoteString(currentGeneration)
                << ",\"dataPath\":"
                << query::json::quoteString(storage::path_to_utf8(dataPath))
                << ",\"backup\":";
            appendBackupItemJson(out, info);
            out << ",\"currentFile\":";
            std::string dummyState;
            std::string dummySha;
            appendCurrentFileSnapshotJson(out, currentInspect, dummyState,
                                          dummySha);
            out << ",\"warningMessage\":"
                << query::json::quoteString(
                       "恢复会整体替换当前业务数据，备份之后的新增、借还和缴费不会保留；"
                       "若当前正式文件存在，系统将在替换前自动留存一份原文件保护副本。")
                << '}';
            return HttpQueryResult{200, out.str()};
        });
}

HttpQueryResult BackupService::restoreBackup(const RestoreBackupInput& input) {
    if (!isValidBackupId(input.backupId)) {
        return HttpQueryResult{
            400, query::json::serializeError(
                     "InvalidBackupId",
                     "备份标识包含非法字符或越界路径，仅允许字母、数字、- 与 _。")};
    }
    if (!date_util::isValid(input.expectedAsOf) ||
        input.expectedBackupSha256.empty() ||
        (input.expectedCurrentState != "Valid" &&
         input.expectedCurrentState != "Invalid" &&
         input.expectedCurrentState != "Missing") ||
        input.expectedCurrentSha256.empty()) {
        return HttpQueryResult{
            400, query::json::serializeError("InvalidArguments",
                                             "受控恢复确认参数不完整或无效。")};
    }

    return repository_.runExclusive(
        input.expectedGeneration,
        [&input](const std::filesystem::path& dataPath,
                 const date_util::Date& today,
                 const std::string& previousGeneration,
                 const std::function<std::string()>& rotateGenerationFn) {
            if (date_util::compare(input.expectedAsOf, today) != 0) {
                return HttpQueryResult{
                    409,
                    query::json::serializeError(
                        "StaleConfirmation",
                        "后台日期已变更为 " + date_util::format(today) +
                            "，请重新预览后再确认恢复。")};
            }

            const std::filesystem::path backupsDir = resolveBackupDir(dataPath);
            std::filesystem::path backupFile;
            if (!resolveSafeBackupFile(backupsDir, input.backupId, backupFile)) {
                return HttpQueryResult{
                    400, query::json::serializeError("InvalidBackupId",
                                                     "备份路径校验失败。")};
            }
            std::error_code exEc;
            if (!std::filesystem::exists(backupFile, exEc) || exEc ||
                !std::filesystem::is_regular_file(backupFile, exEc)) {
                return HttpQueryResult{
                    404, query::json::serializeError(
                             "BackupNotFound",
                             "指定的受控备份已不存在：" + input.backupId)};
            }

            const storage::FileInspectOutcome backupInspect =
                storage::inspect_library_file(backupFile);
            if (!backupInspect.ok) {
                return HttpQueryResult{
                    409, query::json::serializeError(
                             "InvalidBackupFile",
                             "所选备份未通过完整性校验，拒绝恢复：" +
                                 backupInspect.error)};
            }
            if (backupInspect.sha256 != input.expectedBackupSha256) {
                return HttpQueryResult{
                    409,
                    query::json::serializeError(
                        "StaleConfirmation",
                        "所选备份文件内容在确认后发生变化，请重新预览后再确认恢复。")};
            }

            const storage::FileInspectOutcome liveInspect =
                storage::inspect_library_file(dataPath);
            const std::string liveState =
                !liveInspect.exists
                    ? "Missing"
                    : (liveInspect.ok ? "Valid" : "Invalid");
            const std::string liveSha =
                liveInspect.exists ? liveInspect.sha256 : "MISSING";
            if (liveState != input.expectedCurrentState ||
                liveSha != input.expectedCurrentSha256) {
                return HttpQueryResult{
                    409,
                    query::json::serializeError(
                        "StaleConfirmation",
                        "当前正式数据在预览后已发生变化（状态 " + liveState +
                            "），为防止静默覆盖新变更，请重新预览对比后再确认恢复。")};
            }

            std::string preRestoreId;
            if (liveInspect.exists) {
                std::error_code dirEc;
                std::filesystem::create_directories(backupsDir, dirEc);
                if (dirEc) {
                    return HttpQueryResult{
                        500, query::json::serializeError(
                                 "BackupFailed",
                                 "无法创建保护副本目录，已中止恢复且未改动当前文件。")};
                }
                preRestoreId =
                    generateUniqueBackupId(backupsDir, "pre-restore");
                std::filesystem::path preRestoreFile;
                if (!resolveSafeBackupFile(backupsDir, preRestoreId,
                                           preRestoreFile)) {
                    return HttpQueryResult{
                        500,
                        query::json::serializeError(
                            "BackupFailed",
                            "无法生成恢复前保护副本文件名，已中止恢复。")};
                }
                std::string protectErr;
                if (!createVerifiedCopyFile(dataPath, preRestoreFile, liveSha,
                                            protectErr)) {
                    return HttpQueryResult{
                        500,
                        query::json::serializeError(
                            "BackupFailed",
                            "创建恢复前保护副本失败，已中止恢复且当前正式文件保持不变：" +
                                protectErr)};
                }
            }

            std::string saveErr;
            if (!storage::save_library(dataPath, backupInspect.library, saveErr,
                                       input.saveFailurePoint)) {
                const std::string detailMsg =
                    preRestoreId.empty()
                        ? ("写入恢复数据失败（原上下文与数据均保持未变）：" +
                           saveErr)
                        : ("写入恢复数据失败（恢复前保护副本 " +
                           preRestoreId +
                           " 已保留，当前正式文件与上下文代际保持未变）：" +
                           saveErr);
                return HttpQueryResult{
                    500, query::json::serializeError("SaveFailed", detailMsg)};
            }

            // 仅在最终原子替换正式文件成功后才更新当前进程的 generation 标识。
            const std::string newGeneration = rotateGenerationFn();

            std::ostringstream out;
            out << "{\"ok\":true,\"asOf\":"
                << query::json::quoteString(date_util::format(today))
                << ",\"previousGeneration\":"
                << query::json::quoteString(previousGeneration)
                << ",\"generation\":"
                << query::json::quoteString(newGeneration)
                << ",\"restoredFromBackupId\":"
                << query::json::quoteString(input.backupId)
                << ",\"preRestoreBackupId\":";
            if (!preRestoreId.empty()) {
                out << query::json::quoteString(preRestoreId);
            } else {
                out << "null";
            }
            out << ",\"summary\":";
            appendLibraryCountsJson(out, backupInspect.library);
            out << '}';
            return HttpQueryResult{200, out.str()};
        });
}

}  // namespace web
