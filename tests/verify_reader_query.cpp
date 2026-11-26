#include <cassert>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <string>
#include <thread>
#include <vector>

#include "model/library.h"
#include "query/reader_query.h"
#include "storage/library_store.h"
#include "util/date.h"
#include "web/book_query_service.h"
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

}  // namespace

int main() {
    const std::filesystem::path tempDir =
        std::filesystem::temp_directory_path() / "lib_p12e_reader_query_verify";
    std::error_code ec;
    std::filesystem::remove_all(tempDir, ec);
    std::filesystem::create_directories(tempDir, ec);
    const std::filesystem::path dataPath = tempDir / "library.txt";

    // 构建包含：
    // #1 正常可借读者（有邮箱、无未还）
    // #2 旧缺手机号读者（有 legacyContact，借阅上限 3 册满）
    // #3 逾期未还且有历史缴费记录的读者（用于验证资格一致与早于事件日返回 InvalidDate）
    Library lib;
    int catId = 0;
    check(lib.addCategory("测试分类_科学", &catId) == AddCategoryStatus::Ok, "addCategory");
    int book1 = 0, book2 = 0, book3 = 0, book4 = 0;
    check(lib.addBook("书A", "作者A", "978-1", catId, &book1) == AddBookStatus::Ok, "addBook 1");
    check(lib.addBook("书B", "作者B", "978-2", catId, &book2) == AddBookStatus::Ok, "addBook 2");
    check(lib.addBook("书C", "作者C", "978-3", catId, &book3) == AddBookStatus::Ok, "addBook 3");
    check(lib.addBook("书D", "作者D", "978-4", catId, &book4) == AddBookStatus::Ok, "addBook 4");

    int copy1 = 0, copy2 = 0, copy3 = 0, copy4 = 0, copy5 = 0;
    check(lib.addCopy(book1, &copy1) == AddCopyStatus::Ok, "addCopy 1");
    check(lib.addCopy(book2, &copy2) == AddCopyStatus::Ok, "addCopy 2");
    check(lib.addCopy(book3, &copy3) == AddCopyStatus::Ok, "addCopy 3");
    check(lib.addCopy(book4, &copy4) == AddCopyStatus::Ok, "addCopy 4");
    check(lib.addCopy(book4, &copy5) == AddCopyStatus::Ok, "addCopy 5");

    int r1 = 0, r2 = 0, r3 = 0;
    check(lib.addReader("Alice 王", "13800000001", "alice@example.com", &r1) == AddReaderStatus::Ok, "addReader 1");
    check(lib.addReader("旧读者乙", "13800000002", "", &r2) == AddReaderStatus::Ok, "addReader 2");
    check(lib.addReader("逾期丙", "13800000003", "bing@example.com", &r3) == AddReaderStatus::Ok, "addReader 3");

    // 经快照给 r2 构造旧缺手机 + legacyContact
    LibrarySnapshot snap;
    snap.categories = lib.categories();
    snap.books = lib.books();
    snap.copies = lib.copies();
    snap.readers = lib.readers();
    snap.readers[1].phone.clear();
    snap.readers[1].legacyContact = "WX: old_reader_2";
    std::string restoreErr;
    check(lib.restoreFromSnapshot(snap, restoreErr), "restore snapshot for legacy reader: " + restoreErr);

    const date_util::Date dBorrow = makeDate(2026, 10, 1);
    const date_util::Date dToday = makeDate(2026, 11, 20);
    int loan1 = 0, loan2 = 0, loan3 = 0, loan4 = 0, loan5 = 0;
    check(lib.borrowBook(r2, copy1, makeDate(2026, 11, 1), &loan1) == BorrowLoanStatus::Ok, "r2 borrow 1");
    check(lib.borrowBook(r2, copy2, makeDate(2026, 11, 2), &loan2) == BorrowLoanStatus::Ok, "r2 borrow 2");
    check(lib.borrowBook(r2, copy3, makeDate(2026, 11, 3), &loan3) == BorrowLoanStatus::Ok, "r2 borrow 3");

    // r3 于 2026-10-01 借 copy4（11-10 归还并 11-12 缴清），10-15 先借 copy5（11-14 到期，至 11-20 逾期且产生新欠费）
    check(lib.borrowBook(r3, copy4, dBorrow, &loan4) == BorrowLoanStatus::Ok, "r3 borrow 4");
    check(lib.borrowBook(r3, copy5, makeDate(2026, 10, 15), &loan5) == BorrowLoanStatus::Ok, "r3 borrow 5 overdue");
    check(lib.returnBook(loan4, makeDate(2026, 11, 10)) == ReturnLoanStatus::Ok, "r3 return 4");
    PaymentRecord pay;
    check(lib.settleAllReaderFines(r3, makeDate(2026, 11, 12), &pay) == SettleFinesStatus::Ok, "r3 settle");

    // 1. 与 Library::borrowEligibility 结果严格一致
    for (int id : {r1, r2, r3}) {
        const BorrowEligibility coreElig = lib.borrowEligibility(id, dToday);
        const query::ReaderDetailResult dtoDetail = query::get_reader_detail(lib, id, dToday);
        check(dtoDetail.status == query::ReaderQueryStatus::Ok, "detail ok");
        check(dtoDetail.reader.eligibility.evaluationValid, "eval valid at 2026-11-20");
        check(dtoDetail.reader.eligibility.status == coreElig.status, "status matches core");
        check(dtoDetail.reader.eligibility.activeCount == coreElig.activeCount, "activeCount matches core");
        check(dtoDetail.reader.eligibility.overdueCount == coreElig.overdueCount, "overdueCount matches core");
        check(dtoDetail.reader.eligibility.unpaidFineCents == coreElig.unpaidFineCents, "unpaidFineCents matches core");
        check(dtoDetail.reader.eligibility.canBorrow == coreElig.canBorrow, "canBorrow matches core");
    }

    // 2. 检索、大小写忽略、正整数精确查找与筛选（不改原库）
    const query::ReaderListResult allRes = query::list_readers(lib, "", query::ReaderFilter::All, dToday);
    check(allRes.totalReaders == 3 && allRes.matchedCount == 3, "all count");
    const query::ReaderListResult missPhoneRes =
        query::list_readers(lib, "", query::ReaderFilter::MissingPhone, dToday);
    check(missPhoneRes.totalReaders == 3 && missPhoneRes.matchedCount == 1 &&
              missPhoneRes.items[0].id == r2,
          "missingPhone filter keeps totalReaders=3");
    const query::ReaderListResult restrictedRes =
        query::list_readers(lib, "", query::ReaderFilter::Restricted, dToday);
    check(restrictedRes.matchedCount == 2 &&
              restrictedRes.items[0].id == r2 &&
              restrictedRes.items[1].id == r3,
          "restricted filter hits LimitReached + HasOverdueAndUnpaidFine");
    const query::ReaderListResult aliceCi =
        query::list_readers(lib, "  alice\u3000", query::ReaderFilter::All, dToday);
    check(aliceCi.matchedCount == 1 && aliceCi.items[0].id == r1, "ASCII case-insensitive search");
    const query::ReaderListResult byId =
        query::list_readers(lib, " 2 ", query::ReaderFilter::All, dToday);
    check(byId.matchedCount == 1 && byId.items[0].id == r2, "positive integer exact lookup");

    // 3. 查询日期早于 r3 的缴费日 (2026-11-12)：返回 InvalidDate，绝不伪装成 0 欠费／可借，
    // 且通过 ReaderService 更新联系方式依然成功（200 OK）！
    std::string saveErr;
    check(storage::save_library(dataPath, lib, saveErr), "save initial fixture: " + saveErr);
    const date_util::Date dEarly = makeDate(2026, 11, 5);
    const query::ReaderDetailResult earlyDetail = query::get_reader_detail(lib, r3, dEarly);
    check(!earlyDetail.reader.eligibility.evaluationValid, "early date marks evaluationValid=false");
    check(earlyDetail.reader.eligibility.status == BorrowEligibilityStatus::InvalidDate, "early date marks InvalidDate");
    check(!earlyDetail.reader.eligibility.canBorrow, "early date must not allow borrow");

    web::LibraryRepository repo(dataPath);
    web::BookQueryService bookService(repo);
    web::ReaderService readerService(repo);

    // 用测试级 asOfOverride = dEarly 执行更新 r3 联系方式，仍必须成功返回 200 并携带 InvalidDate 状态
    const web::HttpQueryResult updateEarly = readerService.updateReaderContact(
        web::UpdateReaderContactInput{r3, "13911112222", "bing_new@example.com"},
        dEarly);
    check(updateEarly.statusCode == 200, "contact update succeeds even when eligibility is InvalidDate");
    check(updateEarly.body.find("\"changed\":true") != std::string::npos, "update changed=true");
    check(updateEarly.body.find("\"evaluationValid\":false") != std::string::npos, "update response keeps InvalidDate");
    check(updateEarly.body.find("\"unpaidFineCents\":null") != std::string::npos, "InvalidDate hides unpaidFineCents as null");

    // 查询本身不会改写磁盘上的 r3 借阅或缴费记录
    Library reloadedAfterUpdate;
    check(storage::load_library(dataPath, reloadedAfterUpdate).ok, "reload after update");
    check(reloadedAfterUpdate.payments().size() == 1, "payments preserved");
    check(reloadedAfterUpdate.loans().size() == 5, "loans preserved");
    check(reloadedAfterUpdate.borrowEligibility(r3, dToday).status ==
              BorrowEligibilityStatus::HasOverdueAndUnpaidFine,
          "eligibility preserved accurately after contact update");

    // 4. 同一 LibraryRepository 下跨模块并发读写测试（读者创建 + 新增书籍 + 新增馆藏）
    std::vector<web::HttpQueryResult> concResults(4);
    std::thread t1([&]() {
        concResults[0] = readerService.createReader(
            web::CreateReaderInput{"并发读者甲", "13700001111", ""}, dToday);
    });
    std::thread t2([&]() {
        concResults[1] = bookService.createBook(
            web::CreateBookInput{"并发新书", "并发作者", "978-conc-99", catId, false});
    });
    std::thread t3([&]() {
        concResults[2] = bookService.createBookCopy(
            web::CreateCopyInput{book1, "2026-11-20", "并发书架"});
    });
    std::thread t4([&]() {
        concResults[3] = readerService.listReaders("", query::ReaderFilter::All, dToday);
    });
    t1.join();
    t2.join();
    t3.join();
    t4.join();
    check(concResults[0].statusCode == 201, "concurrent createReader 201");
    check(concResults[1].statusCode == 201, "concurrent createBook 201");
    check(concResults[2].statusCode == 201, "concurrent createCopy 201");
    check(concResults[3].statusCode == 200, "concurrent listReaders 200");

    Library afterConc;
    check(storage::load_library(dataPath, afterConc).ok, "reload after concurrent threads");
    check(afterConc.readers().size() == 4, "concurrent reader retained");
    check(afterConc.books().size() == 5, "concurrent book retained");
    check(afterConc.copies().size() == 6, "concurrent copy retained");

    std::filesystem::remove_all(tempDir, ec);
    std::cout << "CHECKS: " << gChecks << ", FAILURES: " << gFailures << "\n";
    return gFailures == 0 ? 0 : 1;
}
