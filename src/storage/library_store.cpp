#include "storage/library_store.h"

#include <cstddef>
#include <fstream>
#include <iomanip>
#include <limits>
#include <optional>
#include <sstream>
#include <string>
#include <system_error>
#include <vector>

#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>

#include "util/date.h"
#include "util/text.h"

namespace storage {

namespace {

constexpr const char* kFormatId = "library-data";
// 写入时总是使用新格式；读取时兼容旧版 library-data 1～4。
constexpr int kFormatVersion = 5;
constexpr int kLegacyV1FormatVersion = 1;
constexpr int kLegacyV2FormatVersion = 2;
constexpr int kLegacyV3FormatVersion = 3;
constexpr int kLegacyV4FormatVersion = 4;
constexpr const char* kEndMarker = "end";
constexpr std::size_t kMaxRecordsPerSection = 1000000;

enum class LoanRenewalFormat {
    None,      // v1～v3：无续借字段
    V4Single,  // v4：0 - - - 或 1 日期 日期 日期
    V5List,    // v5：事件数（0～2）后依次跟每条事件的三个日期，0 后无占位
};

std::filesystem::path current_executable_path() {
    std::wstring buffer(512, L'\0');
    for (;;) {
        const DWORD length = GetModuleFileNameW(
            nullptr, buffer.data(), static_cast<DWORD>(buffer.size()));
        if (length == 0) {
            return {};
        }
        if (length < buffer.size()) {
            buffer.resize(length);
            break;
        }
        buffer.resize(buffer.size() * 2);
    }
    return std::filesystem::path(buffer);
}

bool read_file_bytes(const std::filesystem::path& file, std::string& bytes,
                     std::string& error) {
    std::ifstream in(file, std::ios::binary);
    if (!in) {
        error = "无法读取数据文件（文件可能被占用、权限不足或是目录）：" +
                path_to_utf8(file);
        return false;
    }
    std::ostringstream buffer;
    buffer << in.rdbuf();
    if (in.bad()) {
        error = "读取数据文件时发生错误：" + path_to_utf8(file);
        return false;
    }
    bytes = buffer.str();
    return true;
}

std::vector<std::string> split_lines(const std::string& content) {
    std::vector<std::string> lines;
    std::string line;
    for (const char c : content) {
        if (c == '\n') {
            if (!line.empty() && line.back() == '\r') {
                line.pop_back();
            }
            lines.push_back(line);
            line.clear();
        } else {
            line.push_back(c);
        }
    }
    if (!line.empty() && line.back() == '\r') {
        line.pop_back();
    }
    lines.push_back(line);
    return lines;
}

std::string line_label(std::size_t index) {
    return "第 " + std::to_string(index + 1) + " 行：";
}

bool parse_record_id(std::istringstream& iss, int& id) {
    long long value = 0;
    if (!(iss >> value)) {
        return false;
    }
    if (value <= 0 || value > std::numeric_limits<int>::max()) {
        return false;
    }
    id = static_cast<int>(value);
    return true;
}

bool parse_record_text(std::istringstream& iss, std::string& value) {
    // std::quoted 的输入操作会接受不带引号的 token（读到空白为止），
    // 而数据文件要求所有文本字段都显式加双引号，因此先检查分隔符。
    iss >> std::ws;
    if (iss.peek() != '"') {
        return false;
    }
    return static_cast<bool>(iss >> std::quoted(value));
}

bool parse_record_date(std::istringstream& iss, date_util::Date& date) {
    std::string token;
    if (!(iss >> token)) {
        return false;
    }
    return date_util::tryParse(token, date);
}

bool read_section_header(const std::vector<std::string>& lines,
                         std::size_t& index, const std::string& name,
                         std::size_t& count, std::string& error) {
    if (index >= lines.size()) {
        error = "数据文件不完整：缺少 " + name + " 段。";
        return false;
    }
    std::istringstream iss(lines[index]);
    std::string word;
    if (!(iss >> word)) {
        error = line_label(index) + "出现空行，数据文件格式不完整。";
        return false;
    }
    if (word != name) {
        error = line_label(index) + "预期 " + name + " 段，实际为「" + word +
                "」。";
        return false;
    }
    long long value = -1;
    if (!(iss >> value) || value < 0 ||
        static_cast<std::size_t>(value) > kMaxRecordsPerSection) {
        error = line_label(index) + name + " 段的记录数量不合法。";
        return false;
    }
    std::string extra;
    if (iss >> extra) {
        error = line_label(index) + name + " 段计数后存在多余内容。";
        return false;
    }
    count = static_cast<std::size_t>(value);
    ++index;
    return true;
}

bool parse_categories_section(const std::vector<std::string>& lines,
                              std::size_t& index, std::size_t count,
                              LibrarySnapshot& snapshot, std::string& error) {
    for (std::size_t i = 0; i < count; ++i) {
        if (index >= lines.size()) {
            error = "数据文件不完整：分类段在记录结束前被截断。";
            return false;
        }
        std::istringstream iss(lines[index]);
        Category category;
        if (!parse_record_id(iss, category.id) ||
            !parse_record_text(iss, category.name)) {
            error = line_label(index) +
                    "分类记录格式错误（应为：分类编号 \"名称\"）。";
            return false;
        }
        std::string extra;
        if (iss >> extra) {
            error = line_label(index) + "分类记录后存在多余内容。";
            return false;
        }
        snapshot.categories.push_back(category);
        ++index;
    }
    return true;
}

bool parse_books_section(const std::vector<std::string>& lines,
                         std::size_t& index, std::size_t count,
                         bool hasCategoryField, LibrarySnapshot& snapshot,
                         std::string& error) {
    for (std::size_t i = 0; i < count; ++i) {
        if (index >= lines.size()) {
            error = "数据文件不完整：书籍段在记录结束前被截断。";
            return false;
        }
        std::istringstream iss(lines[index]);
        Book book;
        const bool fieldsOk =
            parse_record_id(iss, book.id) &&
            (!hasCategoryField || parse_record_id(iss, book.categoryId)) &&
            parse_record_text(iss, book.title) &&
            parse_record_text(iss, book.author) &&
            parse_record_text(iss, book.isbn);
        if (!fieldsOk) {
            error = line_label(index) +
                    (hasCategoryField
                         ? "书籍记录格式错误（应为：编号 分类编号 \"书名\" "
                           "\"作者\" \"ISBN\"）。"
                         : "书籍记录格式错误（应为：编号 \"书名\" \"作者\" "
                           "\"ISBN\"）。");
            return false;
        }
        std::string extra;
        if (iss >> extra) {
            error = line_label(index) + "书籍记录后存在多余内容。";
            return false;
        }
        snapshot.books.push_back(book);
        ++index;
    }
    return true;
}

bool parse_copies_section(const std::vector<std::string>& lines,
                          std::size_t& index, std::size_t count,
                          bool hasMetadata, LibrarySnapshot& snapshot,
                          std::string& error) {
    for (std::size_t i = 0; i < count; ++i) {
        if (index >= lines.size()) {
            error = "数据文件不完整：馆藏段在记录结束前被截断。";
            return false;
        }
        std::istringstream iss(lines[index]);
        BookCopy copy;
        if (!parse_record_id(iss, copy.id) || !(iss >> copy.bookId) ||
            copy.bookId <= 0) {
            error = line_label(index) +
                    (hasMetadata
                         ? "馆藏记录格式错误（应为：馆藏编号 书籍编号 "
                           "入库日期或- \"存放位置\"）。"
                         : "馆藏记录格式错误（应为：馆藏编号 书籍编号）。");
            return false;
        }
        if (hasMetadata) {
            std::string dateToken;
            if (!(iss >> dateToken)) {
                error = line_label(index) + "馆藏记录缺少入库日期字段。";
                return false;
            }
            if (dateToken != "-") {
                date_util::Date receivedOn;
                if (!date_util::tryParse(dateToken, receivedOn)) {
                    error = line_label(index) + "馆藏记录入库日期不合法：" +
                            dateToken;
                    return false;
                }
                copy.receivedOn = receivedOn;
            }
            if (!parse_record_text(iss, copy.location)) {
                error = line_label(index) +
                        "馆藏记录存放位置格式错误（应为加双引号的文本）。";
                return false;
            }
        }
        std::string extra;
        if (iss >> extra) {
            error = line_label(index) + "馆藏记录后存在多余内容。";
            return false;
        }
        snapshot.copies.push_back(copy);
        ++index;
    }
    return true;
}

bool parse_readers_section(const std::vector<std::string>& lines,
                           std::size_t& index, std::size_t count,
                           LibrarySnapshot& snapshot, std::string& error) {
    for (std::size_t i = 0; i < count; ++i) {
        if (index >= lines.size()) {
            error = "数据文件不完整：读者段在记录结束前被截断。";
            return false;
        }
        std::istringstream iss(lines[index]);
        Reader reader;
        if (!parse_record_id(iss, reader.id) ||
            !parse_record_text(iss, reader.name)) {
            error = line_label(index) +
                    "读者记录格式错误（应为：读者编号 \"姓名\"）。";
            return false;
        }
        std::string extra;
        if (iss >> extra) {
            error = line_label(index) + "读者记录后存在多余内容。";
            return false;
        }
        snapshot.readers.push_back(reader);
        ++index;
    }
    return true;
}

bool parse_loans_section(const std::vector<std::string>& lines,
                         std::size_t& index, std::size_t count,
                         LoanRenewalFormat renewalFormat,
                         LibrarySnapshot& snapshot, std::string& error) {
    for (std::size_t i = 0; i < count; ++i) {
        if (index >= lines.size()) {
            error = "数据文件不完整：借阅记录段在记录结束前被截断。";
            return false;
        }
        std::istringstream iss(lines[index]);
        Loan loan;
        if (!parse_record_id(iss, loan.id) || !(iss >> loan.readerId) ||
            loan.readerId <= 0 || !(iss >> loan.copyId) || loan.copyId <= 0 ||
            !parse_record_date(iss, loan.borrowedOn) ||
            !parse_record_date(iss, loan.dueOn)) {
            error = line_label(index) +
                    "借阅记录格式错误（应为：借阅编号 读者编号 馆藏编号 "
                    "\"借出日期\" \"应还日期\" 归还日期或 -）。";
            return false;
        }
        std::string returnedToken;
        if (!(iss >> returnedToken)) {
            error = line_label(index) + "借阅记录缺少归还日期字段。";
            return false;
        }
        if (returnedToken != "-") {
            date_util::Date returnedOn;
            if (!date_util::tryParse(returnedToken, returnedOn)) {
                error = line_label(index) + "归还日期不合法：" + returnedToken;
                return false;
            }
            loan.returnedOn = returnedOn;
        }

        if (renewalFormat == LoanRenewalFormat::None) {
            std::string extra;
            if (iss >> extra) {
                error = line_label(index) + "借阅记录后存在多余内容。";
                return false;
            }
            snapshot.loans.push_back(loan);
            ++index;
            continue;
        }

        if (renewalFormat == LoanRenewalFormat::V4Single) {
            int renewalCount = 0;
            std::string renewalToken;
            std::string previousToken;
            std::string extendedToken;
            if (!(iss >> renewalCount) ||
                (renewalCount != 0 && renewalCount != 1) ||
                !(iss >> renewalToken) || !(iss >> previousToken) ||
                !(iss >> extendedToken)) {
                error = line_label(index) +
                        "续借字段格式错误（应为：次数 续借日期或- "
                        "延期前应还日期或- 延期后应还日期或-）。";
                return false;
            }
            std::string extra;
            if (iss >> extra) {
                error = line_label(index) + "借阅记录后存在多余内容。";
                return false;
            }
            const bool hasAllDates = renewalToken != "-" &&
                                     previousToken != "-" &&
                                     extendedToken != "-";
            const bool hasNoDates = renewalToken == "-" &&
                                    previousToken == "-" &&
                                    extendedToken == "-";
            if (renewalCount == 0 && !hasNoDates) {
                error = line_label(index) +
                        "续借次数为 0 时必须使用三个「-」占位。";
                return false;
            }
            if (renewalCount == 1 && !hasAllDates) {
                error = line_label(index) +
                        "续借次数为 1 时必须填写续借日期与前后应还日期。";
                return false;
            }
            if (renewalCount == 1) {
                Renewal renewal;
                if (!date_util::tryParse(renewalToken, renewal.renewedOn)) {
                    error =
                        line_label(index) + "续借日期不合法：" + renewalToken;
                    return false;
                }
                if (!date_util::tryParse(previousToken,
                                         renewal.previousDueOn)) {
                    error = line_label(index) + "延期前应还日期不合法：" +
                            previousToken;
                    return false;
                }
                if (!date_util::tryParse(extendedToken, renewal.newDueOn)) {
                    error = line_label(index) + "延期后应还日期不合法：" +
                            extendedToken;
                    return false;
                }
                loan.renewals.push_back(renewal);
            }
            snapshot.loans.push_back(loan);
            ++index;
            continue;
        }

        // v5：事件数量（0～kMaxRenewals），后接每条事件的三个日期；0 后不写占位。
        std::string countToken;
        if (!(iss >> countToken)) {
            error = line_label(index) + "借阅记录缺少续借事件数量字段。";
            return false;
        }
        std::size_t renewalCount = 0;
        if (countToken == "0") {
            renewalCount = 0;
        } else if (countToken == "1") {
            renewalCount = 1;
        } else if (countToken == "2") {
            renewalCount = 2;
        } else {
            error = line_label(index) +
                    "续借事件数量不合法（只允许 0、1 或 2）：" + countToken;
            return false;
        }
        for (std::size_t r = 0; r < renewalCount; ++r) {
            std::string renewalToken;
            std::string previousToken;
            std::string extendedToken;
            if (!(iss >> renewalToken) || !(iss >> previousToken) ||
                !(iss >> extendedToken)) {
                error = line_label(index) +
                        "续借事件字段缺失（每条事件需提供：续借日期 "
                        "延期前应还日期 延期后应还日期）。";
                return false;
            }
            Renewal renewal;
            if (!date_util::tryParse(renewalToken, renewal.renewedOn)) {
                error = line_label(index) + "续借日期不合法：" + renewalToken;
                return false;
            }
            if (!date_util::tryParse(previousToken, renewal.previousDueOn)) {
                error = line_label(index) + "延期前应还日期不合法：" +
                        previousToken;
                return false;
            }
            if (!date_util::tryParse(extendedToken, renewal.newDueOn)) {
                error = line_label(index) + "延期后应还日期不合法：" +
                        extendedToken;
                return false;
            }
            loan.renewals.push_back(renewal);
        }
        std::string extra;
        if (iss >> extra) {
            error = line_label(index) + "借阅记录后存在多余内容。";
            return false;
        }
        snapshot.loans.push_back(loan);
        ++index;
    }
    return true;
}

bool parse_library_text(const std::string& content, LibrarySnapshot& snapshot,
                        std::string& error) {
    std::vector<std::string> lines = split_lines(content);
    if (lines.size() == 1 && lines.front().empty()) {
        error = "数据文件为空。";
        return false;
    }

    // 允许记事本等工具添加的 UTF-8 BOM，其余内容仍按严格格式解析。
    const std::string bom = "\xEF\xBB\xBF";
    if (!lines.empty() && lines.front().rfind(bom, 0) == 0) {
        lines.front().erase(0, bom.size());
    }

    std::size_t index = 0;
    std::istringstream headerStream(lines[index]);
    std::string formatId;
    int version = 0;
    if (!(headerStream >> formatId >> version) || formatId != kFormatId) {
        error = line_label(index) +
                "缺少格式标识，应为「library-data 5」（可能不是本程序的 "
                "UTF-8 数据文件）。";
        return false;
    }
    std::string headerExtra;
    if (headerStream >> headerExtra) {
        error = line_label(index) + "格式标识行存在多余内容。";
        return false;
    }
    if (version != kFormatVersion && version != kLegacyV4FormatVersion &&
        version != kLegacyV3FormatVersion &&
        version != kLegacyV2FormatVersion &&
        version != kLegacyV1FormatVersion) {
        error = line_label(index) +
                "不支持的数据格式版本（当前支持 library-data 5，可读取 "
                "library-data 1、2、3、4）：" +
                lines[index];
        return false;
    }
    const bool hasCategories = version >= kLegacyV2FormatVersion;
    const bool hasCopyMetadata = version >= kLegacyV3FormatVersion;
    LoanRenewalFormat renewalFormat = LoanRenewalFormat::None;
    if (version == kLegacyV4FormatVersion) {
        renewalFormat = LoanRenewalFormat::V4Single;
    } else if (version >= kFormatVersion) {
        renewalFormat = LoanRenewalFormat::V5List;
    }
    snapshot.legacyV1 = version == kLegacyV1FormatVersion;
    ++index;

    std::size_t count = 0;
    if (hasCategories) {
        if (!read_section_header(lines, index, "categories", count, error) ||
            !parse_categories_section(lines, index, count, snapshot, error)) {
            return false;
        }
    }
    if (!read_section_header(lines, index, "books", count, error) ||
        !parse_books_section(lines, index, count, hasCategories, snapshot,
                             error)) {
        return false;
    }
    if (!read_section_header(lines, index, "copies", count, error) ||
        !parse_copies_section(lines, index, count, hasCopyMetadata, snapshot,
                              error)) {
        return false;
    }
    if (!read_section_header(lines, index, "readers", count, error) ||
        !parse_readers_section(lines, index, count, snapshot, error)) {
        return false;
    }
    if (!read_section_header(lines, index, "loans", count, error) ||
        !parse_loans_section(lines, index, count, renewalFormat, snapshot,
                             error)) {
        return false;
    }

    if (index >= lines.size()) {
        error = "数据文件缺少结束标识 end（可能被截断）。";
        return false;
    }
    if (lines[index] != kEndMarker) {
        error = line_label(index) + "预期结束标识 end，实际为「" +
                lines[index] + "」。";
        return false;
    }
    ++index;

    for (; index < lines.size(); ++index) {
        if (!lines[index].empty()) {
            error = line_label(index) + "结束标识 end 后存在多余内容。";
            return false;
        }
    }
    return true;
}

std::string build_content(const Library& library) {
    std::ostringstream out;
    out << kFormatId << ' ' << kFormatVersion << '\n';

    out << "categories " << library.categories().size() << '\n';
    for (const Category& category : library.categories()) {
        out << category.id << ' ' << std::quoted(category.name) << '\n';
    }

    out << "books " << library.books().size() << '\n';
    for (const Book& book : library.books()) {
        out << book.id << ' ' << book.categoryId << ' '
            << std::quoted(book.title) << ' ' << std::quoted(book.author)
            << ' ' << std::quoted(book.isbn) << '\n';
    }

    out << "copies " << library.copies().size() << '\n';
    for (const BookCopy& copy : library.copies()) {
        out << copy.id << ' ' << copy.bookId << ' '
            << (copy.receivedOn.has_value()
                    ? date_util::format(*copy.receivedOn)
                    : std::string("-"))
            << ' ' << std::quoted(copy.location) << '\n';
    }

    out << "readers " << library.readers().size() << '\n';
    for (const Reader& reader : library.readers()) {
        out << reader.id << ' ' << std::quoted(reader.name) << '\n';
    }

    out << "loans " << library.loans().size() << '\n';
    for (const Loan& loan : library.loans()) {
        out << loan.id << ' ' << loan.readerId << ' ' << loan.copyId << ' '
            << date_util::format(loan.borrowedOn) << ' '
            << date_util::format(loan.dueOn) << ' '
            << (loan.returnedOn.has_value()
                    ? date_util::format(*loan.returnedOn)
                    : std::string("-"))
            << ' ' << loan.renewals.size();
        for (const Renewal& renewal : loan.renewals) {
            out << ' ' << date_util::format(renewal.renewedOn) << ' '
                << date_util::format(renewal.previousDueOn) << ' '
                << date_util::format(renewal.newDueOn);
        }
        out << '\n';
    }

    out << kEndMarker << '\n';
    return out.str();
}

bool write_file_contents(const std::filesystem::path& file,
                         const std::string& content, std::string& error) {
    std::ofstream out(file, std::ios::binary | std::ios::trunc);
    if (!out) {
        error = "无法创建临时数据文件：" + path_to_utf8(file);
        return false;
    }
    out.write(content.data(), static_cast<std::streamsize>(content.size()));
    out.flush();
    if (!out) {
        error = "写入临时数据文件失败：" + path_to_utf8(file);
        return false;
    }
    out.close();
    if (out.fail()) {
        error = "关闭临时数据文件失败：" + path_to_utf8(file);
        return false;
    }
    return true;
}

}  // namespace

std::filesystem::path default_data_path() {
    std::filesystem::path exe = current_executable_path();
    if (exe.empty()) {
        return std::filesystem::path("data") / "library.txt";
    }
    return data_path_for_exe(exe);
}

std::filesystem::path data_path_for_exe(
    const std::filesystem::path& executablePath) {
    return executablePath.parent_path() / "data" / "library.txt";
}

std::string path_to_utf8(const std::filesystem::path& path) {
    return path.u8string();
}

LoadOutcome load_library(const std::filesystem::path& file, Library& target) {
    LoadOutcome outcome;

    std::error_code existsError;
    const bool exists = std::filesystem::exists(file, existsError);
    if (existsError) {
        outcome.error = "无法检查数据文件：" + path_to_utf8(file);
        return outcome;
    }
    if (!exists) {
        outcome.fileMissing = true;
        return outcome;
    }

    std::string bytes;
    std::string error;
    if (!read_file_bytes(file, bytes, error)) {
        outcome.error = error;
        return outcome;
    }
    if (text::trim(bytes).empty()) {
        outcome.error = "数据文件为空。";
        return outcome;
    }

    LibrarySnapshot snapshot;
    if (!parse_library_text(bytes, snapshot, error)) {
        outcome.error = error;
        return outcome;
    }

    // 先恢复到候选对象；只有全部业务校验通过，才替换调用方的 Library。
    Library candidate;
    std::string validationError;
    if (!candidate.restoreFromSnapshot(snapshot, validationError)) {
        outcome.error = "数据文件内容不合法：" + validationError;
        return outcome;
    }
    target = std::move(candidate);
    outcome.ok = true;
    return outcome;
}

bool save_library(const std::filesystem::path& file, const Library& library,
                  std::string& error, SaveFailurePoint failurePoint) {
    error.clear();

    const std::filesystem::path parent = file.parent_path();
    if (!parent.empty()) {
        std::error_code ec;
        std::filesystem::create_directories(parent, ec);
        if (ec) {
            error = "无法创建数据目录：" + path_to_utf8(parent);
            return false;
        }
    }

    std::filesystem::path temporary = file;
    temporary += ".tmp";

    if (failurePoint == SaveFailurePoint::Write) {
        error = "模拟写入临时文件失败（验证注入）。";
        return false;
    }

    if (!write_file_contents(temporary, build_content(library), error)) {
        std::error_code ignored;
        std::filesystem::remove(temporary, ignored);
        return false;
    }

    if (failurePoint == SaveFailurePoint::Replace) {
        std::error_code ignored;
        std::filesystem::remove(temporary, ignored);
        error = "模拟最终替换数据文件失败（验证注入）。";
        return false;
    }

    if (MoveFileExW(temporary.c_str(), file.c_str(),
                    MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH) == 0) {
        const DWORD code = GetLastError();
        std::error_code ignored;
        std::filesystem::remove(temporary, ignored);
        error = "替换数据文件失败（Windows 错误码 " +
                std::to_string(static_cast<unsigned long>(code)) + "）：" +
                path_to_utf8(file);
        return false;
    }
    return true;
}

}  // namespace storage
