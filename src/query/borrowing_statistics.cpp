#include "query/borrowing_statistics.h"

#include <algorithm>
#include <unordered_map>

namespace query {

BookBorrowRanking build_book_borrow_ranking(const Library& library,
                                            const date_util::Date& asOf,
                                            RankingScope scope) {
    BookBorrowRanking ranking;
    ranking.scope = scope;
    if (!date_util::isValid(asOf)) {
        ranking.status = BorrowingStatisticsStatus::InvalidDate;
        return ranking;
    }

    ranking.asOf = asOf;
    ranking.rangeEnd = asOf;
    if (scope == RankingScope::Last30Days) {
        const date_util::Date minDate{1, 1, 1};
        const date_util::Date rawStart = date_util::addDays(asOf, -29);
        ranking.rangeStart =
            date_util::compare(rawStart, minDate) < 0 ? minDate : rawStart;
    }

    // 仅本次查询使用的局部临时索引：馆藏编号 -> 所属书籍编号，以及按书汇总当前馆藏数。
    const std::vector<BookCopy>& copies = library.copies();
    std::unordered_map<int, int> copyToBookId;
    copyToBookId.reserve(copies.size());
    std::unordered_map<int, CopyAvailability> availabilityByBook;
    for (const BookCopy& copy : copies) {
        copyToBookId.emplace(copy.id, copy.bookId);
        ++availabilityByBook[copy.bookId].total;
        if (copy.withdrawn) {
            ++availabilityByBook[copy.bookId].withdrawn;
        }
    }

    // 一次遍历借阅记录：同时计算当前已借出册数与范围内借阅次数（每条 Loan 计一次）。
    std::unordered_map<int, std::size_t> borrowCounts;
    for (const Loan& loan : library.loans()) {
        const auto copyIt = copyToBookId.find(loan.copyId);
        if (copyIt == copyToBookId.end()) {
            continue;
        }
        const int bookId = copyIt->second;
        if (!loan.returnedOn.has_value()) {
            ++availabilityByBook[bookId].borrowed;
        }

        if (date_util::compare(loan.borrowedOn, asOf) > 0) {
            continue;
        }
        if (ranking.rangeStart.has_value() &&
            date_util::compare(loan.borrowedOn, *ranking.rangeStart) < 0) {
            continue;
        }
        ++borrowCounts[bookId];
        ++ranking.totalBorrowCount;
    }

    for (const Book& book : library.books()) {
        const auto countIt = borrowCounts.find(book.id);
        if (countIt == borrowCounts.end() || countIt->second == 0) {
            continue;
        }

        BookBorrowRankItem item;
        item.bookId = book.id;
        item.title = book.title;
        item.author = book.author;
        item.borrowCount = countIt->second;
        const auto availIt = availabilityByBook.find(book.id);
        if (availIt != availabilityByBook.end()) {
            item.availability = availIt->second;
            const std::size_t unavailable =
                item.availability.borrowed + item.availability.withdrawn;
            item.availability.available =
                item.availability.total >= unavailable
                    ? item.availability.total - unavailable
                    : 0;
        }
        ranking.items.push_back(std::move(item));
    }

    std::sort(ranking.items.begin(), ranking.items.end(),
              [](const BookBorrowRankItem& left,
                 const BookBorrowRankItem& right) {
                  if (left.borrowCount != right.borrowCount) {
                      return left.borrowCount > right.borrowCount;
                  }
                  return left.bookId < right.bookId;
              });

    ranking.matchedBookCount = ranking.items.size();
    ranking.status = BorrowingStatisticsStatus::Ok;
    return ranking;
}

}  // namespace query
