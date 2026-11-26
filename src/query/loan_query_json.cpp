#include "query/loan_query_json.h"

#include <sstream>

#include "query/book_catalog_json.h"
#include "query/reader_query_json.h"

namespace query::json {

namespace {

const char* loanStateFilterString(LoanListStateFilter filter) {
    return filter == LoanListStateFilter::All ? "all" : "active";
}

const char* loanDisplayStateString(LoanRecordDisplayState state) {
    switch (state) {
        case LoanRecordDisplayState::Active:
            return "Active";
        case LoanRecordDisplayState::Overdue:
            return "Overdue";
        case LoanRecordDisplayState::Returned:
            return "Returned";
        case LoanRecordDisplayState::InvalidDate:
            return "InvalidDate";
    }
    return "InvalidDate";
}

const char* renewalStatusString(RenewalEligibilityStatus status) {
    switch (status) {
        case RenewalEligibilityStatus::Ok:
            return "Ok";
        case RenewalEligibilityStatus::LoanNotFound:
            return "LoanNotFound";
        case RenewalEligibilityStatus::ReaderNotFound:
            return "ReaderNotFound";
        case RenewalEligibilityStatus::ReaderDisabled:
            return "ReaderDisabled";
        case RenewalEligibilityStatus::AlreadyReturned:
            return "AlreadyReturned";
        case RenewalEligibilityStatus::RenewalLimitReached:
            return "RenewalLimitReached";
        case RenewalEligibilityStatus::NotYetOpen:
            return "NotYetOpen";
        case RenewalEligibilityStatus::ReaderHasOverdue:
            return "ReaderHasOverdue";
        case RenewalEligibilityStatus::ReaderHasUnpaidFine:
            return "ReaderHasUnpaidFine";
        case RenewalEligibilityStatus::ReaderHasOverdueAndUnpaidFine:
            return "ReaderHasOverdueAndUnpaidFine";
        case RenewalEligibilityStatus::InvalidDate:
            return "InvalidDate";
        case RenewalEligibilityStatus::DueDateOutOfRange:
            return "DueDateOutOfRange";
    }
    return "InvalidDate";
}

const char* borrowPreviewReasonString(BorrowPreviewReason reason) {
    switch (reason) {
        case BorrowPreviewReason::Ok:
            return "Ok";
        case BorrowPreviewReason::ReaderNotFound:
            return "ReaderNotFound";
        case BorrowPreviewReason::ReaderDisabled:
            return "ReaderDisabled";
        case BorrowPreviewReason::CopyNotFound:
            return "CopyNotFound";
        case BorrowPreviewReason::CopyWithdrawn:
            return "CopyWithdrawn";
        case BorrowPreviewReason::AlreadyBorrowed:
            return "AlreadyBorrowed";
        case BorrowPreviewReason::HasOverdue:
            return "HasOverdue";
        case BorrowPreviewReason::HasUnpaidFine:
            return "HasUnpaidFine";
        case BorrowPreviewReason::HasOverdueAndUnpaidFine:
            return "HasOverdueAndUnpaidFine";
        case BorrowPreviewReason::LimitReached:
            return "LimitReached";
        case BorrowPreviewReason::BorrowedBeforePreviousReturn:
            return "BorrowedBeforePreviousReturn";
        case BorrowPreviewReason::DueDateOutOfRange:
            return "DueDateOutOfRange";
        case BorrowPreviewReason::InvalidDate:
            return "InvalidDate";
    }
    return "InvalidDate";
}

void appendOptionalDateValue(std::ostringstream& out,
                             const std::optional<date_util::Date>& val) {
    if (val.has_value()) {
        out << quoteString(date_util::format(*val));
    } else {
        out << "null";
    }
}

void appendLoanRecordObject(std::ostringstream& out,
                            const LoanRecordItem& loan) {
    out << "{\"loanId\":" << loan.loanId
        << ",\"readerId\":" << loan.readerId
        << ",\"readerName\":" << quoteString(loan.readerName)
        << ",\"readerEnabled\":" << (loan.readerEnabled ? "true" : "false")
        << ",\"readerHasPhone\":" << (loan.readerHasPhone ? "true" : "false")
        << ",\"readerPhoneLast4\":" << quoteString(loan.readerPhoneLast4)
        << ",\"copyId\":" << loan.copyId
        << ",\"copyWithdrawn\":" << (loan.copyWithdrawn ? "true" : "false")
        << ",\"bookId\":" << loan.bookId
        << ",\"bookTitle\":" << quoteString(loan.bookTitle)
        << ",\"bookAuthor\":" << quoteString(loan.bookAuthor)
        << ",\"bookIsbn\":" << quoteString(loan.bookIsbn)
        << ",\"copyLocation\":" << quoteString(loan.copyLocation)
        << ",\"borrowedOn\":" << quoteString(date_util::format(loan.borrowedOn))
        << ",\"dueOn\":" << quoteString(date_util::format(loan.dueOn))
        << ",\"returnedOn\":";
    appendOptionalDateValue(out, loan.returnedOn);
    out << ",\"displayState\":"
        << quoteString(loanDisplayStateString(loan.displayState))
        << ",\"daysDelta\":";
    if (loan.daysDelta.has_value()) {
        out << *loan.daysDelta;
    } else {
        out << "null";
    }
    out << ",\"renewalCount\":" << loan.renewalCount
        << ",\"maxRenewals\":" << loan.maxRenewals
        << ",\"renewals\":[";
    for (std::size_t i = 0; i < loan.renewals.size(); ++i) {
        if (i > 0) out << ',';
        const Renewal& ren = loan.renewals[i];
        out << "{\"renewedOn\":" << quoteString(date_util::format(ren.renewedOn))
            << ",\"previousDueOn\":"
            << quoteString(date_util::format(ren.previousDueOn))
            << ",\"newDueOn\":" << quoteString(date_util::format(ren.newDueOn))
            << "}";
    }
    out << "],\"fine\":{\"fineValid\":"
        << (loan.fine.fineValid ? "true" : "false")
        << ",\"fineApplicable\":" << (loan.fine.fineApplicable ? "true" : "false");
    if (loan.fine.fineValid) {
        out << ",\"overdueDays\":" << loan.fine.overdueDays
            << ",\"accruedCents\":" << loan.fine.accruedCents
            << ",\"paidCents\":" << loan.fine.paidCents
            << ",\"unpaidCents\":" << loan.fine.unpaidCents;
    } else {
        out << ",\"overdueDays\":null,\"accruedCents\":null"
               ",\"paidCents\":null,\"unpaidCents\":null";
    }
    out << ",\"errorMessage\":" << quoteString(loan.fine.errorMessage)
        << "},\"renewal\":{\"evaluationValid\":"
        << (loan.renewal.evaluationValid ? "true" : "false")
        << ",\"eligible\":" << (loan.renewal.eligible ? "true" : "false")
        << ",\"status\":" << quoteString(renewalStatusString(loan.renewal.status))
        << ",\"renewalCount\":" << loan.renewal.renewalCount
        << ",\"maxRenewals\":" << loan.renewal.maxRenewals
        << ",\"currentDueOn\":"
        << quoteString(date_util::format(loan.renewal.currentDueOn))
        << ",\"newDueOn\":";
    appendOptionalDateValue(out, loan.renewal.newDueOn);
    out << ",\"openOn\":";
    appendOptionalDateValue(out, loan.renewal.openOn);
    out << ",\"daysUntilDue\":";
    if (loan.renewal.daysUntilDue.has_value()) {
        out << *loan.renewal.daysUntilDue;
    } else {
        out << "null";
    }
    out << ",\"reasonMessage\":" << quoteString(loan.renewal.reasonMessage)
        << "}}";
}

}  // namespace

std::string serializeReaderLoans(const ReaderLoansResult& result) {
    if (result.status == LoanQueryStatus::ReaderNotFound) {
        return serializeError("ReaderNotFound", "指定的读者编号不存在。");
    }
    std::ostringstream out;
    out << "{\"ok\":true,\"asOf\":"
        << quoteString(date_util::format(result.asOf))
        << ",\"queryType\":\"reader\""
        << ",\"state\":"
        << quoteString(loanStateFilterString(result.stateFilter))
        << ",\"reader\":";
    appendReaderObject(out, result.reader);
    out << ",\"totalActiveCount\":" << result.totalActiveCount
        << ",\"matchedCount\":" << result.items.size()
        << ",\"items\":[";
    for (std::size_t i = 0; i < result.items.size(); ++i) {
        if (i > 0) out << ',';
        appendLoanRecordObject(out, result.items[i]);
    }
    out << "]}";
    return out.str();
}

std::string serializeCopyActiveLoans(const CopyActiveLoansResult& result) {
    if (result.status == LoanQueryStatus::CopyNotFound) {
        return serializeError("CopyNotFound", "指定的馆藏副本编号不存在。");
    }
    std::ostringstream out;
    out << "{\"ok\":true,\"asOf\":"
        << quoteString(date_util::format(result.asOf))
        << ",\"queryType\":\"copy\""
        << ",\"state\":\"active\""
        << ",\"copy\":{\"id\":" << result.copyId
        << ",\"bookId\":" << result.bookId
        << ",\"bookTitle\":" << quoteString(result.bookTitle)
        << ",\"bookAuthor\":" << quoteString(result.bookAuthor)
        << ",\"location\":" << quoteString(result.copyLocation)
        << ",\"withdrawn\":" << (result.copyWithdrawn ? "true" : "false")
        << ",\"onLoan\":" << (result.onLoan ? "true" : "false")
        << "},\"matchedCount\":" << result.items.size()
        << ",\"items\":[";
    for (std::size_t i = 0; i < result.items.size(); ++i) {
        if (i > 0) out << ',';
        appendLoanRecordObject(out, result.items[i]);
    }
    out << "]}";
    return out.str();
}

std::string serializeLoanDetail(const LoanDetailResult& result) {
    if (result.status == LoanQueryStatus::LoanNotFound) {
        return serializeError("LoanNotFound", "指定的借阅编号不存在。");
    }
    std::ostringstream out;
    out << "{\"ok\":true,\"asOf\":"
        << quoteString(date_util::format(result.asOf))
        << ",\"loan\":";
    appendLoanRecordObject(out, result.loan);
    out << ",\"reader\":";
    appendReaderObject(out, result.reader);
    out << ",\"book\":";
    appendBookSummaryObject(out, result.book);
    out << "}";
    return out.str();
}

std::string serializeBorrowPreview(const BorrowPreviewResult& result) {
    if (result.status == LoanQueryStatus::ReaderNotFound) {
        return serializeError("ReaderNotFound", "指定的读者编号不存在。");
    }
    if (result.status == LoanQueryStatus::CopyNotFound) {
        return serializeError("CopyNotFound", "指定的馆藏副本编号不存在。");
    }

    std::ostringstream out;
    out << "{\"ok\":true,\"asOf\":"
        << quoteString(date_util::format(result.asOf))
        << ",\"allowed\":" << (result.allowed ? "true" : "false")
        << ",\"reasonCode\":"
        << quoteString(borrowPreviewReasonString(result.reason))
        << ",\"reasonMessage\":" << quoteString(result.reasonMessage)
        << ",\"proposedBorrowedOn\":"
        << quoteString(date_util::format(result.proposedBorrowedOn))
        << ",\"proposedDueOn\":";
    appendOptionalDateValue(out, result.proposedDueOn);
    out << ",\"loanTermDays\":" << result.loanTermDays
        << ",\"reader\":";
    appendReaderObject(out, result.reader);
    out << ",\"book\":";
    appendBookSummaryObject(out, result.book);
    out << ",\"copy\":";
    appendBookCopyDetailObject(out, result.copy);
    out << "}";
    return out.str();
}

std::string serializeLoanBorrowed(const date_util::Date& asOf,
                                  const LoanRecordItem& loan,
                                  const ReaderSummaryItem& reader,
                                  const BookSummaryItem& book) {
    std::ostringstream out;
    out << "{\"ok\":true,\"asOf\":" << quoteString(date_util::format(asOf))
        << ",\"loanId\":" << loan.loanId
        << ",\"borrowedOn\":" << quoteString(date_util::format(loan.borrowedOn))
        << ",\"dueOn\":" << quoteString(date_util::format(loan.dueOn))
        << ",\"loan\":";
    appendLoanRecordObject(out, loan);
    out << ",\"reader\":";
    appendReaderObject(out, reader);
    out << ",\"book\":";
    appendBookSummaryObject(out, book);
    out << "}";
    return out.str();
}

std::string serializeLoanReturned(const date_util::Date& asOf,
                                  const LoanRecordItem& loan,
                                  const ReaderSummaryItem& reader,
                                  const BookSummaryItem& book) {
    std::ostringstream out;
    out << "{\"ok\":true,\"asOf\":" << quoteString(date_util::format(asOf))
        << ",\"loanId\":" << loan.loanId
        << ",\"returnedOn\":";
    appendOptionalDateValue(out, loan.returnedOn);
    out << ",\"loan\":";
    appendLoanRecordObject(out, loan);
    out << ",\"reader\":";
    appendReaderObject(out, reader);
    out << ",\"book\":";
    appendBookSummaryObject(out, book);
    out << "}";
    return out.str();
}

std::string serializeLoanRenewed(const date_util::Date& asOf,
                                 const date_util::Date& previousDueOn,
                                 const LoanRecordItem& loan,
                                 const ReaderSummaryItem& reader) {
    std::ostringstream out;
    out << "{\"ok\":true,\"asOf\":" << quoteString(date_util::format(asOf))
        << ",\"loanId\":" << loan.loanId
        << ",\"previousDueOn\":" << quoteString(date_util::format(previousDueOn))
        << ",\"newDueOn\":" << quoteString(date_util::format(loan.dueOn))
        << ",\"renewalCount\":" << loan.renewalCount
        << ",\"loan\":";
    appendLoanRecordObject(out, loan);
    out << ",\"reader\":";
    appendReaderObject(out, reader);
    out << "}";
    return out.str();
}

}  // namespace query::json
