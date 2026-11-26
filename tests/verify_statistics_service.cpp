#include <filesystem>
#include <fstream>
#include <iostream>
#include <mutex>
#include <string>
#include <vector>

#include "model/library.h"
#include "query/borrowing_statistics.h"
#include "query/statistics_query_json.h"
#include "storage/library_store.h"
#include "util/date.h"
#include "web/circulation_service.h"
#include "web/fine_service.h"
#include "web/library_repository.h"
#include "web/statistics_service.h"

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

std::string readFileBytes(const std::filesystem::path& path) {
    std::ifstream in(path, std::ios::binary);
    return std::string((std::istreambuf_iterator<char>(in)),
                       std::istreambuf_iterator<char>());
}

}  // namespace

int main() {
    const std::filesystem::path tempDir =
        std::filesystem::temp_directory_path() / "lib_p12h_statistics_service_verify";
    std::error_code ec;
    std::filesystem::remove_all(tempDir, ec);
    std::filesystem::create_directories(tempDir, ec);
    const std::filesystem::path dataPath = tempDir / "library.txt";

    // 1. Missing / Corrupt / Empty v6 readonly no-mutation
    {
        std::mutex clockMu;
        date_util::Date today = makeDate(2026, 3, 1);
        auto getToday = [&]() {
            std::lock_guard<std::mutex> lk(clockMu);
            return today;
        };
        web::LibraryRepository repo(dataPath, getToday);
        web::StatisticsService statSvc(repo);

        const auto missingRes = statSvc.getStatistics(query::RankingScope::AllTime, false);
        check(missingRes.statusCode == 503 && contains(missingRes.body, "FileNotFound"),
              "missing data file -> 503 FileNotFound");

        {
            std::ofstream corruptOut(dataPath, std::ios::binary | std::ios::trunc);
            corruptOut << "BROKEN_HEADER\nbad\n";
        }
        const std::string corruptBytesBefore = readFileBytes(dataPath);
        const auto corruptRes = statSvc.getStatistics(query::RankingScope::AllTime, false);
        check(corruptRes.statusCode == 503 && contains(corruptRes.body, "InvalidDataFile"),
              "corrupt data file -> 503 InvalidDataFile");
        check(readFileBytes(dataPath) == corruptBytesBefore,
              "corrupt file bytes untouched");

        {
            std::ofstream emptyV6(dataPath, std::ios::binary | std::ios::trunc);
            emptyV6 << "library-data 6\n"
                    << "categories 1\n"
                    << "1 \"未分类\"\n"
                    << "books 0\n"
                    << "copies 0\n"
                    << "readers 0\n"
                    << "loans 0\n"
                    << "end\n";
        }
        const std::string v6BytesBefore = readFileBytes(dataPath);
        const auto emptyRes = statSvc.getStatistics(query::RankingScope::Last30Days, true);
        check(emptyRes.statusCode == 200, "empty v6 -> 200");
        check(contains(emptyRes.body, "\"activeLoanCount\":0") &&
                  contains(emptyRes.body, "\"overdueReaderCount\":0") &&
                  contains(emptyRes.body, "\"matchedBookCount\":0") &&
                  contains(emptyRes.body, "\"totalBorrowCount\":0"),
              "empty v6 emits 0 summary and empty ranking");
        check(readFileBytes(dataPath) == v6BytesBefore,
              "querying v6 never migrates or writes back");

        // InvalidDate check on serializer (must output evaluationValid:false & null numbers)
        ActiveLoansOverview invalidOv;
        invalidOv.status = ActiveLoansOverviewStatus::InvalidDate;
        query::BookBorrowRanking invalidRk;
        invalidRk.status = query::BorrowingStatisticsStatus::InvalidDate;
        invalidRk.scope = query::RankingScope::Last30Days;
        const std::string badDateJson = query::json::serializeStatisticsSnapshot(
            date_util::Date{0, 0, 0}, invalidOv, invalidRk, true);
        check(contains(badDateJson, "\"evaluationValid\":false") &&
                  contains(badDateJson, "\"activeLoanCount\":null") &&
                  contains(badDateJson, "\"matchedBookCount\":null") &&
                  contains(badDateJson, "\"totalBorrowCount\":null"),
              "InvalidDate marks sections invalid with null numbers");
    }

    // 2. Comprehensive core口径 fixture:
    //    - 4 books: b1 (2 copies, borrowed 3 times -> tie-broken or ranked #1),
    //               b2 (2 copies, borrowed 2 times),
    //               b3 (1 copy, borrowed 2 times -> same count as b2, ordered after b2 by bookId!),
    //               b4 (1 copy, 0 borrows -> excluded from ranking!)
    //    - 3 readers:
    //      rA (missing phone + legacyContact): 2 overdue active loans + 1 returned loan
    //      rB (normal phone): 1 active loan due TODAY (2026-03-01 -> 0 days remaining, not overdue on 2026-03-01, overdue on 2026-03-02)
    //      rC (normal phone): 1 returned overdue loan (owed unpaid fine, NO active loans -> NOT in overdueContacts!)
    Library seed;
    int catId = 0;
    check(seed.addCategory("统计测试", &catId) == AddCategoryStatus::Ok, "addCategory");
    int b1 = 0, b2 = 0, b3 = 0, b4 = 0;
    check(seed.addBook("榜首书籍", "Author One", "978-7-500-00001-1", catId, &b1) == AddBookStatus::Ok, "b1");
    check(seed.addBook("并列前一", "Author Two", "978-7-500-00002-2", catId, &b2) == AddBookStatus::Ok, "b2");
    check(seed.addBook("并列后二", "Author Three", "978-7-500-00003-3", catId, &b3) == AddBookStatus::Ok, "b3");
    check(seed.addBook("零借阅书", "Author Four", "978-7-500-00004-4", catId, &b4) == AddBookStatus::Ok, "b4");

    int c1a = 0, c1b = 0, c2a = 0, c2b = 0, c3 = 0, c4 = 0;
    check(seed.addCopy(b1, &c1a) == AddCopyStatus::Ok, "c1a");
    check(seed.addCopy(b1, &c1b) == AddCopyStatus::Ok, "c1b");
    check(seed.addCopy(b2, &c2a) == AddCopyStatus::Ok, "c2a");
    check(seed.addCopy(b2, &c2b) == AddCopyStatus::Ok, "c2b");
    check(seed.addCopy(b3, &c3) == AddCopyStatus::Ok, "c3");
    check(seed.addCopy(b4, &c4) == AddCopyStatus::Ok, "c4");

    int rA = 0, rB = 0, rC = 0, rFuture = 0;
    check(seed.addReader("旧资料逾期甲", "13800020001", "", &rA) == AddReaderStatus::Ok, "rA");
    check(seed.addReader("边界当日乙", "13800020002", "b@example.com", &rB) == AddReaderStatus::Ok, "rB");
    check(seed.addReader("已还欠费丙", "13800020003", "", &rC) == AddReaderStatus::Ok, "rC");
    check(seed.addReader("未来借阅丁", "13800020004", "", &rFuture) == AddReaderStatus::Ok, "rFuture");

    // b1: loan 1 on c1a (2026-01-01 -> returned 2026-01-10 -> old, outside 30d window of 2026-03-01!)
    //     loan 2 on c1b (2026-01-31 -> active, due 2026-03-02; exact 30d start boundary of 2026-03-01 is 2026-01-31 -> NOT wait: 2026-03-01 - 29 = 2026-01-31! Yes! Jan 31 + 29d = Mar 1 in non-leap year 2026!)
    //     loan 3 on c1a (2026-03-01 -> on asOf = 2026-03-01, due 2026-03-31 -> wait failed borrow test too!)
    int l1 = 0, l2 = 0, l3 = 0, l4 = 0, l5 = 0, l6 = 0, l7 = 0, lFuture = 0;
    // Borrow/return b1 historical (outside 30d): 2026-01-01 -> 2026-01-10 by rB
    check(seed.borrowBook(rB, c1a, makeDate(2026, 1, 1), &l1) == BorrowLoanStatus::Ok, "l1");
    check(seed.returnBook(l1, makeDate(2026, 1, 10)) == ReturnLoanStatus::Ok, "ret l1");

    // rA 2 active overdue loans (on 2026-03-01):
    //   - l2 on b1 (c1b): borrowed 2026-01-25 -> due 2026-02-24 (+5d overdue on 2026-03-01) [outside Last30Days since 2026-01-25 < 2026-01-31]
    //   - l3 on b2 (c2a): borrowed 2026-01-20 -> due 2026-02-19 (+10d overdue on 2026-03-01)
    check(seed.borrowBook(rA, c1b, makeDate(2026, 1, 25), &l2) == BorrowLoanStatus::Ok, "l2");
    check(seed.borrowBook(rA, c2a, makeDate(2026, 1, 20), &l3) == BorrowLoanStatus::Ok, "l3");
    // Renew must not be blocked/used here, check a failed borrow on already-borrowed c1b:
    check(seed.borrowBook(rB, c1b, makeDate(2026, 2, 1)) != BorrowLoanStatus::Ok, "failed borrow ignored");

    // rC borrows b3 (c3) on 2026-01-15 -> due 2026-02-14 -> returned late 2026-02-20 (+6d = 60 cents unpaid)
    check(seed.borrowBook(rC, c3, makeDate(2026, 1, 15), &l4) == BorrowLoanStatus::Ok, "l4");
    check(seed.returnBook(l4, makeDate(2026, 2, 20)) == ReturnLoanStatus::Ok, "ret l4 late");

    // rB boundary loans within 30d of 2026-03-01 (rangeStart = 2026-01-31):
    //   - l5 on b1 (c1a): borrowed 2026-01-31 -> due 2026-03-02 (+1d remaining on 2026-03-01), returned NEVER? No, keep active! Wait: renew 1 time on 2026-02-20 -> new due 2026-04-01! Verify renewal does NOT add borrowCount!
    check(seed.borrowBook(rB, c1a, makeDate(2026, 1, 31), &l5) == BorrowLoanStatus::Ok, "l5 boundary Jan 31");
    check(seed.renewLoan(l5, makeDate(2026, 2, 20)) == RenewalEligibilityStatus::Ok, "renew l5 no count add");

    //   - l6 on b2 (c2b): borrowed 2026-01-30 (due 2026-03-01! 1 day BEFORE 30d window on 2026-03-01!)
    check(seed.borrowBook(rB, c2b, makeDate(2026, 1, 30), &l6) == BorrowLoanStatus::Ok, "l6 boundary Jan 30 + due Mar 1");

    //   - l7 on b3 (c3): borrowed 2026-03-01 -> due 2026-03-31 -> returned 2026-03-01 (counted in AllTime and Last30Days on 2026-03-01!)
    check(seed.borrowBook(rB, c3, makeDate(2026, 3, 1), &l7) == BorrowLoanStatus::Ok, "l7 Mar 1");
    check(seed.returnBook(l7, makeDate(2026, 3, 1)) == ReturnLoanStatus::Ok, "ret l7 same day");

    //   - future loan on b4 (2026-03-10 -> outside both 2026-03-01 and 2026-03-02!)
    int tmpB = 0;
    check(seed.borrowBook(rFuture, c4, makeDate(2026, 3, 10), &tmpB) == BorrowLoanStatus::Ok, "future b4 borrow");
    check(seed.returnBook(tmpB, makeDate(2026, 3, 11)) == ReturnLoanStatus::Ok, "future b4 return");
    (void)lFuture;

    // Patch rA into a legacy missing-phone reader with legacyContact
    LibrarySnapshot snap;
    snap.categories = seed.categories();
    snap.books = seed.books();
    snap.copies = seed.copies();
    snap.readers = seed.readers();
    snap.loans = seed.loans();
    for (Reader& rd : snap.readers) {
        if (rd.id == rA) {
            rd.phone.clear();
            rd.legacyContact = "微信: old_ra_legacy";
        }
    }
    std::string err;
    check(seed.restoreFromSnapshot(snap, err), "restore snapshot: " + err);
    check(storage::save_library(dataPath, seed, err), "save seed: " + err);

    std::mutex clockMu;
    date_util::Date today = makeDate(2026, 3, 1);
    auto getToday = [&]() {
        std::lock_guard<std::mutex> lk(clockMu);
        return today;
    };
    auto setToday = [&](const date_util::Date& d) {
        std::lock_guard<std::mutex> lk(clockMu);
        today = d;
    };

    web::LibraryRepository repo(dataPath, getToday);
    web::StatisticsService statSvc(repo);
    web::FineService fineSvc(repo);
    web::CirculationService circSvc(repo);

    // 2a) On 2026-03-01:
    //     Active loans: rA holds l2 (overdue) + l3 (overdue); rB holds l5 (due 2026-04-01) + l6 (due 2026-03-01 -> daysDelta=0, NOT overdue!)
    //     Total active = 4 loans, 2 readers; overdue = 2 loans, 1 reader (rA); rC (returned late, unpaid) NOT in active/overdue!
    {
        const auto allRes = statSvc.getStatistics(query::RankingScope::AllTime, false);
        check(allRes.statusCode == 200, "allTime overdueOnly=0 -> 200");
        check(contains(allRes.body, "\"activeLoanCount\":4"), "activeLoanCount=4");
        check(contains(allRes.body, "\"activeReaderCount\":2"), "activeReaderCount=2");
        check(contains(allRes.body, "\"overdueLoanCount\":2"), "overdueLoanCount=2");
        check(contains(allRes.body, "\"overdueReaderCount\":1"), "overdueReaderCount=1");
        check(contains(allRes.body, "\"matchedCount\":4"), "all active items=4");
        check(contains(allRes.body, "\"legacyContact\":\"微信: old_ra_legacy\""),
              "overdueContacts includes rA legacyContact");
        check(!contains(allRes.body, "\"readerId\":" + std::to_string(rC)),
              "returned unpaid rC excluded from overdueContacts & activeOverview");

        // AllTime ranking on 2026-03-01:
        // b1: 3 borrows (l1, l2, l5; renewal did NOT add!), b2: 2 (l3, l6), b3: 2 (l4, l7), b4: 0 (future borrow excluded!)
        check(contains(allRes.body, "\"matchedBookCount\":3"), "AllTime matchedBookCount=3 (b4=0 excluded)");
        check(contains(allRes.body, "\"totalBorrowCount\":7"), "AllTime totalBorrowCount=7 (3+2+2)");
        const auto rkPos = allRes.body.find("\"ranking\":");
        check(rkPos != std::string::npos, "has ranking key");
        const auto posB1 = allRes.body.find("\"bookId\":" + std::to_string(b1), rkPos);
        const auto posB2 = allRes.body.find("\"bookId\":" + std::to_string(b2), rkPos);
        const auto posB3 = allRes.body.find("\"bookId\":" + std::to_string(b3), rkPos);
        check(posB1 != std::string::npos && posB2 != std::string::npos && posB3 != std::string::npos &&
                  posB1 < posB2 && posB2 < posB3,
              "ranking ordered by borrowCount desc then bookId asc (b1 > b2 > b3)");
        check(!contains(allRes.body, "\"title\":\"零借阅书\""), "0-borrow book not in ranking");

        // overdueOnly=true MUST preserve the exact 4 summary KPIs!
        const auto onlyRes = statSvc.getStatistics(query::RankingScope::Last30Days, true);
        check(onlyRes.statusCode == 200, "last30Days overdueOnly=1 -> 200");
        check(contains(onlyRes.body, "\"activeLoanCount\":4") &&
                  contains(onlyRes.body, "\"activeReaderCount\":2") &&
                  contains(onlyRes.body, "\"overdueLoanCount\":2") &&
                  contains(onlyRes.body, "\"overdueReaderCount\":1") &&
                  contains(onlyRes.body, "\"matchedCount\":2"),
              "overdueOnly=1 preserves 4 full summary counts and narrows items to 2");

        // Sort order of overdueContacts & items: l3 (due 2026-02-19) before l2 (due 2026-02-24)
        const auto posL3 = onlyRes.body.find("\"loanId\":" + std::to_string(l3));
        const auto posL2 = onlyRes.body.find("\"loanId\":" + std::to_string(l2));
        check(posL3 != std::string::npos && posL2 != std::string::npos && posL3 < posL2,
              "activeOverview items ordered by dueOn asc");

        // Last30Days on 2026-03-01: rangeStart = 2026-01-31, rangeEnd = 2026-03-01
        // Includes ONLY l5 (b1 on Jan 31) and l7 (b3 on Mar 1); excludes l6 (Jan 30)!
        check(contains(onlyRes.body, "\"rangeStart\":\"2026-01-31\""), "30d rangeStart=2026-01-31");
        check(contains(onlyRes.body, "\"rangeEnd\":\"2026-03-01\""), "30d rangeEnd=2026-03-01");
        check(contains(onlyRes.body, "\"matchedBookCount\":2"), "30d matchedBookCount=2 (b1, b3)");
        check(contains(onlyRes.body, "\"totalBorrowCount\":2"), "30d totalBorrowCount=2");
    }

    // 2b) Advance 1 day to 2026-03-02 -> l6 (due 2026-03-01) flips to overdue (+1d)!
    //     Pay all fines for rA BEFORE returning l2/l3 -> rA MUST STILL appear in overdueContacts & overdueLoanCount!
    {
        setToday(makeDate(2026, 3, 2));
        const auto day2BeforePay = statSvc.getStatistics(query::RankingScope::AllTime, true);
        check(contains(day2BeforePay.body, "\"overdueLoanCount\":3") &&
                  contains(day2BeforePay.body, "\"overdueReaderCount\":2"),
              "dueOn+1 (2026-03-02) flips l6 & rB into overdue");

        const auto detA = fineSvc.getReaderFines(rA);
        check(detA.statusCode == 200, "getReaderFines rA 200");
        // l2: due Feb 24 -> 6d (60c); l3: due Feb 19 -> 11d (110c) => 170c
        check(contains(detA.body, "\"totalUnpaidCents\":\"170\""), "rA owes 170c on Mar 2");

        const auto payA = fineSvc.settleReaderFines(web::SettleFinesInput{rA, makeDate(2026, 3, 2), 170});
        check(payA.statusCode == 201, "payA 201");

        const auto afterPayA = statSvc.getStatistics(query::RankingScope::AllTime, true);
        check(contains(afterPayA.body, "\"overdueReaderCount\":2") &&
                  contains(afterPayA.body, "\"readerId\":" + std::to_string(rA)),
              "paying fines before returning MUST NOT remove rA from overdueContacts");

        // Now return l6 (was due Mar 1 -> overdue) -> ranking stays unchanged, active & overdue decrease!
        const auto retL6 = circSvc.returnLoan(web::ReturnLoanInput{l6, makeDate(2026, 3, 2), makeDate(2026, 3, 1), 0});
        check(retL6.statusCode == 200, "return l6 200");
        const auto afterRetL6 = statSvc.getStatistics(query::RankingScope::AllTime, false);
        check(contains(afterRetL6.body, "\"activeLoanCount\":3") &&
                  contains(afterRetL6.body, "\"overdueLoanCount\":2") &&
                  contains(afterRetL6.body, "\"overdueReaderCount\":1") &&
                  contains(afterRetL6.body, "\"totalBorrowCount\":7"),
              "returning l6 decrements active/overdue and keeps ranking borrowCount=7");
    }

    // 2c) Gregorian year 0001 lower-bound clamp on Last30Days (asOf = 0001-01-10 -> rangeStart = 0001-01-01)
    {
        setToday(makeDate(1, 1, 10));
        const auto ancientRk = query::build_book_borrow_ranking(seed, makeDate(1, 1, 10), query::RankingScope::Last30Days);
        check(ancientRk.status == query::BorrowingStatisticsStatus::Ok &&
                  ancientRk.rangeStart.has_value() &&
                  date_util::format(*ancientRk.rangeStart) == "0001-01-01",
              "0001-01-10 Last30Days rangeStart clamps at 0001-01-01");
    }

    std::filesystem::remove_all(tempDir, ec);
    if (gFailures > 0) {
        std::cerr << gFailures << " of " << gChecks << " statistics service checks FAILED.\n";
        return 1;
    }
    std::cout << "ALL PHASE 12H STATISTICS SERVICE C++ CHECKS PASSED (" << gChecks << " assertions)\n";
    return 0;
}
