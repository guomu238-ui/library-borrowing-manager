#include "query/reader_query_json.h"

#include <sstream>

#include "query/book_catalog_json.h"

namespace query::json {

namespace {

const char* readerFilterString(ReaderFilter filter) {
    switch (filter) {
        case ReaderFilter::All:
            return "all";
        case ReaderFilter::MissingPhone:
            return "missingPhone";
        case ReaderFilter::Restricted:
            return "restricted";
    }
    return "all";
}

const char* eligibilityStatusString(BorrowEligibilityStatus status) {
    switch (status) {
        case BorrowEligibilityStatus::Ok:
            return "Ok";
        case BorrowEligibilityStatus::ReaderNotFound:
            return "ReaderNotFound";
        case BorrowEligibilityStatus::InvalidDate:
            return "InvalidDate";
        case BorrowEligibilityStatus::ReaderDisabled:
            return "ReaderDisabled";
        case BorrowEligibilityStatus::HasOverdue:
            return "HasOverdue";
        case BorrowEligibilityStatus::HasUnpaidFine:
            return "HasUnpaidFine";
        case BorrowEligibilityStatus::HasOverdueAndUnpaidFine:
            return "HasOverdueAndUnpaidFine";
        case BorrowEligibilityStatus::LimitReached:
            return "LimitReached";
    }
    return "InvalidDate";
}

const char* activeLoanStateString(ReaderActiveLoanState state) {
    switch (state) {
        case ReaderActiveLoanState::Active:
            return "Active";
        case ReaderActiveLoanState::Overdue:
            return "Overdue";
        case ReaderActiveLoanState::InvalidDate:
            return "InvalidDate";
    }
    return "InvalidDate";
}

}  // namespace

void appendReaderObject(std::ostringstream& out, const ReaderSummaryItem& r) {
    out << "{\"id\":" << r.id
        << ",\"name\":" << quoteString(r.name)
        << ",\"enabled\":" << (r.enabled ? "true" : "false")
        << ",\"contact\":{\"hasPhone\":"
        << (r.contact.hasPhone ? "true" : "false")
        << ",\"phone\":" << quoteString(r.contact.phone)
        << ",\"phoneLast4\":" << quoteString(r.contact.phoneLast4)
        << ",\"hasEmail\":" << (r.contact.hasEmail ? "true" : "false")
        << ",\"email\":" << quoteString(r.contact.email)
        << ",\"hasLegacy\":" << (r.contact.hasLegacy ? "true" : "false")
        << ",\"legacyContact\":" << quoteString(r.contact.legacyContact)
        << "},\"eligibility\":{\"evaluationValid\":"
        << (r.eligibility.evaluationValid ? "true" : "false")
        << ",\"status\":"
        << quoteString(eligibilityStatusString(r.eligibility.status))
        << ",\"maxActiveLoans\":" << r.eligibility.maxActiveLoans
        << ",\"activeCount\":" << r.eligibility.activeCount
        << ",\"overdueCount\":";
    if (r.eligibility.evaluationValid) {
        out << r.eligibility.overdueCount;
    } else {
        out << "null";
    }
    out << ",\"unpaidFineCents\":";
    if (r.eligibility.evaluationValid) {
        out << r.eligibility.unpaidFineCents;
    } else {
        out << "null";
    }
    out << ",\"canBorrow\":"
        << (r.eligibility.canBorrow ? "true" : "false")
        << ",\"errorMessage\":" << quoteString(r.eligibility.errorMessage)
        << "}}";
}

std::string serializeReaderList(const ReaderListResult& list) {
    std::ostringstream out;
    out << "{\"ok\":true,\"asOf\":"
        << quoteString(date_util::format(list.asOf))
        << ",\"keyword\":" << quoteString(list.keyword)
        << ",\"filter\":" << quoteString(readerFilterString(list.filter))
        << ",\"totalReaders\":" << list.totalReaders
        << ",\"matchedCount\":" << list.matchedCount
        << ",\"items\":[";
    for (std::size_t i = 0; i < list.items.size(); ++i) {
        if (i > 0) {
            out << ',';
        }
        appendReaderObject(out, list.items[i]);
    }
    out << "]}";
    return out.str();
}

std::string serializeReaderDetail(const ReaderDetailResult& detail) {
    if (detail.status == ReaderQueryStatus::ReaderNotFound) {
        return serializeError("ReaderNotFound", "指定的读者编号不存在。");
    }

    std::ostringstream out;
    out << "{\"ok\":true,\"asOf\":"
        << quoteString(date_util::format(detail.asOf))
        << ",\"reader\":";
    appendReaderObject(out, detail.reader);
    out << ",\"activeLoans\":[";
    for (std::size_t i = 0; i < detail.activeLoans.size(); ++i) {
        if (i > 0) {
            out << ',';
        }
        const ReaderActiveLoanItem& loan = detail.activeLoans[i];
        out << "{\"loanId\":" << loan.loanId
            << ",\"copyId\":" << loan.copyId
            << ",\"bookId\":" << loan.bookId
            << ",\"bookTitle\":" << quoteString(loan.bookTitle)
            << ",\"borrowedOn\":" << quoteString(date_util::format(loan.borrowedOn))
            << ",\"dueOn\":" << quoteString(date_util::format(loan.dueOn))
            << ",\"renewalCount\":" << loan.renewalCount
            << ",\"displayState\":"
            << quoteString(activeLoanStateString(loan.displayState))
            << "}";
    }
    out << "]}";
    return out.str();
}

std::string serializeReaderCreated(const date_util::Date& asOf,
                                   const ReaderSummaryItem& reader) {
    std::ostringstream out;
    out << "{\"ok\":true,\"asOf\":" << quoteString(date_util::format(asOf))
        << ",\"readerId\":" << reader.id
        << ",\"reader\":";
    appendReaderObject(out, reader);
    out << "}";
    return out.str();
}

std::string serializeReaderContactUpdated(const date_util::Date& asOf,
                                          bool changed,
                                          const ReaderSummaryItem& reader) {
    std::ostringstream out;
    out << "{\"ok\":true,\"asOf\":" << quoteString(date_util::format(asOf))
        << ",\"readerId\":" << reader.id
        << ",\"changed\":" << (changed ? "true" : "false")
        << ",\"reader\":";
    appendReaderObject(out, reader);
    out << "}";
    return out.str();
}

}  // namespace query::json
