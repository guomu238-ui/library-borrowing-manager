#include "query/loan_query.h"

#include <algorithm>
#include <sstream>
#include <unordered_map>

#include "model/fine.h"
#include "query/book_catalog.h"

namespace query {

namespace {

std::unordered_map<int, std::int64_t> computePaidByLoan(const Library& library,
                                                        int readerId,
                                                        const date_util::Date& asOf,
                                                        bool& hasFuturePaymentOut) {
    hasFuturePaymentOut = false;
    std::unordered_map<int, std::int64_t> paidByLoan;
    if (!date_util::isValid(asOf)) {
        hasFuturePaymentOut = true;
        return paidByLoan;
    }
    for (const PaymentRecord& payment : library.payments()) {
        if (payment.readerId == readerId &&
            date_util::compare(asOf, payment.paidOn) < 0) {
            hasFuturePaymentOut = true;
        }
        for (const PaymentAllocation& alloc : payment.allocations) {
            std::int64_t sum = 0;
            if (!fine::checkedAdd(paidByLoan[alloc.loanId], alloc.amountCents, sum)) {
                hasFuturePaymentOut = true;
                return paidByLoan;
            }
            paidByLoan[alloc.loanId] = sum;
        }
    }
    return paidByLoan;
}

bool isLoanDateConsistentWithAsOf(const Loan& loan, const date_util::Date& asOf) {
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

std::string buildRenewalReasonMessage(const RenewalEligibility& elig,
                                      std::int64_t readerUnpaidCents,
                                      bool readerEvalValid) {
    switch (elig.status) {
        case RenewalEligibilityStatus::Ok:
            return "符合续借窗口（距应还日剩余 " +
                   std::to_string(elig.daysUntilDue) + " 天），可延期 30 天至 " +
                   date_util::format(elig.newDueOn);
        case RenewalEligibilityStatus::AlreadyReturned:
            return "该借阅记录已归还，无法续借。";
        case RenewalEligibilityStatus::RenewalLimitReached:
            return "已达到单次借阅最多续借 " + std::to_string(kMaxRenewals) +
                   " 次的上限。";
        case RenewalEligibilityStatus::NotYetOpen:
            return "距离应还日期还剩 " + std::to_string(elig.daysUntilDue) +
                   " 天，尚未进入续借开放窗口（" +
                   date_util::format(elig.openOn) + " 起开放，仅限最后 " +
                   std::to_string(kRenewalWindowDays) + " 天）。";
        case RenewalEligibilityStatus::ReaderHasOverdue:
            return "当前有逾期未还记录（虽无未结清费用），逾期归还前暂停续借。";
        case RenewalEligibilityStatus::ReaderHasUnpaidFine:
            return "仍有未结清逾期费用 ¥" +
                   (readerEvalValid ? fine::formatYuan(readerUnpaidCents) : "待核对") +
                   "，须结清后才可续借。";
        case RenewalEligibilityStatus::ReaderHasOverdueAndUnpaidFine:
            return "当前存在逾期未还记录且有未结清逾期费用，暂停续借。";
        case RenewalEligibilityStatus::DueDateOutOfRange:
            return "当前应还日期延长 30 天后超出有效公历范围。";
        case RenewalEligibilityStatus::InvalidDate:
            return "历史借还或缴费日期晚于当前查询日期，暂无法判定续借资格。";
        case RenewalEligibilityStatus::LoanNotFound:
            return "未找到该借阅记录。";
        case RenewalEligibilityStatus::ReaderNotFound:
            return "未找到关联读者记录。";
        case RenewalEligibilityStatus::ReaderDisabled:
            return "读者当前已停用，暂停续借（仍可按常归还与结清费用）。";
    }
    return "暂无法判定续借资格。";
}

LoanRecordItem buildLoanRecordItemInternal(
    const Library& library,
    const Loan& loan,
    const date_util::Date& asOf,
    const std::unordered_map<int, std::int64_t>& paidByLoan,
    bool hasFuturePayment,
    const ReaderSummaryItem* precomputedReader) {
    LoanRecordItem item;
    item.loanId = loan.id;
    item.readerId = loan.readerId;
    if (const Reader* reader = library.findReader(loan.readerId)) {
        item.readerName = reader->name;
        item.readerEnabled = reader->enabled;
        item.readerHasPhone = !reader->phone.empty();
        if (reader->phone.size() >= 4) {
            item.readerPhoneLast4 =
                reader->phone.substr(reader->phone.size() - 4);
        } else {
            item.readerPhoneLast4 = reader->phone;
        }
    }

    item.copyId = loan.copyId;
    if (const BookCopy* copy = library.findCopy(loan.copyId)) {
        item.bookId = copy->bookId;
        item.copyLocation = copy->location;
        item.copyWithdrawn = copy->withdrawn;
        if (const Book* book = library.findBook(copy->bookId)) {
            item.bookTitle = book->title;
            item.bookAuthor = book->author;
            item.bookIsbn = book->isbn;
        }
    }

    item.borrowedOn = loan.borrowedOn;
    item.dueOn = loan.dueOn;
    item.returnedOn = loan.returnedOn;
    item.renewalCount = loan.renewals.size();
    item.maxRenewals = kMaxRenewals;
    item.renewals = loan.renewals;

    const bool dateOk = isLoanDateConsistentWithAsOf(loan, asOf);
    if (!dateOk) {
        item.displayState = LoanRecordDisplayState::InvalidDate;
    } else if (loan.returnedOn.has_value()) {
        item.displayState = LoanRecordDisplayState::Returned;
    } else {
        item.displayState = library.loanDisplayState(loan, asOf) == LoanDisplayState::Overdue
                                ? LoanRecordDisplayState::Overdue
                                : LoanRecordDisplayState::Active;
        item.daysDelta = date_util::diffDays(asOf, loan.dueOn);
    }

    item.fine.fineApplicable = loan.fineApplicable;
    if (!dateOk || hasFuturePayment) {
        item.fine.fineValid = false;
        item.fine.errorMessage = "历史日期晚于当前查询日期，暂无法核算逾期费用。";
    } else {
        const auto paidIt = paidByLoan.find(loan.id);
        const std::int64_t paidCents =
            (paidIt != paidByLoan.end()) ? paidIt->second : 0;
        const date_util::Date evalEnd =
            loan.returnedOn.has_value() ? loan.returnedOn.value() : asOf;
        const fine::LoanFineDetail fineDetail =
            fine::calculateLoanFine(loan, evalEnd, paidCents);
        if (fineDetail.status != fine::LoanFineStatus::Ok) {
            item.fine.fineValid = false;
            item.fine.errorMessage = "费用计算异常，暂无法核算具体金额。";
        } else {
            item.fine.fineValid = true;
            item.fine.overdueDays = fineDetail.overdueDays;
            item.fine.accruedCents = fineDetail.accruedCents;
            item.fine.paidCents = fineDetail.paidCents;
            item.fine.unpaidCents = fineDetail.unpaidCents;
        }
    }

    const RenewalEligibility renew = library.renewalEligibility(loan.id, asOf);
    item.renewal.status = renew.status;
    item.renewal.renewalCount = renew.renewalCount;
    item.renewal.maxRenewals = kMaxRenewals;
    item.renewal.currentDueOn = loan.dueOn;
    item.renewal.eligible = renew.eligible;
    item.renewal.evaluationValid =
        (renew.status != RenewalEligibilityStatus::InvalidDate &&
         renew.status != RenewalEligibilityStatus::LoanNotFound &&
         renew.status != RenewalEligibilityStatus::ReaderNotFound);
    if (renew.eligible) {
        item.renewal.newDueOn = renew.newDueOn;
        item.renewal.daysUntilDue = renew.daysUntilDue;
    } else if (renew.status == RenewalEligibilityStatus::NotYetOpen) {
        item.renewal.openOn = renew.openOn;
        item.renewal.daysUntilDue = renew.daysUntilDue;
    }

    std::int64_t readerUnpaidCents = 0;
    bool readerEvalValid = true;
    if (precomputedReader != nullptr) {
        readerEvalValid = precomputedReader->eligibility.evaluationValid;
        readerUnpaidCents = precomputedReader->eligibility.unpaidFineCents;
    } else if (const Reader* r = library.findReader(loan.readerId)) {
        const ReaderSummaryItem tmp = build_reader_summary(library, *r, asOf);
        readerEvalValid = tmp.eligibility.evaluationValid;
        readerUnpaidCents = tmp.eligibility.unpaidFineCents;
    }
    item.renewal.reasonMessage =
        buildRenewalReasonMessage(renew, readerUnpaidCents, readerEvalValid);
    return item;
}

}  // namespace

LoanRecordItem build_loan_record_item(const Library& library,
                                      const Loan& loan,
                                      const date_util::Date& asOf) {
    bool hasFuturePayment = false;
    const auto paidByLoan =
        computePaidByLoan(library, loan.readerId, asOf, hasFuturePayment);
    return buildLoanRecordItemInternal(library, loan, asOf, paidByLoan,
                                       hasFuturePayment, nullptr);
}

ReaderLoansResult list_loans_by_reader(const Library& library,
                                       int readerId,
                                       LoanListStateFilter filter,
                                       const date_util::Date& asOf) {
    ReaderLoansResult result;
    result.asOf = asOf;
    result.stateFilter = filter;
    const Reader* reader = library.findReader(readerId);
    if (reader == nullptr) {
        result.status = LoanQueryStatus::ReaderNotFound;
        return result;
    }

    result.status = LoanQueryStatus::Ok;
    result.reader = build_reader_summary(library, *reader, asOf);
    result.totalActiveCount = library.activeLoanCount(readerId);

    bool hasFuturePayment = false;
    const auto paidByLoan =
        computePaidByLoan(library, readerId, asOf, hasFuturePayment);

    std::vector<Loan> loans = library.loansOfReader(readerId);
    if (filter == LoanListStateFilter::Active) {
        std::sort(loans.begin(), loans.end(),
                  [](const Loan& left, const Loan& right) {
                      const int cmp = date_util::compare(left.dueOn, right.dueOn);
                      if (cmp != 0) return cmp < 0;
                      return left.id < right.id;
                  });
    } else {
        std::sort(loans.begin(), loans.end(),
                  [](const Loan& left, const Loan& right) {
                      return left.id < right.id;
                  });
    }

    for (const Loan& loan : loans) {
        if (filter == LoanListStateFilter::Active &&
            loan.returnedOn.has_value()) {
            continue;
        }
        result.items.push_back(buildLoanRecordItemInternal(
            library, loan, asOf, paidByLoan, hasFuturePayment, &result.reader));
    }
    return result;
}

CopyActiveLoansResult find_active_loan_by_copy(const Library& library,
                                              int copyId,
                                              const date_util::Date& asOf) {
    CopyActiveLoansResult result;
    result.asOf = asOf;
    result.copyId = copyId;
    const BookCopy* copy = library.findCopy(copyId);
    if (copy == nullptr) {
        result.status = LoanQueryStatus::CopyNotFound;
        return result;
    }

    result.status = LoanQueryStatus::Ok;
    result.bookId = copy->bookId;
    result.copyLocation = copy->location;
    result.copyWithdrawn = copy->withdrawn;
    if (const Book* book = library.findBook(copy->bookId)) {
        result.bookTitle = book->title;
        result.bookAuthor = book->author;
    }

    if (const Loan* activeLoan = library.findActiveLoanByCopy(copyId)) {
        result.onLoan = true;
        result.items.push_back(
            build_loan_record_item(library, *activeLoan, asOf));
    }
    return result;
}

LoanDetailResult get_loan_detail(const Library& library,
                                 int loanId,
                                 const date_util::Date& asOf) {
    LoanDetailResult result;
    result.asOf = asOf;
    const Loan* loan = library.findLoan(loanId);
    if (loan == nullptr) {
        result.status = LoanQueryStatus::LoanNotFound;
        return result;
    }

    result.status = LoanQueryStatus::Ok;
    if (const Reader* r = library.findReader(loan->readerId)) {
        result.reader = build_reader_summary(library, *r, asOf);
    }
    result.loan = build_loan_record_item(library, *loan, asOf);
    if (result.loan.bookId > 0) {
        const BookDetailResult bDetail =
            get_book_detail(library, result.loan.bookId);
        if (bDetail.status == BookQueryStatus::Ok) {
            result.book = bDetail.book;
        }
    }
    return result;
}

BorrowPreviewResult preview_borrow(const Library& library,
                                   int readerId,
                                   int copyId,
                                   const date_util::Date& asOf) {
    BorrowPreviewResult result;
    result.asOf = asOf;
    result.proposedBorrowedOn = asOf;

    const Reader* reader = library.findReader(readerId);
    if (reader == nullptr) {
        result.status = LoanQueryStatus::ReaderNotFound;
        result.reason = BorrowPreviewReason::ReaderNotFound;
        result.reasonMessage = "指定的读者编号不存在。";
        return result;
    }
    const BookCopy* copy = library.findCopy(copyId);
    if (copy == nullptr) {
        result.status = LoanQueryStatus::CopyNotFound;
        result.reason = BorrowPreviewReason::CopyNotFound;
        result.reasonMessage = "指定的馆藏副本编号不存在。";
        return result;
    }

    result.status = LoanQueryStatus::Ok;
    result.reader = build_reader_summary(library, *reader, asOf);

    const BookDetailResult bDetail = get_book_detail(library, copy->bookId);
    if (bDetail.status == BookQueryStatus::Ok) {
        result.book = bDetail.book;
        for (const BookCopyDetailItem& item : bDetail.copies) {
            if (item.id == copyId) {
                result.copy = item;
                break;
            }
        }
    }

    if (!date_util::isValid(asOf) ||
        !result.reader.eligibility.evaluationValid) {
        result.allowed = false;
        result.reason = BorrowPreviewReason::InvalidDate;
        result.reasonMessage =
            "历史借还或缴费日期晚于当前后台日期，暂无法判定借阅资格。";
        return result;
    }

    const ReaderEligibilityDto& elig = result.reader.eligibility;
    if (elig.status != BorrowEligibilityStatus::Ok) {
        result.allowed = false;
        switch (elig.status) {
            case BorrowEligibilityStatus::ReaderDisabled:
                result.reason = BorrowPreviewReason::ReaderDisabled;
                result.reasonMessage =
                    elig.errorMessage.empty()
                        ? "该读者当前已停用，禁止新借图书（仍可归还与缴费）。"
                        : elig.errorMessage;
                break;
            case BorrowEligibilityStatus::HasOverdue:
                result.reason = BorrowPreviewReason::HasOverdue;
                result.reasonMessage = "读者当前有 " +
                                       std::to_string(elig.overdueCount) +
                                       " 册逾期未还（费用已结清），归还前不能借书。";
                break;
            case BorrowEligibilityStatus::HasUnpaidFine:
                result.reason = BorrowPreviewReason::HasUnpaidFine;
                result.reasonMessage = "读者仍有未结清逾期费用 ¥" +
                                       fine::formatYuan(elig.unpaidFineCents) +
                                       "，须先缴清才可借书。";
                break;
            case BorrowEligibilityStatus::HasOverdueAndUnpaidFine:
                result.reason = BorrowPreviewReason::HasOverdueAndUnpaidFine;
                result.reasonMessage = "读者同时存在逾期未还与未结清费用，暂停借书。";
                break;
            case BorrowEligibilityStatus::LimitReached:
                result.reason = BorrowPreviewReason::LimitReached;
                result.reasonMessage = "读者当前在借已达上限（" +
                                       std::to_string(elig.activeCount) + "/" +
                                       std::to_string(kMaxActiveLoans) +
                                       " 册），请先归还后再借。";
                break;
            default:
                result.reason = BorrowPreviewReason::InvalidDate;
                result.reasonMessage = "当前借阅资格不可判定。";
                break;
        }
        return result;
    }

    if (copy->withdrawn) {
        result.allowed = false;
        result.reason = BorrowPreviewReason::CopyWithdrawn;
        result.reasonMessage = "该册馆藏当前已下架，暂停借出；恢复上架或换选同一书目其他可借副本后可借阅。";
        return result;
    }

    if (library.isCopyOnLoan(copyId)) {
        result.allowed = false;
        result.reason = BorrowPreviewReason::AlreadyBorrowed;
        result.reasonMessage = "该册馆藏当前已被借出，请选择同一书目下其他可借副本。";
        return result;
    }

    const date_util::Date proposedDue = date_util::addDays(asOf, 30);
    if (!date_util::isValid(proposedDue)) {
        result.allowed = false;
        result.reason = BorrowPreviewReason::DueDateOutOfRange;
        result.reasonMessage = "当前日期加 30 天后的应还日期超出公历有效范围。";
        return result;
    }

    bool hasReturned = false;
    date_util::Date latestReturnedOn{};
    for (const Loan& loan : library.loans()) {
        if (loan.copyId == copyId && loan.returnedOn.has_value()) {
            if (!hasReturned ||
                date_util::compare(loan.returnedOn.value(), latestReturnedOn) >
                    0) {
                latestReturnedOn = loan.returnedOn.value();
                hasReturned = true;
            }
        }
    }
    if (hasReturned && date_util::compare(asOf, latestReturnedOn) < 0) {
        result.allowed = false;
        result.reason = BorrowPreviewReason::BorrowedBeforePreviousReturn;
        result.reasonMessage = "当前日期早于该册最近一次归还日期（" +
                               date_util::format(latestReturnedOn) +
                               "），不能倒流借出。";
        return result;
    }

    result.allowed = true;
    result.reason = BorrowPreviewReason::Ok;
    result.reasonMessage = "预检通过：确认后将生成正式借阅记录并扣减该书可借册数。";
    result.proposedDueOn = proposedDue;
    return result;
}

}  // namespace query
