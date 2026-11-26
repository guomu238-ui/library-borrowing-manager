#pragma once

#include <string>

#include "model/library.h"
#include "query/borrowing_statistics.h"
#include "util/date.h"

namespace query::json {

// 将单次快照下的「在借与逾期总览」与「书籍借阅排行榜」统一序列化为 UTF-8 JSON。
// 当核算日期无效时，保留合法 JSON 结构并将相关数值字段输出为 null（绝不伪装成 0 逾期或空榜）。
std::string serializeStatisticsSnapshot(const date_util::Date& asOf,
                                        const ActiveLoansOverview& overview,
                                        const BookBorrowRanking& ranking,
                                        bool overdueOnly);

}  // namespace query::json
