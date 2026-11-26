#include <cassert>
#include <filesystem>
#include <iostream>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "model/library.h"
#include "query/book_catalog.h"
#include "query/borrowing_statistics.h"
#include "query/loan_query.h"
#include "storage/library_store.h"
#include "util/date.h"
#include "web/book_query_service.h"
#include "web/circulation_service.h"
#include "web/library_repository.h"
#include "web/reader_service.h"

namespace {

int gChecks = 0;
int gFailures = 0;

void check(bool condition, const std::string& label) {
    ++gChecks;
    if (!condition) {
        ++gFailures;
        std::cerr << "[FAIL] " << label << "\n";
    }
}

date_util::Date makeDate(int y, int m, int d) {
    date_util::Date date{};
    date.year = y;
    date.month = m;
    date.day = d;
    return date;
}

bool contains(const std::string& haystack, const std::string& needle) {
    return haystack.find(needle) != std::string::npos;
}

}  // namespace

int main() {
    const std::filesystem::path tempDir =
        std::filesystem::temp_directory_path() / "lib_p12f_circulation_verify";
    std::error_code ec;
    std::filesystem::remove_all(tempDir, ec);
    std::filesystem::create_directories(tempDir, ec);
    const std::filesystem::path dataPath = tempDir / "library.txt";

    // 初始化测试库：
    // r1: 正常读者（用于借书、续借边界 16/15/0/-1、2 次上限、StaleConfirmation、跨夜/归还重借）
    // r2: 含未来缴费日期 2026-12-25（用于验证 returnLoan 在 InvalidDate 时仍 200 归还且不展示误导罚金）
    Library seed;
    int catId = 0;
    check(seed.addCategory("借还测试分类", &catId) == AddCategoryStatus::Ok, "addCategory");

    int b1 = 0, b2 = 0, b3 = 0, b4 = 0, bSeedFine = 0;
    check(seed.addBook("架构探索", "Author One", "978-7-100-00001-1", catId, &b1) == AddBookStatus::Ok, "addBook 1");
    check(seed.addBook("算法导引", "Author Two", "978-7-100-00002-2", catId, &b2) == AddBookStatus::Ok, "addBook 2");
    check(seed.addBook("并发模型", "Author Three", "978-7-100-00003-3", catId, &b3) == AddBookStatus::Ok, "addBook 3");
    check(seed.addBook("编译原理", "Author Four", "978-7-100-00004-4", catId, &b4) == AddBookStatus::Ok, "addBook 4");
    check(seed.addBook("历史缴费夹具", "Author Five", "978-7-100-00009-9", catId, &bSeedFine) == AddBookStatus::Ok, "addBook 5");

    int c1a = 0, c1b = 0, c2 = 0, c3 = 0, c4 = 0, c5 = 0, cSeedFine = 0;
    check(seed.addCopy(b1, &c1a) == AddCopyStatus::Ok, "addCopy 1a");
    check(seed.addCopy(b1, &c1b) == AddCopyStatus::Ok, "addCopy 1b");
    check(seed.addCopy(b2, &c2) == AddCopyStatus::Ok, "addCopy 2");
    check(seed.addCopy(b3, &c3) == AddCopyStatus::Ok, "addCopy 3");
    check(seed.addCopy(b4, &c4) == AddCopyStatus::Ok, "addCopy 4");
    check(seed.addCopy(b4, &c5) == AddCopyStatus::Ok, "addCopy 5");
    check(seed.addCopy(bSeedFine, &cSeedFine) == AddCopyStatus::Ok, "addCopy seedFine");

    int r1 = 0, r2 = 0, r3 = 0;
    check(seed.addReader("林清音", "13800001001", "lin@example.com", &r1) == AddReaderStatus::Ok, "addReader 1");
    check(seed.addReader("周致远", "13800001002", "zhou@example.com", &r2) == AddReaderStatus::Ok, "addReader 2");
    check(seed.addReader("并发测试员", "13800001003", "", &r3) == AddReaderStatus::Ok, "addReader 3");

    // 给 r2 构造：1 笔历史逾期已归还记录（paidLoanId），另 1 笔在借未还（futurePayLoanId，2026-01-15 借出、应还 2026-02-14）；
    // 先借出两本（在 paidLoanId 归还产生未结清欠费之前），再归还 paidLoanId，最后通过快照挂上 2026-12-25 缴费记录。
    int paidLoanId = 0;
    check(seed.borrowBook(r2, cSeedFine, makeDate(2026, 1, 1), &paidLoanId) == BorrowLoanStatus::Ok, "r2 borrow paidLoan");
    int futurePayLoanId = 0;
    check(seed.borrowBook(r2, c3, makeDate(2026, 1, 15), &futurePayLoanId) == BorrowLoanStatus::Ok, "seed r2 overdue loan");
    check(seed.returnBook(paidLoanId, makeDate(2026, 2, 10)) == ReturnLoanStatus::Ok, "r2 return overdue paidLoan");

    LibrarySnapshot snap;
    snap.categories = seed.categories();
    snap.books = seed.books();
    snap.copies = seed.copies();
    snap.readers = seed.readers();
    snap.loans = seed.loans();
    PaymentRecord futurePay;
    futurePay.id = 1;
    futurePay.readerId = r2;
    futurePay.paidOn = makeDate(2026, 12, 25);
    futurePay.totalCents = 100;
    futurePay.allocations.push_back(PaymentAllocation{paidLoanId, 100});
    snap.payments.push_back(futurePay);
    std::string restoreErr;
    check(seed.restoreFromSnapshot(snap, restoreErr), "restore snapshot for r2 future payment: " + restoreErr);

    std::string saveErr;
    check(storage::save_library(dataPath, seed, saveErr), "seed save_library: " + saveErr);

    // 可控测试时钟（正式二进制 web_server 不开放外部改日期开关）
    std::mutex clockMutex;
    date_util::Date mockToday = makeDate(2026, 3, 1);
    auto getToday = [&]() {
        std::lock_guard<std::mutex> lock(clockMutex);
        return mockToday;
    };
    auto setToday = [&](const date_util::Date& d) {
        std::lock_guard<std::mutex> lock(clockMutex);
        mockToday = d;
    };

    web::LibraryRepository repo(dataPath, getToday);
    web::BookQueryService bookSvc(repo);
    web::ReaderService readerSvc(repo);
    web::CirculationService circSvc(repo);

    // 1. 借书预览与核心一致，借出后同副本被拒绝，同书另一副本可借
    {
        const auto pv = circSvc.previewBorrow(r1, c1a);
        check(pv.statusCode == 200, "previewBorrow 200");
        check(contains(pv.body, "\"allowed\":true"), "previewBorrow allowed");
        check(contains(pv.body, "\"proposedDueOn\":\"2026-03-31\""), "previewBorrow proposedDueOn +30d");

        web::BorrowBookInput in;
        in.readerId = r1;
        in.copyId = c1a;
        in.expectedAsOf = makeDate(2026, 3, 1);
        const auto br = circSvc.borrowBook(in);
        check(br.statusCode == 201, "borrowBook c1a 201");
        check(contains(br.body, "\"borrowedOn\":\"2026-03-01\""), "borrowedOn 2026-03-01");
        check(contains(br.body, "\"dueOn\":\"2026-03-31\""), "dueOn 2026-03-31");

        // 同副本重复借出被拒绝
        web::BorrowBookInput dupIn = in;
        dupIn.readerId = r3;
        const auto dupRes = circSvc.borrowBook(dupIn);
        check(dupRes.statusCode == 409 && contains(dupRes.body, "AlreadyBorrowed"), "dup copy rejected");

        // 同一书目另一副本 c1b 仍可借
        const auto pvB = circSvc.previewBorrow(r3, c1b);
        check(pvB.statusCode == 200 && contains(pvB.body, "\"allowed\":true"), "other copy preview allowed");
    }

    // 查出 r1 的借阅 loanId
    Library loaded;
    check(storage::load_library(dataPath, loaded).ok, "load_library after borrow");
    int r1LoanId = 0;
    for (const Loan& l : loaded.loans()) {
        if (l.readerId == r1 && l.copyId == c1a && !l.returnedOn.has_value()) {
            r1LoanId = l.id;
        }
    }
    check(r1LoanId > 0, "found r1 active loanId");

    // 2. 续借边界窗口：16 天（未开放）-> 15 天（首次）-> 0 天（第二次）-> 第 3 次超上限 -> -1 天逾期
    {
        setToday(makeDate(2026, 3, 15));  // 距 2026-03-31 为 16 天 -> NotYetOpen
        const auto earlyDetail = circSvc.getLoanDetail(r1LoanId);
        check(earlyDetail.statusCode == 200 && contains(earlyDetail.body, "\"status\":\"NotYetOpen\""),
              "16d before due -> NotYetOpen");
        check(contains(earlyDetail.body, "\"openOn\":\"2026-03-16\""), "openOn 2026-03-16");

        web::RenewLoanInput rEarly;
        rEarly.loanId = r1LoanId;
        rEarly.expectedAsOf = makeDate(2026, 3, 15);
        rEarly.expectedDueOn = makeDate(2026, 3, 31);
        rEarly.expectedRenewalCount = 0;
        const auto earlyRes = circSvc.renewLoan(rEarly);
        check(earlyRes.statusCode == 409 && contains(earlyRes.body, "NotYetOpen"),
              "renew at 16d rejected");

        // StaleConfirmation：跨日后仍拿旧 expectedAsOf=2026-03-15 提交
        setToday(makeDate(2026, 3, 16));  // 距 2026-03-31 刚好 15 天
        const auto staleRes = circSvc.renewLoan(rEarly);
        check(staleRes.statusCode == 409 && contains(staleRes.body, "StaleConfirmation"),
              "renew across midnight rejected as StaleConfirmation");

        // 以最新 expectedAsOf=2026-03-16 完成第 1 次续借 -> 2026-04-30
        web::RenewLoanInput r1In;
        r1In.loanId = r1LoanId;
        r1In.expectedAsOf = makeDate(2026, 3, 16);
        r1In.expectedDueOn = makeDate(2026, 3, 31);
        r1In.expectedRenewalCount = 0;
        const auto ren1 = circSvc.renewLoan(r1In);
        check(ren1.statusCode == 200, "renew #1 at 15d ok");
        check(contains(ren1.body, "\"newDueOn\":\"2026-04-30\""), "renew #1 newDueOn 2026-04-30");
        check(contains(ren1.body, "\"renewalCount\":1"), "renew #1 renewalCount=1");

        // 并发过期快照：用旧 expectedDueOn / expectedRenewalCount 再提交 -> StaleConfirmation
        setToday(makeDate(2026, 4, 30));  // 距 2026-04-30 刚好 0 天
        web::RenewLoanInput staleDueIn = r1In;
        staleDueIn.expectedAsOf = makeDate(2026, 4, 30);
        const auto staleDueRes = circSvc.renewLoan(staleDueIn);
        check(staleDueRes.statusCode == 409 && contains(staleDueRes.body, "StaleConfirmation"),
              "renew with stale expectedDueOn/renewalCount rejected");

        // 到期日当天（0 天）第 2 次续借 -> 2026-05-30
        web::RenewLoanInput r2In;
        r2In.loanId = r1LoanId;
        r2In.expectedAsOf = makeDate(2026, 4, 30);
        r2In.expectedDueOn = makeDate(2026, 4, 30);
        r2In.expectedRenewalCount = 1;
        const auto ren2 = circSvc.renewLoan(r2In);
        check(ren2.statusCode == 200, "renew #2 at 0d ok");
        check(contains(ren2.body, "\"newDueOn\":\"2026-05-30\""), "renew #2 newDueOn 2026-05-30");
        check(contains(ren2.body, "\"renewalCount\":2"), "renew #2 renewalCount=2");

        // 第 3 次续借超上限
        setToday(makeDate(2026, 5, 20));
        web::RenewLoanInput r3In;
        r3In.loanId = r1LoanId;
        r3In.expectedAsOf = makeDate(2026, 5, 20);
        r3In.expectedDueOn = makeDate(2026, 5, 30);
        r3In.expectedRenewalCount = 2;
        const auto ren3 = circSvc.renewLoan(r3In);
        check(ren3.statusCode == 409 && contains(ren3.body, "RenewalLimitReached"),
              "renew #3 rejected with RenewalLimitReached");

        // 校验排行榜借阅次数不受续借影响（仍为 3 次：2 个种子借阅 + 1 个新借阅）
        Library afterRenLib;
        check(storage::load_library(dataPath, afterRenLib).ok, "load_library after renewals");
        const query::BookBorrowRanking rk =
            query::build_book_borrow_ranking(afterRenLib, makeDate(2026, 5, 20), query::RankingScope::AllTime);
        check(rk.totalBorrowCount == 3, "ranking totalBorrowCount ignores renewals");

        // 逾期 -1 天（2026-05-31）：续借被拒绝，借书预览受限
        setToday(makeDate(2026, 5, 31));
        const auto overdueDetail = circSvc.getLoanDetail(r1LoanId);
        check(overdueDetail.statusCode == 200 && contains(overdueDetail.body, "\"displayState\":\"Overdue\""),
              "-1d -> Overdue");
        check(contains(overdueDetail.body, "\"overdueDays\":1") && contains(overdueDetail.body, "\"unpaidCents\":10"),
              "-1d -> 10 cents fine");
        const auto blockedPv = circSvc.previewBorrow(r1, c2);
        check(blockedPv.statusCode == 200 && contains(blockedPv.body, "\"allowed\":false"),
              "overdue reader borrow preview disallowed");
    }

    // 3. 归还流程：日期变化 StaleConfirmation -> 正常归还逾期书籍（200，保留欠费）-> 重复归还 409 -> 同日可归还无逾期并重借
    {
        // 用旧 expectedAsOf=2026-05-20 还书被 StaleConfirmation 拒绝
        web::ReturnLoanInput retStale;
        retStale.loanId = r1LoanId;
        retStale.expectedAsOf = makeDate(2026, 5, 20);
        retStale.expectedDueOn = makeDate(2026, 5, 30);
        retStale.expectedRenewalCount = 2;
        const auto rs = circSvc.returnLoan(retStale);
        check(rs.statusCode == 409 && contains(rs.body, "StaleConfirmation"),
              "return with stale asOf rejected");

        // 正式归还 r1 的逾期借阅
        web::ReturnLoanInput retOk = retStale;
        retOk.expectedAsOf = makeDate(2026, 5, 31);
        const auto ro = circSvc.returnLoan(retOk);
        check(ro.statusCode == 200 && contains(ro.body, "\"returnedOn\":\"2026-05-31\""),
              "return overdue loan succeeds on 2026-05-31");
        check(contains(ro.body, "\"unpaidCents\":10"), "returned overdue loan shows unpaidCents=10");

        // 重复归还被拒绝，且保留原归还日
        const auto dupRet = circSvc.returnLoan(retOk);
        check(dupRet.statusCode == 409 && contains(dupRet.body, "AlreadyReturned"),
              "duplicate return rejected with AlreadyReturned");

        // 逾期归还后仍有未结清欠费，同日再次借书应立即被 HasUnpaidFine 拦截
        const auto unpaidPv = circSvc.previewBorrow(r1, c1a);
        check(unpaidPv.statusCode == 200 && contains(unpaidPv.body, "\"reasonCode\":\"HasUnpaidFine\""),
              "after overdue return, same-day preview detects HasUnpaidFine");

        // 正常无逾期读者 r3 当天借出再归还，同日即可立即再借同一副本
        web::BorrowBookInput r3Borrow;
        r3Borrow.readerId = r3;
        r3Borrow.copyId = c2;
        r3Borrow.expectedAsOf = makeDate(2026, 5, 31);
        const auto r3b = circSvc.borrowBook(r3Borrow);
        check(r3b.statusCode == 201, "r3 borrows c2");

        Library tmpLib;
        check(storage::load_library(dataPath, tmpLib).ok, "load for r3 loan");
        int r3LoanId = 0;
        for (const Loan& l : tmpLib.loans()) {
            if (l.readerId == r3 && l.copyId == c2 && !l.returnedOn.has_value()) {
                r3LoanId = l.id;
            }
        }
        check(r3LoanId > 0, "found r3LoanId");

        web::ReturnLoanInput r3Ret;
        r3Ret.loanId = r3LoanId;
        r3Ret.expectedAsOf = makeDate(2026, 5, 31);
        r3Ret.expectedDueOn = makeDate(2026, 6, 30);
        r3Ret.expectedRenewalCount = 0;
        const auto r3r = circSvc.returnLoan(r3Ret);
        check(r3r.statusCode == 200, "r3 returns c2 same day");

        const auto reBorrow = circSvc.borrowBook(r3Borrow);
        check(reBorrow.statusCode == 201, "r3 re-borrows same copy c2 same day");
    }

    // 4. InvalidDate 异常记录：r2 含未来缴费记录（2026-12-25 > 2026-05-31）时，returnLoan 仍 200 归还且保留真实归还日期
    {
        const auto badDetail = circSvc.getLoanDetail(futurePayLoanId);
        check(badDetail.statusCode == 200, "getLoanDetail on r2 active loan succeeds");
        check(contains(badDetail.body, "\"evaluationValid\":false"),
              "r2 future payment marks reader evaluationValid=false");

        web::ReturnLoanInput retInvalidFine;
        retInvalidFine.loanId = futurePayLoanId;
        retInvalidFine.expectedAsOf = makeDate(2026, 5, 31);
        retInvalidFine.expectedDueOn = makeDate(2026, 2, 14);
        retInvalidFine.expectedRenewalCount = 0;
        const auto res = circSvc.returnLoan(retInvalidFine);
        check(res.statusCode == 200 && contains(res.body, "\"returnedOn\":\"2026-05-31\""),
              "returnLoan succeeds even when reader has InvalidDate future payment");
        check(contains(res.body, "\"evaluationValid\":false"),
              "returned response preserves reader evaluationValid=false (unpaidFineCents=null)");

        // 若借出日期晚于当前后台日期（模拟借书日期异常）：fineValid=false 且提前还书返回 ReturnBeforeBorrow (409)
        setToday(makeDate(2026, 5, 30));  // 早于 r3 的 2026-05-31 借书记录
        int r3ActiveLoan = 0;
        Library lEarly;
        check(storage::load_library(dataPath, lEarly).ok, "load for future-borrow test");
        for (const Loan& l : lEarly.loans()) {
            if (l.readerId == r3 && !l.returnedOn.has_value()) {
                r3ActiveLoan = l.id;
            }
        }
        check(r3ActiveLoan > 0, "found r3ActiveLoan");
        const auto futureBorrowDetail = circSvc.getLoanDetail(r3ActiveLoan);
        check(futureBorrowDetail.statusCode == 200 &&
                  contains(futureBorrowDetail.body, "\"fineValid\":false") &&
                  contains(futureBorrowDetail.body, "\"displayState\":\"InvalidDate\""),
              "borrow date > today reports fineValid=false and displayState=InvalidDate");
        web::ReturnLoanInput earlyRet{r3ActiveLoan, makeDate(2026, 5, 30), makeDate(2026, 6, 30), 0};
        const auto earlyRetRes = circSvc.returnLoan(earlyRet);
        check(earlyRetRes.statusCode == 409 && contains(earlyRetRes.body, "ReturnBeforeBorrow"),
              "return before borrowedOn rejected with ReturnBeforeBorrow");
    }

    // 5. 借书时如遇到 StaleConfirmation（跨日预览过期），不写入
    {
        setToday(makeDate(2026, 5, 31));
        web::BorrowBookInput staleBorrow;
        staleBorrow.readerId = r3;
        staleBorrow.copyId = c4;
        staleBorrow.expectedAsOf = makeDate(2026, 5, 30);
        const auto res = circSvc.borrowBook(staleBorrow);
        check(res.statusCode == 409 && contains(res.body, "StaleConfirmation"),
              "borrow with stale expectedAsOf rejected");
    }

    // 6. 多线程共享 LibraryRepository 跨模块并发一致性
    {
        setToday(makeDate(2026, 5, 31));
        web::BorrowBookInput prepBorrow;
        prepBorrow.readerId = r3;
        prepBorrow.copyId = c5;
        prepBorrow.expectedAsOf = makeDate(2026, 5, 31);
        const auto pb = circSvc.borrowBook(prepBorrow);
        check(pb.statusCode == 201, "prep c5 loan for concurrent test");

        Library prepLib;
        check(storage::load_library(dataPath, prepLib).ok, "load prep c5");
        int c5LoanId = 0;
        for (const Loan& l : prepLib.loans()) {
            if (l.copyId == c5 && !l.returnedOn.has_value()) {
                c5LoanId = l.id;
            }
        }
        check(c5LoanId > 0, "found c5LoanId");

        int r4 = 0;
        check(prepLib.addReader("赵并发", "13800001004", "", &r4) == AddReaderStatus::Ok, "addReader r4");
        int newBook = 0, c6 = 0;
        check(prepLib.addBook("并发验证书", "Concurrent Author", "978-7-100-00005-5", catId, &newBook) == AddBookStatus::Ok, "addBook newBook");
        check(prepLib.addCopy(newBook, &c6) == AddCopyStatus::Ok, "addCopy c6");
        int c6LoanId = 0;
        check(prepLib.borrowBook(r4, c6, makeDate(2026, 5, 31), &c6LoanId) == BorrowLoanStatus::Ok, "borrow c6");
        check(storage::save_library(dataPath, prepLib, saveErr), "save prepLib");

        setToday(makeDate(2026, 6, 20));  // c5 (due 2026-06-30) 与 c6 (due 2026-06-30) 均在续借窗口内

        int stBorrow = 0, stRenew = 0, stReturn = 0, stCopy = 0, stReader = 0;
        std::thread t1([&]() {
            web::BorrowBookInput in{r4, c4, makeDate(2026, 6, 20)};
            stBorrow = circSvc.borrowBook(in).statusCode;
        });
        std::thread t2([&]() {
            web::RenewLoanInput in{c5LoanId, makeDate(2026, 6, 20), makeDate(2026, 6, 30), 0};
            stRenew = circSvc.renewLoan(in).statusCode;
        });
        std::thread t3([&]() {
            web::ReturnLoanInput in{c6LoanId, makeDate(2026, 6, 20), makeDate(2026, 6, 30), 0};
            stReturn = circSvc.returnLoan(in).statusCode;
        });
        std::thread t4([&]() {
            web::CreateCopyInput in{newBook, "2026-06-20", "并发书架 C-1"};
            stCopy = bookSvc.createBookCopy(in).statusCode;
        });
        std::thread t5([&]() {
            web::UpdateReaderContactInput in{r3, "13800001003", "concurrent-r3@example.com"};
            stReader = readerSvc.updateReaderContact(in).statusCode;
        });

        t1.join();
        t2.join();
        t3.join();
        t4.join();
        t5.join();

        check(stBorrow == 201, "concurrent borrow c4 201");
        check(stRenew == 200, "concurrent renew c5 200");
        check(stReturn == 200, "concurrent return c6 200");
        check(stCopy == 201, "concurrent createBookCopy 201");
        check(stReader == 200, "concurrent updateReaderContact 200");

        Library finalLib;
        check(storage::load_library(dataPath, finalLib).ok, "load finalLib after 5-thread concurrency");
        check(finalLib.isCopyOnLoan(c4), "finalLib keeps concurrent borrow on c4");
        const Loan* c5Loan = finalLib.findLoan(c5LoanId);
        check(c5Loan != nullptr && c5Loan->renewals.size() == 1, "finalLib keeps concurrent renew on c5");
        const Loan* c6Loan = finalLib.findLoan(c6LoanId);
        check(c6Loan != nullptr && c6Loan->returnedOn.has_value(), "finalLib keeps concurrent return on c6");
        check(query::get_book_detail(finalLib, newBook).copies.size() == 2,
              "finalLib keeps concurrent createBookCopy");
        const Reader* r3Final = finalLib.findReader(r3);
        check(r3Final != nullptr && r3Final->email == "concurrent-r3@example.com",
              "finalLib keeps concurrent reader email update");
    }

    std::filesystem::remove_all(tempDir, ec);
    std::cout << "circulation_verify: " << gChecks << " checks, " << gFailures
              << " failures\n";
    return gFailures == 0 ? 0 : 1;
}
