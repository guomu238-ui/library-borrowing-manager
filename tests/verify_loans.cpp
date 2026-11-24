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

}  // namespace

int main() {
    checkParsing();
    checkAddDays();
    checkLoans();
    checkDueRangeAndOverlap();

    std::cout << "CHECKS: " << g_checks << "，FAILURES: " << g_failures
              << "\n";
    return g_failures == 0 ? 0 : 1;
}
