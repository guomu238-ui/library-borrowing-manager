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

#include "util/contact.h"
#include "util/date.h"
#include "util/sha256.h"
#include "util/text.h"

namespace storage {

namespace {

constexpr const char* kFormatId = "library-data";
// 写入时总是使用新格式；读取时兼容旧版 library-data 1～8。
constexpr int kFormatVersion = 9;
constexpr int kLegacyV1FormatVersion = 1;
constexpr int kLegacyV2FormatVersion = 2;
constexpr int kLegacyV3FormatVersion = 3;
constexpr int kLegacyV4FormatVersion = 4;
constexpr int kLegacyV5FormatVersion = 5;
constexpr int kLegacyV6FormatVersion = 6;
constexpr int kLegacyV7FormatVersion = 7;
constexpr int kLegacyV8FormatVersion = 8;
// 能力引入版本与当前写入版本分离，避免升级 kFormatVersion 后误伤 v8 的计费与缴费字段。
constexpr int kPaymentsAndFineApplicableMinVersion = kLegacyV8FormatVersion;
constexpr int kEntityStatusMinVersion = kFormatVersion;
constexpr const char* kEndMarker = "end";
constexpr std::size_t kMaxRecordsPerSection = 1000000;

enum class ReaderFormat {
    None,             // v1～v5：无联系方式字段
    V6SingleContact,  // v6：id "name" "contact"
    V7SplitContacts,  // v7：id "name" "phone" "email" "legacyContact"
};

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
                          bool hasMetadata, bool hasWithdrawnFlag,
                          LibrarySnapshot& snapshot, std::string& error) {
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
        if (hasWithdrawnFlag) {
            std::string withdrawnToken;
            if (!(iss >> withdrawnToken)) {
                error = line_label(index) + "馆藏记录缺少下架状态标志（0 或 1）。";
                return false;
            }
            if (withdrawnToken == "0") {
                copy.withdrawn = false;
            } else if (withdrawnToken == "1") {
                copy.withdrawn = true;
            } else {
                error = line_label(index) +
                        "馆藏下架标志不合法（只允许 0 或 1）：" + withdrawnToken;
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
                           ReaderFormat readerFormat, bool hasEnabledFlag,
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
            if (readerFormat == ReaderFormat::V7SplitContacts) {
                error = line_label(index) +
                        "读者记录格式错误（应为：读者编号 \"姓名\" \"手机号\" \"邮箱\" \"旧联系资料\"）。";
            } else if (readerFormat == ReaderFormat::V6SingleContact) {
                error = line_label(index) +
                        "读者记录格式错误（应为：读者编号 \"姓名\" \"联系方式\"）。";
            } else {
                error = line_label(index) +
                        "读者记录格式错误（应为：读者编号 \"姓名\"）。";
            }
            return false;
        }
        if (readerFormat == ReaderFormat::V6SingleContact) {
            std::string rawContact;
            if (!parse_record_text(iss, rawContact)) {
                error = line_label(index) +
                        "读者记录联系方式格式错误（应为加双引号的文本）。";
                return false;
            }
            contact_util::classifyLegacyContact(rawContact, reader.phone,
                                                reader.email,
                                                reader.legacyContact);
        } else if (readerFormat == ReaderFormat::V7SplitContacts) {
            if (!parse_record_text(iss, reader.phone) ||
                !parse_record_text(iss, reader.email) ||
                !parse_record_text(iss, reader.legacyContact)) {
                error = line_label(index) +
                        "读者记录格式错误（应为：读者编号 \"姓名\" \"手机号\" \"邮箱\" \"旧联系资料\"）。";
                return false;
            }
        }
        if (hasEnabledFlag) {
            std::string enabledToken;
            if (!(iss >> enabledToken)) {
                error = line_label(index) + "读者记录缺少启用状态标志（0 或 1）。";
                return false;
            }
            if (enabledToken == "0") {
                reader.enabled = false;
            } else if (enabledToken == "1") {
                reader.enabled = true;
            } else {
                error = line_label(index) +
                        "读者启用标志不合法（只允许 0 或 1）：" + enabledToken;
                return false;
            }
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
                         bool hasFineApplicable, LibrarySnapshot& snapshot,
                         std::string& error) {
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
            // v1～v3 迁移规则：启用前已归还历史不追收，尚未归还记录正常计费。
            loan.fineApplicable = !loan.returnedOn.has_value();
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
            loan.fineApplicable = !loan.returnedOn.has_value();
            snapshot.loans.push_back(loan);
            ++index;
            continue;
        }

        // v5～v8：事件数量（0～kMaxRenewals），后接每条事件的三个日期；0 后不写占位。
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

        if (hasFineApplicable) {
            std::string fineToken;
            if (!(iss >> fineToken)) {
                error = line_label(index) + "借阅记录缺少历史计费标志字段（0 或 1）。";
                return false;
            }
            if (fineToken == "0") {
                loan.fineApplicable = false;
            } else if (fineToken == "1") {
                loan.fineApplicable = true;
            } else {
                error = line_label(index) +
                        "历史计费标志不合法（只允许 0 或 1）：" + fineToken;
                return false;
            }
        } else {
            // v5～v7 迁移规则：启用前已归还历史不追收，尚未归还记录正常计费。
            loan.fineApplicable = !loan.returnedOn.has_value();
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

bool parse_strict_positive_int64(const std::string& token,
                                 std::int64_t& out) noexcept {
    if (token.empty()) {
        return false;
    }
    constexpr std::int64_t kMax = std::numeric_limits<std::int64_t>::max();
    std::int64_t value = 0;
    for (char ch : token) {
        if (ch < '0' || ch > '9') {
            return false;
        }
        const int digit = ch - '0';
        if (value > (kMax - digit) / 10) {
            return false;
        }
        value = value * 10 + digit;
    }
    if (value <= 0) {
        return false;
    }
    out = value;
    return true;
}

bool parse_strict_positive_size(const std::string& token,
                                std::size_t& out) noexcept {
    std::int64_t v = 0;
    if (!parse_strict_positive_int64(token, v)) {
        return false;
    }
    if (static_cast<unsigned long long>(v) > kMaxRecordsPerSection) {
        return false;
    }
    out = static_cast<std::size_t>(v);
    return true;
}

bool parse_payments_section(const std::vector<std::string>& lines,
                            std::size_t& index, std::size_t count,
                            LibrarySnapshot& snapshot, std::string& error) {
    for (std::size_t i = 0; i < count; ++i) {
        if (index >= lines.size()) {
            error = "数据文件不完整：缴费记录段在记录结束前被截断。";
            return false;
        }
        std::istringstream iss(lines[index]);
        PaymentRecord payment;
        std::string readerToken;
        std::string totalToken;
        std::string allocCountToken;
        if (!parse_record_id(iss, payment.id) || !(iss >> readerToken) ||
            !parse_record_date(iss, payment.paidOn) || !(iss >> totalToken) ||
            !(iss >> allocCountToken)) {
            error = line_label(index) +
                    "缴费记录格式错误（应为：缴费编号 读者编号 缴费日期 总金额分 分配条数）。";
            return false;
        }
        std::int64_t parsedReader = 0;
        if (!parse_strict_positive_int64(readerToken, parsedReader) ||
            parsedReader > std::numeric_limits<int>::max()) {
            error = line_label(index) + "缴费记录读者编号不合法：" + readerToken;
            return false;
        }
        payment.readerId = static_cast<int>(parsedReader);
        if (!parse_strict_positive_int64(totalToken, payment.totalCents)) {
            error = line_label(index) + "缴费总金额不合法（须为正整数分）：" +
                    totalToken;
            return false;
        }
        std::size_t allocCount = 0;
        if (!parse_strict_positive_size(allocCountToken, allocCount)) {
            error = line_label(index) + "缴费分配条数不合法：" + allocCountToken;
            return false;
        }
        std::string extra;
        if (iss >> extra) {
            error = line_label(index) + "缴费记录头后存在多余内容。";
            return false;
        }
        ++index;

        payment.allocations.reserve(allocCount);
        for (std::size_t a = 0; a < allocCount; ++a) {
            if (index >= lines.size()) {
                error = "数据文件不完整：缴费分配明细在结束前被截断。";
                return false;
            }
            std::istringstream aiss(lines[index]);
            PaymentAllocation alloc;
            std::string amountToken;
            if (!parse_record_id(aiss, alloc.loanId) ||
                !(aiss >> amountToken)) {
                error = line_label(index) +
                        "缴费分配明细格式错误（应为：借阅编号 分配金额分）。";
                return false;
            }
            if (!parse_strict_positive_int64(amountToken, alloc.amountCents)) {
                error = line_label(index) +
                        "缴费分配金额不合法（须为正整数分）：" + amountToken;
                return false;
            }
            std::string allocExtra;
            if (aiss >> allocExtra) {
                error = line_label(index) + "缴费分配明细后存在多余内容。";
                return false;
            }
            payment.allocations.push_back(alloc);
            ++index;
        }
        snapshot.payments.push_back(std::move(payment));
    }
    return true;
}

bool parse_library_text(const std::string& content, LibrarySnapshot& snapshot,
                        std::string& error, int* outVersion = nullptr) {
    if (outVersion != nullptr) {
        *outVersion = 0;
    }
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
                "缺少格式标识，应为「library-data 9」（可能不是本程序的 "
                "UTF-8 数据文件）。";
        return false;
    }
    std::string headerExtra;
    if (headerStream >> headerExtra) {
        error = line_label(index) + "格式标识行存在多余内容。";
        return false;
    }
    if (version != kFormatVersion &&
        version != kLegacyV8FormatVersion &&
        version != kLegacyV7FormatVersion &&
        version != kLegacyV6FormatVersion &&
        version != kLegacyV5FormatVersion &&
        version != kLegacyV4FormatVersion &&
        version != kLegacyV3FormatVersion &&
        version != kLegacyV2FormatVersion &&
        version != kLegacyV1FormatVersion) {
        error = line_label(index) +
                "不支持的数据格式版本（当前支持 library-data 9，可读取 "
                "library-data 1～8）：" +
                lines[index];
        return false;
    }
    if (outVersion != nullptr) {
        *outVersion = version;
    }
    const bool hasCategories = version >= kLegacyV2FormatVersion;
    const bool hasCopyMetadata = version >= kLegacyV3FormatVersion;
    const bool hasCopyStatus = version >= kEntityStatusMinVersion;
    const bool hasReaderStatus = version >= kEntityStatusMinVersion;
    ReaderFormat readerFormat = ReaderFormat::None;
    if (version == kLegacyV6FormatVersion) {
        readerFormat = ReaderFormat::V6SingleContact;
    } else if (version >= kLegacyV7FormatVersion) {
        readerFormat = ReaderFormat::V7SplitContacts;
    }
    LoanRenewalFormat renewalFormat = LoanRenewalFormat::None;
    if (version == kLegacyV4FormatVersion) {
        renewalFormat = LoanRenewalFormat::V4Single;
    } else if (version >= kLegacyV5FormatVersion) {
        renewalFormat = LoanRenewalFormat::V5List;
    }
    const bool hasFineApplicable =
        version >= kPaymentsAndFineApplicableMinVersion;
    const bool hasPayments = version >= kPaymentsAndFineApplicableMinVersion;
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
        !parse_copies_section(lines, index, count, hasCopyMetadata,
                              hasCopyStatus, snapshot, error)) {
        return false;
    }
    if (!read_section_header(lines, index, "readers", count, error) ||
        !parse_readers_section(lines, index, count, readerFormat,
                               hasReaderStatus, snapshot, error)) {
        return false;
    }
    if (!read_section_header(lines, index, "loans", count, error) ||
        !parse_loans_section(lines, index, count, renewalFormat,
                             hasFineApplicable, snapshot, error)) {
        return false;
    }
    if (hasPayments) {
        if (!read_section_header(lines, index, "payments", count, error) ||
            !parse_payments_section(lines, index, count, snapshot, error)) {
            return false;
        }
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
            << ' ' << std::quoted(copy.location) << ' '
            << (copy.withdrawn ? 1 : 0) << '\n';
    }

    out << "readers " << library.readers().size() << '\n';
    for (const Reader& reader : library.readers()) {
        out << reader.id << ' ' << std::quoted(reader.name) << ' '
            << std::quoted(reader.phone) << ' ' << std::quoted(reader.email)
            << ' ' << std::quoted(reader.legacyContact) << ' '
            << (reader.enabled ? 1 : 0) << '\n';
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
        out << ' ' << (loan.fineApplicable ? 1 : 0) << '\n';
    }

    out << "payments " << library.payments().size() << '\n';
    for (const PaymentRecord& payment : library.payments()) {
        out << payment.id << ' ' << payment.readerId << ' '
            << date_util::format(payment.paidOn) << ' ' << payment.totalCents
            << ' ' << payment.allocations.size() << '\n';
        for (const PaymentAllocation& alloc : payment.allocations) {
            out << alloc.loanId << ' ' << alloc.amountCents << '\n';
        }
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

bool read_raw_file(const std::filesystem::path& file,
                   std::string& bytesOut,
                   std::string& sha256Out,
                   std::string& error) {
    bytesOut.clear();
    sha256Out.clear();
    error.clear();
    if (!read_file_bytes(file, bytesOut, error)) {
        return false;
    }
    sha256Out = sha256::hexDigest(bytesOut);
    return true;
}

bool save_raw_bytes_atomic(const std::filesystem::path& file,
                           const std::string& bytes,
                           std::string& error) {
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

    if (!write_file_contents(temporary, bytes, error)) {
        std::error_code ignored;
        std::filesystem::remove(temporary, ignored);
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

FileInspectOutcome inspect_library_file(const std::filesystem::path& file) {
    FileInspectOutcome outcome;
    std::error_code existsError;
    const bool exists = std::filesystem::exists(file, existsError);
    if (existsError) {
        outcome.error = "无法检查数据文件：" + path_to_utf8(file);
        return outcome;
    }
    if (!exists) {
        return outcome;
    }
    std::error_code typeError;
    if (!std::filesystem::is_regular_file(file, typeError) || typeError) {
        outcome.exists = true;
        outcome.error = "目标路径不是普通数据文件：" + path_to_utf8(file);
        return outcome;
    }
    outcome.exists = true;

    std::string bytes;
    std::string sha;
    std::string readErr;
    if (!read_raw_file(file, bytes, sha, readErr)) {
        outcome.error = readErr;
        return outcome;
    }
    outcome.sizeBytes = bytes.size();
    outcome.sha256 = sha;

    if (text::trim(bytes).empty()) {
        outcome.error = "数据文件为空。";
        return outcome;
    }

    LibrarySnapshot snapshot;
    int version = 0;
    std::string parseErr;
    if (!parse_library_text(bytes, snapshot, parseErr, &version)) {
        outcome.formatVersion = version;
        outcome.error = parseErr;
        return outcome;
    }
    outcome.formatVersion = version;

    Library candidate;
    std::string validationError;
    if (!candidate.restoreFromSnapshot(snapshot, validationError)) {
        outcome.error = "数据文件内容不合法：" + validationError;
        return outcome;
    }
    outcome.library = std::move(candidate);
    outcome.ok = true;
    return outcome;
}

LoadOutcome load_library(const std::filesystem::path& file, Library& target) {
    LoadOutcome outcome;
    FileInspectOutcome inspected = inspect_library_file(file);
    if (!inspected.exists) {
        if (!inspected.error.empty()) {
            outcome.error = inspected.error;
            return outcome;
        }
        outcome.fileMissing = true;
        return outcome;
    }
    if (!inspected.ok) {
        outcome.error = inspected.error;
        return outcome;
    }
    target = std::move(inspected.library);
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

    if (failurePoint == SaveFailurePoint::Write) {
        error = "模拟写入临时文件失败（验证注入）。";
        return false;
    }

    const std::string content = build_content(library);
    if (failurePoint == SaveFailurePoint::Replace) {
        std::filesystem::path temporary = file;
        temporary += ".tmp";
        if (write_file_contents(temporary, content, error)) {
            std::error_code ignored;
            std::filesystem::remove(temporary, ignored);
        }
        error = "模拟最终替换数据文件失败（验证注入）。";
        return false;
    }

    return save_raw_bytes_atomic(file, content, error);
}

}  // namespace storage
