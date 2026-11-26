#include <cassert>
#include <cstdint>
#include <filesystem>
#include <iostream>
#include <limits>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "model/library.h"
#include "query/book_catalog.h"
#include "query/fine_query_json.h"
#include "query/fine_summary.h"
#include "query/loan_query.h"
#include "storage/library_store.h"
#include "util/date.h"
#include "web/book_query_service.h"
#include "web/circulation_service.h"
#include "web/fine_service.h"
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
        std::filesystem::temp_directory_path() / "lib_p12g_fine_service_verify";
    std::error_code ec;
    std::filesystem::remove_all(tempDir, ec);
    std::filesystem::create_directories(tempDir, ec);
    const std::filesystem::path dataPath = tempDir / "library.txt";

    // 1. Strict non-negative int64 parser & > 2^53 JSON serialization
    {
        std::int64_t parsed = -1;
        check(web::parseStrictNonNegativeInt64("0", parsed) && parsed == 0, "parse 0");
        check(web::parseStrictNonNegativeInt64("30", parsed) && parsed == 30, "parse 30");
        check(web::parseStrictNonNegativeInt64("900719925474099305", parsed) &&
                  parsed == 900719925474099305LL,
              "parse > 2^53 exact integer string");
        check(web::parseStrictNonNegativeInt64("9223372036854775807", parsed) &&
                  parsed == std::numeric_limits<std::int64_t>::max(),
              "parse INT64_MAX");

        check(!web::parseStrictNonNegativeInt64("", parsed), "reject empty");
        check(!web::parseStrictNonNegativeInt64(" 10", parsed), "reject leading space");
        check(!web::parseStrictNonNegativeInt64("10 ", parsed), "reject trailing space");
        check(!web::parseStrictNonNegativeInt64("-1", parsed), "reject negative");
        check(!web::parseStrictNonNegativeInt64("+10", parsed), "reject plus sign");
        check(!web::parseStrictNonNegativeInt64("1.5", parsed), "reject decimal");
        check(!web::parseStrictNonNegativeInt64("1e2", parsed), "reject scientific");
        check(!web::parseStrictNonNegativeInt64("9223372036854775808", parsed), "reject int64 overflow");

        // Direct serializer check for > 2^53 integer string & Overflow status preservation
        Library emptyLib;
        Reader stubReader;
        stubReader.id = 88;
        stubReader.name = "大额精度测试";
        stubReader.phone = "13900008888";

        query::ReaderFineSummary hugeSum;
        hugeSum.status = query::FineQueryStatus::Ok;
        hugeSum.readerId = 88;
        hugeSum.readerName = stubReader.name;
        hugeSum.phone = stubReader.phone;
        hugeSum.asOf = makeDate(2026, 3, 1);
        hugeSum.totalAccruedCents = 900719925474099305LL;
        hugeSum.totalPaidCents = 0;
        hugeSum.totalUnpaidCents = 900719925474099305LL;
        query::ReaderLoanFineItem hugeItem;
        hugeItem.loanId = 500;
        hugeItem.copyId = 600;
        hugeItem.bookId = 7;
        hugeItem.bookTitle = "高精度检验";
        hugeItem.dueOn = makeDate(2026, 2, 1);
        hugeItem.overdueCurrently = true;
        hugeItem.overdueDays = 999;
        hugeItem.accruedCents = 900719925474099305LL;
        hugeItem.unpaidCents = 900719925474099305LL;
        hugeSum.items.push_back(hugeItem);

        const std::string hugeJson =
            query::json::serializeReaderFineSummary(emptyLib, hugeSum.asOf, hugeSum, &stubReader);
        check(contains(hugeJson, "\"totalUnpaidCents\":\"900719925474099305\""),
              "serialize >2^53 totalUnpaidCents as exact decimal string");
        check(contains(hugeJson, "\"unpaidCents\":\"900719925474099305\""),
              "serialize >2^53 item unpaidCents as exact decimal string");

        query::UnpaidFinesOverview hugeOv;
        hugeOv.status = query::FineQueryStatus::Ok;
        hugeOv.asOf = hugeSum.asOf;
        hugeOv.unpaidReaderCount = 1;
        hugeOv.totalUnpaidCents = 900719925474099305LL;
        query::UnpaidFineReaderItem hugeOvItem;
        hugeOvItem.readerId = 88;
        hugeOvItem.readerName = stubReader.name;
        hugeOvItem.phone = stubReader.phone;
        hugeOvItem.overdueCount = 1;
        hugeOvItem.unpaidCents = 900719925474099305LL;
        hugeOv.items.push_back(hugeOvItem);
        const std::string hugeOvJson =
            query::json::serializeUnpaidFinesOverview(hugeOv, hugeOv.asOf);
        check(contains(hugeOvJson, "\"totalUnpaidCents\":\"900719925474099305\""),
              "serialize >2^53 overview totalUnpaidCents string");

        query::ReaderFineSummary ovFlow = hugeSum;
        ovFlow.status = query::FineQueryStatus::Overflow;
        const std::string ovFlowJson =
            query::json::serializeReaderFineSummary(emptyLib, ovFlow.asOf, ovFlow, &stubReader);
        check(contains(ovFlowJson, "\"evaluationValid\":false"), "Overflow sets evaluationValid false");
        check(contains(ovFlowJson, "\"calculationStatus\":\"Overflow\""), "Overflow calculationStatus");
        check(contains(ovFlowJson, "\"totalUnpaidCents\":null"), "Overflow emits null total");
        check(contains(ovFlowJson, "\"name\":\"大额精度测试\""), "Overflow preserves reader identity");
    }

    // 2. Seed library covering all Phase 12G fee rules
    Library seed;
    int catId = 0;
    check(seed.addCategory("费用测试分类", &catId) == AddCategoryStatus::Ok, "addCategory");

    int b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0;
    check(seed.addBook("边界书一", "Author A", "978-7-200-00001-1", catId, &b1) == AddBookStatus::Ok, "addBook 1");
    check(seed.addBook("旧账免收书", "Author B", "978-7-200-00002-2", catId, &b2) == AddBookStatus::Ok, "addBook 2");
    check(seed.addBook("先还后缴书", "Author C", "978-7-200-00003-3", catId, &b3) == AddBookStatus::Ok, "addBook 3");
    check(seed.addBook("满额限借书", "Author D", "978-7-200-00004-4", catId, &b4) == AddBookStatus::Ok, "addBook 4");
    check(seed.addBook("并发写入书", "Author E", "978-7-200-00005-5", catId, &b5) == AddBookStatus::Ok, "addBook 5");

    int c1a = 0, c1b = 0, c2 = 0, c3a = 0, c3b = 0, c4a = 0, c4b = 0, c4c = 0, c5a = 0, c5b = 0, c5c = 0;
    check(seed.addCopy(b1, &c1a) == AddCopyStatus::Ok, "c1a");
    check(seed.addCopy(b1, &c1b) == AddCopyStatus::Ok, "c1b");
    check(seed.addCopy(b2, &c2) == AddCopyStatus::Ok, "c2");
    check(seed.addCopy(b3, &c3a) == AddCopyStatus::Ok, "c3a");
    check(seed.addCopy(b3, &c3b) == AddCopyStatus::Ok, "c3b");
    check(seed.addCopy(b4, &c4a) == AddCopyStatus::Ok, "c4a");
    check(seed.addCopy(b4, &c4b) == AddCopyStatus::Ok, "c4b");
    check(seed.addCopy(b4, &c4c) == AddCopyStatus::Ok, "c4c");
    check(seed.addCopy(b5, &c5a) == AddCopyStatus::Ok, "c5a");
    check(seed.addCopy(b5, &c5b) == AddCopyStatus::Ok, "c5b");
    check(seed.addCopy(b5, &c5c) == AddCopyStatus::Ok, "c5c");

    int rBoundary = 0, rLegacyAndRet = 0, rLimit = 0, rFuturePay = 0, rConcurrent = 0;
    check(seed.addReader("先缴后还王", "13800010001", "payfirst@example.com", &rBoundary) == AddReaderStatus::Ok, "rBoundary");
    check(seed.addReader("免追与先还李", "13800010002", "retfirst@example.com", &rLegacyAndRet) == AddReaderStatus::Ok, "rLegacyAndRet");
    check(seed.addReader("双笔满额赵", "13800010003", "limit@example.com", &rLimit) == AddReaderStatus::Ok, "rLimit");
    check(seed.addReader("未来缴费孙", "13800010004", "", &rFuturePay) == AddReaderStatus::Ok, "rFuturePay");
    check(seed.addReader("并发结算周", "13800010005", "", &rConcurrent) == AddReaderStatus::Ok, "rConcurrent");

    // rBoundary: borrow 2026-01-01 -> dueOn 2026-01-31
    int lBoundary = 0;
    check(seed.borrowBook(rBoundary, c1a, makeDate(2026, 1, 1), &lBoundary) == BorrowLoanStatus::Ok, "rBoundary borrow");

    // rLegacyAndRet:
    // - borrow both before either is overdue: lLegacy (2025-12-01 -> due 2025-12-31),
    //   lRetFirst (2025-12-15 -> due 2026-01-14)
    // - return lLegacy on 2026-01-10 (10d late, patched fineApplicable=false -> ExemptLegacy)
    // - return lRetFirst on 2026-01-19 (5d late -> 50 cents ReturnedUnpaid)
    int lLegacy = 0, lRetFirst = 0;
    check(seed.borrowBook(rLegacyAndRet, c2, makeDate(2025, 12, 1), &lLegacy) == BorrowLoanStatus::Ok, "lLegacy borrow");
    check(seed.borrowBook(rLegacyAndRet, c3a, makeDate(2025, 12, 15), &lRetFirst) == BorrowLoanStatus::Ok, "lRetFirst borrow");
    check(seed.returnBook(lLegacy, makeDate(2026, 1, 10)) == ReturnLoanStatus::Ok, "lLegacy return 10d late");
    check(seed.returnBook(lRetFirst, makeDate(2026, 1, 19)) == ReturnLoanStatus::Ok, "lRetFirst return 5d late");

    // rLimit: 3 active non-overdue loans (2026-02-18 -> due 2026-03-20), plus 2 returned overdue historical loans injected in snapshot
    int lLimAct1 = 0, lLimAct2 = 0, lLimAct3 = 0;
    check(seed.borrowBook(rLimit, c4a, makeDate(2026, 2, 18), &lLimAct1) == BorrowLoanStatus::Ok, "lLimAct1");
    check(seed.borrowBook(rLimit, c4b, makeDate(2026, 2, 18), &lLimAct2) == BorrowLoanStatus::Ok, "lLimAct2");
    check(seed.borrowBook(rLimit, c4c, makeDate(2026, 2, 18), &lLimAct3) == BorrowLoanStatus::Ok, "lLimAct3");

    // rFuturePay: 1 returned overdue loan + payment recorded on 2026-12-25 (triggers InvalidDate before 2026-12-25)
    int lFuture = 0;
    check(seed.borrowBook(rFuturePay, c5a, makeDate(2026, 1, 1), &lFuture) == BorrowLoanStatus::Ok, "lFuture borrow");
    check(seed.returnBook(lFuture, makeDate(2026, 2, 11)) == ReturnLoanStatus::Ok, "lFuture return +11d");

    // rConcurrent: borrow BOTH active loans while neither is overdue (due 2026-02-01 and 2026-02-24),
    // then return lConcurDebt late on 2026-02-04 (+3d = 30c unpaid) while lConcurReturn stays active until 2026-02-24
    int lConcurDebt = 0, lConcurReturn = 0;
    check(seed.borrowBook(rConcurrent, c5b, makeDate(2026, 1, 2), &lConcurDebt) == BorrowLoanStatus::Ok, "lConcurDebt borrow");
    check(seed.borrowBook(rConcurrent, c5c, makeDate(2026, 1, 25), &lConcurReturn) == BorrowLoanStatus::Ok, "lConcurReturn active borrow");
    check(seed.returnBook(lConcurDebt, makeDate(2026, 2, 4)) == ReturnLoanStatus::Ok, "lConcurDebt return +3d=30c");

    // Patch snapshot: mark lLegacy exempt (fineApplicable = false), add rLimit's 2 historical returned overdue loans, & attach future payment
    LibrarySnapshot snap;
    snap.categories = seed.categories();
    snap.books = seed.books();
    snap.copies = seed.copies();
    snap.readers = seed.readers();
    snap.loans = seed.loans();
    for (Loan& l : snap.loans) {
        if (l.id == lLegacy) {
            l.fineApplicable = false;
        }
    }
    int maxLoanId = 0;
    for (const Loan& l : snap.loans) {
        if (l.id > maxLoanId) maxLoanId = l.id;
    }
    Loan histOverdue1;
    histOverdue1.id = ++maxLoanId;
    histOverdue1.readerId = rLimit;
    histOverdue1.copyId = c3b;
    histOverdue1.borrowedOn = makeDate(2026, 1, 1);
    histOverdue1.dueOn = makeDate(2026, 1, 31);
    histOverdue1.returnedOn = makeDate(2026, 2, 2);  // +2d = 20c
    histOverdue1.fineApplicable = true;
    Loan histOverdue2;
    histOverdue2.id = ++maxLoanId;
    histOverdue2.readerId = rLimit;
    histOverdue2.copyId = c1b;
    histOverdue2.borrowedOn = makeDate(2026, 1, 1);
    histOverdue2.dueOn = makeDate(2026, 1, 31);
    histOverdue2.returnedOn = makeDate(2026, 2, 4);  // +4d = 40c
    histOverdue2.fineApplicable = true;
    snap.loans.push_back(histOverdue1);
    snap.loans.push_back(histOverdue2);
    PaymentRecord futurePay;
    futurePay.id = 1;
    futurePay.readerId = rFuturePay;
    futurePay.paidOn = makeDate(2026, 12, 25);
    futurePay.totalCents = 100;
    futurePay.allocations.push_back(PaymentAllocation{lFuture, 100});
    snap.payments.push_back(futurePay);

    std::string err;
    check(seed.restoreFromSnapshot(snap, err), "restore snapshot: " + err);
    check(storage::save_library(dataPath, seed, err), "save seed library: " + err);

    std::mutex clockMutex;
    date_util::Date mockToday = makeDate(2026, 1, 31);
    auto getToday = [&]() {
        std::lock_guard<std::mutex> lk(clockMutex);
        return mockToday;
    };
    auto setToday = [&](const date_util::Date& d) {
        std::lock_guard<std::mutex> lk(clockMutex);
        mockToday = d;
    };

    web::LibraryRepository repo(dataPath, getToday);
    web::BookQueryService bookSvc(repo);
    web::ReaderService readerSvc(repo);
    web::CirculationService circSvc(repo);
    web::FineService fineSvc(repo);

    // 3. dueOn (2026-01-31) vs dueOn+1 (2026-02-01) & 10 cents/day boundary
    {
        setToday(makeDate(2026, 1, 31));
        const auto d0 = fineSvc.getReaderFines(rBoundary);
        check(d0.statusCode == 200, "on dueOn returns 200");
        check(contains(d0.body, "\"totalUnpaidCents\":\"0\""), "on dueOn unpaid=0");
        check(contains(d0.body, "\"fineStatus\":\"NoFine\""), "on dueOn NoFine");

        setToday(makeDate(2026, 2, 1));
        const auto d1 = fineSvc.getReaderFines(rBoundary);
        check(d1.statusCode == 200, "day after dueOn returns 200");
        check(contains(d1.body, "\"totalUnpaidCents\":\"10\""), "day after dueOn unpaid=10");
        check(contains(d1.body, "\"fineStatus\":\"AccruingUnpaid\""), "day after dueOn AccruingUnpaid");
        check(contains(d1.body, "\"overdueDays\":1"), "day after dueOn overdueDays=1");
    }

    // 4. Pay-before-return vs accruing next day, and InvalidDate when clock < futurePay
    {
        setToday(makeDate(2026, 2, 3));  // 3 days overdue -> 30 cents
        const auto ovInvalid = fineSvc.getUnpaidOverview();
        check(ovInvalid.statusCode == 200 &&
                  contains(ovInvalid.body, "\"evaluationValid\":false") &&
                  contains(ovInvalid.body, "\"calculationStatus\":\"InvalidDate\"") &&
                  contains(ovInvalid.body, "\"totalUnpaidCents\":null"),
              "overview detects global InvalidDate due to future payment");

        const auto futDetail = fineSvc.getReaderFines(rFuturePay);
        check(futDetail.statusCode == 200 &&
                  contains(futDetail.body, "\"evaluationValid\":false") &&
                  contains(futDetail.body, "\"name\":\"未来缴费孙\"") &&
                  contains(futDetail.body, "\"canSettle\":false"),
              "InvalidDate reader preserves identity and disables settle");

        web::SettleFinesInput futSettle{rFuturePay, makeDate(2026, 2, 3), 10};
        check(fineSvc.settleReaderFines(futSettle).statusCode == 409,
              "settle on InvalidDate reader rejected 409");

        // Pay-before-return on rBoundary (30 cents on 2026-02-03)
        const auto payBefore = fineSvc.settleReaderFines(
            web::SettleFinesInput{rBoundary, makeDate(2026, 2, 3), 30});
        check(payBefore.statusCode == 201, "pay-before-return 201");
        check(contains(payBefore.body, "\"paidOn\":\"2026-02-03\""), "paidOn=2026-02-03");
        check(contains(payBefore.body, "\"totalCents\":\"30\""), "totalCents=30");
        check(contains(payBefore.body, "\"status\":\"HasOverdue\""),
              "after pay-before-return eligibility remains HasOverdue");
        check(contains(payBefore.body, "\"totalUnpaidCents\":\"0\""), "totalUnpaidCents now 0");

        // Advance 1 day -> accrues 10 cents again while still unreturned
        setToday(makeDate(2026, 2, 4));
        const auto nextDay = fineSvc.getReaderFines(rBoundary);
        check(nextDay.statusCode == 200 &&
                  contains(nextDay.body, "\"totalAccruedCents\":\"40\"") &&
                  contains(nextDay.body, "\"totalPaidCents\":\"30\"") &&
                  contains(nextDay.body, "\"totalUnpaidCents\":\"10\"") &&
                  contains(nextDay.body, "\"status\":\"HasOverdueAndUnpaidFine\""),
              "next day accrues 10 cents on still-active overdue loan");
    }

    // 5. Exempt legacy vs ReturnedUnpaid, same-day & cross-midnight StaleConfirmation, and 0 balance NoUnpaidFine
    {
        setToday(makeDate(2026, 2, 10));
        const auto legDet = fineSvc.getReaderFines(rLegacyAndRet);
        check(legDet.statusCode == 200, "rLegacyAndRet detail 200");
        check(contains(legDet.body, "\"fineStatus\":\"ExemptLegacy\""), "legacy loan marked ExemptLegacy");
        check(contains(legDet.body, "\"fineStatus\":\"ReturnedUnpaid\""), "normal returned loan marked ReturnedUnpaid");
        check(contains(legDet.body, "\"totalUnpaidCents\":\"50\""), "legacy=0 + normal=50");

        // Wrong amount same day -> StaleConfirmation
        const auto wrongAmt = fineSvc.settleReaderFines(
            web::SettleFinesInput{rLegacyAndRet, makeDate(2026, 2, 10), 20});
        check(wrongAmt.statusCode == 409 && contains(wrongAmt.body, "StaleConfirmation"),
              "wrong expectedTotalUnpaidCents -> 409 StaleConfirmation");

        // Cross-midnight StaleConfirmation even though loan is returned and unpaid is STILL 50!
        setToday(makeDate(2026, 2, 11));
        const auto staleDate = fineSvc.settleReaderFines(
            web::SettleFinesInput{rLegacyAndRet, makeDate(2026, 2, 10), 50});
        check(staleDate.statusCode == 409 && contains(staleDate.body, "StaleConfirmation"),
              "cross-midnight expectedAsOf mismatch even when unpaid unchanged -> 409 StaleConfirmation");

        // Settle cleanly with matching date & 50 cents -> eligibility becomes Ok!
        const auto okSettle = fineSvc.settleReaderFines(
            web::SettleFinesInput{rLegacyAndRet, makeDate(2026, 2, 11), 50});
        check(okSettle.statusCode == 201 &&
                  contains(okSettle.body, "\"status\":\"Ok\"") &&
                  contains(okSettle.body, "\"totalCents\":\"50\""),
              "settle rLegacyAndRet restores Ok");

        // 0 balance repeat submit -> NoUnpaidFine & does NOT consume nextPaymentId_
        Library beforeZero;
        check(storage::load_library(dataPath, beforeZero).ok, "load before zero settle");
        int maxPidBefore = 0;
        for (const PaymentRecord& p : beforeZero.payments()) {
            if (p.id > maxPidBefore) maxPidBefore = p.id;
        }

        const auto zeroRes = fineSvc.settleReaderFines(
            web::SettleFinesInput{rLegacyAndRet, makeDate(2026, 2, 11), 0});
        check(zeroRes.statusCode == 409 && contains(zeroRes.body, "NoUnpaidFine"),
              "0 balance returns 409 NoUnpaidFine");

        Library afterZero;
        check(storage::load_library(dataPath, afterZero).ok, "load after zero settle");
        check(afterZero.payments().size() == beforeZero.payments().size(),
              "0 balance settle adds no payment record");
    }

    // 6. Two overdue returned loans pay-all + 3 active non-overdue loans -> LimitReached
    //    Also verify paymentId == maxPidBefore + 1 (proving 0-balance attempt consumed NO paymentId)
    {
        Library beforeLim;
        check(storage::load_library(dataPath, beforeLim).ok, "load before lim settle");
        int maxPid = 0;
        for (const PaymentRecord& p : beforeLim.payments()) {
            if (p.id > maxPid) maxPid = p.id;
        }

        setToday(makeDate(2026, 2, 19));
        const auto limBefore = fineSvc.getReaderFines(rLimit);
        check(contains(limBefore.body, "\"totalUnpaidCents\":\"60\""), "rLimit owes 20+40=60");
        check(contains(limBefore.body, "\"status\":\"HasUnpaidFine\""), "rLimit blocked by HasUnpaidFine");

        const auto limSettle = fineSvc.settleReaderFines(
            web::SettleFinesInput{rLimit, makeDate(2026, 2, 19), 60});
        check(limSettle.statusCode == 201, "rLimit settle 60 201");
        check(contains(limSettle.body, "\"paymentId\":" + std::to_string(maxPid + 1)),
              "next paymentId strictly sequential (0-balance consumed no id)");
        check(contains(limSettle.body, "\"status\":\"LimitReached\""),
              "clearing 2 overdue fines with 3 active loans transitions to LimitReached");
    }

    // 7. Multi-thread concurrency:
    //    (a) double settle submit on rConcurrent -> exactly 1 succeeds (201), 1 fails (409)
    //    (b) concurrent return (lConcurReturn) + addCopy (b5) + updateContact (rLimit) -> 0 lost writes!
    {
        setToday(makeDate(2026, 2, 20));
        int settleOk = 0;
        int settleConflict = 0;
        bool retOk = false;
        bool copyOk = false;
        bool rcOk = false;
        std::mutex cntMu;

        auto doSettle = [&]() {
            const auto res = fineSvc.settleReaderFines(
                web::SettleFinesInput{rConcurrent, makeDate(2026, 2, 20), 30});
            std::lock_guard<std::mutex> lk(cntMu);
            if (res.statusCode == 201) ++settleOk;
            else if (res.statusCode == 409) ++settleConflict;
        };
        std::thread t1(doSettle);
        std::thread t2(doSettle);
        std::thread t3([&]() {
            const auto retRes = circSvc.returnLoan(
                web::ReturnLoanInput{lConcurReturn, makeDate(2026, 2, 20), makeDate(2026, 2, 24), 0});
            std::lock_guard<std::mutex> lk(cntMu);
            retOk = (retRes.statusCode == 200);
        });
        std::thread t4([&]() {
            const auto cpRes = bookSvc.createBookCopy(web::CreateCopyInput{b5, "2026-02-20", "三楼并发架"});
            std::lock_guard<std::mutex> lk(cntMu);
            copyOk = (cpRes.statusCode == 201);
        });
        std::thread t5([&]() {
            const auto rcRes = readerSvc.updateReaderContact(
                web::UpdateReaderContactInput{rLimit, "13900019999", "updated@example.com"});
            std::lock_guard<std::mutex> lk(cntMu);
            rcOk = (rcRes.statusCode == 200);
        });
        t1.join();
        t2.join();
        t3.join();
        t4.join();
        t5.join();

        check(settleOk == 1 && settleConflict == 1,
              "double settle submit: exactly 1 succeeds (201) and 1 gets 409");
        check(retOk, "concurrent returnLoan lConcurReturn 200");
        check(copyOk, "concurrent createBookCopy b5 201");
        check(rcOk, "concurrent updateReaderContact 200");

        // Reload disk state cleanly to confirm zero lost writes
        Library disk;
        const auto loadRes = storage::load_library(dataPath, disk);
        check(loadRes.ok, "load disk library after concurrency");

        int conPayments = 0;
        for (const PaymentRecord& p : disk.payments()) {
            if (p.readerId == rConcurrent && p.totalCents == 30) {
                ++conPayments;
            }
        }
        check(conPayments == 1, "disk has exactly 1 payment of 30 cents for rConcurrent");

        const Loan* retPtr = disk.findLoan(lConcurReturn);
        check(retPtr != nullptr && retPtr->returnedOn.has_value(), "disk retains concurrent returnLoan");

        const Reader* updReader = disk.findReader(rLimit);
        check(updReader != nullptr && updReader->phone == "13900019999" &&
                  updReader->email == "updated@example.com",
              "disk retains concurrent updateReaderContact");

        int copyCountB5 = 0;
        for (const BookCopy& c : disk.copies()) {
            if (c.bookId == b5) ++copyCountB5;
        }
        check(copyCountB5 == 4, "disk retains concurrent createBookCopy (4 copies on b5)");

        const auto limAtFeb20 = fineSvc.getReaderFines(rLimit);
        check(limAtFeb20.statusCode == 200 &&
                  contains(limAtFeb20.body, "\"totalUnpaidCents\":\"0\""),
              "settled rLimit remains 0 unpaid on 2026-02-20");

        // Cross-check overview at future date (2026-12-26) when rFuturePay's future payment is not in future!
        setToday(makeDate(2026, 12, 26));
        const auto ovValid = fineSvc.getUnpaidOverview();
        check(ovValid.statusCode == 200 && contains(ovValid.body, "\"evaluationValid\":true"),
              "overview valid once clock >= 2026-12-25");
        check(contains(ovValid.body, "\"readerId\":" + std::to_string(rBoundary)),
              "rBoundary still in unpaid overview due to unreturned loan");
        check(!contains(ovValid.body, "\"readerId\":" + std::to_string(rLegacyAndRet)),
              "settled & all-returned rLegacyAndRet excluded from unpaid overview");
    }

    std::filesystem::remove_all(tempDir, ec);
    if (gFailures > 0) {
        std::cerr << gFailures << " of " << gChecks << " fine service checks FAILED.\n";
        return 1;
    }
    std::cout << "ALL PHASE 12G FINE SERVICE C++ CHECKS PASSED (" << gChecks << " assertions)\n";
    return 0;
}
