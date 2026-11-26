#include "query/statistics_query_json.h"

#include <sstream>
#include <string>

#include "query/book_catalog_json.h"

namespace query::json {

namespace {

std::string phoneLast4Of(const std::string& phone) {
    if (phone.size() >= 4) {
        return phone.substr(phone.size() - 4);
    }
    return phone;
}

const char* rankingScopeString(RankingScope scope) {
    return scope == RankingScope::Last30Days ? "last30Days" : "allTime";
}

void appendContactObject(std::ostringstream& out,
                         const OverdueReaderContactItem& c) {
    const bool hasPhone = !c.phone.empty();
    const bool hasEmail = !c.email.empty();
    const bool hasLegacy = !c.legacyContact.empty();
    out << "{\"hasPhone\":" << (hasPhone ? "true" : "false")
        << ",\"phone\":" << quoteString(c.phone)
        << ",\"phoneLast4\":" << quoteString(phoneLast4Of(c.phone))
        << ",\"hasEmail\":" << (hasEmail ? "true" : "false")
        << ",\"email\":" << quoteString(c.email)
        << ",\"hasLegacy\":" << (hasLegacy ? "true" : "false")
        << ",\"legacyContact\":" << quoteString(c.legacyContact) << "}";
}

void appendActiveOverviewObject(std::ostringstream& out,
                                const date_util::Date& asOf,
                                const ActiveLoansOverview& overview,
                                bool overdueOnly) {
    const std::string asOfText =
        date_util::isValid(asOf) ? date_util::format(asOf) : "";
    if (!date_util::isValid(asOf) ||
        overview.status != ActiveLoansOverviewStatus::Ok) {
        out << "{\"evaluationValid\":false"
            << ",\"status\":\"InvalidDate\""
            << ",\"errorMessage\":"
            << quoteString("当前服务器日期无效，暂无法核算全库在借与逾期总览。")
            << ",\"asOf\":" << quoteString(asOfText)
            << ",\"overdueOnly\":" << (overdueOnly ? "true" : "false")
            << ",\"summary\":{\"activeLoanCount\":null,\"activeReaderCount\":null,"
               "\"overdueLoanCount\":null,\"overdueReaderCount\":null}"
            << ",\"matchedCount\":null"
            << ",\"items\":[]"
            << ",\"overdueContacts\":[]}";
        return;
    }

    out << "{\"evaluationValid\":true"
        << ",\"status\":\"Ok\""
        << ",\"errorMessage\":\"\""
        << ",\"asOf\":" << quoteString(date_util::format(overview.asOf))
        << ",\"overdueOnly\":" << (overdueOnly ? "true" : "false")
        << ",\"summary\":{\"activeLoanCount\":" << overview.activeLoanCount
        << ",\"activeReaderCount\":" << overview.activeReaderCount
        << ",\"overdueLoanCount\":" << overview.overdueLoanCount
        << ",\"overdueReaderCount\":" << overview.overdueReaderCount << "}"
        << ",\"matchedCount\":" << overview.items.size() << ",\"items\":[";

    for (std::size_t i = 0; i < overview.items.size(); ++i) {
        if (i > 0) {
            out << ',';
        }
        const ActiveLoanOverviewItem& it = overview.items[i];
        out << "{\"loanId\":" << it.loanId
            << ",\"readerId\":" << it.readerId
            << ",\"readerName\":" << quoteString(it.readerName)
            << ",\"copyId\":" << it.copyId
            << ",\"bookId\":" << it.bookId
            << ",\"bookTitle\":" << quoteString(it.bookTitle)
            << ",\"borrowedOn\":"
            << quoteString(date_util::format(it.borrowedOn))
            << ",\"dueOn\":" << quoteString(date_util::format(it.dueOn))
            << ",\"overdue\":" << (it.overdue ? "true" : "false")
            << ",\"daysDelta\":" << it.daysDelta << "}";
    }

    out << "],\"overdueContacts\":[";
    for (std::size_t i = 0; i < overview.overdueContacts.size(); ++i) {
        if (i > 0) {
            out << ',';
        }
        const OverdueReaderContactItem& c = overview.overdueContacts[i];
        out << "{\"readerId\":" << c.readerId
            << ",\"readerName\":" << quoteString(c.readerName)
            << ",\"contact\":";
        appendContactObject(out, c);
        out << ",\"overdueCount\":" << c.overdueCount
            << ",\"earliestDueOn\":"
            << quoteString(date_util::format(c.earliestDueOn)) << "}";
    }
    out << "]}";
}

void appendRankingObject(std::ostringstream& out,
                         const date_util::Date& asOf,
                         const BookBorrowRanking& ranking) {
    const std::string asOfText =
        date_util::isValid(asOf) ? date_util::format(asOf) : "";
    if (!date_util::isValid(asOf) ||
        ranking.status != BorrowingStatisticsStatus::Ok) {
        out << "{\"evaluationValid\":false"
            << ",\"status\":\"InvalidDate\""
            << ",\"errorMessage\":"
            << quoteString("当前服务器日期无效，暂无法核算书籍借阅排行榜。")
            << ",\"asOf\":" << quoteString(asOfText)
            << ",\"scope\":"
            << quoteString(rankingScopeString(ranking.scope))
            << ",\"rangeStart\":null"
            << ",\"rangeEnd\":null"
            << ",\"matchedBookCount\":null"
            << ",\"totalBorrowCount\":null"
            << ",\"items\":[]}";
        return;
    }

    out << "{\"evaluationValid\":true"
        << ",\"status\":\"Ok\""
        << ",\"errorMessage\":\"\""
        << ",\"asOf\":" << quoteString(date_util::format(ranking.asOf))
        << ",\"scope\":" << quoteString(rankingScopeString(ranking.scope))
        << ",\"rangeStart\":";
    if (ranking.rangeStart.has_value()) {
        out << quoteString(date_util::format(*ranking.rangeStart));
    } else {
        out << "null";
    }
    out << ",\"rangeEnd\":" << quoteString(date_util::format(ranking.rangeEnd))
        << ",\"matchedBookCount\":" << ranking.matchedBookCount
        << ",\"totalBorrowCount\":" << ranking.totalBorrowCount
        << ",\"items\":[";

    for (std::size_t i = 0; i < ranking.items.size(); ++i) {
        if (i > 0) {
            out << ',';
        }
        const BookBorrowRankItem& item = ranking.items[i];
        out << "{\"rank\":" << (i + 1)
            << ",\"bookId\":" << item.bookId
            << ",\"title\":" << quoteString(item.title)
            << ",\"author\":" << quoteString(item.author)
            << ",\"borrowCount\":" << item.borrowCount
            << ",\"availability\":{\"total\":" << item.availability.total
            << ",\"borrowed\":" << item.availability.borrowed
            << ",\"available\":" << item.availability.available
            << ",\"withdrawn\":" << item.availability.withdrawn << "}}";
    }
    out << "]}";
}

}  // namespace

std::string serializeStatisticsSnapshot(const date_util::Date& asOf,
                                        const ActiveLoansOverview& overview,
                                        const BookBorrowRanking& ranking,
                                        bool overdueOnly) {
    const std::string asOfText =
        date_util::isValid(asOf) ? date_util::format(asOf) : "";
    std::ostringstream out;
    out << "{\"ok\":true,\"asOf\":" << quoteString(asOfText)
        << ",\"activeOverview\":";
    appendActiveOverviewObject(out, asOf, overview, overdueOnly);
    out << ",\"ranking\":";
    appendRankingObject(out, asOf, ranking);
    out << '}';
    return out.str();
}

}  // namespace query::json
