#include "query/fine_summary.h"

#include <algorithm>
#include <unordered_map>

#include "model/fine.h"

namespace query {

namespace {

std::unordered_map<int, std::int64_t> accumulatePaidByLoan(
    const Library& library) {
    std::unordered_map<int, std::int64_t> paidByLoan;
    for (const PaymentRecord& payment : library.payments()) {
        for (const PaymentAllocation& alloc : payment.allocations) {
            std::int64_t sum = 0;
            if (fine::checkedAdd(paidByLoan[alloc.loanId], alloc.amountCents,
                                 sum)) {
                paidByLoan[alloc.loanId] = sum;
            }
        }
    }
    return paidByLoan;
}

}  // namespace

ReaderFineSummary build_reader_fine_summary(const Library& library,
                                            int readerId,
                                            const date_util::Date& asOf) {
    ReaderFineSummary summary;
    summary.readerId = readerId;
    if (!date_util::isValid(asOf)) {
        summary.status = FineQueryStatus::InvalidDate;
        return summary;
    }
    const Reader* reader = library.findReader(readerId);
    if (reader == nullptr) {
        summary.status = FineQueryStatus::ReaderNotFound;
        return summary;
    }

    summary.readerName = reader->name;
    summary.phone = reader->phone;
    summary.email = reader->email;
    summary.legacyContact = reader->legacyContact;
    summary.asOf = asOf;

    // 校验查询日期不得早于该读者已有付款记录日期，也不得早于任何关联归还日期。
    for (const PaymentRecord& payment : library.payments()) {
        if (payment.readerId != readerId) {
            continue;
        }
        if (date_util::compare(asOf, payment.paidOn) < 0) {
            summary.status = FineQueryStatus::InvalidDate;
            return summary;
        }
        summary.payments.push_back(payment);
    }
    std::sort(summary.payments.begin(), summary.payments.end(),
              [](const PaymentRecord& left, const PaymentRecord& right) {
                  const int cmp = date_util::compare(left.paidOn, right.paidOn);
                  if (cmp != 0) {
                      return cmp < 0;
                  }
                  return left.id < right.id;
              });

    std::unordered_map<int, const BookCopy*> copyById;
    for (const BookCopy& copy : library.copies()) {
        copyById.emplace(copy.id, &copy);
    }
    std::unordered_map<int, const Book*> bookById;
    for (const Book& book : library.books()) {
        bookById.emplace(book.id, &book);
    }
    const std::unordered_map<int, std::int64_t> paidByLoan =
        accumulatePaidByLoan(library);

    for (const Loan& loan : library.loans()) {
        if (loan.readerId != readerId) {
            continue;
        }
        const auto paidIt = paidByLoan.find(loan.id);
        const std::int64_t paidCents =
            paidIt != paidByLoan.end() ? paidIt->second : 0;
        const fine::LoanFineDetail detail =
            fine::calculateLoanFine(loan, asOf, paidCents);
        if (detail.status == fine::LoanFineStatus::InvalidDate) {
            summary.status = FineQueryStatus::InvalidDate;
            return summary;
        }
        if (detail.status == fine::LoanFineStatus::Overflow ||
            detail.status == fine::LoanFineStatus::Overpaid) {
            summary.status = FineQueryStatus::Overflow;
            return summary;
        }

        const bool overdueNow = library.isLoanOverdue(loan, asOf);
        if (overdueNow) {
            ++summary.overdueLoanCount;
        }

        std::int64_t nextAccrued = 0;
        std::int64_t nextPaid = 0;
        std::int64_t nextUnpaid = 0;
        if (!fine::checkedAdd(summary.totalAccruedCents, detail.accruedCents,
                              nextAccrued) ||
            !fine::checkedAdd(summary.totalPaidCents, detail.paidCents,
                              nextPaid) ||
            !fine::checkedAdd(summary.totalUnpaidCents, detail.unpaidCents,
                              nextUnpaid)) {
            summary.status = FineQueryStatus::Overflow;
            return summary;
        }
        summary.totalAccruedCents = nextAccrued;
        summary.totalPaidCents = nextPaid;
        summary.totalUnpaidCents = nextUnpaid;

        // 展示所有：仍未归还、或产生过费用、或启用前已归还免追收的历史借阅。
        if (loan.returnedOn.has_value() && detail.accruedCents == 0 &&
            detail.paidCents == 0 && detail.exemptLegacyReturned) {
            // 启用前已归还的旧历史：仍保留在借阅明细中标明“启用前已归还，不追收”。
        } else if (loan.returnedOn.has_value() && detail.accruedCents == 0 &&
                   detail.paidCents == 0 && !detail.exemptLegacyReturned) {
            // 启用后按时归还（0 费用且无缴费）的普通历史不干扰费用明细清单。
            continue;
        }

        ReaderLoanFineItem item;
        item.loanId = loan.id;
        item.copyId = loan.copyId;
        const auto copyIt = copyById.find(loan.copyId);
        if (copyIt != copyById.end()) {
            item.bookId = copyIt->second->bookId;
            const auto bookIt = bookById.find(item.bookId);
            if (bookIt != bookById.end()) {
                item.bookTitle = bookIt->second->title;
            }
        }
        item.dueOn = loan.dueOn;
        item.returnedOn = loan.returnedOn;
        item.fineApplicable = loan.fineApplicable;
        item.overdueCurrently = overdueNow;
        item.overdueDays = detail.overdueDays;
        item.accruedCents = detail.accruedCents;
        item.paidCents = detail.paidCents;
        item.unpaidCents = detail.unpaidCents;
        summary.items.push_back(std::move(item));
    }

    std::sort(summary.items.begin(), summary.items.end(),
              [](const ReaderLoanFineItem& left,
                 const ReaderLoanFineItem& right) {
                  return left.loanId < right.loanId;
              });

    summary.status = FineQueryStatus::Ok;
    return summary;
}

UnpaidFinesOverview build_unpaid_fines_overview(const Library& library,
                                                const date_util::Date& asOf) {
    UnpaidFinesOverview overview;
    if (!date_util::isValid(asOf)) {
        overview.status = FineQueryStatus::InvalidDate;
        return overview;
    }
    overview.asOf = asOf;

    // 查询日期早于全库任一已登记付款日期时，不显示负欠费或自动退款。
    for (const PaymentRecord& payment : library.payments()) {
        if (date_util::compare(asOf, payment.paidOn) < 0) {
            overview.status = FineQueryStatus::InvalidDate;
            return overview;
        }
    }

    const std::unordered_map<int, std::int64_t> paidByLoan =
        accumulatePaidByLoan(library);
    std::unordered_map<int, UnpaidFineReaderItem> byReader;
    for (const Reader& reader : library.readers()) {
        UnpaidFineReaderItem item;
        item.readerId = reader.id;
        item.readerName = reader.name;
        item.phone = reader.phone;
        item.email = reader.email;
        item.legacyContact = reader.legacyContact;
        byReader.emplace(reader.id, std::move(item));
    }

    for (const Loan& loan : library.loans()) {
        const auto paidIt = paidByLoan.find(loan.id);
        const std::int64_t paidCents =
            paidIt != paidByLoan.end() ? paidIt->second : 0;
        const fine::LoanFineDetail detail =
            fine::calculateLoanFine(loan, asOf, paidCents);
        if (detail.status == fine::LoanFineStatus::InvalidDate) {
            overview.status = FineQueryStatus::InvalidDate;
            return overview;
        }
        if (detail.status == fine::LoanFineStatus::Overflow ||
            detail.status == fine::LoanFineStatus::Overpaid) {
            overview.status = FineQueryStatus::Overflow;
            return overview;
        }
        auto readerIt = byReader.find(loan.readerId);
        if (readerIt == byReader.end()) {
            continue;
        }
        if (library.isLoanOverdue(loan, asOf)) {
            ++readerIt->second.overdueCount;
        }
        if (detail.unpaidCents > 0) {
            std::int64_t nextReaderUnpaid = 0;
            if (!fine::checkedAdd(readerIt->second.unpaidCents,
                                  detail.unpaidCents, nextReaderUnpaid)) {
                overview.status = FineQueryStatus::Overflow;
                return overview;
            }
            readerIt->second.unpaidCents = nextReaderUnpaid;
        }
    }

    for (auto& entry : byReader) {
        if (entry.second.unpaidCents > 0) {
            std::int64_t nextTotal = 0;
            if (!fine::checkedAdd(overview.totalUnpaidCents,
                                  entry.second.unpaidCents, nextTotal)) {
                overview.status = FineQueryStatus::Overflow;
                return overview;
            }
            overview.totalUnpaidCents = nextTotal;
            overview.items.push_back(std::move(entry.second));
        }
    }

    std::sort(overview.items.begin(), overview.items.end(),
              [](const UnpaidFineReaderItem& left,
                 const UnpaidFineReaderItem& right) {
                  if (left.unpaidCents != right.unpaidCents) {
                      return left.unpaidCents > right.unpaidCents;
                  }
                  return left.readerId < right.readerId;
              });

    overview.unpaidReaderCount = overview.items.size();
    overview.status = FineQueryStatus::Ok;
    return overview;
}

}  // namespace query
