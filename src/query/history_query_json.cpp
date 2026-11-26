#include "query/history_query_json.h"

#include <sstream>
#include <string>

#include "query/book_catalog_json.h"
#include "query/reader_query_json.h"

namespace query::json {

namespace {

const char* historyDisplayStateString(LoanRecordDisplayState state) {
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

void appendOptionalDate(std::ostringstream& out,
                        const std::optional<date_util::Date>& val) {
    if (val.has_value()) {
        out << quoteString(date_util::format(*val));
    } else {
        out << "null";
    }
}

void appendHistorySummary(std::ostringstream& out,
                          const HistorySummaryCounts& s,
                          bool includePayments) {
    out << "{\"totalLoans\":" << s.totalLoans
        << ",\"activeLoans\":" << s.activeLoans
        << ",\"overdueLoans\":" << s.overdueLoans
        << ",\"returnedLoans\":" << s.returnedLoans;
    if (includePayments) {
        out << ",\"totalPayments\":" << s.totalPayments;
    }
    out << '}';
}

void appendHistoryLoanItem(std::ostringstream& out,
                           const HistoryLoanItem& item) {
    out << "{\"loanId\":" << item.loanId
        << ",\"readerId\":" << item.readerId
        << ",\"readerName\":" << quoteString(item.readerName)
        << ",\"readerEnabled\":" << (item.readerEnabled ? "true" : "false")
        << ",\"copyId\":" << item.copyId
        << ",\"copyWithdrawn\":" << (item.copyWithdrawn ? "true" : "false")
        << ",\"bookId\":" << item.bookId
        << ",\"bookTitle\":" << quoteString(item.bookTitle)
        << ",\"bookAuthor\":" << quoteString(item.bookAuthor)
        << ",\"bookIsbn\":" << quoteString(item.bookIsbn)
        << ",\"copyLocation\":" << quoteString(item.copyLocation)
        << ",\"borrowedOn\":" << quoteString(date_util::format(item.borrowedOn))
        << ",\"dueOn\":" << quoteString(date_util::format(item.dueOn))
        << ",\"returnedOn\":";
    appendOptionalDate(out, item.returnedOn);
    out << ",\"displayState\":"
        << quoteString(historyDisplayStateString(item.displayState))
        << ",\"daysDelta\":";
    if (item.daysDelta.has_value()) {
        out << *item.daysDelta;
    } else {
        out << "null";
    }
    out << ",\"renewalCount\":" << item.renewalCount
        << ",\"maxRenewals\":" << item.maxRenewals
        << ",\"renewals\":[";
    for (std::size_t i = 0; i < item.renewals.size(); ++i) {
        if (i > 0) out << ',';
        const Renewal& ren = item.renewals[i];
        out << "{\"renewedOn\":" << quoteString(date_util::format(ren.renewedOn))
            << ",\"previousDueOn\":"
            << quoteString(date_util::format(ren.previousDueOn))
            << ",\"newDueOn\":" << quoteString(date_util::format(ren.newDueOn))
            << "}";
    }
    out << "],\"fine\":{\"fineValid\":"
        << (item.fine.fineValid ? "true" : "false")
        << ",\"fineApplicable\":"
        << (item.fine.fineApplicable ? "true" : "false");
    if (item.fine.fineValid) {
        out << ",\"overdueDays\":" << item.fine.overdueDays
            << ",\"accruedCents\":"
            << quoteString(std::to_string(item.fine.accruedCents))
            << ",\"paidCents\":"
            << quoteString(std::to_string(item.fine.paidCents))
            << ",\"unpaidCents\":"
            << quoteString(std::to_string(item.fine.unpaidCents));
    } else {
        out << ",\"overdueDays\":null,\"accruedCents\":null"
               ",\"paidCents\":null,\"unpaidCents\":null";
    }
    out << ",\"errorMessage\":" << quoteString(item.fine.errorMessage)
        << "},\"paymentAllocations\":[";
    for (std::size_t i = 0; i < item.paymentAllocations.size(); ++i) {
        if (i > 0) out << ',';
        const LoanPaymentAllocationDto& a = item.paymentAllocations[i];
        out << "{\"paymentId\":" << a.paymentId
            << ",\"paidOn\":" << quoteString(date_util::format(a.paidOn))
            << ",\"amountCents\":"
            << quoteString(std::to_string(a.amountCents))
            << ",\"paymentTotalCents\":"
            << quoteString(std::to_string(a.paymentTotalCents)) << "}";
    }
    out << "]}";
}

void appendPaymentItem(std::ostringstream& out, const PaymentRecord& p) {
    out << "{\"paymentId\":" << p.id
        << ",\"readerId\":" << p.readerId
        << ",\"paidOn\":" << quoteString(date_util::format(p.paidOn))
        << ",\"totalCents\":" << quoteString(std::to_string(p.totalCents))
        << ",\"allocations\":[";
    for (std::size_t i = 0; i < p.allocations.size(); ++i) {
        if (i > 0) out << ',';
        out << "{\"loanId\":" << p.allocations[i].loanId
            << ",\"amountCents\":"
            << quoteString(std::to_string(p.allocations[i].amountCents)) << "}";
    }
    out << "]}";
}

}  // namespace

std::string serializeReaderHistory(const ReaderHistoryResult& result) {
    if (result.status == HistoryQueryStatus::ReaderNotFound) {
        return serializeError("ReaderNotFound", "指定的读者编号不存在。");
    }
    std::ostringstream out;
    out << "{\"ok\":true,\"asOf\":"
        << quoteString(date_util::isValid(result.asOf)
                           ? date_util::format(result.asOf)
                           : "")
        << ",\"sortRule\":\"loanIdDesc\""
        << ",\"reader\":";
    appendReaderObject(out, result.reader);
    out << ",\"summary\":";
    appendHistorySummary(out, result.summary, true);
    out << ",\"items\":[";
    for (std::size_t i = 0; i < result.items.size(); ++i) {
        if (i > 0) out << ',';
        appendHistoryLoanItem(out, result.items[i]);
    }
    out << "],\"payments\":[";
    for (std::size_t i = 0; i < result.payments.size(); ++i) {
        if (i > 0) out << ',';
        appendPaymentItem(out, result.payments[i]);
    }
    out << "]}";
    return out.str();
}

std::string serializeBookHistory(const BookHistoryResult& result) {
    if (result.status == HistoryQueryStatus::BookNotFound) {
        return serializeError("BookNotFound", "指定的书籍编号不存在。");
    }
    std::ostringstream out;
    out << "{\"ok\":true,\"asOf\":"
        << quoteString(date_util::isValid(result.asOf)
                           ? date_util::format(result.asOf)
                           : "")
        << ",\"sortRule\":\"loanIdDesc\""
        << ",\"book\":";
    appendBookSummaryObject(out, result.book);
    out << ",\"copies\":[";
    for (std::size_t i = 0; i < result.copies.size(); ++i) {
        if (i > 0) out << ',';
        appendBookCopyDetailObject(out, result.copies[i]);
    }
    out << "],\"summary\":";
    appendHistorySummary(out, result.summary, false);
    out << ",\"items\":[";
    for (std::size_t i = 0; i < result.items.size(); ++i) {
        if (i > 0) out << ',';
        appendHistoryLoanItem(out, result.items[i]);
    }
    out << "]}";
    return out.str();
}

std::string serializeCopyHistory(const CopyHistoryResult& result) {
    if (result.status == HistoryQueryStatus::CopyNotFound) {
        return serializeError("CopyNotFound", "指定的馆藏副本编号不存在。");
    }
    std::ostringstream out;
    out << "{\"ok\":true,\"asOf\":"
        << quoteString(date_util::isValid(result.asOf)
                           ? date_util::format(result.asOf)
                           : "")
        << ",\"sortRule\":\"loanIdDesc\""
        << ",\"book\":";
    appendBookSummaryObject(out, result.book);
    out << ",\"copy\":";
    appendBookCopyDetailObject(out, result.copy);
    out << ",\"summary\":";
    appendHistorySummary(out, result.summary, false);
    out << ",\"items\":[";
    for (std::size_t i = 0; i < result.items.size(); ++i) {
        if (i > 0) out << ',';
        appendHistoryLoanItem(out, result.items[i]);
    }
    out << "]}";
    return out.str();
}

}  // namespace query::json
