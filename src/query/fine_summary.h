#pragma once

#include <cstddef>
#include <cstdint>
#include <optional>
#include <string>
#include <vector>

#include "model/library.h"
#include "model/payment.h"
#include "util/date.h"

namespace query {

enum class FineQueryStatus {
    Ok,
    ReaderNotFound,
    InvalidDate,
    Overflow,
};

struct ReaderLoanFineItem {
    int loanId = 0;
    int copyId = 0;
    int bookId = 0;
    std::string bookTitle;
    date_util::Date dueOn;
    std::optional<date_util::Date> returnedOn;
    bool fineApplicable = true;
    bool overdueCurrently = false;
    std::int64_t overdueDays = 0;
    std::int64_t accruedCents = 0;
    std::int64_t paidCents = 0;
    std::int64_t unpaidCents = 0;
};

struct ReaderFineSummary {
    FineQueryStatus status = FineQueryStatus::InvalidDate;
    int readerId = 0;
    std::string readerName;
    std::string phone;
    std::string email;
    std::string legacyContact;
    date_util::Date asOf;
    std::size_t overdueLoanCount = 0;
    std::int64_t totalAccruedCents = 0;
    std::int64_t totalPaidCents = 0;
    std::int64_t totalUnpaidCents = 0;
    // 该读者在当前/历史上产生过费用、未归还或启用前免追收的借阅明细，按 loanId 升序。
    std::vector<ReaderLoanFineItem> items;
    // 该读者的已登记缴费事件（不可修改或覆盖），按 paidOn 升序、同日按 paymentId 升序。
    std::vector<PaymentRecord> payments;
};

struct UnpaidFineReaderItem {
    int readerId = 0;
    std::string readerName;
    std::string phone;
    std::string email;
    std::string legacyContact;
    std::size_t overdueCount = 0;
    std::int64_t unpaidCents = 0;
};

struct UnpaidFinesOverview {
    FineQueryStatus status = FineQueryStatus::InvalidDate;
    date_util::Date asOf;
    std::size_t unpaidReaderCount = 0;
    std::int64_t totalUnpaidCents = 0;
    // 按欠费金额降序、同金额按 readerId 升序；包含已归还全部书籍但仍欠费的读者。
    std::vector<UnpaidFineReaderItem> items;
};

// 只读生成指定读者在 asOf 下的费用汇总、逐笔借阅计费与缴费历史。
// 若 asOf 非法或早于该读者任一已登记缴费日期，返回 InvalidDate。
ReaderFineSummary build_reader_fine_summary(const Library& library,
                                            int readerId,
                                            const date_util::Date& asOf);

// 只读生成全库欠费未结清读者名单（一名读者一行），关联手机号、邮箱及旧联系资料。
// 若 asOf 非法或早于库中任一已登记缴费日期，返回 InvalidDate。
UnpaidFinesOverview build_unpaid_fines_overview(const Library& library,
                                                const date_util::Date& asOf);

}  // namespace query
