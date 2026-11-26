#include "web/statistics_service.h"

#include "model/library.h"
#include "query/borrowing_statistics.h"
#include "query/statistics_query_json.h"

namespace web {

StatisticsService::StatisticsService(LibraryRepository& repository)
    : repository_(repository) {}

HttpQueryResult StatisticsService::getStatistics(query::RankingScope scope,
                                                 bool overdueOnly) const {
    return repository_.read([scope, overdueOnly](const Library& lib,
                                                 const date_util::Date& today) {
        const ActiveLoansOverview overview =
            lib.activeLoansOverview(today, overdueOnly);
        const query::BookBorrowRanking ranking =
            query::build_book_borrow_ranking(lib, today, scope);
        return HttpQueryResult{
            200, query::json::serializeStatisticsSnapshot(today, overview,
                                                          ranking, overdueOnly)};
    });
}

}  // namespace web
