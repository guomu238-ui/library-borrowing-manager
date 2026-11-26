#pragma once

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

#include "model/library.h"
#include "util/date.h"

namespace query {

enum class ReaderQueryStatus {
    Ok,
    ReaderNotFound,
};

enum class ReaderFilter {
    All,
    MissingPhone,
    Restricted,
};

enum class ReaderActiveLoanState {
    Active,
    Overdue,
    InvalidDate,
};

struct ReaderContactDto {
    bool hasPhone = false;
    std::string phone;
    std::string phoneLast4;
    bool hasEmail = false;
    std::string email;
    bool hasLegacy = false;
    std::string legacyContact;
};

struct ReaderEligibilityDto {
    bool evaluationValid = true;
    BorrowEligibilityStatus status = BorrowEligibilityStatus::Ok;
    std::size_t maxActiveLoans = kMaxActiveLoans;
    std::size_t activeCount = 0;
    std::size_t overdueCount = 0;
    std::int64_t unpaidFineCents = 0;
    bool canBorrow = false;
    std::string errorMessage;
};

struct ReaderSummaryItem {
    int id = 0;
    std::string name;
    bool enabled = true;
    ReaderContactDto contact;
    ReaderEligibilityDto eligibility;
};

struct ReaderListResult {
    ReaderQueryStatus status = ReaderQueryStatus::Ok;
    date_util::Date asOf;
    std::string keyword;
    ReaderFilter filter = ReaderFilter::All;
    std::size_t totalReaders = 0;
    std::size_t matchedCount = 0;
    std::vector<ReaderSummaryItem> items;
};

struct ReaderActiveLoanItem {
    int loanId = 0;
    int copyId = 0;
    int bookId = 0;
    std::string bookTitle;
    date_util::Date borrowedOn;
    date_util::Date dueOn;
    std::size_t renewalCount = 0;
    ReaderActiveLoanState displayState = ReaderActiveLoanState::Active;
};

struct ReaderDetailResult {
    ReaderQueryStatus status = ReaderQueryStatus::ReaderNotFound;
    date_util::Date asOf;
    ReaderSummaryItem reader;
    std::vector<ReaderActiveLoanItem> activeLoans;
};

// 为单名已存在读者构建只读摘要（联系信息 + 指定日期下的借阅资格判定）。
// 不依赖 HTTP，绝不改写数据文件。
ReaderSummaryItem build_reader_summary(const Library& library,
                                       const Reader& reader,
                                       const date_util::Date& asOf);

// 在全库读者中按关键词与筛选条件检索：
// - 关键词去首尾空白（普通空格／U+3000）后，若为纯正整数则在整数范围内按编号精确查找；
//   否则调用 Library::searchReadersByName 做忽略 ASCII 大小写姓名子串匹配；
// - 结果严格按 readerId 升序排列；totalReaders 始终反映全库总数，不随筛选缩小。
ReaderListResult list_readers(const Library& library,
                              const std::string& keyword,
                              ReaderFilter filter,
                              const date_util::Date& asOf);

// 获取指定读者的基本信息、借阅资格摘要与当前未归还借阅明细（按 loanId 升序）。
ReaderDetailResult get_reader_detail(const Library& library,
                                     int readerId,
                                     const date_util::Date& asOf);

}  // namespace query
