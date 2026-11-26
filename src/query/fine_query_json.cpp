#include "query/fine_query_json.h"

#include <sstream>
#include <string>

#include "query/book_catalog_json.h"
#include "query/reader_query_json.h"

namespace query::json {

namespace {

const char* fineStatusString(const ReaderLoanFineItem& item) {
    if (!item.fineApplicable && item.returnedOn.has_value() &&
        item.accruedCents == 0) {
        return "ExemptLegacy";
    }
    if (!item.returnedOn.has_value() && item.unpaidCents > 0) {
        return "AccruingUnpaid";
    }
    if (item.unpaidCents > 0) {
        return "ReturnedUnpaid";
    }
    if (item.paidCents > 0) {
        return "Settled";
    }
    return "NoFine";
}

const char* calculationStatusString(FineQueryStatus status) {
    switch (status) {
        case FineQueryStatus::Ok:
            return "Ok";
        case FineQueryStatus::ReaderNotFound:
            return "ReaderNotFound";
        case FineQueryStatus::InvalidDate:
            return "InvalidDate";
        case FineQueryStatus::Overflow:
            return "Overflow";
    }
    return "InvalidDate";
}

std::string phoneLast4Of(const std::string& phone) {
    if (phone.size() >= 4) {
        return phone.substr(phone.size() - 4);
    }
    return phone;
}

void appendPaymentObject(std::ostringstream& out, const PaymentRecord& p) {
    out << "{\"paymentId\":" << p.id
        << ",\"readerId\":" << p.readerId
        << ",\"paidOn\":" << quoteString(date_util::format(p.paidOn))
        << ",\"totalCents\":" << quoteString(std::to_string(p.totalCents))
        << ",\"allocations\":[";
    for (std::size_t i = 0; i < p.allocations.size(); ++i) {
        if (i > 0) {
            out << ',';
        }
        out << "{\"loanId\":" << p.allocations[i].loanId
            << ",\"amountCents\":"
            << quoteString(std::to_string(p.allocations[i].amountCents)) << "}";
    }
    out << "]}";
}

void appendFineLoanItemObject(std::ostringstream& out,
                              const ReaderLoanFineItem& item) {
    out << "{\"loanId\":" << item.loanId
        << ",\"copyId\":" << item.copyId
        << ",\"bookId\":" << item.bookId
        << ",\"bookTitle\":" << quoteString(item.bookTitle)
        << ",\"dueOn\":" << quoteString(date_util::format(item.dueOn))
        << ",\"returnedOn\":";
    if (item.returnedOn.has_value()) {
        out << quoteString(date_util::format(*item.returnedOn));
    } else {
        out << "null";
    }
    out << ",\"fineApplicable\":" << (item.fineApplicable ? "true" : "false")
        << ",\"overdueCurrently\":"
        << (item.overdueCurrently ? "true" : "false")
        << ",\"fineStatus\":" << quoteString(fineStatusString(item))
        << ",\"overdueDays\":" << item.overdueDays
        << ",\"accruedCents\":"
        << quoteString(std::to_string(item.accruedCents))
        << ",\"paidCents\":" << quoteString(std::to_string(item.paidCents))
        << ",\"unpaidCents\":" << quoteString(std::to_string(item.unpaidCents))
        << "}";
}

}  // namespace

std::string serializeReaderFineSummary(const Library& library,
                                       const date_util::Date& asOf,
                                       const ReaderFineSummary& summary,
                                       const Reader* readerPtr) {
    if (summary.status == FineQueryStatus::ReaderNotFound ||
        readerPtr == nullptr) {
        return serializeError("ReaderNotFound", "指定的读者编号不存在。");
    }

    const ReaderSummaryItem readerDto =
        build_reader_summary(library, *readerPtr, asOf);
    const bool valid = summary.status == FineQueryStatus::Ok;
    std::string errorMessage;
    if (summary.status == FineQueryStatus::InvalidDate) {
        errorMessage =
            "存在晚于当前后台日期的借还或缴费记录，暂无法核算费用，禁止登记缴费。";
    } else if (summary.status == FineQueryStatus::Overflow) {
        errorMessage =
            "逾期累计金额或已缴分摊超出整数分上限，暂无法核算，禁止登记缴费。";
    }

    std::ostringstream out;
    out << "{\"ok\":true"
        << ",\"asOf\":" << quoteString(date_util::format(asOf))
        << ",\"evaluationValid\":" << (valid ? "true" : "false")
        << ",\"calculationStatus\":"
        << quoteString(calculationStatusString(summary.status))
        << ",\"errorMessage\":" << quoteString(errorMessage)
        << ",\"canSettle\":"
        << (valid && summary.totalUnpaidCents > 0 ? "true" : "false")
        << ",\"reader\":";
    appendReaderObject(out, readerDto);

    if (!valid) {
        out << ",\"summary\":{\"overdueLoanCount\":null"
            << ",\"totalAccruedCents\":null"
            << ",\"totalPaidCents\":null"
            << ",\"totalUnpaidCents\":null}"
            << ",\"items\":[],\"payments\":[]}";
        return out.str();
    }

    out << ",\"summary\":{\"overdueLoanCount\":" << summary.overdueLoanCount
        << ",\"totalAccruedCents\":"
        << quoteString(std::to_string(summary.totalAccruedCents))
        << ",\"totalPaidCents\":"
        << quoteString(std::to_string(summary.totalPaidCents))
        << ",\"totalUnpaidCents\":"
        << quoteString(std::to_string(summary.totalUnpaidCents)) << "}"
        << ",\"items\":[";
    for (std::size_t i = 0; i < summary.items.size(); ++i) {
        if (i > 0) {
            out << ',';
        }
        appendFineLoanItemObject(out, summary.items[i]);
    }
    out << "],\"payments\":[";
    for (std::size_t i = 0; i < summary.payments.size(); ++i) {
        if (i > 0) {
            out << ',';
        }
        appendPaymentObject(out, summary.payments[i]);
    }
    out << "]}";
    return out.str();
}

std::string serializeUnpaidFinesOverview(const UnpaidFinesOverview& overview,
                                         const date_util::Date& asOf) {
    const bool valid = overview.status == FineQueryStatus::Ok;
    std::string errorMessage;
    if (overview.status == FineQueryStatus::InvalidDate) {
        errorMessage =
            "存在晚于当前后台日期的借还或缴费记录，全库欠费名单暂无法完整核算。";
    } else if (overview.status == FineQueryStatus::Overflow) {
        errorMessage =
            "全库欠费金额汇总超出整数分上限，暂无法完整核算欠费名单。";
    }

    std::ostringstream out;
    out << "{\"ok\":true"
        << ",\"asOf\":" << quoteString(date_util::format(asOf))
        << ",\"evaluationValid\":" << (valid ? "true" : "false")
        << ",\"calculationStatus\":"
        << quoteString(calculationStatusString(overview.status))
        << ",\"errorMessage\":" << quoteString(errorMessage);

    if (!valid) {
        out << ",\"unpaidReaderCount\":null"
            << ",\"totalUnpaidCents\":null"
            << ",\"items\":[]}";
        return out.str();
    }

    out << ",\"unpaidReaderCount\":" << overview.unpaidReaderCount
        << ",\"totalUnpaidCents\":"
        << quoteString(std::to_string(overview.totalUnpaidCents))
        << ",\"items\":[";
    for (std::size_t i = 0; i < overview.items.size(); ++i) {
        if (i > 0) {
            out << ',';
        }
        const UnpaidFineReaderItem& it = overview.items[i];
        const bool hasPhone = !it.phone.empty();
        const bool hasEmail = !it.email.empty();
        const bool hasLegacy = !it.legacyContact.empty();
        out << "{\"readerId\":" << it.readerId
            << ",\"readerName\":" << quoteString(it.readerName)
            << ",\"hasPhone\":" << (hasPhone ? "true" : "false")
            << ",\"phone\":" << quoteString(it.phone)
            << ",\"phoneLast4\":" << quoteString(phoneLast4Of(it.phone))
            << ",\"hasEmail\":" << (hasEmail ? "true" : "false")
            << ",\"email\":" << quoteString(it.email)
            << ",\"hasLegacy\":" << (hasLegacy ? "true" : "false")
            << ",\"legacyContact\":" << quoteString(it.legacyContact)
            << ",\"overdueCount\":" << it.overdueCount
            << ",\"unpaidCents\":" << quoteString(std::to_string(it.unpaidCents))
            << "}";
    }
    out << "]}";
    return out.str();
}

std::string serializePaymentSettled(const Library& /*library*/,
                                    const date_util::Date& asOf,
                                    const PaymentRecord& payment,
                                    const ReaderFineSummary& summaryAfter,
                                    const ReaderSummaryItem& readerAfter) {
    const bool summaryValid = summaryAfter.status == FineQueryStatus::Ok;

    std::ostringstream out;
    out << "{\"ok\":true"
        << ",\"asOf\":" << quoteString(date_util::format(asOf))
        << ",\"paymentId\":" << payment.id
        << ",\"paidOn\":" << quoteString(date_util::format(payment.paidOn))
        << ",\"totalCents\":" << quoteString(std::to_string(payment.totalCents))
        << ",\"payment\":";
    appendPaymentObject(out, payment);
    out << ",\"fineSummary\":{";
    if (summaryValid) {
        out << "\"evaluationValid\":true"
            << ",\"calculationStatus\":\"Ok\""
            << ",\"overdueLoanCount\":" << summaryAfter.overdueLoanCount
            << ",\"totalAccruedCents\":"
            << quoteString(std::to_string(summaryAfter.totalAccruedCents))
            << ",\"totalPaidCents\":"
            << quoteString(std::to_string(summaryAfter.totalPaidCents))
            << ",\"totalUnpaidCents\":"
            << quoteString(std::to_string(summaryAfter.totalUnpaidCents));
    } else {
        out << "\"evaluationValid\":false"
            << ",\"calculationStatus\":"
            << quoteString(calculationStatusString(summaryAfter.status))
            << ",\"overdueLoanCount\":null"
            << ",\"totalAccruedCents\":null"
            << ",\"totalPaidCents\":null"
            << ",\"totalUnpaidCents\":null";
    }
    out << "},\"reader\":";
    appendReaderObject(out, readerAfter);
    out << "}";
    return out.str();
}

}  // namespace query::json
