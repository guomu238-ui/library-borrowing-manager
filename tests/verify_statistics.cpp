#include <cstddef>
#include <iostream>
#include <string>
#include <vector>

#include "model/library.h"
#include "query/borrowing_statistics.h"
#include "util/date.h"

namespace {

int g_checks = 0;
int g_failures = 0;

void check(bool condition, const std::string& message) {
    ++g_checks;
    if (!condition) {
        ++g_failures;
        std::cerr << "[FAIL] " << message << "\n";
    }
}

date_util::Date makeDate(int y, int m, int d) { return date_util::Date{y, m, d}; }

void checkEmptyAndInvalidDate() {
    Library empty;
    const query::BookBorrowRanking invalid = query::build_book_borrow_ranking(
        empty, makeDate(2026, 2, 30), query::RankingScope::AllTime);
    check(invalid.status == query::BorrowingStatisticsStatus::InvalidDate &&
              invalid.items.empty(),
          "统计：非法日期返回 InvalidDate，不伪装成空榜");

    const query::BookBorrowRanking emptyAll = query::build_book_borrow_ranking(
        empty, makeDate(2026, 5, 1), query::RankingScope::AllTime);
    check(emptyAll.status == query::BorrowingStatisticsStatus::Ok &&
              !emptyAll.rangeStart.has_value() &&
              date_util::compare(emptyAll.rangeEnd, makeDate(2026, 5, 1)) == 0 &&
              emptyAll.matchedBookCount == 0 && emptyAll.totalBorrowCount == 0 &&
              emptyAll.items.empty(),
          "统计：空库累计榜返回空结果且状态为 Ok");

    // 只有零借阅书时不进入榜单，也不影响原书库目录
    int b0 = 0;
    empty.addBook("零借阅书", "作者", "Z-1", &b0);
    int c0 = 0;
    empty.addCopy(b0, &c0);
    const query::BookBorrowRanking zeroOnly = query::build_book_borrow_ranking(
        empty, makeDate(2026, 5, 1), query::RankingScope::Last30Days);
    check(zeroOnly.status == query::BorrowingStatisticsStatus::Ok &&
              zeroOnly.matchedBookCount == 0 && zeroOnly.items.empty() &&
              empty.books().size() == 1,
          "统计：零借阅书籍不进入榜单且原目录保留");
}

void checkCountingAndRenewalRules() {
    Library lib;
    // 包含未指定分类、同名不同 ID、多册、零借阅书
    int bookA = 0, bookB1 = 0, bookB2 = 0, bookZero = 0;
    lib.addBook("算法导论", "Cormen", "STAT-1", &bookA);  // 暂未指定分类
    lib.addBook("同名书", "作者甲", "STAT-2", 2, &bookB1);
    lib.addBook("同名书", "作者乙", "STAT-3", 2, &bookB2);
    lib.addBook("无人问津", "作者丙", "STAT-4", 2, &bookZero);

    int cA1 = 0, cA2 = 0, cB1 = 0, cB2 = 0;
    lib.addCopy(bookA, &cA1);
    lib.addCopy(bookA, &cA2);
    lib.addCopy(bookB1, &cB1);
    lib.addCopy(bookB2, &cB2);

    int r1 = 0, r2 = 0;
    lib.addReader("读者1", "13800000001", "", &r1);
    lib.addReader("读者2", "13800000002", "", &r2);

    // bookA：cA1 借出-归还-再借（2 次，其中第 2 次续借两次仍只算 1 次），cA2 借出未还（1 次） -> 共 3 次；当前总 2 / 借出 2 / 可借 0
    int l1 = 0, l2 = 0, l3 = 0;
    check(lib.borrowBook(r1, cA1, makeDate(2026, 1, 1), &l1) ==
              BorrowLoanStatus::Ok,
          "统计：bookA 首次借出");
    check(lib.returnBook(l1, makeDate(2026, 1, 10)) == ReturnLoanStatus::Ok,
          "统计：bookA 归还不减少借阅次数");
    check(lib.borrowBook(r2, cA1, makeDate(2026, 1, 12), &l2) ==
              BorrowLoanStatus::Ok,
          "统计：bookA 同册再借算新一次");
    check(lib.renewLoan(l2, makeDate(2026, 1, 30)) ==
              RenewalEligibilityStatus::Ok,
          "统计：bookA 第一次续借");
    check(lib.renewLoan(l2, makeDate(2026, 3, 1)) ==
              RenewalEligibilityStatus::Ok,
          "统计：bookA 第二次续借");
    check(lib.borrowBook(r1, cA2, makeDate(2026, 3, 5), &l3) ==
              BorrowLoanStatus::Ok,
          "统计：bookA 第二册借出");

    // 失败借阅尝试（不存在读者 / 已借出副本）不得计入次数
    check(lib.borrowBook(999, cB1, makeDate(2026, 3, 5)) ==
              BorrowLoanStatus::ReaderNotFound,
          "统计：失败借阅前准备");
    check(lib.borrowBook(r1, cA2, makeDate(2026, 3, 5)) ==
              BorrowLoanStatus::AlreadyBorrowed,
          "统计：重复借出失败");

    // bookB1 与 bookB2 同名不同书，各借 1 次（bookB1 已归还可借 1，bookB2 未还不可借）
    int lB1 = 0, lB2 = 0;
    lib.borrowBook(r1, cB1, makeDate(2026, 3, 1), &lB1);
    lib.returnBook(lB1, makeDate(2026, 3, 3));
    lib.borrowBook(r2, cB2, makeDate(2026, 3, 2), &lB2);

    const query::BookBorrowRanking all = query::build_book_borrow_ranking(
        lib, makeDate(2026, 3, 10), query::RankingScope::AllTime);
    check(all.status == query::BorrowingStatisticsStatus::Ok &&
              all.matchedBookCount == 3 && all.totalBorrowCount == 5 &&
              all.items.size() == 3,
          "统计：累计榜命中 3 种书、总计 5 次成功借阅（续借不叠加、零次不入榜）");
    check(all.items[0].bookId == bookA && all.items[0].borrowCount == 3 &&
              all.items[0].availability.total == 2 &&
              all.items[0].availability.borrowed == 2 &&
              all.items[0].availability.available == 0,
          "统计：bookA 次数为 3 且当前馆藏状态正确");
    check(all.items[1].bookId == bookB1 && all.items[1].borrowCount == 1 &&
              all.items[1].availability.available == 1 &&
              all.items[2].bookId == bookB2 && all.items[2].borrowCount == 1 &&
              all.items[2].availability.available == 0,
          "统计：同名书不合并，同次数按 bookId 升序且保留各自当前库存");
}

void checkTimeWindowAndBoundaries() {
    Library lib;
    int b1 = 0, b2 = 0, b3 = 0, b4 = 0;
    lib.addBook("早借近还", "作者", "W-1", &b1);
    lib.addBook("早借近续", "作者", "W-2", &b2);
    lib.addBook("窗口起点", "作者", "W-3", &b3);
    lib.addBook("未来借阅", "作者", "W-4", &b4);

    int c1 = 0, c2 = 0, c3 = 0, c4 = 0;
    lib.addCopy(b1, &c1);
    lib.addCopy(b2, &c2);
    lib.addCopy(b3, &c3);
    lib.addCopy(b4, &c4);

    int r1 = 0, r2 = 0;
    lib.addReader("R1", "13800000011", "r1@example.com", &r1);
    lib.addReader("R2", "13800000012", "r2@example.com", &r2);

    // 统计日 asOf = 2026-03-01（非闰年；2 月 28 天）：today-29 = 2026-01-31，today-30 = 2026-01-30
    int l1 = 0, l2 = 0, l3 = 0, l4 = 0;
    lib.borrowBook(r1, c1, makeDate(2026, 1, 30), &l1);  // today-30，近期归还 -> 30天榜排除
    lib.returnBook(l1, makeDate(2026, 2, 28));
    lib.borrowBook(r1, c2, makeDate(2026, 1, 20), &l2);  // today-40，近期续借 -> 30天榜排除
    lib.renewLoan(l2, makeDate(2026, 2, 10));
    lib.borrowBook(r2, c3, makeDate(2026, 1, 31), &l3);  // today-29 -> 30天榜包含
    lib.borrowBook(r2, c4, makeDate(2026, 3, 2), &l4);   // today+1 -> 累计与30天榜均排除

    const date_util::Date asOf = makeDate(2026, 3, 1);
    const query::BookBorrowRanking recent = query::build_book_borrow_ranking(
        lib, asOf, query::RankingScope::Last30Days);
    check(recent.status == query::BorrowingStatisticsStatus::Ok &&
              recent.rangeStart.has_value() &&
              date_util::compare(*recent.rangeStart, makeDate(2026, 1, 31)) == 0 &&
              date_util::compare(recent.rangeEnd, asOf) == 0 &&
              recent.matchedBookCount == 1 && recent.totalBorrowCount == 1 &&
              recent.items[0].bookId == b3,
          "统计时间窗：today-29 包含、today-30 排除、只按 borrowedOn 筛、不看归还日/续借日");

    const query::BookBorrowRanking all = query::build_book_borrow_ranking(
        lib, asOf, query::RankingScope::AllTime);
    check(all.matchedBookCount == 3 && all.totalBorrowCount == 3,
          "统计累计榜：排除晚于统计日期的借阅，且切换范围仅筛借阅次数不误改库存");
    check(all.items[0].bookId == b1 && all.items[0].availability.available == 1 &&
              all.items[1].bookId == b2 && all.items[1].availability.available == 0,
          "统计：相同累计次数按 bookId 升序，当前可借数量各自独立");

    // 闰年与 0001-01-01 下边界截断
    Library earlyLib;
    int eb = 0, ec = 0, er = 0, el = 0;
    earlyLib.addBook("公元元年书", "作者", "E-1", &eb);
    earlyLib.addCopy(eb, &ec);
    earlyLib.addReader("早期读者", "13800000003", "", &er);
    earlyLib.borrowBook(er, ec, makeDate(1, 1, 1), &el);
    const query::BookBorrowRanking clamped = query::build_book_borrow_ranking(
        earlyLib, makeDate(1, 1, 10), query::RankingScope::Last30Days);
    check(clamped.status == query::BorrowingStatisticsStatus::Ok &&
              clamped.rangeStart.has_value() &&
              date_util::compare(*clamped.rangeStart, makeDate(1, 1, 1)) == 0 &&
              clamped.totalBorrowCount == 1,
          "统计边界：最近 30 天向前越界时截断至 0001-01-01");

    // 闰年 2024-03-01 往前 29 天是 2024-02-01（2024-02-29 存在）
    Library leapLib;
    int lb = 0, lc = 0, lr = 0, ll = 0;
    leapLib.addBook("闰年跨月", "作者", "L-1", &lb);
    leapLib.addCopy(lb, &lc);
    leapLib.addReader("闰年读者", "13800000004", "", &lr);
    leapLib.borrowBook(lr, lc, makeDate(2024, 2, 1), &ll);
    const query::BookBorrowRanking leapRecent = query::build_book_borrow_ranking(
        leapLib, makeDate(2024, 3, 1), query::RankingScope::Last30Days);
    check(leapRecent.rangeStart.has_value() &&
              date_util::compare(*leapRecent.rangeStart, makeDate(2024, 2, 1)) == 0 &&
              leapRecent.totalBorrowCount == 1,
          "统计边界：闰年跨月起点计算准确");
}

void checkMoreThanTenBooksAndStability() {
    Library lib;
    int reader = 0;
    lib.addReader("大量借阅读者", "13800000005", "", &reader);
    std::vector<int> bookIds;
    std::vector<int> copyIds;
    for (int i = 1; i <= 12; ++i) {
        int b = 0, c = 0;
        lib.addBook("书" + std::to_string(i), "作者", "M-" + std::to_string(i),
                    &b);
        lib.addCopy(b, &c);
        bookIds.push_back(b);
        copyIds.push_back(c);
    }
    // 给第 12 本借 3 次、第 11 本借 2 次、第 1～10 本各借 1 次（含归还再借）
    int l = 0;
    for (int k = 0; k < 3; ++k) {
        lib.borrowBook(reader, copyIds[11], makeDate(2026, 4, 1 + k * 2), &l);
        lib.returnBook(l, makeDate(2026, 4, 2 + k * 2));
    }
    for (int k = 0; k < 2; ++k) {
        lib.borrowBook(reader, copyIds[10], makeDate(2026, 4, 1 + k * 2), &l);
        lib.returnBook(l, makeDate(2026, 4, 2 + k * 2));
    }
    for (std::size_t i = 0; i < 10; ++i) {
        lib.borrowBook(reader, copyIds[i], makeDate(2026, 4, 5), &l);
        lib.returnBook(l, makeDate(2026, 4, 6));
    }

    const query::BookBorrowRanking full = query::build_book_borrow_ranking(
        lib, makeDate(2026, 4, 10), query::RankingScope::AllTime);
    check(full.matchedBookCount == 12 && full.totalBorrowCount == 15 &&
              full.items.size() == 12,
          "统计全量：超过 10 种书返回完整结果与正确全量摘要");
    check(full.items[0].bookId == bookIds[11] && full.items[0].borrowCount == 3 &&
              full.items[1].bookId == bookIds[10] &&
              full.items[1].borrowCount == 2 &&
              full.items[2].bookId == bookIds[0] &&
              full.items[11].bookId == bookIds[9],
          "统计排序：先按次数降序，同次数按 bookId 升序稳定排列");
}

}  // namespace

int main() {
    checkEmptyAndInvalidDate();
    checkCountingAndRenewalRules();
    checkTimeWindowAndBoundaries();
    checkMoreThanTenBooksAndStability();

    std::cout << "CHECKS: " << g_checks << "，FAILURES: " << g_failures
              << "\n";
    return g_failures == 0 ? 0 : 1;
}
