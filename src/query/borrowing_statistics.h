#pragma once

#include <cstddef>
#include <optional>
#include <string>
#include <vector>

#include "model/library.h"
#include "util/date.h"

namespace query {

// 排行榜时间范围：累计（截止统计日期）或最近 30 个日历日（含起止两端）。
enum class RankingScope {
    AllTime,
    Last30Days,
};

enum class BorrowingStatisticsStatus {
    Ok,
    InvalidDate,
};

// 排行榜单条结果（值对象），保存书籍信息、范围内成功借阅次数及当前馆藏状态。
struct BookBorrowRankItem {
    int bookId = 0;
    std::string title;
    std::string author;
    std::size_t borrowCount = 0;
    CopyAvailability availability;
};

// 书籍借阅排行榜完整只读结果；前 N 项截取由展示层负责。
struct BookBorrowRanking {
    BorrowingStatisticsStatus status = BorrowingStatisticsStatus::InvalidDate;
    RankingScope scope = RankingScope::AllTime;
    date_util::Date asOf;
    // 最近 30 天时为 [asOf - 29, asOf]（向前截断至 0001-01-01）；累计榜时为空。
    std::optional<date_util::Date> rangeStart;
    date_util::Date rangeEnd;
    std::size_t matchedBookCount = 0;
    std::size_t totalBorrowCount = 0;
    std::vector<BookBorrowRankItem> items;
};

// 按 Book 汇总指定范围内的成功借阅（Loan）次数，并附上当前馆藏状态：
// - 只计 borrowedOn <= asOf（最近 30 天还须 >= max(0001-01-01, asOf - 29)）的记录；
// - 已归还与未归还均算一次，续借不另加次数，归还不减次数；
// - 至少借阅过 1 次的书才进入榜单，按借阅次数降序、同次数按 bookId 升序排列。
BookBorrowRanking build_book_borrow_ranking(const Library& library,
                                            const date_util::Date& asOf,
                                            RankingScope scope);

}  // namespace query
