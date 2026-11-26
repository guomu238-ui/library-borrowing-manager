#include <cstddef>
#include <iostream>
#include <string>
#include <vector>

#include "model/library.h"
#include "util/contact.h"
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
    check(library.addReader("张三", "13800000000", "", &reader1) == AddReaderStatus::Ok &&
              reader1 == 1,
          "登记读者 张三");
    check(library.addReader("李四", "13800000000", "", &reader2) == AddReaderStatus::Ok &&
              reader2 == 2,
          "登记读者 李四");
    check(library.addReader("王五", "13800000000", "", &reader3) == AddReaderStatus::Ok &&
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
    check(library.addReader("张三", "13800000000", "", &reader1) == AddReaderStatus::Ok,
          "时间边界场景登记读者 张三");
    check(library.addReader("李四", "13800000000", "", &reader2) == AddReaderStatus::Ok,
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
    check(history.addReader("甲", "13800000000", "", &rid1) == AddReaderStatus::Ok,
          "重叠场景登记读者 甲");
    check(history.addReader("乙", "13800000000", "", &rid2) == AddReaderStatus::Ok,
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
    check(lib.addReader("甲", "13800000000", "", &r1) == AddReaderStatus::Ok &&
              lib.addReader("乙", "13800000000", "", &r2) == AddReaderStatus::Ok,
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
    check(boundary.addReader("丙", "13800000000", "", &br) == AddReaderStatus::Ok,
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
              eligibility.status ==
                  BorrowEligibilityStatus::HasOverdueAndUnpaidFine &&
              !eligibility.canBorrow,
          "次日起逾期冻结");
    check(boundary.borrowBook(br, bc3, makeDate(2026, 3, 3)) ==
              BorrowLoanStatus::HasOverdueAndUnpaidFine,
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
    check(partial.addReader("丁", "13800000000", "", &pr) == AddReaderStatus::Ok,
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
              eligibility.status ==
                  BorrowEligibilityStatus::HasOverdueAndUnpaidFine,
          "在借 3 册其中 2 册逾期");

    check(partial.returnBook(3, makeDate(2026, 2, 10)) ==
              ReturnLoanStatus::Ok,
          "逾期期间可以归还未逾期书");
    eligibility = partial.borrowEligibility(pr, makeDate(2026, 2, 10));
    check(eligibility.overdueCount == 2 &&
              eligibility.status ==
                  BorrowEligibilityStatus::HasOverdueAndUnpaidFine,
          "归还未逾期书不能解冻");

    check(partial.returnBook(1, makeDate(2026, 2, 10)) ==
              ReturnLoanStatus::Ok,
          "归还第一册逾期书");
    eligibility = partial.borrowEligibility(pr, makeDate(2026, 2, 10));
    check(eligibility.overdueCount == 1 &&
              eligibility.status ==
                  BorrowEligibilityStatus::HasOverdueAndUnpaidFine,
          "只还一册逾期书仍冻结");

    check(partial.returnBook(2, makeDate(2026, 2, 10)) ==
              ReturnLoanStatus::Ok,
          "归还第二册逾期书");
    check(partial.borrowEligibility(pr, makeDate(2026, 2, 10)).status ==
              BorrowEligibilityStatus::HasUnpaidFine,
          "归还全部逾期书后仍有欠费时保持不可借");
    check(partial.settleAllReaderFines(pr, makeDate(2026, 2, 10)) ==
              SettleFinesStatus::Ok,
          "结清全部逾期费用");
    eligibility = partial.borrowEligibility(pr, makeDate(2026, 2, 10));
    check(eligibility.activeCount == 0 && eligibility.overdueCount == 0 &&
              eligibility.status == BorrowEligibilityStatus::Ok &&
              eligibility.canBorrow,
          "归还全部逾期书并结清费用后解冻");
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
    check(thaw2.addReader("己", "13800000000", "", &t2r) == AddReaderStatus::Ok,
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
              eligibility.status ==
                  BorrowEligibilityStatus::HasOverdueAndUnpaidFine,
          "解冻场景二：仍冻结");
    check(thaw2.borrowBook(t2r, t2c1, makeDate(2026, 2, 10)) ==
              BorrowLoanStatus::HasOverdueAndUnpaidFine,
          "解冻场景二：冻结期间借书被拒");
    check(thaw2.loans().size() == 3, "解冻场景二：拒绝不新增记录");

    check(thaw2.returnBook(2, makeDate(2026, 2, 10)) == ReturnLoanStatus::Ok,
          "解冻场景二：还清第二册逾期书");
    check(thaw2.borrowEligibility(t2r, makeDate(2026, 2, 10)).status ==
              BorrowEligibilityStatus::HasUnpaidFine,
          "解冻场景二：还清逾期但未缴费仍拦截借书");
    check(thaw2.settleAllReaderFines(t2r, makeDate(2026, 2, 10)) ==
              SettleFinesStatus::Ok,
          "解冻场景二：结清全部费用");
    eligibility = thaw2.borrowEligibility(t2r, makeDate(2026, 2, 10));
    check(eligibility.activeCount == 1 && eligibility.overdueCount == 0 &&
              eligibility.canBorrow,
          "解冻场景二：在借 1、逾期 0 且无欠费，可继续借");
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
    check(priority.addReader("庚", "13800000000", "", &pa) == AddReaderStatus::Ok &&
              priority.addReader("辛", "13800000000", "", &pb) == AddReaderStatus::Ok,
          "优先级场景登记两名读者");
    check(priority.borrowBook(pa, pb1, makeDate(2026, 1, 1), nullptr) ==
              BorrowLoanStatus::Ok &&
              priority.borrowBook(pa, pb2, makeDate(2026, 1, 1), nullptr) ==
                  BorrowLoanStatus::Ok &&
              priority.borrowBook(pa, pb3, makeDate(2026, 1, 1), nullptr) ==
                  BorrowLoanStatus::Ok,
          "优先级场景：借满三册且全部逾期");
    eligibility = priority.borrowEligibility(pa, makeDate(2026, 2, 10));
    check(eligibility.status ==
                  BorrowEligibilityStatus::HasOverdueAndUnpaidFine &&
              eligibility.overdueCount == 3,
          "逾期与欠费优先于上限");
    check(priority.borrowBook(pa, pb4, makeDate(2026, 2, 10)) ==
              BorrowLoanStatus::HasOverdueAndUnpaidFine,
          "同时逾期与借满时提示逾期/欠费原因");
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
    check(priority.addReader("壬", "13800000000", "", &noRecordReader) == AddReaderStatus::Ok,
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
    library.addReader("张三", "13800000000", "", &reader1);
    library.addReader("李四", "13800000000", "", &reader2);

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
              BorrowLoanStatus::HasOverdueAndUnpaidFine,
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
    library.addReader("王五", "13800000000", "", &readerId);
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
    library.addReader("浏览读者", "13800000000", "", &readerId);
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
    library.addReader("借阅者", "13800000000", "", &readerId);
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

void checkRenewals() {
    Library library;
    int bookId = 0;
    library.addBook("续借之书", "作者", "R-1", &bookId);
    int copyA = 0;
    int copyB = 0;
    library.addCopy(bookId, &copyA);
    library.addCopy(bookId, &copyB);
    int readerId = 0;
    library.addReader("续借读者", "13800000000", "", &readerId);

    // 借出 2026-01-10 -> 初始应还 2026-02-09（剩余 15 天窗口从 2026-01-25 开放）
    int loanId = 0;
    check(library.borrowBook(readerId, copyA, makeDate(2026, 1, 10), &loanId) ==
              BorrowLoanStatus::Ok,
          "续借：准备借阅记录");
    const std::size_t loansBefore = library.loans().size();

    // 边界：剩余 20 天、16 天 -> NotYetOpen；剩余 15 天、1 天、0 天 -> 可续借；-1 天 -> ReaderHasOverdue
    const RenewalEligibility rem20 =
        library.renewalEligibility(loanId, makeDate(2026, 1, 20));
    check(!rem20.eligible && rem20.status == RenewalEligibilityStatus::NotYetOpen &&
              rem20.daysUntilDue == 20 &&
              date_util::compare(rem20.openOn, makeDate(2026, 1, 25)) == 0,
          "续借窗口：剩余 20 天尚未开放且返回正确开放日期");
    const RenewalEligibility rem16 =
        library.renewalEligibility(loanId, makeDate(2026, 1, 24));
    check(!rem16.eligible && rem16.status == RenewalEligibilityStatus::NotYetOpen &&
              rem16.daysUntilDue == 16 &&
              date_util::compare(rem16.openOn, makeDate(2026, 1, 25)) == 0,
          "续借窗口：剩余 16 天拒绝");
    check(library.renewLoan(loanId, makeDate(2026, 1, 24)) ==
              RenewalEligibilityStatus::NotYetOpen,
          "续借窗口：剩余 16 天实际续借被拒绝且不占次数");
    check(library.findLoan(loanId)->renewals.empty(),
          "续借窗口：拒绝后事件列表仍为空");

    const RenewalEligibility rem15 =
        library.renewalEligibility(loanId, makeDate(2026, 1, 25));
    check(rem15.eligible && rem15.daysUntilDue == 15 &&
              date_util::compare(rem15.currentDueOn, makeDate(2026, 2, 9)) == 0 &&
              date_util::compare(rem15.newDueOn, makeDate(2026, 3, 11)) == 0,
          "续借窗口：剩余 15 天开放，新应还=旧应还+30");
    check(library.renewalEligibility(loanId, makeDate(2026, 2, 8)).eligible,
          "续借窗口：剩余 1 天允许");
    check(library.renewalEligibility(loanId, makeDate(2026, 2, 9)).eligible,
          "续借窗口：剩余 0 天（应还当天）允许");
    check(library.renewalEligibility(loanId, makeDate(2026, 2, 10)).status ==
              RenewalEligibilityStatus::ReaderHasOverdueAndUnpaidFine,
          "续借窗口：剩余 -1 天（次日逾期）拒绝");

    // 第一次在剩余 15 天（2026-01-25）续借成功 -> 新应还 2026-03-11
    check(library.renewLoan(loanId, makeDate(2026, 1, 25)) ==
              RenewalEligibilityStatus::Ok,
          "续借：第一次在剩余 15 天续借成功");
    const Loan* renewed = library.findLoan(loanId);
    check(renewed != nullptr && renewed->renewals.size() == 1,
          "续借：第一次续借后记录 1 条事件");
    check(renewed != nullptr &&
              date_util::compare(renewed->dueOn, makeDate(2026, 3, 11)) == 0 &&
              date_util::compare(renewed->borrowedOn,
                                 makeDate(2026, 1, 10)) == 0 &&
              renewed->id == loanId && renewed->readerId == readerId &&
              renewed->copyId == copyA,
          "续借：借出日期、编号、读者、馆藏不变，dueOn 为第一次新应还");
    check(renewed != nullptr && renewed->renewals.size() == 1 &&
              date_util::compare(renewed->renewals[0].renewedOn,
                                 makeDate(2026, 1, 25)) == 0 &&
              date_util::compare(renewed->renewals[0].previousDueOn,
                                 makeDate(2026, 2, 9)) == 0 &&
              date_util::compare(renewed->renewals[0].newDueOn,
                                 makeDate(2026, 3, 11)) == 0,
          "续借：第一次续借日期与前后应还日期正确");
    check(library.loans().size() == loansBefore,
          "续借：不生成新借阅记录");

    // 首次续借后剩余 45 天，立即再次尝试必须被拒且不消耗第二次
    const RenewalEligibility immediateSecond =
        library.renewalEligibility(loanId, makeDate(2026, 1, 25));
    check(!immediateSecond.eligible &&
              immediateSecond.status == RenewalEligibilityStatus::NotYetOpen &&
              immediateSecond.daysUntilDue == 45 &&
              date_util::compare(immediateSecond.openOn,
                                 makeDate(2026, 2, 24)) == 0,
          "续借：首次续借后剩余 45 天，不能连续二次续借");
    check(library.renewLoan(loanId, makeDate(2026, 1, 25)) ==
              RenewalEligibilityStatus::NotYetOpen &&
              library.findLoan(loanId)->renewals.size() == 1,
          "续借：连续二次续借拒绝且不消耗第二次");
    check(library.renewLoan(loanId, makeDate(2026, 1, 24)) ==
              RenewalEligibilityStatus::InvalidDate,
          "续借：第二次续借日期早于第一次续借日期拒绝");

    // 进入第二个 15 天窗口（2026-03-11 前 15 天为 2026-02-24），第二次续借成功 -> 2026-04-10（原借出日 + 90 天）
    check(library.renewLoan(loanId, makeDate(2026, 2, 23)) ==
              RenewalEligibilityStatus::NotYetOpen,
          "续借：第二窗口剩余 16 天拒绝");
    check(library.renewLoan(loanId, makeDate(2026, 2, 24)) ==
              RenewalEligibilityStatus::Ok,
          "续借：第二窗口剩余 15 天第二次续借成功");
    renewed = library.findLoan(loanId);
    check(renewed != nullptr && renewed->renewals.size() == 2 &&
              date_util::compare(renewed->dueOn, makeDate(2026, 4, 10)) == 0 &&
              date_util::diffDays(renewed->borrowedOn, renewed->dueOn) == 90,
          "续借：两次续借后最终应还为原借出日起 90 天");
    check(renewed != nullptr && renewed->renewals.size() == 2 &&
              date_util::compare(renewed->renewals[1].renewedOn,
                                 makeDate(2026, 2, 24)) == 0 &&
              date_util::compare(renewed->renewals[1].previousDueOn,
                                 makeDate(2026, 3, 11)) == 0 &&
              date_util::compare(renewed->renewals[1].newDueOn,
                                 makeDate(2026, 4, 10)) == 0,
          "续借：第二次事件记录完整且与第一次衔接");

    // 第三次续借即使进入窗口也必须被次数上限拒绝
    check(library.renewalEligibility(loanId, makeDate(2026, 4, 1)).status ==
              RenewalEligibilityStatus::RenewalLimitReached,
          "续借：已满 2 次资格查询返回次数已满");
    check(library.renewLoan(loanId, makeDate(2026, 4, 1)) ==
              RenewalEligibilityStatus::RenewalLimitReached &&
              library.findLoan(loanId)->renewals.size() == 2,
          "续借：第三次续借被拒绝且次数不变");

    // 归还不能早于最后一次续借日期，同日可归还
    check(library.returnBook(loanId, makeDate(2026, 2, 23)) ==
              ReturnLoanStatus::ReturnBeforeRenewal,
          "续借：归还早于最后一次续借日期拒绝");

    int loanB = 0;
    library.borrowBook(readerId, copyB, makeDate(2026, 2, 5), &loanB);
    check(library.renewalEligibility(loanB, makeDate(2026, 3, 7)).eligible,
          "续借：应还当天允许续借");
    check(library.renewalEligibility(loanB, makeDate(2026, 3, 8)).status ==
              RenewalEligibilityStatus::ReaderHasOverdueAndUnpaidFine,
          "续借：应还次日起读者逾期，拒绝续借");
    library.returnBook(loanB, makeDate(2026, 3, 5));
    check(library.renewalEligibility(loanB, makeDate(2026, 3, 5)).status ==
              RenewalEligibilityStatus::AlreadyReturned,
          "续借：已归还记录拒绝续借");

    check(library.returnBook(loanId, makeDate(2026, 3, 1)) ==
              ReturnLoanStatus::Ok,
          "续借：归还已两次续借的记录");
    int loanC = 0;
    check(library.borrowBook(readerId, copyA, makeDate(2026, 3, 2), &loanC) ==
              BorrowLoanStatus::Ok,
          "续借：同册归还后再借生成新记录");
    check(library.findLoan(loanC)->renewals.empty(),
          "续借：归还再借的新记录续借次数为 0");
    check(library.renewLoan(loanC, makeDate(2026, 3, 20)) ==
              RenewalEligibilityStatus::Ok,
          "续借：新记录进入窗口后可续借");
    check(library.returnBook(loanC, makeDate(2026, 3, 20)) ==
              ReturnLoanStatus::Ok,
          "续借：续借后同日可归还");
    const Loan* loanCObject = library.findLoan(loanC);
    check(loanCObject != nullptr && loanCObject->returnedOn.has_value() &&
              loanCObject->renewals.size() == 1,
          "续借：归还后旧续借事件仍保留");

    // 冻结判定使用最终应还日期（含两次续借）
    Library freezeLib;
    int freezeBook = 0;
    freezeLib.addBook("续借冻结书", "作者", "R-4", &freezeBook);
    int freezeCopy = 0;
    freezeLib.addCopy(freezeBook, &freezeCopy);
    int freezeReader = 0;
    freezeLib.addReader("续借冻结读者", "13800000000", "", &freezeReader);
    int freezeLoan = 0;
    freezeLib.borrowBook(freezeReader, freezeCopy, makeDate(2026, 3, 1), &freezeLoan);
    // 初始应还 2026-03-31 -> 2026-03-20（剩 11 天）续借1 -> 2026-04-30
    // -> 2026-04-20（剩 10 天）续借2 -> 2026-05-30
    check(freezeLib.renewLoan(freezeLoan, makeDate(2026, 3, 20)) ==
              RenewalEligibilityStatus::Ok,
          "续借冻结：第一次续借成功");
    check(freezeLib.renewLoan(freezeLoan, makeDate(2026, 4, 20)) ==
              RenewalEligibilityStatus::Ok,
          "续借冻结：第二次续借成功");
    check(freezeLib.borrowEligibility(freezeReader, makeDate(2026, 4, 1)).status ==
              BorrowEligibilityStatus::Ok,
          "续借冻结：原应还次日不冻结");
    check(freezeLib.borrowEligibility(freezeReader, makeDate(2026, 5, 1)).status ==
              BorrowEligibilityStatus::Ok,
          "续借冻结：第一次新应还次日不冻结");
    check(freezeLib.borrowEligibility(freezeReader, makeDate(2026, 5, 30)).status ==
              BorrowEligibilityStatus::Ok,
          "续借冻结：最终应还当天不冻结");
    check(freezeLib.borrowEligibility(freezeReader, makeDate(2026, 5, 31)).status ==
              BorrowEligibilityStatus::HasOverdueAndUnpaidFine,
          "续借冻结：最终应还次日起冻结并产生欠费");
    check(freezeLib.returnBook(freezeLoan, makeDate(2026, 5, 31)) ==
              ReturnLoanStatus::Ok,
          "续借冻结：逾期后归还成功");
    check(freezeLib.borrowEligibility(freezeReader, makeDate(2026, 5, 31)).status ==
              BorrowEligibilityStatus::HasUnpaidFine,
          "续借冻结：归还后仍欠费时限制借阅");
    check(freezeLib.settleAllReaderFines(freezeReader, makeDate(2026, 5, 31)) ==
              SettleFinesStatus::Ok,
          "续借冻结：结清欠费");
    check(freezeLib.borrowEligibility(freezeReader, makeDate(2026, 5, 31)).status ==
              BorrowEligibilityStatus::Ok,
          "续借冻结：归还且结清后解除冻结");

    Library partialLib;
    int partialBook = 0;
    partialLib.addBook("多册逾期书", "作者", "R-5", &partialBook);
    int pc1 = 0;
    int pc2 = 0;
    int pc3 = 0;
    partialLib.addCopy(partialBook, &pc1);
    partialLib.addCopy(partialBook, &pc2);
    partialLib.addCopy(partialBook, &pc3);
    int partialReader = 0;
    partialLib.addReader("多册逾期读者", "13800000000", "", &partialReader);
    int pl1 = 0;
    int pl2 = 0;
    int pl3 = 0;
    partialLib.borrowBook(partialReader, pc1, makeDate(2026, 1, 1), &pl1);
    partialLib.borrowBook(partialReader, pc2, makeDate(2026, 1, 1), &pl2);
    // pl3 借出 2026-01-20 -> 应还 2026-02-19，在 2026-02-10 时剩余 9 天（在窗口内）
    partialLib.borrowBook(partialReader, pc3, makeDate(2026, 1, 20), &pl3);
    check(partialLib.renewalEligibility(pl3, makeDate(2026, 2, 10)).status ==
              RenewalEligibilityStatus::ReaderHasOverdueAndUnpaidFine,
          "续借逾期：两册逾期时拒绝续借未逾期记录");
    partialLib.returnBook(pl1, makeDate(2026, 2, 10));
    check(partialLib.renewalEligibility(pl3, makeDate(2026, 2, 10)).status ==
              RenewalEligibilityStatus::ReaderHasOverdueAndUnpaidFine,
          "续借逾期：还一册仍有逾期时继续拒绝");
    partialLib.returnBook(pl2, makeDate(2026, 2, 10));
    check(partialLib.renewalEligibility(pl3, makeDate(2026, 2, 10)).status ==
              RenewalEligibilityStatus::ReaderHasUnpaidFine,
          "续借逾期：还清但仍欠费时拒绝续借");
    check(partialLib.settleAllReaderFines(partialReader, makeDate(2026, 2, 10)) ==
              SettleFinesStatus::Ok,
          "续借逾期：结清费用");
    check(partialLib.renewalEligibility(pl3, makeDate(2026, 2, 10)).eligible,
          "续借逾期：全部还清、结清费用且在窗口内可续借");

    Library dateLibrary;
    int dateBook = 0;
    dateLibrary.addBook("日期书", "作者", "R-2", &dateBook);
    int dateCopy = 0;
    dateLibrary.addCopy(dateBook, &dateCopy);
    int dateReader = 0;
    dateLibrary.addReader("日期读者", "13800000000", "", &dateReader);
    int dateLoan = 0;
    dateLibrary.borrowBook(dateReader, dateCopy, makeDate(2026, 3, 1), &dateLoan);
    check(dateLibrary.renewLoan(dateLoan, makeDate(2026, 2, 30)) ==
              RenewalEligibilityStatus::InvalidDate,
          "续借：非法日期拒绝");
    check(dateLibrary.renewLoan(dateLoan, makeDate(2026, 2, 28)) ==
              RenewalEligibilityStatus::InvalidDate,
          "续借：续借日期早于借出日期拒绝");
    check(dateLibrary.findLoan(dateLoan) != nullptr &&
              date_util::compare(dateLibrary.findLoan(dateLoan)->dueOn,
                                 makeDate(2026, 3, 31)) == 0,
          "续借：拒绝后状态不变");

    check(dateLibrary.renewLoan(999, makeDate(2026, 3, 20)) ==
              RenewalEligibilityStatus::LoanNotFound,
          "续借：不存在记录拒绝");
    int otherReader = 0;
    dateLibrary.addReader("他人", "13800000000", "", &otherReader);
    check(dateLibrary.renewalEligibility(dateLoan, makeDate(2026, 3, 20))
                  .eligible,
          "续借：记录本人窗口内可续借");

    Library returnLib;
    int rb = 0;
    returnLib.addBook("归还书", "作者", "R-3", &rb);
    int rc = 0;
    returnLib.addCopy(rb, &rc);
    int rd = 0;
    returnLib.addReader("归还读者", "13800000000", "", &rd);
    int rl = 0;
    returnLib.borrowBook(rd, rc, makeDate(2026, 1, 1), &rl);
    // 2026-01-31 应还，2026-01-20 剩 11 天在窗口内
    check(returnLib.renewLoan(rl, makeDate(2026, 1, 20)) ==
              RenewalEligibilityStatus::Ok,
          "续借归还：窗口内续借成功");
    check(returnLib.returnBook(rl, makeDate(2026, 1, 15)) ==
              ReturnLoanStatus::ReturnBeforeRenewal,
          "续借：归还早于续借日期拒绝");
    check(returnLib.returnBook(rl, makeDate(2026, 1, 20)) ==
              ReturnLoanStatus::Ok,
          "续借：续借当天可归还");

    Library limitLib;
    int lb = 0;
    limitLib.addBook("上限书", "作者", "R-4", &lb);
    int l1 = 0;
    int l2 = 0;
    int l3 = 0;
    limitLib.addCopy(lb, &l1);
    limitLib.addCopy(lb, &l2);
    limitLib.addCopy(lb, &l3);
    int lr = 0;
    limitLib.addReader("上限读者", "13800000000", "", &lr);
    int la = 0;
    int lb2 = 0;
    int lc2 = 0;
    limitLib.borrowBook(lr, l1, makeDate(2026, 1, 1), &la);
    limitLib.borrowBook(lr, l2, makeDate(2026, 1, 1), &lb2);
    limitLib.borrowBook(lr, l3, makeDate(2026, 1, 1), &lc2);
    check(limitLib.borrowEligibility(lr, makeDate(2026, 1, 20)).status ==
              BorrowEligibilityStatus::LimitReached,
          "续借：借满 3 册无法借新书");
    check(limitLib.renewLoan(la, makeDate(2026, 1, 20)) ==
              RenewalEligibilityStatus::Ok,
          "续借：借满但无逾期且在窗口内仍可续借");
    check(limitLib.activeLoanCount(lr) == 3,
          "续借：续借不增加在借册数");

    Library overflowLib;
    int ob = 0;
    overflowLib.addBook("边界书", "作者", "R-5", &ob);
    int oc = 0;
    overflowLib.addCopy(ob, &oc);
    int oreader = 0;
    overflowLib.addReader("边界读者", "13800000000", "", &oreader);
    int oloan = 0;
    overflowLib.borrowBook(oreader, oc, makeDate(9999, 12, 1), &oloan);
    check(overflowLib.renewalEligibility(oloan, makeDate(9999, 12, 20)).status ==
              RenewalEligibilityStatus::DueDateOutOfRange,
          "续借：新应还超范围拒绝");
    check(overflowLib.renewLoan(oloan, makeDate(9999, 12, 20)) ==
              RenewalEligibilityStatus::DueDateOutOfRange,
          "续借：越界续借失败");
    check(date_util::compare(overflowLib.findLoan(oloan)->dueOn,
                             makeDate(9999, 12, 31)) == 0,
          "续借：越界后应还日期不变");
}

void checkReaderSearchAndReturnLookup() {
    Library library;
    int readerZhang = 0;
    int readerLi = 0;
    int readerZhangWei = 0;
    int readerAlice = 0;
    check(library.addReader("张三", "13800000000", "", &readerZhang) == AddReaderStatus::Ok,
          "读者搜索：登记张三");
    check(library.addReader("李四", "13800000000", "", &readerLi) == AddReaderStatus::Ok,
          "读者搜索：登记李四");
    check(library.addReader("张伟", "13800000000", "", &readerZhangWei) == AddReaderStatus::Ok,
          "读者搜索：登记张伟");
    check(library.addReader("Alice", "13800000000", "", &readerAlice) == AddReaderStatus::Ok,
          "读者搜索：登记 Alice");

    const std::vector<Reader> zhang = library.searchReadersByName("张");
    check(zhang.size() == 2 && zhang[0].id == readerZhang &&
              zhang[1].id == readerZhangWei,
          "读者搜索：中文子串命中并按编号升序");

    const std::vector<Reader> padded = library.searchReadersByName(" 张 ");
    check(padded.size() == 2, "读者搜索：关键词首尾空白被裁剪");

    const std::vector<Reader> alice = library.searchReadersByName(" alice ");
    check(alice.size() == 1 && alice[0].id == readerAlice,
          "读者搜索：ASCII 关键词忽略大小写");

    check(library.searchReadersByName("   ").empty(),
          "读者搜索：空白关键词返回空");
    check(library.searchReadersByName("不存在").empty(),
          "读者搜索：无匹配返回空");

    // 姓名完全相同的两名读者都要返回，由界面按编号选择，不能自动合并。
    int readerZhang2 = 0;
    check(library.addReader("张三", "13800000000", "", &readerZhang2) == AddReaderStatus::Ok,
          "读者搜索：登记同名张三");
    const std::vector<Reader> sameName = library.searchReadersByName("张三");
    check(sameName.size() == 2 && sameName[0].id == readerZhang &&
              sameName[1].id == readerZhang2,
          "读者搜索：同名读者全部返回");

    int bookId = 0;
    check(library.addBook("三体", "刘慈欣", "978-7-5366-9293-8", &bookId) ==
              AddBookStatus::Ok,
          "馆藏归还定位：登记书籍");
    int copy1 = 0;
    int copy2 = 0;
    check(library.addCopy(bookId, &copy1) == AddCopyStatus::Ok,
          "馆藏归还定位：登记馆藏 1");
    check(library.addCopy(bookId, &copy2) == AddCopyStatus::Ok,
          "馆藏归还定位：登记馆藏 2");
    check(library.findActiveLoanByCopy(copy1) == nullptr,
          "馆藏归还定位：未借出时返回空");

    int loanId = 0;
    check(library.borrowBook(readerZhang, copy1, makeDate(2026, 1, 31),
                             &loanId) == BorrowLoanStatus::Ok,
          "馆藏归还定位：借出馆藏 1");
    const Loan* active = library.findActiveLoanByCopy(copy1);
    check(active != nullptr && active->id == loanId,
          "馆藏归还定位：返回当前未归还记录");
    check(library.findActiveLoanByCopy(copy2) == nullptr,
          "馆藏归还定位：其他册没有未归还记录");

    check(library.returnBook(loanId, makeDate(2026, 2, 5)) ==
              ReturnLoanStatus::Ok,
          "馆藏归还定位：归还");
    check(library.findActiveLoanByCopy(copy1) == nullptr,
          "馆藏归还定位：归还后不再返回");
}

void checkActiveLoansOverview() {
    Library empty;
    const ActiveLoansOverview invalidDate =
        empty.activeLoansOverview(makeDate(2026, 2, 30), false);
    check(invalidDate.status == ActiveLoansOverviewStatus::InvalidDate &&
              invalidDate.items.empty(),
          "总览：非法统计日期返回 InvalidDate 且不伪造空正常结果");

    const ActiveLoansOverview emptyOk =
        empty.activeLoansOverview(makeDate(2026, 5, 1), false);
    check(emptyOk.status == ActiveLoansOverviewStatus::Ok &&
              emptyOk.activeLoanCount == 0 && emptyOk.activeReaderCount == 0 &&
              emptyOk.overdueLoanCount == 0 &&
              emptyOk.overdueReaderCount == 0 && emptyOk.items.empty(),
          "总览：空库摘要全为 0");

    Library library;
    int b1 = 0;
    int b2 = 0;
    library.addBook("书甲", "作者", "OV-1", &b1);
    library.addBook("书乙", "作者", "OV-2", &b2);
    int c1 = 0, c2 = 0, c3 = 0, c4 = 0, c5 = 0, c6 = 0;
    library.addCopy(b1, &c1);
    library.addCopy(b1, &c2);
    library.addCopy(b1, &c3);
    library.addCopy(b2, &c4);
    library.addCopy(b2, &c5);
    library.addCopy(b2, &c6);

    int r1 = 0;
    int r2 = 0;
    int r3 = 0;
    library.addReader("张三", "13800000000", "", &r1);
    library.addReader("张三", "13800000000", "", &r2);  // 同名不同编号
    library.addReader("李四", "13800000000", "", &r3);

    // 1) 已归还历史（不应计入总览）
    int returnedLoan = 0;
    library.borrowBook(r1, c6, makeDate(2026, 1, 1), &returnedLoan);
    library.returnBook(returnedLoan, makeDate(2026, 1, 10));
    const ActiveLoansOverview onlyReturned =
        library.activeLoansOverview(makeDate(2026, 3, 1), false);
    check(onlyReturned.activeLoanCount == 0 && onlyReturned.items.empty(),
          "总览：只有已归还历史时不计入未归还");

    // 统计基准日设为 2026-03-01（非闰年；另测闰年 2024-02-29）
    // 刻意打乱借出顺序以检验排序：
    // loanA: r1, c1, 借 2026-01-31 -> 应还 2026-03-02（剩余 1 天）
    // loanB: r1, c2, 借 2026-01-29 -> 应还 2026-02-28（逾期 1 天，r1 同时持 2 册）
    // loanC: r2, c3, 借 2026-01-30 -> 应还 2026-03-01（今天应还，daysDelta=0）
    // loanD: r2, c4, 借 2026-01-29 -> 应还 2026-02-28（与 loanB 同日逾期 1 天，但 loanId > loanB）
    // loanE: r3, c5, 借 2025-12-20 -> 原应还 2026-01-19 -> 续借1(2026-01-10) -> 2026-02-18 -> 续借2(2026-02-10) -> 2026-03-20（未逾期，剩余 19 天）
    int loanA = 0, loanB = 0, loanC = 0, loanD = 0, loanE = 0;
    library.borrowBook(r1, c1, makeDate(2026, 1, 31), &loanA);
    library.borrowBook(r1, c2, makeDate(2026, 1, 29), &loanB);
    library.borrowBook(r2, c3, makeDate(2026, 1, 30), &loanC);
    library.borrowBook(r2, c4, makeDate(2026, 1, 29), &loanD);
    library.borrowBook(r3, c5, makeDate(2025, 12, 20), &loanE);
    check(library.renewLoan(loanE, makeDate(2026, 1, 10)) ==
              RenewalEligibilityStatus::Ok,
          "总览：准备第一次续借");
    check(library.renewLoan(loanE, makeDate(2026, 2, 10)) ==
              RenewalEligibilityStatus::Ok,
          "总览：准备第二次续借");

    const date_util::Date asOf = makeDate(2026, 3, 1);
    const ActiveLoansOverview allView = library.activeLoansOverview(asOf, false);
    check(allView.status == ActiveLoansOverviewStatus::Ok &&
              allView.activeLoanCount == 5 && allView.activeReaderCount == 3 &&
              allView.overdueLoanCount == 2 &&
              allView.overdueReaderCount == 2 && allView.items.size() == 5,
          "总览：全库摘要去重（同名不同编号算 2 人、1 人 2 册算 1 人）与册数准确");
    check(allView.items[0].loanId == loanB && allView.items[0].overdue &&
              allView.items[0].daysDelta == 1 &&
              allView.items[1].loanId == loanD && allView.items[1].overdue &&
              allView.items[1].daysDelta == 1,
          "总览：同日逾期按 loanId 升序且次日逾期 1 天");
    check(allView.items[2].loanId == loanC && !allView.items[2].overdue &&
              allView.items[2].daysDelta == 0,
          "总览：应还当天不逾期且 daysDelta 为 0");
    check(allView.items[3].loanId == loanA && !allView.items[3].overdue &&
              allView.items[3].daysDelta == 1,
          "总览：明天应还剩余 1 天");
    check(allView.items[4].loanId == loanE && !allView.items[4].overdue &&
              allView.items[4].daysDelta == 19 &&
              date_util::compare(allView.items[4].dueOn,
                                 makeDate(2026, 3, 20)) == 0,
          "总览：两次续借使用最终应还日期，旧到期日已过但不误报逾期");

    // 仅当前逾期视图：items 只含 2 条，但全库摘要保持不变
    const ActiveLoansOverview overdueView =
        library.activeLoansOverview(asOf, true);
    check(overdueView.activeLoanCount == 5 &&
              overdueView.activeReaderCount == 3 &&
              overdueView.overdueLoanCount == 2 &&
              overdueView.overdueReaderCount == 2 &&
              overdueView.items.size() == 2 &&
              overdueView.items[0].loanId == loanB &&
              overdueView.items[1].loanId == loanD,
          "总览：仅逾期视图筛选准确且全库摘要不变");

    // 闰年跨月与 0001/9999 边界验证
    Library leapLib;
    int lb = 0, lc = 0, lr = 0, ll = 0;
    leapLib.addBook("闰年书", "作者", "LEAP-1", &lb);
    leapLib.addCopy(lb, &lc);
    leapLib.addReader("闰年读者", "13800000000", "", &lr);
    leapLib.borrowBook(lr, lc, makeDate(2024, 1, 30), &ll);  // 2024 闰年 +30天 = 2024-02-29
    const ActiveLoansOverview leapDay =
        leapLib.activeLoansOverview(makeDate(2024, 2, 29), false);
    const ActiveLoansOverview leapNext =
        leapLib.activeLoansOverview(makeDate(2024, 3, 1), true);
    check(leapDay.items.size() == 1 && !leapDay.items[0].overdue &&
              leapDay.items[0].daysDelta == 0 &&
              leapNext.items.size() == 1 && leapNext.items[0].overdue &&
              leapNext.items[0].daysDelta == 1,
          "总览：闰年 2024-02-29 当天应还、3 月 1 日逾期 1 天");
}

void checkReaderContacts() {
    // 1. 纯校验辅助模块：手机号与邮箱边界（含保留大小写、不删除内部空格）
    check(contact_util::validate("  13800138000 \t").kind ==
              contact_util::ContactKind::MainlandMobile,
          "校验模块：合法 11 位 1 开头大陆手机号通过");
    check(contact_util::validate("　13800138000　").normalized == "13800138000",
          "校验模块：首尾全角空格裁剪为 11 位手机号");
    const std::vector<std::string> badPhones = {
        "1380013800",        // 10 位
        "138001380001",      // 12 位
        "23800138000",       // 非 1 开头
        "03800138000",       // 0 开头
        "1380013800a",       // 含字母
        "１３８００１３８０００",  // 全角数字
        "　 138 0000 0001 　",     // 内部空格不得自动删除凑合法
        "138-0013-8000",     // 连字符
        "+8613800138000",    // +86 前缀
        "010-12345678",      // 座机
    };
    for (const std::string& p : badPhones) {
        check(contact_util::validate(p).kind ==
                  contact_util::ContactKind::Invalid,
              "校验模块：拒绝非法号码 " + p);
    }

    check(contact_util::validate("user@example.com").kind ==
              contact_util::ContactKind::Email,
          "校验模块：合法常规邮箱通过");
    const contact_util::ContactValidation upperEmail =
        contact_util::validate("　 User+Tag_1%ok@Sub-1.Example.COM 　");
    check(upperEmail.kind == contact_util::ContactKind::Email &&
              upperEmail.normalized == "User+Tag_1%ok@Sub-1.Example.COM",
          "校验模块：合法复杂邮箱通过且保留内部大小写");
    const std::vector<std::string> badEmails = {
        "@example.com",
        "user@",
        "a@@b.com",
        "user@example",
        "user@.com",
        "user@example..com",
        "a b@example.com",
        ".user@example.com",
        "user.@example.com",
        "u..ser@example.com",
        "user@-example.com",
        "user@example-.com",
        "user@ex_ample.com",
        "老王@example.com",
    };
    for (const std::string& e : badEmails) {
        check(contact_util::validate(e).kind ==
                  contact_util::ContactKind::Invalid,
              "校验模块：拒绝非法邮箱 " + e);
    }

    // 2. 业务层 addReader 校验（手机号必填，邮箱选填）、裁剪与不消耗编号
    Library library;
    int badId = -1;
    check(library.addReader("   ", "13800000001", "", &badId) ==
                  AddReaderStatus::EmptyName &&
              badId == -1,
          "联系方式：空白姓名拒绝且不写回编号");
    check(library.addReader("张三", "　  \t ", "", &badId) ==
                  AddReaderStatus::EmptyPhone &&
              badId == -1 && library.readers().empty(),
          "联系方式：空白手机号（含全角空格）拒绝且不消耗编号");
    check(library.addReader("张三", "138 0000 0001", "", &badId) ==
                  AddReaderStatus::InvalidPhone &&
              badId == -1 && library.readers().empty(),
          "联系方式：含内部空格号码被业务层拒绝且不消耗编号");
    check(library.addReader("张三", "+8613800000001", "", &badId) ==
                  AddReaderStatus::InvalidPhone &&
              badId == -1 && library.readers().empty(),
          "联系方式：+86 号码被业务层拒绝且不消耗编号");
    check(library.addReader("张三", "13800000001", "user@example", &badId) ==
                  AddReaderStatus::InvalidEmail &&
              badId == -1 && library.readers().empty(),
          "联系方式：手机号合法但邮箱非法时整次拒绝且不消耗编号");

    int r1 = 0;
    int r2 = 0;
    check(library.addReader(" 张三 ", "　 13800000001 　", "   　 ", &r1) ==
                  AddReaderStatus::Ok &&
              r1 == 1,
          "联系方式：多次被拒未消耗编号；合法手机号+空白邮箱正常登记仍从 1 开始");
    check(library.findReader(r1)->name == "张三" &&
              library.findReader(r1)->phone == "13800000001" &&
              library.findReader(r1)->email.empty() &&
              library.findReader(r1)->legacyContact.empty(),
          "联系方式：裁剪后手机号与空邮箱各自保存，新登记 legacyContact 为空");
    check(library.addReader("张三", "13800000002", "　User+Tag@Sub.Example.COM ",
                            &r2) == AddReaderStatus::Ok &&
              r2 == 2 &&
              library.findReader(r2)->phone == "13800000002" &&
              library.findReader(r2)->email == "User+Tag@Sub.Example.COM",
          "联系方式：允许同名读者且邮箱保留内部大小写");

    // 3. 模拟旧版/既有资料兼容恢复：空手机号/仅邮箱/旧备注/内部带空格号码/坏邮箱均保留不拒绝，
    // 非法非空 phone/email 在恢复快照时被拒绝。
    LibrarySnapshot badPhoneSnap;
    badPhoneSnap.legacyV1 = true;
    badPhoneSnap.readers.push_back(Reader{1, "坏手机号", "138 0000 0001", "", ""});
    Library badLib;
    std::string badErr;
    check(!badLib.restoreFromSnapshot(badPhoneSnap, badErr),
          "联系方式：快照中非空非法手机号被拒绝");

    LibrarySnapshot badEmailSnap;
    badEmailSnap.legacyV1 = true;
    badEmailSnap.readers.push_back(Reader{1, "坏邮箱", "", "bad@.com", ""});
    check(!badLib.restoreFromSnapshot(badEmailSnap, badErr),
          "联系方式：快照中非空非法邮箱被拒绝");

    LibrarySnapshot legacy;
    legacy.legacyV1 = true;
    legacy.books.push_back(Book{1, "书A", "作者", "ISBN-C1"});
    legacy.copies.push_back(BookCopy{1, 1});
    legacy.copies.push_back(BookCopy{2, 1});
    legacy.copies.push_back(BookCopy{3, 1});
    legacy.copies.push_back(BookCopy{4, 1});
    legacy.copies.push_back(BookCopy{5, 1});
    legacy.copies.push_back(BookCopy{6, 1});
    legacy.readers.push_back(Reader{1, "旧读者", "", "", ""});
    legacy.readers.push_back(Reader{2, "旧读者", "", "old@example.com", ""});
    legacy.readers.push_back(Reader{3, "按时读者", "13900000003", "", ""});
    legacy.readers.push_back(
        Reader{4, "老备注", "", "", "老王分机 123"});
    legacy.readers.push_back(
        Reader{5, "带空格号", "", "", "138 0000 0005"});
    legacy.readers.push_back(Reader{6, "坏邮箱", "", "", "bad@.com"});
    Library migrated;
    std::string err;
    check(migrated.restoreFromSnapshot(legacy, err),
          "联系方式：空手机号与 legacyContact 旧资料快照可合法恢复：" + err);
    check(migrated.findReader(1)->phone.empty() &&
              migrated.findReader(2)->phone.empty() &&
              migrated.findReader(2)->email == "old@example.com" &&
              migrated.findReader(4)->legacyContact == "老王分机 123" &&
              migrated.findReader(5)->legacyContact == "138 0000 0005" &&
              migrated.findReader(6)->legacyContact == "bad@.com",
          "联系方式：缺手机号及 legacyContact 原样保留，不自动清空或编造");
    check(contact_util::formatReaderFields("", "", "") ==
                  "手机号：手机号待补齐 | 邮箱：未填写" &&
              contact_util::formatReaderFields("", "old@example.com", "") ==
                  "手机号：手机号待补齐 | 邮箱：old@example.com" &&
              contact_util::formatReaderFields("", "", "老王分机 123") ==
                  "手机号：手机号待补齐 | 邮箱：未填写 | 旧联系资料：老王分机 "
                  "123（旧联系资料，待核实）",
          "联系方式：统一展示文本分别处理手机号待补齐、未填写邮箱与旧联系资料");

    // 4. 补录/修改两字段校验与原子性
    bool changed = true;
    check(migrated.updateReaderContact(999, "13900000000", "", &changed) ==
                  UpdateReaderContactStatus::NotFound &&
              !changed,
          "联系方式：不存在读者返回 NotFound");
    check(migrated.updateReaderContact(3, "　 ", "", &changed) ==
                  UpdateReaderContactStatus::CannotClearPhone &&
              !changed && migrated.findReader(3)->phone == "13900000003",
          "联系方式：已有手机号的读者不允许清空手机号且原值不变");
    check(migrated.updateReaderContact(4, "13800000004", "bad@.com", &changed) ==
                  UpdateReaderContactStatus::InvalidEmail &&
              !changed && migrated.findReader(4)->phone.empty() &&
              migrated.findReader(4)->legacyContact == "老王分机 123",
          "联系方式：手机号合法但邮箱非法时整次拒绝，不发生部分更新");
    check(migrated.updateReaderContact(4, "138 0000 0005", "", &changed) ==
                  UpdateReaderContactStatus::InvalidPhone &&
              !changed && migrated.findReader(4)->legacyContact == "老王分机 123",
          "联系方式：修改为不合法手机号被拒绝且原值与 legacyContact 不变");
    check(migrated.updateReaderContact(2, "", " old@example.com ", &changed) ==
                  UpdateReaderContactStatus::Ok &&
              !changed,
          "联系方式：两字段裁剪后均未变化时 changed 为假");
    // 只有邮箱的旧读者允许保留缺失手机号并只改邮箱
    check(migrated.updateReaderContact(2, "", "New.User@Example.COM", &changed) ==
                  UpdateReaderContactStatus::Ok &&
              changed && migrated.findReader(2)->phone.empty() &&
              migrated.findReader(2)->email == "New.User@Example.COM",
          "联系方式：缺手机号旧读者允许只修改邮箱且保留大小写");
    // 补录旧备注读者的手机号与邮箱，同时 legacyContact 不被默默删除
    check(migrated.updateReaderContact(4, "13900000004", "wang@example.com",
                                       &changed) ==
                  UpdateReaderContactStatus::Ok &&
              changed && migrated.findReader(4)->phone == "13900000004" &&
              migrated.findReader(4)->email == "wang@example.com" &&
              migrated.findReader(4)->legacyContact == "老王分机 123",
          "联系方式：补录两字段成功且不默默删除 legacyContact");
    // 邮箱可用空串清空（对应 UI 输入 -）
    check(migrated.updateReaderContact(4, "13900000004", "", &changed) ==
                  UpdateReaderContactStatus::Ok &&
              changed && migrated.findReader(4)->phone == "13900000004" &&
              migrated.findReader(4)->email.empty(),
          "联系方式：允许清空选填邮箱同时保留手机号");

    // 5. 逾期联系名单与缺手机号旧读者借还/续借兼容性：
    // reader 1 无联系方式（02-10, 02-05 -> 最早 02-05），reader 2 同名仅邮箱，
    // reader 5 仅 legacyContact（02-12）；reader 3 今天应还（02-20 -> 不进逾期名单）。
    int l1a = 0, l1b = 0, l2a = 0, l2hist = 0, l3 = 0, l5 = 0;
    check(migrated.borrowBook(1, 1, makeDate(2026, 1, 11), &l1a) ==
                  BorrowLoanStatus::Ok &&
              migrated.borrowBook(1, 2, makeDate(2026, 1, 6), &l1b) ==
                  BorrowLoanStatus::Ok &&
              migrated.borrowBook(2, 3, makeDate(2026, 1, 9), &l2a) ==
                  BorrowLoanStatus::Ok,
          "联系方式：缺手机号旧读者允许正常借书");
    migrated.borrowBook(2, 4, makeDate(2026, 1, 1), &l2hist);
    check(migrated.returnBook(l2hist, makeDate(2026, 1, 5)) ==
              ReturnLoanStatus::Ok,
          "联系方式：缺手机号旧读者允许正常还书");
    migrated.borrowBook(3, 4, makeDate(2026, 1, 21), &l3);   // due 02-20
    migrated.borrowBook(5, 5, makeDate(2026, 1, 13), &l5);   // due 02-12

    const ActiveLoansOverview ov =
        migrated.activeLoansOverview(makeDate(2026, 2, 20), false);
    check(ov.overdueContacts.size() == 3 && ov.overdueReaderCount == 3 &&
              ov.overdueLoanCount == 4,
          "联系名单：一人多册去重、同名不同编号分开、缺手机号与旧联系资料读者不遗漏、应还当天不进入");
    check(ov.overdueContacts[0].readerId == 1 &&
              ov.overdueContacts[0].overdueCount == 2 &&
              ov.overdueContacts[0].phone.empty() &&
              ov.overdueContacts[0].email.empty() &&
              ov.overdueContacts[0].legacyContact.empty() &&
              date_util::compare(ov.overdueContacts[0].earliestDueOn,
                                 makeDate(2026, 2, 5)) == 0,
          "联系名单：无联系方式读者仍出现且取最早应还日期排第一");
    check(ov.overdueContacts[1].readerId == 2 &&
              ov.overdueContacts[1].overdueCount == 1 &&
              ov.overdueContacts[1].phone.empty() &&
              ov.overdueContacts[1].email == "New.User@Example.COM" &&
              date_util::compare(ov.overdueContacts[1].earliestDueOn,
                                 makeDate(2026, 2, 8)) == 0,
          "联系名单：关联读者最新手机号与邮箱且不计已还历史");
    check(ov.overdueContacts[2].readerId == 5 &&
              ov.overdueContacts[2].phone.empty() &&
              ov.overdueContacts[2].legacyContact == "138 0000 0005",
          "联系名单：旧联系资料读者保留原备注出现在联系名单");

    // 缺手机号但非逾期读者（如还清并结清后的 reader 2 若借新书并在窗口内续借）允许正常借还和续借
    int l2renew = 0;
    check(migrated.returnBook(l2a, makeDate(2026, 2, 20)) ==
                  ReturnLoanStatus::Ok &&
              migrated.settleAllReaderFines(2, makeDate(2026, 2, 20)) ==
                  SettleFinesStatus::Ok &&
              migrated.borrowBook(2, 3, makeDate(2026, 2, 20), &l2renew) ==
                  BorrowLoanStatus::Ok &&
              migrated.renewLoan(l2renew, makeDate(2026, 3, 10)) ==
                  RenewalEligibilityStatus::Ok,
          "联系方式：只有邮箱、缺手机号的旧读者可正常借还与续借");

    // 全部还清后从联系名单消失
    migrated.returnBook(l1a, makeDate(2026, 2, 20));
    migrated.returnBook(l1b, makeDate(2026, 2, 20));
    migrated.returnBook(l5, makeDate(2026, 2, 20));
    const ActiveLoansOverview afterClear =
        migrated.activeLoansOverview(makeDate(2026, 2, 20), false);
    check(afterClear.overdueContacts.empty(),
          "联系名单：还清全部逾期后从名单消失");

    // 续借后使用当前 dueOn
    check(migrated.renewLoan(l3, makeDate(2026, 2, 20)) ==
              RenewalEligibilityStatus::Ok,
          "联系名单：续借准备");
    const ActiveLoansOverview afterRenew =
        migrated.activeLoansOverview(makeDate(2026, 2, 21), false);
    check(afterRenew.overdueContacts.empty(),
          "联系名单：续借后按新 dueOn 不误入逾期名单");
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
    checkRenewals();
    checkReaderSearchAndReturnLookup();
    checkActiveLoansOverview();
    checkReaderContacts();

    std::cout << "CHECKS: " << g_checks << "，FAILURES: " << g_failures
              << "\n";
    return g_failures == 0 ? 0 : 1;
}
