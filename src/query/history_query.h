#pragma once

#include <cstddef>
#include <cstdint>
#include <optional>
#include <string>
#include <vector>

#include "model/library.h"
#include "model/loan.h"
#include "model/payment.h"
#include "query/book_catalog.h"
#include "query/loan_query.h"
#include "query/reader_query.h"
#include "util/date.h"

namespace query {

enum class HistoryQueryStatus {
    Ok,
    ReaderNotFound,
    BookNotFound,
    CopyNotFound,
};

struct LoanPaymentAllocationDto {
    int paymentId = 0;
    date_util::Date paidOn;
    std::int64_t amountCents = 0;
    std::int64_t paymentTotalCents = 0;
};

struct HistoryLoanItem {
    int loanId = 0;
    int readerId = 0;
    std::string readerName;
    bool readerEnabled = true;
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
    std::vector<LoanPaymentAllocationDto> paymentAllocations;
};

struct HistorySummaryCounts {
    std::size_t totalLoans = 0;
    std::size_t activeLoans = 0;
    std::size_t overdueLoans = 0;
    std::size_t returnedLoans = 0;
    std::size_t totalPayments = 0;
};

struct ReaderHistoryResult {
    HistoryQueryStatus status = HistoryQueryStatus::ReaderNotFound;
    date_util::Date asOf;
    ReaderSummaryItem reader;
    HistorySummaryCounts summary;
    std::vector<HistoryLoanItem> items;
    std::vector<PaymentRecord> payments;
};

struct BookHistoryResult {
    HistoryQueryStatus status = HistoryQueryStatus::BookNotFound;
    date_util::Date asOf;
    BookSummaryItem book;
    std::vector<BookCopyDetailItem> copies;
    HistorySummaryCounts summary;
    std::vector<HistoryLoanItem> items;
};

struct CopyHistoryResult {
    HistoryQueryStatus status = HistoryQueryStatus::CopyNotFound;
    date_util::Date asOf;
    BookSummaryItem book;
    BookCopyDetailItem copy;
    HistorySummaryCounts summary;
    std::vector<HistoryLoanItem> items;
};

// 按固定排序（借阅编号降序 loanIdDesc）构建读者、书目、单册完整历史明细，包含正常已还零费用记录。
ReaderHistoryResult build_reader_history(const Library& library,
                                         int readerId,
                                         const date_util::Date& asOf);

BookHistoryResult build_book_history(const Library& library,
                                     int bookId,
                                     const date_util::Date& asOf);

CopyHistoryResult build_copy_history(const Library& library,
                                     int copyId,
                                     const date_util::Date& asOf);

}  // namespace query
