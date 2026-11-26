#pragma once

#include <cstddef>
#include <cstdint>
#include <optional>
#include <string>
#include <vector>

#include "model/library.h"
#include "model/loan.h"
#include "query/book_catalog.h"
#include "query/reader_query.h"
#include "util/date.h"

namespace query {

enum class LoanQueryStatus {
    Ok,
    ReaderNotFound,
    CopyNotFound,
    LoanNotFound,
};

enum class LoanListStateFilter {
    Active,
    All,
};

enum class LoanRecordDisplayState {
    Active,
    Overdue,
    Returned,
    InvalidDate,
};

enum class BorrowPreviewReason {
    Ok,
    ReaderNotFound,
    ReaderDisabled,
    CopyNotFound,
    CopyWithdrawn,
    AlreadyBorrowed,
    HasOverdue,
    HasUnpaidFine,
    HasOverdueAndUnpaidFine,
    LimitReached,
    BorrowedBeforePreviousReturn,
    DueDateOutOfRange,
    InvalidDate,
};

struct LoanFineDto {
    bool fineValid = true;
    bool fineApplicable = true;
    std::int64_t overdueDays = 0;
    std::int64_t accruedCents = 0;
    std::int64_t paidCents = 0;
    std::int64_t unpaidCents = 0;
    std::string errorMessage;
};

struct LoanRenewalEligibilityDto {
    bool evaluationValid = true;
    bool eligible = false;
    RenewalEligibilityStatus status = RenewalEligibilityStatus::LoanNotFound;
    std::size_t renewalCount = 0;
    std::size_t maxRenewals = kMaxRenewals;
    date_util::Date currentDueOn;
    std::optional<date_util::Date> newDueOn;
    std::optional<date_util::Date> openOn;
    std::optional<long long> daysUntilDue;
    std::string reasonMessage;
};

struct LoanRecordItem {
    int loanId = 0;
    int readerId = 0;
    std::string readerName;
    bool readerEnabled = true;
    bool readerHasPhone = false;
    std::string readerPhoneLast4;
    int copyId = 0;
    bool copyWithdrawn = false;
    int bookId = 0;
    std::string bookTitle;
    std::string bookAuthor;
    std::string bookIsbn;
    std::string copyLocation;
    date_util::Date borrowedOn;
    date_util::Date dueOn;
    std::optional<date_util::Date> returnedOn;
    LoanRecordDisplayState displayState = LoanRecordDisplayState::Active;
    std::optional<long long> daysDelta;
    std::size_t renewalCount = 0;
    std::size_t maxRenewals = kMaxRenewals;
    std::vector<Renewal> renewals;
    LoanFineDto fine;
    LoanRenewalEligibilityDto renewal;
};

struct ReaderLoansResult {
    LoanQueryStatus status = LoanQueryStatus::Ok;
    date_util::Date asOf;
    LoanListStateFilter stateFilter = LoanListStateFilter::Active;
    ReaderSummaryItem reader;
    std::size_t totalActiveCount = 0;
    std::vector<LoanRecordItem> items;
};

struct CopyActiveLoansResult {
    LoanQueryStatus status = LoanQueryStatus::Ok;
    date_util::Date asOf;
    int copyId = 0;
    int bookId = 0;
    std::string bookTitle;
    std::string bookAuthor;
    std::string copyLocation;
    bool copyWithdrawn = false;
    bool onLoan = false;
    std::vector<LoanRecordItem> items;
};

struct LoanDetailResult {
    LoanQueryStatus status = LoanQueryStatus::LoanNotFound;
    date_util::Date asOf;
    LoanRecordItem loan;
    ReaderSummaryItem reader;
    BookSummaryItem book;
};

struct BorrowPreviewResult {
    LoanQueryStatus status = LoanQueryStatus::Ok;
    date_util::Date asOf;
    bool allowed = false;
    BorrowPreviewReason reason = BorrowPreviewReason::Ok;
    std::string reasonMessage;
    date_util::Date proposedBorrowedOn;
    std::optional<date_util::Date> proposedDueOn;
    int loanTermDays = 30;
    ReaderSummaryItem reader;
    BookSummaryItem book;
    BookCopyDetailItem copy;
};

// 构建单条借阅记录完整 DTO（含按 asOf 计算的费用明细、续借资格及真实关联身份）。
// 若日期或历史事件导致费用/续借无法判定，明确将对应 valid 标记置为 false，绝不伪装为 0 欠费。
LoanRecordItem build_loan_record_item(const Library& library,
                                      const Loan& loan,
                                      const date_util::Date& asOf);

// 按读者检索未还记录或全部历史借阅（不存在读者返回 ReaderNotFound）。
ReaderLoansResult list_loans_by_reader(const Library& library,
                                       int readerId,
                                       LoanListStateFilter filter,
                                       const date_util::Date& asOf);

// 按馆藏副本查找当前未还记录（不存在副本返回 CopyNotFound；未借出返回 0 条结果）。
CopyActiveLoansResult find_active_loan_by_copy(const Library& library,
                                              int copyId,
                                              const date_util::Date& asOf);

// 查询单条借阅详情及其当前关联读者摘要与书籍摘要。
LoanDetailResult get_loan_detail(const Library& library,
                                 int loanId,
                                 const date_util::Date& asOf);

// 只读预检借出操作（不分配借阅编号）：复用核心 borrowEligibility 与日期边界判定。
BorrowPreviewResult preview_borrow(const Library& library,
                                   int readerId,
                                   int copyId,
                                   const date_util::Date& asOf);

}  // namespace query
