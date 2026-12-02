#include "web/cover_service.h"

#include <algorithm>
#include <array>
#include <cctype>
#include <chrono>
#include <cstdint>
#include <map>
#include <sstream>
#include <string>
#include <vector>

#include "model/library.h"
#include "query/book_catalog_json.h"
#include "storage/library_store.h"
#include "util/sha256.h"
#include "util/text.h"

namespace web {

namespace {

constexpr std::size_t kMinImageBytes = 16;
constexpr std::size_t kMaxImageBytes = 1024 * 1024;       // 1 MB 解码上限
constexpr std::size_t kMaxEncodedLength = 1500000;        // ~1.4 MB Base64/DataURL 上限

struct ImageFormatInfo {
    const char* ext;
    const char* mime;
};

const std::array<const char*, 12> kAllowedPresets = {
    "systems",  "algorithms", "classics", "scifi",
    "cosmos",   "humanity",   "art",      "literature",
    "emerald",  "terracotta", "indigo",   "ochre",
};

const std::array<ImageFormatInfo, 3> kImageFormats = {{
    {".png", "image/png"},
    {".jpg", "image/jpeg"},
    {".webp", "image/webp"},
}};

bool detectImageFormat(const std::string& bytes, ImageFormatInfo& infoOut) {
    if (bytes.size() >= 8 &&
        static_cast<unsigned char>(bytes[0]) == 0x89 &&
        bytes[1] == 'P' && bytes[2] == 'N' && bytes[3] == 'G' &&
        static_cast<unsigned char>(bytes[4]) == 0x0D &&
        static_cast<unsigned char>(bytes[5]) == 0x0A &&
        static_cast<unsigned char>(bytes[6]) == 0x1A &&
        static_cast<unsigned char>(bytes[7]) == 0x0A) {
        infoOut = kImageFormats[0];
        return true;
    }
    if (bytes.size() >= 3 &&
        static_cast<unsigned char>(bytes[0]) == 0xFF &&
        static_cast<unsigned char>(bytes[1]) == 0xD8 &&
        static_cast<unsigned char>(bytes[2]) == 0xFF) {
        infoOut = kImageFormats[1];
        return true;
    }
    if (bytes.size() >= 12 &&
        bytes[0] == 'R' && bytes[1] == 'I' && bytes[2] == 'F' && bytes[3] == 'F' &&
        bytes[8] == 'W' && bytes[9] == 'E' && bytes[10] == 'B' && bytes[11] == 'P') {
        infoOut = kImageFormats[2];
        return true;
    }
    return false;
}

int base64CharValue(unsigned char ch) {
    if (ch >= 'A' && ch <= 'Z') return ch - 'A';
    if (ch >= 'a' && ch <= 'z') return ch - 'a' + 26;
    if (ch >= '0' && ch <= '9') return ch - '0' + 52;
    if (ch == '+') return 62;
    if (ch == '/') return 63;
    return -1;
}

bool stripDataUrlPrefix(const std::string& raw,
                        std::string& base64Out,
                        std::string& errorOut) {
    const std::string trimmed = text::trim(raw);
    if (trimmed.empty()) {
        errorOut = "图片内容不能为空。";
        return false;
    }
    if (trimmed.size() > kMaxEncodedLength) {
        errorOut = "图片数据过大，请裁剪或压缩到 1 MB 以内再上传。";
        return false;
    }
    const std::string lowerHead =
        text::toLowerAscii(trimmed.substr(0, std::min<std::size_t>(trimmed.size(), 48)));
    if (lowerHead.rfind("data:", 0) == 0) {
        const std::size_t comma = trimmed.find(',');
        if (comma == std::string::npos) {
            errorOut = "DataURL 格式无效，缺少逗号分隔符。";
            return false;
        }
        const std::string meta = text::toLowerAscii(trimmed.substr(0, comma));
        const bool allowedPrefix =
            meta == "data:image/png;base64" ||
            meta == "data:image/jpeg;base64" ||
            meta == "data:image/jpg;base64" ||
            meta == "data:image/webp;base64";
        if (!allowedPrefix) {
            errorOut = "只允许上传 PNG、JPEG 或 WebP 图片（不支持 SVG 或其他类型）。";
            return false;
        }
        base64Out = trimmed.substr(comma + 1);
        return true;
    }
    base64Out = trimmed;
    return true;
}

bool decodeStrictBase64(const std::string& rawInput,
                        std::string& bytesOut,
                        std::string& errorOut) {
    bytesOut.clear();
    std::string clean;
    std::string b64;
    if (!stripDataUrlPrefix(rawInput, b64, errorOut)) {
        return false;
    }
    clean.reserve(b64.size());
    for (const char ch : b64) {
        if (ch == ' ' || ch == '\t' || ch == '\r' || ch == '\n') {
            continue;
        }
        clean.push_back(ch);
    }
    if (clean.empty() || clean.size() % 4 != 0) {
        errorOut = "图片 Base64 编码长度无效。";
        return false;
    }
    std::size_t padding = 0;
    if (clean[clean.size() - 1] == '=') {
        ++padding;
        if (clean[clean.size() - 2] == '=') {
            ++padding;
        }
    }
    const std::size_t estimatedMax = (clean.size() / 4) * 3 - padding;
    if (estimatedMax < kMinImageBytes || estimatedMax > kMaxImageBytes) {
        errorOut = "解码后图片体积须在 16 字节至 1 MB 之间。";
        return false;
    }

    bytesOut.reserve(estimatedMax);
    for (std::size_t i = 0; i < clean.size(); i += 4) {
        const unsigned char c0 = static_cast<unsigned char>(clean[i]);
        const unsigned char c1 = static_cast<unsigned char>(clean[i + 1]);
        const unsigned char c2 = static_cast<unsigned char>(clean[i + 2]);
        const unsigned char c3 = static_cast<unsigned char>(clean[i + 3]);

        const int v0 = base64CharValue(c0);
        const int v1 = base64CharValue(c1);
        if (v0 < 0 || v1 < 0) {
            errorOut = "图片 Base64 包含非法字符。";
            return false;
        }

        const bool pad2 = (c2 == '=');
        const bool pad3 = (c3 == '=');
        if ((pad2 || pad3) && (i + 4 != clean.size())) {
            errorOut = "图片 Base64 填充符 '=' 只能出现在末尾。";
            return false;
        }
        if (pad2 && !pad3) {
            errorOut = "图片 Base64 填充格式非法。";
            return false;
        }

        const int v2 = pad2 ? 0 : base64CharValue(c2);
        const int v3 = pad3 ? 0 : base64CharValue(c3);
        if (v2 < 0 || v3 < 0) {
            errorOut = "图片 Base64 包含非法字符。";
            return false;
        }

        const std::uint32_t triple =
            (static_cast<std::uint32_t>(v0) << 18) |
            (static_cast<std::uint32_t>(v1) << 12) |
            (static_cast<std::uint32_t>(v2) << 6) |
            static_cast<std::uint32_t>(v3);

        bytesOut.push_back(static_cast<char>((triple >> 16) & 0xFF));
        if (!pad2) {
            bytesOut.push_back(static_cast<char>((triple >> 8) & 0xFF));
        }
        if (!pad3) {
            bytesOut.push_back(static_cast<char>(triple & 0xFF));
        }
    }
    return true;
}

bool parseBookIdFromStem(const std::string& stem, int& bookIdOut) {
    constexpr const char* kPrefix = "book_";
    if (stem.rfind(kPrefix, 0) != 0) {
        return false;
    }
    const std::string digits = stem.substr(5);
    if (digits.empty()) {
        return false;
    }
    for (const char ch : digits) {
        if (!std::isdigit(static_cast<unsigned char>(ch))) {
            return false;
        }
    }
    try {
        const long long parsed = std::stoll(digits);
        if (parsed <= 0 || parsed > 2147483647LL) {
            return false;
        }
        bookIdOut = static_cast<int>(parsed);
        return true;
    } catch (...) {
        return false;
    }
}

void removeOtherBookFiles(const std::filesystem::path& dir,
                          int bookId,
                          const std::string& keepFilename) {
    const std::string prefix = "book_" + std::to_string(bookId);
    const std::array<const char*, 4> exts = {".png", ".jpg", ".webp", ".preset"};
    for (const char* ext : exts) {
        const std::string name = prefix + ext;
        if (name == keepFilename) {
            continue;
        }
        std::error_code ignored;
        std::filesystem::remove(dir / name, ignored);
    }
}

std::string buildFileVersionTag(const std::filesystem::path& filePath,
                                const std::string& bytes) {
    const std::string digest = sha256::hexDigest(bytes);
    if (digest.size() >= 12) {
        return digest.substr(0, 12);
    }
    std::error_code ec;
    const auto sz = std::filesystem::file_size(filePath, ec);
    return std::to_string(ec ? bytes.size() : static_cast<std::size_t>(sz));
}

struct CoverEntry {
    std::string mode;
    std::string presetId;
    std::string url;
};

bool readBookCoverEntryUnlocked(const std::filesystem::path& dir,
                                int bookId,
                                CoverEntry& entryOut) {
    const std::string stem = "book_" + std::to_string(bookId);
    for (const ImageFormatInfo& fmt : kImageFormats) {
        const std::filesystem::path imgPath = dir / (stem + fmt.ext);
        std::error_code ec;
        if (std::filesystem::is_regular_file(imgPath, ec)) {
            std::string bytes;
            std::string sha;
            std::string err;
            if (storage::read_raw_file(imgPath, bytes, sha, err) && sha.size() >= 12) {
                entryOut.mode = "image";
                entryOut.presetId.clear();
                entryOut.url = "/api/books/" + std::to_string(bookId) +
                               "/cover?v=" + sha.substr(0, 12);
                return true;
            }
        }
    }
    const std::filesystem::path presetPath = dir / (stem + ".preset");
    std::error_code ec;
    if (std::filesystem::is_regular_file(presetPath, ec)) {
        std::string bytes;
        std::string sha;
        std::string err;
        if (storage::read_raw_file(presetPath, bytes, sha, err)) {
            const std::string preset = text::trim(bytes);
            if (CoverService::isValidPresetId(preset)) {
                entryOut.mode = "preset";
                entryOut.presetId = preset;
                entryOut.url.clear();
                return true;
            }
        }
    }
    return false;
}

std::string serializeCoverObject(const CoverEntry& entry) {
    std::ostringstream out;
    out << "{\"mode\":" << query::json::quoteString(entry.mode);
    if (!entry.presetId.empty()) {
        out << ",\"presetId\":" << query::json::quoteString(entry.presetId);
    }
    if (!entry.url.empty()) {
        out << ",\"url\":" << query::json::quoteString(entry.url);
    }
    out << '}';
    return out.str();
}

}  // namespace

CoverService::CoverService(LibraryRepository& repository)
    : repository_(repository) {}

std::filesystem::path CoverService::coversDir() const {
    return repository_.dataPath().parent_path() / "covers";
}

bool CoverService::isValidPresetId(const std::string& presetId) {
    return std::find(kAllowedPresets.begin(), kAllowedPresets.end(), presetId) !=
           kAllowedPresets.end();
}

HttpQueryResult CoverService::listCovers() const {
    std::lock_guard<std::mutex> lock(mutex_);
    const std::filesystem::path dir = coversDir();
    std::map<int, CoverEntry> entries;

    std::error_code ec;
    if (std::filesystem::exists(dir, ec) &&
        std::filesystem::is_directory(dir, ec)) {
        for (const auto& dirEntry :
             std::filesystem::directory_iterator(dir, ec)) {
            if (ec) break;
            if (!dirEntry.is_regular_file(ec)) continue;
            const std::filesystem::path p = dirEntry.path();
            const std::string ext = text::toLowerAscii(p.extension().u8string());
            if (ext != ".png" && ext != ".jpg" && ext != ".webp" && ext != ".preset") {
                continue;
            }
            int bookId = 0;
            if (!parseBookIdFromStem(p.stem().u8string(), bookId)) {
                continue;
            }
            if (entries.find(bookId) != entries.end()) {
                continue;
            }
            CoverEntry parsed;
            if (readBookCoverEntryUnlocked(dir, bookId, parsed)) {
                entries.emplace(bookId, std::move(parsed));
            }
        }
    }

    std::ostringstream out;
    out << "{\"ok\":true,\"covers\":{";
    bool first = true;
    for (const auto& kv : entries) {
        if (!first) out << ',';
        first = false;
        out << query::json::quoteString(std::to_string(kv.first)) << ':'
            << serializeCoverObject(kv.second);
    }
    out << "}}";
    return HttpQueryResult{200, out.str()};
}

bool CoverService::getBookCoverImage(int bookId,
                                     std::string& bytesOut,
                                     std::string& contentTypeOut,
                                     HttpQueryResult& errOut) const {
    bytesOut.clear();
    contentTypeOut.clear();
    if (bookId <= 0) {
        errOut = HttpQueryResult{
            400, query::json::serializeError("InvalidArguments",
                                             "书籍编号必须是严格正整数。")};
        return false;
    }

    std::lock_guard<std::mutex> lock(mutex_);
    const std::filesystem::path dir = coversDir();
    const std::string stem = "book_" + std::to_string(bookId);
    for (const ImageFormatInfo& fmt : kImageFormats) {
        const std::filesystem::path imgPath = dir / (stem + fmt.ext);
        std::error_code ec;
        if (!std::filesystem::is_regular_file(imgPath, ec)) {
            continue;
        }
        std::string sha;
        std::string readErr;
        if (!storage::read_raw_file(imgPath, bytesOut, sha, readErr)) {
            errOut = HttpQueryResult{
                500, query::json::serializeError(
                         "CoverReadFailed",
                         readErr.empty() ? "读取书籍封面文件失败。" : readErr)};
            return false;
        }
        ImageFormatInfo actualFmt{};
        if (!detectImageFormat(bytesOut, actualFmt)) {
            bytesOut.clear();
            errOut = HttpQueryResult{
                404, query::json::serializeError("CoverNotFound",
                                                 "未找到有效的自定义封面图片。")};
            return false;
        }
        contentTypeOut = actualFmt.mime;
        return true;
    }

    errOut = HttpQueryResult{
        404, query::json::serializeError("CoverNotFound",
                                         "该书籍当前未设置自定义上传图片。")};
    return false;
}

HttpQueryResult CoverService::setBookCover(const SetBookCoverInput& input) {
    if (input.bookId <= 0) {
        return HttpQueryResult{
            400, query::json::serializeError("InvalidArguments",
                                             "书籍编号必须是严格正整数。")};
    }
    const std::string mode = text::trim(input.mode);
    std::string cleanPreset;
    std::string decodedBytes;
    ImageFormatInfo imageFmt{};

    if (mode == "auto") {
        // 恢复系统默认矢量封面
    } else if (mode == "preset") {
        cleanPreset = text::trim(input.presetId);
        if (!isValidPresetId(cleanPreset)) {
            return HttpQueryResult{
                400, query::json::serializeError(
                         "InvalidPreset",
                         "不支持的内置封面主题：" + cleanPreset)};
        }
    } else if (mode == "image") {
        std::string decodeErr;
        if (!decodeStrictBase64(input.imageBase64, decodedBytes, decodeErr)) {
            return HttpQueryResult{
                400, query::json::serializeError("InvalidImage", decodeErr)};
        }
        if (!detectImageFormat(decodedBytes, imageFmt)) {
            return HttpQueryResult{
                400,
                query::json::serializeError(
                    "InvalidImage",
                    "无法识别的图片文件内容，仅支持有效的 PNG、JPEG 或 WebP 图片。")};
        }
    } else {
        return HttpQueryResult{
            400, query::json::serializeError(
                     "InvalidArguments",
                     "封面模式仅支持 auto、preset 或 image。")};
    }

    CoverEntry resultEntry;
    resultEntry.mode = mode;

    // 复用 LibraryRepository::write 的代际检查与书目存在校验，并返回 WriteDecision::NoChange 确保 library.txt 不被改写。
    return repository_.write(
        false,
        [&](Library& lib, const date_util::Date&, bool,
            HttpQueryResult& errOut) {
            if (lib.findBook(input.bookId) == nullptr) {
                errOut = HttpQueryResult{
                    404, query::json::serializeError("BookNotFound",
                                                     "指定的书籍编号不存在。")};
                return WriteDecision::Abort;
            }

            std::lock_guard<std::mutex> lock(mutex_);
            const std::filesystem::path dir = coversDir();
            const std::string stem = "book_" + std::to_string(input.bookId);
            std::string saveErr;

            if (mode == "image") {
                const std::string filename = stem + imageFmt.ext;
                if (!storage::save_raw_bytes_atomic(dir / filename,
                                                    decodedBytes, saveErr)) {
                    errOut = HttpQueryResult{
                        500,
                        query::json::serializeError(
                            "CoverSaveFailed",
                            saveErr.empty() ? "保存自定义封面图片失败。"
                                            : saveErr)};
                    return WriteDecision::Abort;
                }
                removeOtherBookFiles(dir, input.bookId, filename);
                resultEntry.url = "/api/books/" + std::to_string(input.bookId) +
                                  "/cover?v=" +
                                  buildFileVersionTag(dir / filename, decodedBytes);
            } else if (mode == "preset") {
                const std::string filename = stem + ".preset";
                if (!storage::save_raw_bytes_atomic(dir / filename,
                                                    cleanPreset + "\n",
                                                    saveErr)) {
                    errOut = HttpQueryResult{
                        500,
                        query::json::serializeError(
                            "CoverSaveFailed",
                            saveErr.empty() ? "保存封面主题选择失败。"
                                            : saveErr)};
                    return WriteDecision::Abort;
                }
                removeOtherBookFiles(dir, input.bookId, filename);
                resultEntry.presetId = cleanPreset;
            } else {
                removeOtherBookFiles(dir, input.bookId, "");
            }

            return WriteDecision::NoChange;
        },
        [&input, &resultEntry](const Library&, const date_util::Date&, bool) {
            std::ostringstream out;
            out << "{\"ok\":true,\"bookId\":" << input.bookId
                << ",\"cover\":" << serializeCoverObject(resultEntry) << '}';
            return HttpQueryResult{200, out.str()};
        },
        input.expectedGeneration);
}

}  // namespace web
