#include "query/history_query.h"

#include <algorithm>
#include <unordered_map>
#include <unordered_set>

#include "model/fine.h"

namespace query {

namespace {

bool isDateConsistent(const Loan& loan, const date_util::Date& asOf) {
    if (!date_util::isValid(asOf)) {
        return false;
    }
    if (date_util::compare(asOf, loan.borrowedOn) < 0) {
        return false;
    }
    if (!loan.renewals.empty() &&
        date_util::compare(asOf, loan.renewals.back().renewedOn) < 0) {
        return false;
    }
    if (loan.returnedOn.has_value() &&
        date_util::compare(asOf, loan.returnedOn.value()) < 0) {
        return false;
    }
    return true;
}

std::vector<HistoryLoanItem> buildHistoryItems(
    const Library& library,
    std::vector<const Loan*> matchingLoans,
    const date_util::Date& asOf,
    HistorySummaryCounts& summaryOut) {
    std::sort(matchingLoans.begin(), matchingLoans.end(),
              [](const Loan* left, const Loan* right) {
                  return left->id > right->id;
              });

    std::unordered_map<int, std::int64_t> paidByLoan;
    std::unordered_map<int, std::vector<LoanPaymentAllocationDto>> allocsByLoan;
    std::unordered_set<int> readersWithFuturePayment;
    bool paidOverflow = false;
    const bool validAsOf = date_util::isValid(asOf);

    for (const PaymentRecord& payment : library.payments()) {
        if (!validAsOf || date_util::compare(asOf, payment.paidOn) < 0) {
            readersWithFuturePayment.insert(payment.readerId);
        }
        for (const PaymentAllocation& alloc : payment.allocations) {
            std::int64_t nextSum = 0;
            if (!fine::checkedAdd(paidByLoan[alloc.loanId], alloc.amountCents,
                                  nextSum)) {
                paidOverflow = true;
            } else {
                paidByLoan[alloc.loanId] = nextSum;
            }
            allocsByLoan[alloc.loanId].push_back(LoanPaymentAllocationDto{
                payment.id, payment.paidOn, alloc.amountCents, payment.totalCents});
        }
    }

    for (auto& entry : allocsByLoan) {
        std::sort(entry.second.begin(), entry.second.end(),
                  [](const LoanPaymentAllocationDto& l,
                     const LoanPaymentAllocationDto& r) {
                      const int cmp = date_util::compare(l.paidOn, r.paidOn);
                      if (cmp != 0) {
                          return cmp < 0;
                      }
                      return l.paymentId < r.paymentId;
                  });
    }

    std::vector<HistoryLoanItem> items;
    items.reserve(matchingLoans.size());
    summaryOut.totalLoans = matchingLoans.size();

    for (const Loan* loan : matchingLoans) {
        HistoryLoanItem item;
        item.loanId = loan->id;
        item.readerId = loan->readerId;
        if (const Reader* reader = library.findReader(loan->readerId)) {
            item.readerName = reader->name;
            item.readerEnabled = reader->enabled;
        }
        item.copyId = loan->copyId;
        if (const BookCopy* copy = library.findCopy(loan->copyId)) {
            item.copyWithdrawn = copy->withdrawn;
            item.copyLocation = copy->location;
            item.bookId = copy->bookId;
            if (const Book* book = library.findBook(copy->bookId)) {
                item.bookTitle = book->title;
                item.bookAuthor = book->author;
                item.bookIsbn = book->isbn;
            }
        }
        item.borrowedOn = loan->borrowedOn;
        item.dueOn = loan->dueOn;
        item.returnedOn = loan->returnedOn;
        item.renewalCount = loan->renewals.size();
        item.maxRenewals = kMaxRenewals;
        item.renewals = loan->renewals;

        const bool dateOk = isDateConsistent(*loan, asOf);
        if (!dateOk) {
            item.displayState = LoanRecordDisplayState::InvalidDate;
        } else if (loan->returnedOn.has_value()) {
            item.displayState = LoanRecordDisplayState::Returned;
            ++summaryOut.returnedLoans;
        } else {
            const bool overdue =
                library.loanDisplayState(*loan, asOf) == LoanDisplayState::Overdue;
            item.displayState = overdue ? LoanRecordDisplayState::Overdue
                                        : LoanRecordDisplayState::Active;
            item.daysDelta = date_util::diffDays(asOf, loan->dueOn);
            ++summaryOut.activeLoans;
            if (overdue) {
                ++summaryOut.overdueLoans;
            }
        }

        item.fine.fineApplicable = loan->fineApplicable;
        const bool futurePay =
            readersWithFuturePayment.count(loan->readerId) > 0;
        if (!dateOk || futurePay || paidOverflow) {
            item.fine.fineValid = false;
            item.fine.errorMessage =
                "存在晚于当前查询日期的借还或缴费日期（或计费溢出），暂无法核算金额。";
        } else {
            const auto paidIt = paidByLoan.find(loan->id);
            const std::int64_t paidCents =
                paidIt != paidByLoan.end() ? paidIt->second : 0;
            const date_util::Date evalEnd =
                loan->returnedOn.has_value() ? loan->returnedOn.value() : asOf;
            const fine::LoanFineDetail detail =
                fine::calculateLoanFine(*loan, evalEnd, paidCents);
            if (detail.status != fine::LoanFineStatus::Ok) {
                item.fine.fineValid = false;
                item.fine.errorMessage = "费用计算异常或溢出，暂无法核算金额。";
            } else {
                item.fine.fineValid = true;
                item.fine.overdueDays = detail.overdueDays;
                item.fine.accruedCents = detail.accruedCents;
                item.fine.paidCents = detail.paidCents;
                item.fine.unpaidCents = detail.unpaidCents;
            }
        }

        const auto allocIt = allocsByLoan.find(loan->id);
        if (allocIt != allocsByLoan.end()) {
            item.paymentAllocations = allocIt->second;
        }
        items.push_back(std::move(item));
    }
    return items;
}

}  // namespace

ReaderHistoryResult build_reader_history(const Library& library,
                                         int readerId,
                                         const date_util::Date& asOf) {
    ReaderHistoryResult result;
    result.asOf = asOf;
    const Reader* reader = library.findReader(readerId);
    if (reader == nullptr) {
        result.status = HistoryQueryStatus::ReaderNotFound;
        return result;
    }

    result.status = HistoryQueryStatus::Ok;
    result.reader = build_reader_summary(library, *reader, asOf);

    std::vector<const Loan*> matchingLoans;
    for (const Loan& loan : library.loans()) {
        if (loan.readerId == readerId) {
            matchingLoans.push_back(&loan);
        }
    }
    result.items =
        buildHistoryItems(library, std::move(matchingLoans), asOf, result.summary);

    for (const PaymentRecord& p : library.payments()) {
        if (p.readerId == readerId) {
            result.payments.push_back(p);
        }
    }
    std::sort(result.payments.begin(), result.payments.end(),
              [](const PaymentRecord& left, const PaymentRecord& right) {
                  return left.id > right.id;
              });
    result.summary.totalPayments = result.payments.size();
    return result;
}

BookHistoryResult build_book_history(const Library& library,
                                     int bookId,
                                     const date_util::Date& asOf) {
    BookHistoryResult result;
    result.asOf = asOf;
    const BookDetailResult bookDetail = get_book_detail(library, bookId);
    if (bookDetail.status == BookQueryStatus::BookNotFound) {
        result.status = HistoryQueryStatus::BookNotFound;
        return result;
    }

    result.status = HistoryQueryStatus::Ok;
    result.book = bookDetail.book;
    result.copies = bookDetail.copies;

    std::unordered_set<int> copyIds;
    for (const BookCopyDetailItem& copy : result.copies) {
        copyIds.insert(copy.id);
    }

    std::vector<const Loan*> matchingLoans;
    for (const Loan& loan : library.loans()) {
        if (copyIds.count(loan.copyId) > 0) {
            matchingLoans.push_back(&loan);
        }
    }
    result.items =
        buildHistoryItems(library, std::move(matchingLoans), asOf, result.summary);
    return result;
}

CopyHistoryResult build_copy_history(const Library& library,
                                     int copyId,
                                     const date_util::Date& asOf) {
    CopyHistoryResult result;
    result.asOf = asOf;
    const BookCopy* copy = library.findCopy(copyId);
    if (copy == nullptr) {
        result.status = HistoryQueryStatus::CopyNotFound;
        return result;
    }

    const BookDetailResult bookDetail = get_book_detail(library, copy->bookId);
    if (bookDetail.status != BookQueryStatus::Ok) {
        result.status = HistoryQueryStatus::CopyNotFound;
        return result;
    }

    result.status = HistoryQueryStatus::Ok;
    result.book = bookDetail.book;
    for (const BookCopyDetailItem& item : bookDetail.copies) {
        if (item.id == copyId) {
            result.copy = item;
            break;
        }
    }

    std::vector<const Loan*> matchingLoans;
    for (const Loan& loan : library.loans()) {
        if (loan.copyId == copyId) {
            matchingLoans.push_back(&loan);
        }
    }
    result.items =
        buildHistoryItems(library, std::move(matchingLoans), asOf, result.summary);
    return result;
}

}  // namespace query
