#include <cstddef>
#include <iostream>
#include <string>

#include "model/library.h"
#include "util/date.h"

namespace {

int g_checks = 0;
int g_failures = 0;

void check(bool condition, const std::string& name) {
    ++g_checks;
    if (!condition) {
        ++g_failures;
        std::cout << "FAIL: " << name << "\n";
    }
}

date_util::Date makeDate(int year, int month, int day) {
    return date_util::Date{year, month, day};
}

void checkDate(const date_util::Date& actual, const std::string& expected,
               const std::string& name) {
    ++g_checks;
    const std::string actualText = date_util::format(actual);
    if (actualText != expected) {
        ++g_failures;
        std::cout << "FAIL: " << name << "（期望 " << expected << "，实际 "
                  << actualText << "）\n";
    }
}

void checkParsing() {
    date_util::Date parsed;
    check(date_util::tryParse("2026-01-31", parsed), "解析 2026-01-31");
    check(parsed.year == 2026 && parsed.month == 1 && parsed.day == 31,
          "解析结果字段正确");

    const char* invalidDates[] = {"2026-02-29", "2026-04-31", "2026-13-01",
                                  "2026-00-01", "2026-01-00", "26-01-01",
                                  "2026/01/31", "2026-1-31", "2026-01-31 ",
                                  ""};
    for (const char* text : invalidDates) {
        date_util::Date value;
        check(!date_util::tryParse(text, value),
              std::string("拒绝非法日期 '") + text + "'");
    }

    check(date_util::tryParse("2028-02-29", parsed), "接受闰年 2028-02-29");
    check(date_util::tryParse("2000-02-29", parsed), "接受闰年 2000-02-29");
    check(!date_util::tryParse("1900-02-29", parsed), "拒绝 1900-02-29");

    const char* roundTrip[] = {"2024-02-29", "2026-12-31", "0001-01-01",
                               "9999-12-31"};
    for (const char* text : roundTrip) {
        date_util::Date value;
        check(date_util::tryParse(text, value), std::string("解析 ") + text);
        check(date_util::format(value) == text,
              std::string("格式化回 ") + text);
    }
}

void checkAddDays() {
    checkDate(date_util::addDays(makeDate(2026, 1, 31), 30), "2026-03-02",
              "2026-01-31 加 30 天");
    checkDate(date_util::addDays(makeDate(2028, 2, 1), 30), "2028-03-02",
              "2028-02-01 加 30 天");
    checkDate(date_util::addDays(makeDate(2026, 12, 15), 30), "2027-01-14",
              "2026-12-15 加 30 天（跨年）");
    checkDate(date_util::addDays(makeDate(2026, 4, 30), 1), "2026-05-01",
              "月末进位");
    checkDate(date_util::addDays(makeDate(2028, 2, 29), 1), "2028-03-01",
              "闰日进位");
    checkDate(date_util::addDays(makeDate(2026, 12, 31), 1), "2027-01-01",
              "年末进位");
    checkDate(date_util::addDays(makeDate(2026, 3, 1), -1), "2026-02-28",
              "向前跨月");
}

void checkLoans() {
    Library library;

    int bookId = 0;
    check(library.addBook("三体", "刘慈欣", "978-7-5366-9293-8", &bookId) ==
              AddBookStatus::Ok,
          "登记书籍");
    int copy1 = 0;
    int copy2 = 0;
    check(library.addCopy(bookId, &copy1) == AddCopyStatus::Ok && copy1 == 1,
          "登记馆藏 1");
    check(library.addCopy(bookId, &copy2) == AddCopyStatus::Ok && copy2 == 2,
          "登记馆藏 2");
    int reader1 = 0;
    int reader2 = 0;
    int reader3 = 0;
    check(library.addReader("张三", &reader1) == AddReaderStatus::Ok &&
              reader1 == 1,
          "登记读者 张三");
    check(library.addReader("李四", &reader2) == AddReaderStatus::Ok &&
              reader2 == 2,
          "登记读者 李四");
    check(library.addReader("王五", &reader3) == AddReaderStatus::Ok &&
              reader3 == 3,
          "登记读者 王五");

    // 验收 1：一种书两册、两名读者；借出一册后另一册仍可借。
    int loan1 = 0;
    check(library.borrowBook(reader1, copy1, makeDate(2026, 1, 31), &loan1) ==
              BorrowLoanStatus::Ok,
          "张三借出馆藏 1");
    check(loan1 == 1, "首条借阅编号为 1");
    const Loan* first = library.findLoan(1);
    check(first != nullptr && date_util::format(first->dueOn) == "2026-03-02",
          "借阅 1 应还日期 2026-03-02");
    check(library.isCopyOnLoan(copy1), "馆藏 1 已借出");
    check(!library.isCopyOnLoan(copy2), "馆藏 2 仍可借");

    // 验收 2：同一册未归还时，任何读者再借都被拒绝。
    check(library.borrowBook(reader1, copy1, makeDate(2026, 2, 1)) ==
              BorrowLoanStatus::AlreadyBorrowed,
          "同一读者再借同一册被拒绝");
    check(library.borrowBook(reader2, copy1, makeDate(2026, 2, 1)) ==
              BorrowLoanStatus::AlreadyBorrowed,
          "其他读者再借同一册被拒绝");

    // 验收 3：不存在的读者/馆藏被拒绝，不新增记录、不消耗编号。
    check(library.borrowBook(99, copy1, makeDate(2026, 2, 1)) ==
              BorrowLoanStatus::ReaderNotFound,
          "借书：读者不存在被拒绝");
    check(library.borrowBook(reader1, 99, makeDate(2026, 2, 1)) ==
              BorrowLoanStatus::CopyNotFound,
          "借书：馆藏不存在被拒绝");
    check(library.loans().size() == 1, "失败借书不新增记录");

    int loan2 = 0;
    check(library.borrowBook(reader1, copy2, makeDate(2026, 2, 10), &loan2) ==
              BorrowLoanStatus::Ok,
          "同一读者借同书另一册成功");
    check(loan2 == 2, "失败借书未消耗借阅编号（下一条为 2）");

    // 验收 4：归还后可再次借出，新旧记录都保留，编号不同。
    check(library.returnBook(1, makeDate(2026, 2, 15)) ==
              ReturnLoanStatus::Ok,
          "归还借阅 1");
    check(!library.isCopyOnLoan(copy1), "归还后馆藏 1 可借");
    int loan3 = 0;
    check(library.borrowBook(reader2, copy1, makeDate(2026, 2, 20), &loan3) ==
              BorrowLoanStatus::Ok,
          "馆藏 1 再次借出");
    check(loan3 == 3 && loan3 != loan1, "再次借出生成新编号");
    check(library.loans().size() == 3, "旧借阅记录保留");
    check(library.findLoan(1)->returnedOn.has_value() &&
              date_util::format(library.findLoan(1)->returnedOn.value()) ==
                  "2026-02-15",
          "原记录保留归还日期");

    // 验收 5：重复还书、不存在的借阅编号被拒绝，不改变历史。
    check(library.returnBook(1, makeDate(2026, 2, 21)) ==
              ReturnLoanStatus::AlreadyReturned,
          "重复还书被拒绝");
    check(date_util::format(library.findLoan(1)->returnedOn.value()) ==
              "2026-02-15",
          "重复还书不改变原归还日期");
    check(library.returnBook(99, makeDate(2026, 2, 21)) ==
              ReturnLoanStatus::LoanNotFound,
          "还书：借阅编号不存在被拒绝");

    // 验收 10：归还日期早于借出日期被拒绝，原记录不变。
    const Loan* second = library.findLoan(2);
    check(library.returnBook(2, makeDate(2026, 2, 9)) ==
              ReturnLoanStatus::ReturnBeforeBorrow,
          "归还日期早于借出日期被拒绝");
    check(!second->returnedOn.has_value(), "失败还书后记录仍为未归还");
    check(library.isCopyOnLoan(copy2), "失败还书后馆藏仍为已借出");
    check(library.returnBook(2, makeDate(2026, 2, 10)) == ReturnLoanStatus::Ok,
          "借出当天归还是允许的");

    // 验收 6：未归还册数与历史借阅记录。
    check(library.unreturnedCountOfReader(reader1) == 0, "张三未归还 0 册");
    check(library.unreturnedCountOfReader(reader2) == 1, "李四未归还 1 册");
    check(library.loansOfReader(reader1).size() == 2, "张三名下两条历史");
    check(library.loansOfReader(reader2).size() == 1, "李四名下一条历史");
    check(library.loansOfReader(reader3).empty(), "王五暂无借阅记录");

    // 业务层拒绝非法日期，且不消耗编号。
    const std::size_t before = library.loans().size();
    check(library.borrowBook(reader1, 1, makeDate(2026, 2, 29)) ==
              BorrowLoanStatus::InvalidDate,
          "借出日期 2026-02-29 被拒绝");
    check(library.returnBook(1, makeDate(2026, 2, 30)) ==
              ReturnLoanStatus::InvalidDate,
          "归还日期 2026-02-30 被拒绝");
    check(library.loans().size() == before, "非法日期不新增记录");
    int loan4 = 0;
    check(library.borrowBook(reader1, copy2, makeDate(2026, 3, 1), &loan4) ==
              BorrowLoanStatus::Ok &&
              loan4 == 4,
          "非法日期未消耗借阅编号（下一条为 4）");
}

void checkDueRangeAndOverlap() {
    Library library;

    int bookId = 0;
    int copy1 = 0;
    int copy2 = 0;
    int reader1 = 0;
    int reader2 = 0;
    check(library.addBook("时间边界", "测试", "978-0-00-000000-0", &bookId) ==
              AddBookStatus::Ok,
          "时间边界场景登记书籍");
    check(library.addCopy(bookId, &copy1) == AddCopyStatus::Ok,
          "时间边界场景登记馆藏 1");
    check(library.addCopy(bookId, &copy2) == AddCopyStatus::Ok,
          "时间边界场景登记馆藏 2");
    check(library.addReader("张三", &reader1) == AddReaderStatus::Ok,
          "时间边界场景登记读者 张三");
    check(library.addReader("李四", &reader2) == AddReaderStatus::Ok,
          "时间边界场景登记读者 李四");

    // 应还日期上限：9999-12-01 借出，应还 9999-12-31，仍在有效范围内。
    int loan1 = 0;
    check(library.borrowBook(reader1, copy1, makeDate(9999, 12, 1), &loan1) ==
              BorrowLoanStatus::Ok &&
              loan1 == 1,
          "9999-12-01 可以借出");
    check(library.findLoan(1) != nullptr &&
              date_util::format(library.findLoan(1)->dueOn) == "9999-12-31",
          "9999-12-01 的应还日期为 9999-12-31");
    check(library.returnBook(1, makeDate(9999, 12, 31)) ==
              ReturnLoanStatus::Ok,
          "9999-12-31 归还成功");

    // 9999-12-02 及之后应还日期越界，必须拒绝且不新增记录、不消耗编号。
    check(library.borrowBook(reader2, copy1, makeDate(9999, 12, 2)) ==
              BorrowLoanStatus::DueDateOutOfRange,
          "9999-12-02 借出被拒绝（应还 10000-01-01）");
    check(library.loans().size() == 1, "应还日期越界不新增记录");
    check(!library.isCopyOnLoan(copy1), "应还日期越界后馆藏仍未借出");
    check(library.borrowBook(reader2, copy2, makeDate(9999, 12, 31)) ==
              BorrowLoanStatus::DueDateOutOfRange,
          "9999-12-31 借出被拒绝（应还 10000-01-30）");

    int loan2 = 0;
    check(library.borrowBook(reader2, copy2, makeDate(1000, 1, 1), &loan2) ==
              BorrowLoanStatus::Ok &&
              loan2 == 2,
          "应还日期越界未消耗借阅编号（下一条为 2）");
    check(library.returnBook(2, makeDate(1000, 1, 31)) ==
              ReturnLoanStatus::Ok,
          "归还 1000-01-01 的借阅");

    // 借阅时间重叠：同一册的借出日期不得早于该册最近一次归还日期。
    Library history;
    int bid = 0;
    int cid = 0;
    int rid1 = 0;
    int rid2 = 0;
    check(history.addBook("重叠检查", "测试", "978-0-00-000000-1", &bid) ==
              AddBookStatus::Ok,
          "重叠场景登记书籍");
    check(history.addCopy(bid, &cid) == AddCopyStatus::Ok,
          "重叠场景登记馆藏");
    check(history.addReader("甲", &rid1) == AddReaderStatus::Ok,
          "重叠场景登记读者 甲");
    check(history.addReader("乙", &rid2) == AddReaderStatus::Ok,
          "重叠场景登记读者 乙");

    int h1 = 0;
    check(history.borrowBook(rid1, cid, makeDate(2026, 2, 1), &h1) ==
              BorrowLoanStatus::Ok &&
              h1 == 1,
          "第一次借出 2026-02-01");
    check(history.returnBook(1, makeDate(2026, 2, 15)) ==
              ReturnLoanStatus::Ok,
          "第一次归还 2026-02-15");
    check(history.borrowBook(rid2, cid, makeDate(2026, 2, 10)) ==
              BorrowLoanStatus::BorrowedBeforePreviousReturn,
          "借出日期早于最近归还日期被拒绝");
    check(history.loans().size() == 1, "重叠借书不新增记录");
    check(!history.isCopyOnLoan(cid), "重叠借书后馆藏仍未借出");

    int h2 = 0;
    check(history.borrowBook(rid2, cid, makeDate(2026, 2, 15), &h2) ==
              BorrowLoanStatus::Ok &&
              h2 == 2,
          "同一天归还后可以再次借出");
    check(history.loans().size() == 2, "再次借出新增第二条记录");
    check(date_util::format(history.findLoan(1)->returnedOn.value()) ==
              "2026-02-15",
          "再次借出后旧记录归还日期不变");

    check(history.returnBook(2, makeDate(2026, 2, 20)) ==
              ReturnLoanStatus::Ok,
          "第二次归还 2026-02-20");
    check(history.borrowBook(rid1, cid, makeDate(2026, 2, 19)) ==
              BorrowLoanStatus::BorrowedBeforePreviousReturn,
          "早于最新归还日期 1 天的借出被拒绝");
    check(!history.isCopyOnLoan(cid), "被拒后馆藏仍可借");

    int h3 = 0;
    check(history.borrowBook(rid1, cid, makeDate(2026, 2, 20), &h3) ==
              BorrowLoanStatus::Ok &&
              h3 == 3,
          "最新归还日期当天借出成功");
    check(history.loans().size() == 3, "三条借阅记录都保留");
}

void checkBorrowLimits() {
    // 场景 1：借阅上限。同一读者借前三册成功，第四册被拒；归还后编号连续。
    Library lib;
    int bid = 0;
    int c1 = 0;
    int c2 = 0;
    int c3 = 0;
    int c4 = 0;
    int r1 = 0;
    int r2 = 0;
    check(lib.addBook("上限测试", "测试", "978-0-00-000000-2", &bid) ==
              AddBookStatus::Ok,
          "上限场景登记书籍");
    check(lib.addCopy(bid, &c1) == AddCopyStatus::Ok &&
              lib.addCopy(bid, &c2) == AddCopyStatus::Ok &&
              lib.addCopy(bid, &c3) == AddCopyStatus::Ok &&
              lib.addCopy(bid, &c4) == AddCopyStatus::Ok,
          "上限场景登记四册馆藏");
    check(lib.addReader("甲", &r1) == AddReaderStatus::Ok &&
              lib.addReader("乙", &r2) == AddReaderStatus::Ok,
          "上限场景登记两名读者");

    int l1 = 0;
    int l2 = 0;
    int l3 = 0;
    check(lib.borrowBook(r1, c1, makeDate(2026, 1, 1), &l1) ==
                  BorrowLoanStatus::Ok &&
              l1 == 1,
          "上限场景第一册借出成功");
    check(lib.borrowBook(r1, c2, makeDate(2026, 1, 1), &l2) ==
                  BorrowLoanStatus::Ok &&
              l2 == 2,
          "上限场景第二册借出成功");
    check(lib.borrowBook(r1, c3, makeDate(2026, 1, 1), &l3) ==
                  BorrowLoanStatus::Ok &&
              l3 == 3,
          "上限场景第三册借出成功");

    BorrowEligibility eligibility = lib.borrowEligibility(r1, makeDate(2026, 1, 1));
    check(eligibility.activeCount == 3 && eligibility.overdueCount == 0 &&
              eligibility.status == BorrowEligibilityStatus::LimitReached &&
              !eligibility.canBorrow,
          "借满三册后资格为上限受限");

    check(lib.borrowBook(r1, c4, makeDate(2026, 1, 1)) ==
              BorrowLoanStatus::LimitReached,
          "借第四册被上限拒绝");
    check(lib.loans().size() == 3, "上限拒绝不新增记录");
    check(!lib.isCopyOnLoan(c4), "上限拒绝后第四册仍未借出");
    check(lib.borrowEligibility(r1, makeDate(2026, 1, 1)).activeCount == 3,
          "上限拒绝不改变在借册数");

    check(lib.returnBook(1, makeDate(2026, 1, 2)) == ReturnLoanStatus::Ok,
          "归还一本后有名额");
    eligibility = lib.borrowEligibility(r1, makeDate(2026, 1, 2));
    check(eligibility.activeCount == 2 && eligibility.status ==
              BorrowEligibilityStatus::Ok &&
              eligibility.canBorrow,
          "归还一册后恢复借书资格");

    int l4 = 0;
    check(lib.borrowBook(r1, c4, makeDate(2026, 1, 2), &l4) ==
                  BorrowLoanStatus::Ok &&
              l4 == 4,
          "归还后可以借第四册且编号连续");
    check(lib.loans().size() == 4, "四次借阅记录都在");
    check(lib.findLoan(1)->returnedOn.has_value(), "已归还历史仍保留");

    int other = 0;
    check(lib.borrowBook(r2, c1, makeDate(2026, 1, 3), &other) ==
                  BorrowLoanStatus::Ok &&
              other == 5,
          "另一名读者可以借已归还的馆藏");

    // 场景 2：应还当天不算逾期，次日起冻结。
    Library boundary;
    int bbid = 0;
    int bc1 = 0;
    int bc2 = 0;
    int bc3 = 0;
    int br = 0;
    check(boundary.addBook("逾期边界", "测试", "978-0-00-000000-3", &bbid) ==
              AddBookStatus::Ok,
          "逾期边界登记书籍");
    check(boundary.addCopy(bbid, &bc1) == AddCopyStatus::Ok &&
              boundary.addCopy(bbid, &bc2) == AddCopyStatus::Ok &&
              boundary.addCopy(bbid, &bc3) == AddCopyStatus::Ok,
          "逾期边界登记三册馆藏");
    check(boundary.addReader("丙", &br) == AddReaderStatus::Ok,
          "逾期边界登记读者");

    int bl1 = 0;
    check(boundary.borrowBook(br, bc1, makeDate(2026, 1, 31), &bl1) ==
                  BorrowLoanStatus::Ok &&
              bl1 == 1,
          "借出后来 30 天应还");
    check(date_util::format(boundary.findLoan(1)->dueOn) == "2026-03-02",
          "应还日期为 2026-03-02");

    eligibility = boundary.borrowEligibility(br, makeDate(2026, 3, 2));
    check(eligibility.overdueCount == 0 && eligibility.canBorrow,
          "应还当天不算逾期，仍可借");
    int bl2 = 0;
    check(boundary.borrowBook(br, bc2, makeDate(2026, 3, 2), &bl2) ==
                  BorrowLoanStatus::Ok &&
              bl2 == 2,
          "应还当天仍可正常借书");

    eligibility = boundary.borrowEligibility(br, makeDate(2026, 3, 3));
    check(eligibility.overdueCount == 1 &&
              eligibility.status == BorrowEligibilityStatus::HasOverdue &&
              !eligibility.canBorrow,
          "次日起逾期冻结");
    check(boundary.borrowBook(br, bc3, makeDate(2026, 3, 3)) ==
              BorrowLoanStatus::HasOverdue,
          "冻结后借新书被拒");
    check(boundary.loans().size() == 2 && !boundary.isCopyOnLoan(bc3),
          "冻结拒绝不新增记录、不占馆藏");

    // 场景 3：有逾期时归还未逾期书不解冻；归还未逾期书本身是允许的。
    Library partial;
    int pbid = 0;
    int pc1 = 0;
    int pc2 = 0;
    int pc3 = 0;
    int pr = 0;
    check(partial.addBook("部分归还", "测试", "978-0-00-000000-4", &pbid) ==
              AddBookStatus::Ok,
          "部分归还登记书籍");
    check(partial.addCopy(pbid, &pc1) == AddCopyStatus::Ok &&
              partial.addCopy(pbid, &pc2) == AddCopyStatus::Ok &&
              partial.addCopy(pbid, &pc3) == AddCopyStatus::Ok,
          "部分归还登记三册馆藏");
    check(partial.addReader("丁", &pr) == AddReaderStatus::Ok,
          "部分归还登记读者");

    int pl1 = 0;
    int pl2 = 0;
    int pl3 = 0;
    check(partial.borrowBook(pr, pc1, makeDate(2026, 1, 1), &pl1) ==
              BorrowLoanStatus::Ok,
          "部分归还：第一册借出");
    check(partial.borrowBook(pr, pc2, makeDate(2026, 1, 2), &pl2) ==
              BorrowLoanStatus::Ok,
          "部分归还：第二册借出");
    check(partial.borrowBook(pr, pc3, makeDate(2026, 1, 15), &pl3) ==
              BorrowLoanStatus::Ok,
          "部分归还：第三册未到期");

    eligibility = partial.borrowEligibility(pr, makeDate(2026, 2, 10));
    check(eligibility.activeCount == 3 && eligibility.overdueCount == 2 &&
              eligibility.status == BorrowEligibilityStatus::HasOverdue,
          "在借 3 册其中 2 册逾期");

    check(partial.returnBook(3, makeDate(2026, 2, 10)) ==
              ReturnLoanStatus::Ok,
          "逾期期间可以归还未逾期书");
    eligibility = partial.borrowEligibility(pr, makeDate(2026, 2, 10));
    check(eligibility.overdueCount == 2 &&
              eligibility.status == BorrowEligibilityStatus::HasOverdue,
          "归还未逾期书不能解冻");

    check(partial.returnBook(1, makeDate(2026, 2, 10)) ==
              ReturnLoanStatus::Ok,
          "归还第一册逾期书");
    eligibility = partial.borrowEligibility(pr, makeDate(2026, 2, 10));
    check(eligibility.overdueCount == 1 &&
              eligibility.status == BorrowEligibilityStatus::HasOverdue,
          "只还一册逾期书仍冻结");

    check(partial.returnBook(2, makeDate(2026, 2, 10)) ==
              ReturnLoanStatus::Ok,
          "归还第二册逾期书");
    eligibility = partial.borrowEligibility(pr, makeDate(2026, 2, 10));
    check(eligibility.activeCount == 0 && eligibility.overdueCount == 0 &&
              eligibility.status == BorrowEligibilityStatus::Ok &&
              eligibility.canBorrow,
          "归还全部逾期书后解冻");
    check(partial.findLoan(1)->returnedOn.has_value() &&
              partial.findLoan(2)->returnedOn.has_value(),
          "已归还的逾期历史仍保留");

    // 场景 4：两册逾期 + 一册未到期，逐步归还到在借 1、逾期 0。
    Library thaw2;
    int t2bid = 0;
    int t2c1 = 0;
    int t2c2 = 0;
    int t2c3 = 0;
    int t2r = 0;
    check(thaw2.addBook("解冻检查二", "测试", "978-0-00-000000-6", &t2bid) ==
              AddBookStatus::Ok,
          "解冻场景二登记书籍");
    check(thaw2.addCopy(t2bid, &t2c1) == AddCopyStatus::Ok &&
              thaw2.addCopy(t2bid, &t2c2) == AddCopyStatus::Ok &&
              thaw2.addCopy(t2bid, &t2c3) == AddCopyStatus::Ok,
          "解冻场景二登记三册馆藏");
    check(thaw2.addReader("己", &t2r) == AddReaderStatus::Ok,
          "解冻场景二登记读者");
    int tl1 = 0;
    int tl2 = 0;
    int tl3 = 0;
    check(thaw2.borrowBook(t2r, t2c1, makeDate(2026, 1, 1), &tl1) ==
              BorrowLoanStatus::Ok,
          "解冻场景二：第一册借出");
    check(thaw2.borrowBook(t2r, t2c2, makeDate(2026, 1, 2), &tl2) ==
              BorrowLoanStatus::Ok,
          "解冻场景二：第二册借出");
    check(thaw2.borrowBook(t2r, t2c3, makeDate(2026, 1, 15), &tl3) ==
              BorrowLoanStatus::Ok,
          "解冻场景二：第三册未到期");

    eligibility = thaw2.borrowEligibility(t2r, makeDate(2026, 2, 10));
    check(eligibility.activeCount == 3 && eligibility.overdueCount == 2,
          "解冻场景二：在借 3、逾期 2");
    check(thaw2.returnBook(1, makeDate(2026, 2, 10)) == ReturnLoanStatus::Ok,
          "解冻场景二：还一册逾期书");
    eligibility = thaw2.borrowEligibility(t2r, makeDate(2026, 2, 10));
    check(eligibility.activeCount == 2 && eligibility.overdueCount == 1 &&
              eligibility.status == BorrowEligibilityStatus::HasOverdue,
          "解冻场景二：仍冻结");
    check(thaw2.borrowBook(t2r, t2c1, makeDate(2026, 2, 10)) ==
              BorrowLoanStatus::HasOverdue,
          "解冻场景二：冻结期间借书被拒");
    check(thaw2.loans().size() == 3, "解冻场景二：拒绝不新增记录");

    check(thaw2.returnBook(2, makeDate(2026, 2, 10)) == ReturnLoanStatus::Ok,
          "解冻场景二：还清第二册逾期书");
    eligibility = thaw2.borrowEligibility(t2r, makeDate(2026, 2, 10));
    check(eligibility.activeCount == 1 && eligibility.overdueCount == 0 &&
              eligibility.canBorrow,
          "解冻场景二：在借 1、逾期 0，可继续借");
    int tl4 = 0;
    check(thaw2.borrowBook(t2r, t2c1, makeDate(2026, 2, 10), &tl4) ==
                  BorrowLoanStatus::Ok &&
              tl4 == 4,
          "解冻场景二：恢复后借书成功且编号连续");

    // 场景 5：逾期与借满同时存在时优先报逾期；其他读者不受影响。
    Library priority;
    int pbid2 = 0;
    int pb1 = 0;
    int pb2 = 0;
    int pb3 = 0;
    int pb4 = 0;
    int pa = 0;
    int pb = 0;
    check(priority.addBook("优先级", "测试", "978-0-00-000000-7", &pbid2) ==
              AddBookStatus::Ok,
          "优先级场景登记书籍");
    check(priority.addCopy(pbid2, &pb1) == AddCopyStatus::Ok &&
              priority.addCopy(pbid2, &pb2) == AddCopyStatus::Ok &&
              priority.addCopy(pbid2, &pb3) == AddCopyStatus::Ok &&
              priority.addCopy(pbid2, &pb4) == AddCopyStatus::Ok,
          "优先级场景登记四册馆藏");
    check(priority.addReader("庚", &pa) == AddReaderStatus::Ok &&
              priority.addReader("辛", &pb) == AddReaderStatus::Ok,
          "优先级场景登记两名读者");
    check(priority.borrowBook(pa, pb1, makeDate(2026, 1, 1), nullptr) ==
              BorrowLoanStatus::Ok &&
              priority.borrowBook(pa, pb2, makeDate(2026, 1, 1), nullptr) ==
                  BorrowLoanStatus::Ok &&
              priority.borrowBook(pa, pb3, makeDate(2026, 1, 1), nullptr) ==
                  BorrowLoanStatus::Ok,
          "优先级场景：借满三册且全部逾期");
    eligibility = priority.borrowEligibility(pa, makeDate(2026, 2, 10));
    check(eligibility.status == BorrowEligibilityStatus::HasOverdue &&
              eligibility.overdueCount == 3,
          "逾期优先于上限");
    check(priority.borrowBook(pa, pb4, makeDate(2026, 2, 10)) ==
              BorrowLoanStatus::HasOverdue,
          "同时逾期与借满时提示逾期原因");
    check(priority.borrowBook(pb, pb4, makeDate(2026, 2, 10), nullptr) ==
              BorrowLoanStatus::Ok,
          "其他读者不受逾期读者影响");

    // 场景 6：资格查询对不存在读者、非法日期、无记录读者给出明确结果。
    eligibility = priority.borrowEligibility(99, makeDate(2026, 2, 10));
    check(eligibility.status == BorrowEligibilityStatus::ReaderNotFound &&
              !eligibility.canBorrow && eligibility.activeCount == 0,
          "资格查询：不存在读者");
    eligibility = priority.borrowEligibility(pa, makeDate(2026, 2, 29));
    check(eligibility.status == BorrowEligibilityStatus::InvalidDate &&
              !eligibility.canBorrow,
          "资格查询：非法日期");
    int noRecordReader = 0;
    check(priority.addReader("壬", &noRecordReader) == AddReaderStatus::Ok,
          "资格查询：登记无记录读者");
    eligibility =
        priority.borrowEligibility(noRecordReader, makeDate(2026, 2, 10));
    check(eligibility.status == BorrowEligibilityStatus::Ok &&
              eligibility.canBorrow && eligibility.activeCount == 0 &&
              eligibility.overdueCount == 0,
          "资格查询：无记录读者可借");

    // 场景 7：展示状态与逾期判断一致。
    const Loan* activeLoan = thaw2.findLoan(4);
    check(activeLoan != nullptr &&
              thaw2.loanDisplayState(*activeLoan, makeDate(2026, 2, 10)) ==
                  LoanDisplayState::Active,
          "展示状态：未到期为 Active");
    check(activeLoan != nullptr &&
              thaw2.loanDisplayState(*activeLoan, makeDate(2026, 3, 12)) ==
                  LoanDisplayState::Active,
          "展示状态：应还当天仍为 Active");
    check(activeLoan != nullptr &&
              thaw2.loanDisplayState(*activeLoan, makeDate(2026, 3, 13)) ==
                  LoanDisplayState::Overdue,
          "展示状态：次日起为 Overdue");
    const Loan* returnedLoan = thaw2.findLoan(1);
    check(returnedLoan != nullptr &&
              thaw2.loanDisplayState(*returnedLoan, makeDate(2026, 2, 10)) ==
                  LoanDisplayState::Returned,
          "展示状态：已归还为 Returned");
}

void checkAvailability() {
    Library library;

    int noCopiesBook = 0;
    check(library.addBook("无副本", "作者A", "ISBN-A", &noCopiesBook) ==
              AddBookStatus::Ok,
          "数量汇总：添加无副本书籍");
    const CopyAvailability emptyOptions =
        library.copyAvailabilityOf(noCopiesBook);
    check(emptyOptions.total == 0 && emptyOptions.borrowed == 0 &&
              emptyOptions.available == 0,
          "数量汇总：无馆藏书籍为 0/0/0");
    const CopyAvailability unknown = library.copyAvailabilityOf(9999);
    check(unknown.total == 0 && unknown.borrowed == 0 && unknown.available == 0,
          "数量汇总：不存在的书籍为 0/0/0");

    int book = 0;
    check(library.addBook("借阅测试", "作者B", "ISBN-B", &book) ==
              AddBookStatus::Ok,
          "数量汇总：添加有馆藏书籍");
    int copy1 = 0;
    int copy2 = 0;
    int copy3 = 0;
    library.addCopy(book, &copy1);
    library.addCopy(book, &copy2);
    library.addCopy(book, &copy3);
    CopyAvailability three = library.copyAvailabilityOf(book);
    check(three.total == 3 && three.borrowed == 0 && three.available == 3,
          "数量汇总：3 册全部可借");

    int reader1 = 0;
    int reader2 = 0;
    library.addReader("张三", &reader1);
    library.addReader("李四", &reader2);

    int loan1 = 0;
    int loan2 = 0;
    check(library.borrowBook(reader1, copy1, makeDate(2026, 1, 5), &loan1) ==
              BorrowLoanStatus::Ok,
          "数量汇总：借出第一册");
    check(library.borrowBook(reader1, copy2, makeDate(2026, 1, 6), &loan2) ==
              BorrowLoanStatus::Ok,
          "数量汇总：借出第二册");
    const CopyAvailability borrowed = library.copyAvailabilityOf(book);
    check(borrowed.total == 3 && borrowed.borrowed == 2 &&
              borrowed.available == 1,
          "数量汇总：借出 2 册后为 3/2/1");
    check(library.isCopyOnLoan(copy1) && library.isCopyOnLoan(copy2) &&
              !library.isCopyOnLoan(copy3),
          "数量汇总：各册状态与汇总一致");

    check(library.borrowBook(reader2, copy1, makeDate(2026, 1, 7)) ==
              BorrowLoanStatus::AlreadyBorrowed,
          "数量汇总：重复借出被拒");
    const CopyAvailability afterFailure = library.copyAvailabilityOf(book);
    check(afterFailure.total == 3 && afterFailure.borrowed == 2 &&
              afterFailure.available == 1,
          "数量汇总：失败借阅不改变数量");

    check(library.returnBook(loan1, makeDate(2026, 1, 10)) ==
              ReturnLoanStatus::Ok,
          "数量汇总：归还一册");
    const CopyAvailability afterReturn = library.copyAvailabilityOf(book);
    check(afterReturn.total == 3 && afterReturn.borrowed == 1 &&
              afterReturn.available == 2,
          "数量汇总：归还后为 3/1/2");

    int loan3 = 0;
    check(library.borrowBook(reader2, copy1, makeDate(2026, 1, 10), &loan3) ==
              BorrowLoanStatus::Ok,
          "数量汇总：同一天再次借出该册");
    const CopyAvailability afterReborrow = library.copyAvailabilityOf(book);
    check(afterReborrow.total == 3 && afterReborrow.borrowed == 2 &&
              afterReborrow.available == 1,
          "数量汇总：再借后仍为 3/2/1");
    check(library.loans().size() == 3,
          "数量汇总：历史记录增加但总册数不变");

    // 另一本书的统计互不影响。
    const CopyAvailability otherBook =
        library.copyAvailabilityOf(noCopiesBook);
    check(otherBook.total == 0 && otherBook.borrowed == 0 &&
              otherBook.available == 0,
          "数量汇总：其他书籍统计不受影响");

    // 读者因逾期被冻结时，馆藏对公众的可借册数仍正确显示。
    int overdueLoan = 0;
    check(library.borrowBook(reader1, copy3, makeDate(2025, 1, 1),
                             &overdueLoan) == BorrowLoanStatus::Ok,
          "数量汇总：借出第三册形成逾期记录");
    const CopyAvailability allBorrowed = library.copyAvailabilityOf(book);
    check(allBorrowed.total == 3 && allBorrowed.borrowed == 3 &&
              allBorrowed.available == 0,
          "数量汇总：三册全部借出为 3/3/0");

    int frozenBook = 0;
    check(library.addBook("冻结测试", "作者C", "ISBN-C", &frozenBook) ==
              AddBookStatus::Ok,
          "数量汇总：添加冻结场景书籍");
    int frozenCopy1 = 0;
    int frozenCopy2 = 0;
    library.addCopy(frozenBook, &frozenCopy1);
    library.addCopy(frozenBook, &frozenCopy2);
    check(library.borrowBook(reader1, frozenCopy1, makeDate(2026, 1, 20)) ==
              BorrowLoanStatus::HasOverdue,
          "数量汇总：冻结读者借书被拒");
    const CopyAvailability frozenAvailability =
        library.copyAvailabilityOf(frozenBook);
    check(frozenAvailability.total == 2 && frozenAvailability.borrowed == 0 &&
              frozenAvailability.available == 2,
          "数量汇总：冻结读者被拒不影响可借册数");

    // 书名搜索与作者搜索命中的书籍，汇总结果与列表一致。
    const std::vector<Book> byTitle = library.searchByTitle("借阅");
    check(byTitle.size() == 1 && byTitle[0].id == book,
          "数量汇总：书名搜索匹配");
    const std::vector<Book> byAuthor = library.searchByAuthor("作者B");
    check(byAuthor.size() == 1 && byAuthor[0].id == book,
          "数量汇总：作者搜索匹配");
    const CopyAvailability searchAvailability =
        library.copyAvailabilityOf(byTitle[0].id);
    check(searchAvailability.total == 3 && searchAvailability.borrowed == 3 &&
              searchAvailability.available == 0,
          "数量汇总：搜索结果与汇总一致");
}

/// 全库总览（“全部”）必须计入暂未指定分类的书籍，且与各分类汇总之和一致。
void checkCatalogSummary() {
    Library library;

    int categorized = 0;
    check(library.addBook("已归类", "作者甲", "ISBN-1", 2, &categorized) ==
              AddBookStatus::Ok,
          "全部总览：添加已归类书籍");
    int copy1 = 0;
    int copy2 = 0;
    library.addCopy(categorized, &copy1);
    library.addCopy(categorized, &copy2);

    int uncategorized = 0;
    check(library.addBook("暂未指定分类无副本", "作者乙", "ISBN-2",
                          &uncategorized) == AddBookStatus::Ok,
          "全部总览：添加暂未指定分类的无副本书籍");
    int uncategorizedLoanBook = 0;
    check(library.addBook("暂未指定分类有借出", "作者丙", "ISBN-3",
                          &uncategorizedLoanBook) == AddBookStatus::Ok,
          "全部总览：添加暂未指定分类的有副本书籍");
    int uncategorizedCopy = 0;
    library.addCopy(uncategorizedLoanBook, &uncategorizedCopy);

    int readerId = 0;
    library.addReader("王五", &readerId);
    check(library.borrowBook(readerId, copy1, makeDate(2026, 1, 5)) ==
              BorrowLoanStatus::Ok,
          "全部总览：已归类书籍借出一册");
    check(library.borrowBook(readerId, uncategorizedCopy,
                             makeDate(2026, 1, 6)) == BorrowLoanStatus::Ok,
          "全部总览：暂未指定分类的书籍借出一册");

    const CatalogSummary all = library.catalogSummary();
    check(all.bookCount == 3 && all.copyCount == 3 && all.borrowedCount == 2 &&
              all.availableCount == 1,
          "全部总览：3 种书、3 册馆藏、已借 2、可借 1（含暂未指定分类）");

    const std::vector<CategorySummary> summaries = library.categorySummaries();
    std::size_t bookSum = 0;
    std::size_t copySum = 0;
    std::size_t borrowedSum = 0;
    std::size_t availableSum = 0;
    for (const CategorySummary& summary : summaries) {
        bookSum += summary.bookCount;
        copySum += summary.copyCount;
        borrowedSum += summary.borrowedCount;
        availableSum += summary.availableCount;
        if (summary.categoryId == 2) {
            check(summary.bookCount == 1 && summary.copyCount == 2 &&
                      summary.borrowedCount == 1 &&
                      summary.availableCount == 1,
                  "全部总览：文学分类只统计自身 1/2/1/1");
        }
    }
    check(bookSum == all.bookCount && copySum == all.copyCount &&
              borrowedSum == all.borrowedCount &&
              availableSum == all.availableCount,
          "全部总览：各分类汇总之和等于全库总览");

    // 保留名称“全部”不能用于普通分类的新建或改名，且不消耗编号。
    check(library.addCategory(" 全部 ") == AddCategoryStatus::ReservedName,
          "全部总览：新增裁剪后的“全部”被拒绝");
    check(library.addCategory("　全部　") == AddCategoryStatus::ReservedName,
          "全部总览：新增全角空白包围的“全部”被拒绝");
    check(library.renameCategory(2, "全部") ==
              RenameCategoryStatus::ReservedName,
          "全部总览：改名到“全部”被拒绝");
    int newCategory = 0;
    check(library.addCategory("旅行", &newCategory) == AddCategoryStatus::Ok &&
              newCategory == 7,
          "全部总览：被拒绝后分类编号未被消耗");
}

void checkBorrowBrowsing() {
    Library library;

    int literature = 0;
    check(library.addBook("C++ Primer", "Stanley", "B-1", 2, &literature) ==
              AddBookStatus::Ok,
          "借书浏览：添加文学分类书籍");
    int literatureCopy = 0;
    library.addCopy(literature, &literatureCopy);

    int uncategorized = 0;
    check(library.addBook("算法导论", "Cormen", "B-2", &uncategorized) ==
              AddBookStatus::Ok,
          "借书浏览：添加暂未指定分类的有副本书籍");
    int uncategorizedCopy = 0;
    library.addCopy(uncategorized, &uncategorizedCopy);

    int noCopyBook = 0;
    check(library.addBook("无副本之书", "佚名", "B-3", &noCopyBook) ==
              AddBookStatus::Ok,
          "借书浏览：添加暂未指定分类的无副本书籍");

    int travel = 0;
    check(library.addCategory("旅行", &travel) == AddCategoryStatus::Ok,
          "借书浏览：新增普通分类");
    int travelBook = 0;
    check(library.addBook("旅行指南", "Lonely", "B-4", travel, &travelBook) ==
              AddBookStatus::Ok,
          "借书浏览：添加自定义分类书籍");

    check(library.booksInScope(0).size() == 4,
          "借书浏览：全部范围包含已分类与暂未指定分类书籍");
    check(library.booksInScope(2).size() == 1 &&
              library.booksInScope(2)[0].id == literature,
          "借书浏览：普通分类只返回自身书籍");
    check(library.booksInScope(kSystemCategoryId).size() == 2,
          "借书浏览：系统范围包含两本暂未指定分类的书");
    check(library.booksInScope(travel).size() == 1,
          "借书浏览：自定义分类返回自身书籍");
    check(library.booksInScope(5).empty(),
          "借书浏览：空分类返回空结果");

    check(library.searchByTitleInScope(0, "primer").size() == 1,
          "借书浏览：全部范围书名搜索忽略 ASCII 大小写");
    check(library.searchByTitleInScope(2, "  primer  ").size() == 1,
          "借书浏览：分类内书名搜索命中并裁剪关键词首尾空白");
    check(library.searchByTitleInScope(travel, "primer").empty(),
          "借书浏览：分类内搜索不串到其他分类");
    check(library.searchByAuthorInScope(0, "cormen").size() == 1,
          "借书浏览：作者搜索命中暂未指定分类书籍");
    check(library.searchByAuthorInScope(2, "cormen").empty(),
          "借书浏览：作者搜索限制在当前分类");
    check(library.searchByTitleInScope(0, "   ").empty(),
          "借书浏览：空白关键词返回空结果");
    check(library.searchByAuthorInScope(0, "不存在").empty(),
          "借书浏览：无结果时返回空");

    int readerId = 0;
    library.addReader("浏览读者", &readerId);
    library.borrowBook(readerId, literatureCopy, makeDate(2026, 2, 1));
    const std::size_t loansBefore = library.loans().size();
    library.booksInScope(0);
    library.searchByTitleInScope(0, "primer");
    check(library.loans().size() == loansBefore,
          "借书浏览：浏览与搜索不改变借阅记录");
}

void checkCopyMetadata() {
    Library library;
    int bookId = 0;
    check(library.addBook("馆藏书", "作者", "M-1", &bookId) == AddBookStatus::Ok,
          "馆藏元数据：准备书籍");

    int rejectedCopy = 0;
    check(library.addCopy(bookId, makeDate(2023, 2, 29), "位置", &rejectedCopy) ==
              AddCopyStatus::InvalidDate,
          "馆藏元数据：非法日期被拒绝");
    check(library.copies().empty(),
          "馆藏元数据：非法日期不产生馆藏记录也不消耗编号");

    int copyId = 0;
    check(library.addCopy(bookId, makeDate(2024, 2, 29), "  三楼 A 架  ",
                          &copyId) == AddCopyStatus::Ok,
          "馆藏元数据：闰日日期与带空白的位置可登记");
    const BookCopy* copy = library.findCopy(copyId);
    check(copy != nullptr && copy->receivedOn.has_value() &&
              date_util::compare(copy->receivedOn.value(),
                                 makeDate(2024, 2, 29)) == 0 &&
              copy->location == "三楼 A 架",
          "馆藏元数据：日期保留、位置裁剪首尾空白");

    check(library.updateCopyInfo(copyId, makeDate(2023, 2, 29), "X") ==
              UpdateCopyInfoStatus::InvalidDate,
          "馆藏元数据：修改为非法日期被拒绝");
    copy = library.findCopy(copyId);
    check(copy != nullptr && copy->location == "三楼 A 架",
          "馆藏元数据：非法日期不产生部分更新");
    check(library.updateCopyInfo(999, std::nullopt, "") ==
              UpdateCopyInfoStatus::NotFound,
          "馆藏元数据：修改不存在的馆藏返回 NotFound");

    bool changed = false;
    check(library.updateCopyInfo(copyId, std::nullopt, "", &changed) ==
              UpdateCopyInfoStatus::Ok &&
              changed,
          "馆藏元数据：可清空日期与位置");
    copy = library.findCopy(copyId);
    check(copy != nullptr && !copy->receivedOn.has_value() &&
              copy->location.empty(),
          "馆藏元数据：清空后为未登记状态");
    changed = true;
    check(library.updateCopyInfo(copyId, std::nullopt, "", &changed) ==
              UpdateCopyInfoStatus::Ok &&
              !changed,
          "馆藏元数据：无变化时 changed 为 false");

    int readerId = 0;
    int loanId = 0;
    library.addReader("借阅者", &readerId);
    check(library.borrowBook(readerId, copyId, makeDate(2026, 3, 1), &loanId) ==
              BorrowLoanStatus::Ok,
          "馆藏元数据：准备已借出馆藏");
    check(library.updateCopyInfo(copyId, makeDate(2024, 1, 2), "二楼 B 架") ==
              UpdateCopyInfoStatus::Ok,
          "馆藏元数据：已借出馆藏可修改元数据");
    copy = library.findCopy(copyId);
    check(copy != nullptr && copy->bookId == bookId &&
              copy->receivedOn.has_value() && copy->location == "二楼 B 架",
          "馆藏元数据：修改不改变所属书籍且更新元数据");
    check(library.loans().size() == 1 && library.findLoan(loanId) != nullptr &&
              !library.findLoan(loanId)->returnedOn.has_value(),
          "馆藏元数据：修改已借出馆藏不改变借阅记录与借还状态");
}

}  // namespace

int main() {
    checkParsing();
    checkAddDays();
    checkLoans();
    checkDueRangeAndOverlap();
    checkBorrowLimits();
    checkAvailability();
    checkCatalogSummary();
    checkBorrowBrowsing();
    checkCopyMetadata();

    std::cout << "CHECKS: " << g_checks << "，FAILURES: " << g_failures
              << "\n";
    return g_failures == 0 ? 0 : 1;
}
