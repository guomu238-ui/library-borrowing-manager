#pragma once

#include <filesystem>
#include <mutex>
#include <optional>
#include <string>

#include "web/library_repository.h"

namespace web {

struct SetBookCoverInput {
    std::optional<std::string> expectedGeneration;
    int bookId = 0;
    std::string mode;         // "auto" | "preset" | "image"
    std::string presetId;     // mode == "preset" 时必填
    std::string imageBase64;  // mode == "image" 时必填，支持纯 Base64 或 PNG/JPEG/WebP DataURL
};

// 书籍自定义封面服务：在数据文件同级 covers/ 目录中原子持久化每本书的内置主题选择或本地上传封面，
// 保持 library-data 9 纯文本格式不变，并复用 LibraryRepository 的写前代际校验与锁序控制。
class CoverService {
public:
    explicit CoverService(LibraryRepository& repository);

    std::filesystem::path coversDir() const;

    HttpQueryResult listCovers() const;

    bool getBookCoverImage(int bookId,
                           std::string& bytesOut,
                           std::string& contentTypeOut,
                           HttpQueryResult& errOut) const;

    HttpQueryResult setBookCover(const SetBookCoverInput& input);

    static bool isValidPresetId(const std::string& presetId);

private:
    LibraryRepository& repository_;
    mutable std::mutex mutex_;
};

}  // namespace web
