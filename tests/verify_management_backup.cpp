#include <cassert>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <sstream>
#include <string>
#include <thread>
#include <vector>

#include "model/library.h"
#include "query/book_catalog.h"
#include "query/fine_summary.h"
#include "query/history_query.h"
#include "query/history_query_json.h"
#include "query/loan_query.h"
#include "query/reader_query.h"
#include "storage/library_store.h"
#include "util/date.h"
#include "util/sha256.h"
#include "web/backup_service.h"
#include "web/book_query_service.h"
#include "web/circulation_service.h"
#include "web/fine_service.h"
#include "web/library_repository.h"
#include "web/management_service.h"
#include "web/reader_service.h"

namespace {

int gChecks = 0;

void check(bool condition, const char* msg) {
    ++gChecks;
    if (!condition) {
        std::cerr << "FAILED check #" << gChecks << ": " << msg << "\n";
        std::exit(1);
    }
}

std::string readTextFile(const std::filesystem::path& p) {
    std::ifstream in(p, std::ios::binary);
    std::ostringstream ss;
    ss << in.rdbuf();
    return ss.str();
}

void writeTextFile(const std::filesystem::path& p, const std::string& content) {
    std::filesystem::create_directories(p.parent_path());
    std::ofstream out(p, std::ios::binary | std::ios::trunc);
    out.write(content.data(), static_cast<std::streamsize>(content.size()));
    out.close();
}

std::string jsonStringValue(const std::string& json, const std::string& key) {
    const std::string pattern = "\"" + key + "\":\"";
    const std::size_t pos = json.find(pattern);
    if (pos == std::string::npos) {
        return "";
    }
    const std::size_t start = pos + pattern.size();
    const std::size_t end = json.find('"', start);
    if (end == std::string::npos) {
        return "";
    }
    return json.substr(start, end - start);
}

void testDisabledReaderAndWithdrawnCopyRules() {
    Library lib;
    int bookId = 0;
    int c1 = 0;
    int c2 = 0;
    int rId = 0;
    check(lib.addBook("书A", "作者A", "978-7-001", 2, &bookId) == AddBookStatus::Ok,
          "addBook");
    check(lib.addCopy(bookId, date_util::Date{2026, 1, 1}, "A-1", &c1) ==
              AddCopyStatus::Ok,
          "addCopy 1");
    check(lib.addCopy(bookId, date_util::Date{2026, 1, 2}, "A-2", &c2) ==
              AddCopyStatus::Ok,
          "addCopy 2");
    check(lib.addReader("读者甲", "13800001111", "jia@example.com", &rId) ==
              AddReaderStatus::Ok,
          "addReader");

    const date_util::Date dBorrow{2026, 10, 1};
    int loanId = 0;
    check(lib.borrowBook(rId, c1, dBorrow, &loanId) == BorrowLoanStatus::Ok,
          "borrow c1");

    // 借出中的副本拒绝下架，另一在架副本可下架
    bool changed = false;
    check(lib.setCopyWithdrawn(c1, true, &changed) ==
              SetCopyWithdrawnStatus::CopyOnLoan,
          "reject withdrawing loaned copy");
    check(!changed, "no change on rejected withdraw");
    check(lib.setCopyWithdrawn(c2, true, &changed) == SetCopyWithdrawnStatus::Ok &&
              changed,
          "withdraw idle copy c2");

    // 下架副本拒绝借出
    check(lib.borrowBook(rId, c2, dBorrow) == BorrowLoanStatus::CopyWithdrawn,
          "reject borrowing withdrawn copy");

    // 汇总与可用状态口径：total=2, borrowed=1, withdrawn=1, available=0
    const CopyAvailability av = lib.copyAvailabilityOf(bookId);
    check(av.total == 2 && av.borrowed == 1 && av.withdrawn == 1 &&
              av.available == 0,
          "availability total=borrowed+withdrawn+available");
    const query::BookDetailResult bd = query::get_book_detail(lib, bookId);
    check(bd.book.stockState == query::BookStockState::BorrowedAndWithdrawn,
          "stockState BorrowedAndWithdrawn");

    // 读者逾期日后停用：保留在借、逾期、欠费与联系名单；禁止借书/续借；允许还书/缴费/改名
    const date_util::Date dOverdue{2026, 11, 5};  // dueOn=2026-10-31 -> 5天=50分
    check(lib.setReaderEnabled(rId, false, &changed) ==
              SetReaderEnabledStatus::Ok &&
              changed,
          "disable reader");

    const BorrowEligibility elig = lib.borrowEligibility(rId, dOverdue);
    check(elig.status == BorrowEligibilityStatus::ReaderDisabled &&
              !elig.canBorrow && elig.activeCount == 1 &&
              elig.overdueCount == 1 && elig.unpaidFineCents == 50,
          "disabled reader keeps overdue and debt counts");

    // 日期异常优先于停用（无效日历日期或早于已登记付款日）
    const BorrowEligibility badDateElig =
        lib.borrowEligibility(rId, date_util::Date{2026, 2, 30});
    check(badDateElig.status == BorrowEligibilityStatus::InvalidDate &&
              !badDateElig.canBorrow,
          "invalid date beats disabled reader");

    const RenewalEligibility renElig = lib.renewalEligibility(loanId, dOverdue);
    check(!renElig.eligible &&
              renElig.status == RenewalEligibilityStatus::ReaderDisabled &&
              renElig.unpaidFineCents == 50,
          "disabled reader cannot renew and exposes debt");

    check(lib.borrowBook(rId, c2, dOverdue) == BorrowLoanStatus::ReaderDisabled,
          "disabled reader rejected before copy check on borrow");

    const ActiveLoansOverview ov = lib.activeLoansOverview(dOverdue, false);
    check(ov.overdueLoanCount == 1 && ov.overdueReaderCount == 1 &&
              ov.overdueContacts.size() == 1,
          "disabled reader still appears in overdue contacts");

    // 允许改名 & 还书 & 缴费
    check(lib.updateReaderName(rId, "新读者甲", &changed) ==
              RenameReaderStatus::Ok &&
              changed,
          "rename disabled reader");
    check(lib.returnBook(loanId, dOverdue) == ReturnLoanStatus::Ok,
          "disabled reader can return book");
    PaymentRecord pay;
    check(lib.settleAllReaderFines(rId, dOverdue, &pay) ==
              SettleFinesStatus::Ok &&
              pay.totalCents == 50,
          "disabled reader can settle fines");
    check(lib.borrowEligibility(rId, date_util::Date{2026, 11, 1}).status ==
              BorrowEligibilityStatus::InvalidDate,
          "date before payment still yields InvalidDate even while disabled");

    // 归还后下架 c1，全副本下架；仍可新增第三册 c3 并浏览
    check(lib.setCopyWithdrawn(c1, true, &changed) ==
              SetCopyWithdrawnStatus::Ok &&
              changed,
          "withdraw c1 after return");
    check(query::get_book_detail(lib, bookId).book.stockState ==
              query::BookStockState::AllWithdrawn,
          "stockState AllWithdrawn");
    int c3 = 0;
    check(lib.addCopy(bookId, std::nullopt, "A-3", &c3) == AddCopyStatus::Ok,
          "can still add copy when all existing withdrawn");
    check(query::get_book_detail(lib, bookId).book.stockState ==
              query::BookStockState::Available,
          "Available after adding c3");

    // 恢复停用与下架
    check(lib.setReaderEnabled(rId, true, &changed) ==
              SetReaderEnabledStatus::Ok &&
              changed,
          "re-enable reader");
    check(lib.borrowEligibility(rId, dOverdue).canBorrow,
          "canBorrow restored when no debt/overdue");

    // 无变化跳过
    check(lib.updateBookInfo(bookId, "书A", "作者A", "978-7-001", 2, &changed) ==
              UpdateBookInfoStatus::Ok &&
              !changed,
          "updateBookInfo no change");
    check(lib.updateBookInfo(bookId, "书A新版", "作者A", "978-7-001", 1, &changed) ==
              UpdateBookInfoStatus::Ok &&
              changed,
          "updateBookInfo keep own ISBN + move to uncategorized");
}

void testStorageV9AndV8Compat(const std::filesystem::path& tempDir) {
    // 1. 测试读取 v8 数据文件，验证保留 fineApplicable=0 与 payments 语义，保存写出 v9
    const std::filesystem::path v8File = tempDir / "v8_compat.txt";
    const std::string v8Text =
        "library-data 8\n"
        "categories 2\n"
        "1 \"未分类\"\n"
        "2 \"计算机\"\n"
        "books 1\n"
        "10 2 \"经典系统\" \"作者X\" \"978-7-888\"\n"
        "copies 1\n"
        "100 10 2025-01-01 \"S-1\"\n"
        "readers 2\n"
        "50 \"旧缺手机者\" \"\" \"\" \"QQ: 12345\"\n"
        "51 \"已缴读者\" \"13900001111\" \"a@b.com\" \"\"\n"
        "loans 2\n"
        "200 50 100 2024-01-01 2024-01-31 2024-05-01 0 0\n"
        "201 51 100 2026-01-01 2026-01-31 2026-02-05 0 1\n"
        "payments 1\n"
        "1 51 2026-02-05 50 1\n"
        "201 50\n"
        "end\n";
    writeTextFile(v8File, v8Text);

    Library lib;
    const storage::LoadOutcome loaded = storage::load_library(v8File, lib);
    check(loaded.ok, "load v8 file");
    check(lib.payments().size() == 1 && lib.payments()[0].totalCents == 50,
          "v8 payments parsed cleanly");
    check(!lib.loans()[0].fineApplicable,
          "v8 exempt fineApplicable=0 preserved");
    check(lib.findReader(50)->enabled && !lib.findCopy(100)->withdrawn,
          "v8 defaults reader enabled & copy not withdrawn");

    // 允许旧缺手机读者直接改名，不清空 legacyContact
    bool changed = false;
    check(lib.updateReaderName(50, "旧缺手机改名后", &changed) ==
              RenameReaderStatus::Ok &&
              changed,
          "legacy missing-phone reader rename ok");
    check(lib.findReader(50)->legacyContact == "QQ: 12345",
          "legacyContact preserved");

    // 停用 #50 与下架 #100 后写为 v9 再读回
    check(lib.setReaderEnabled(50, false) == SetReaderEnabledStatus::Ok,
          "disable #50");
    check(lib.setCopyWithdrawn(100, true) == SetCopyWithdrawnStatus::Ok,
          "withdraw #100");
    const std::filesystem::path v9File = tempDir / "v9_out.txt";
    std::string saveErr;
    check(storage::save_library(v9File, lib, saveErr), "save v9");
    const std::string savedBytes = readTextFile(v9File);
    check(savedBytes.rfind("library-data 9\n", 0) == 0, "wrote library-data 9");

    Library reloaded;
    check(storage::load_library(v9File, reloaded).ok, "reload v9");
    check(!reloaded.findReader(50)->enabled &&
              reloaded.findCopy(100)->withdrawn,
          "v9 preserved enabled=false and withdrawn=true");
    check(reloaded.payments().size() == 1 &&
              !reloaded.loans()[0].fineApplicable,
          "v9 preserved v8 payments and fineApplicable=0");

    // 拒绝加载“已下架却仍存在未还借阅”的矛盾 v9 文件
    const std::filesystem::path badV9 = tempDir / "bad_v9_withdrawn_on_loan.txt";
    writeTextFile(
        badV9,
        "library-data 9\n"
        "categories 1\n"
        "1 \"未分类\"\n"
        "books 1\n"
        "10 1 \"矛盾书\" \"作者\" \"978-bad\"\n"
        "copies 1\n"
        "100 10 - \"\" 1\n"
        "readers 1\n"
        "1 \"读者\" \"13800001111\" \"\" \"\" 1\n"
        "loans 1\n"
        "1 1 100 2026-10-01 2026-10-31 - 0 1\n"
        "payments 0\n"
        "end\n");
    Library dummy;
    const storage::LoadOutcome badLoad = storage::load_library(badV9, dummy);
    check(!badLoad.ok && !badLoad.fileMissing,
          "reject v9 with withdrawn copy having active loan");
}

void testBackupRestoreHistoryAndGeneration(const std::filesystem::path& tempDir) {
    const std::filesystem::path dataFile = tempDir / "repo_test" / "library.txt";
    const std::filesystem::path backupsDir = tempDir / "repo_test" / "backups";
    const std::string initialV8 =
        "library-data 8\n"
        "categories 3\n"
        "1 \"未分类\"\n"
        "2 \"技术\"\n"
        "3 \"历史\"\n"
        "books 2\n"
        "10 2 \"核心原理\" \"作者1\" \"978-10\"\n"
        "11 3 \"旧分类史书\" \"作者2\" \"978-11\"\n"
        "copies 2\n"
        "100 10 2026-01-01 \"T-1\"\n"
        "101 11 2026-01-02 \"H-1\"\n"
        "readers 1\n"
        "1 \"用户一\" \"13800001111\" \"\" \"\"\n"
        "loans 1\n"
        "500 1 100 2026-02-01 2026-03-03 2026-02-10 0 1\n"
        "payments 0\n"
        "end\n";
    writeTextFile(dataFile, initialV8);
    const std::string initSha = sha256::hexDigest(initialV8);

    const date_util::Date fixedToday{2026, 11, 27};
    web::LibraryRepository repo(dataFile, [fixedToday]() { return fixedToday; });
    web::BackupService backupSvc(repo);
    web::ManagementService mgmtSvc(repo);
    web::BookQueryService bookSvc(repo);

    const std::string gen1 = repo.currentGeneration();
    check(!gen1.empty(), "initial generation non-empty");

    // 创建字节一致备份，且不改写原 v8 文件
    const web::HttpQueryResult bRes = backupSvc.createBackup(gen1);
    check(bRes.statusCode == 201, "createBackup 201");
    check(readTextFile(dataFile) == initialV8,
          "createBackup does not migrate or modify live v8 file");
    const std::string bId = jsonStringValue(bRes.body, "id");
    check(!bId.empty(), "backup id extracted");
    check(sha256::hexDigest(readTextFile(backupsDir / (bId + ".libbak"))) ==
              initSha,
          "backup bytes SHA-256 identical to live file");

    // 路径越界拒绝
    check(backupSvc.previewRestore("../library").statusCode == 400,
          "reject traversal backup id");
    check(backupSvc.previewRestore("nonexistent_id").statusCode == 404,
          "missing backup 404");

    // 放置一个损坏备份文件：列表中 valid=false，预览拒绝 409
    writeTextFile(backupsDir / "tampered_bad.libbak", "corrupt content\n");
    const web::HttpQueryResult listRes = backupSvc.listBackups();
    check(listRes.statusCode == 200 &&
              listRes.body.find("\"id\":\"tampered_bad\",\"fileName\":\"tampered_bad.libbak\"") !=
                  std::string::npos &&
              listRes.body.find("\"valid\":false,\"restorable\":false") !=
                  std::string::npos,
          "corrupt backup listed as non-restorable");
    check(backupSvc.previewRestore("tampered_bad").statusCode == 409,
          "corrupt backup rejected on preview");

    // 执行业务修改（非空分类删除原子迁移 + 正常零费用历史查询）
    web::DeleteCategoryInput delCat;
    delCat.expectedGeneration = gen1;
    delCat.categoryId = 3;
    delCat.targetCategoryId = 2;
    delCat.expectedBookCount = 1;
    delCat.expectedCopyCount = 1;
    check(mgmtSvc.deleteCategory(delCat).statusCode == 200,
          "atomic non-empty category migration delete");

    const web::HttpQueryResult rHist = mgmtSvc.getReaderHistory(1);
    check(rHist.statusCode == 200 && rHist.body.find("\"loanId\":500") != std::string::npos,
          "reader history includes normal returned zero-fine loan #500");
    check(mgmtSvc.getBookHistory(10).statusCode == 200 &&
              mgmtSvc.getCopyHistory(100).statusCode == 200 &&
              mgmtSvc.getBookHistory(9999).statusCode == 404,
          "book/copy history and missing 404");

    // 预览恢复：记录原库新 SHA 与备份 SHA
    const web::HttpQueryResult prevRes = backupSvc.previewRestore(bId);
    check(prevRes.statusCode == 200, "previewRestore 200");
    const std::string liveShaBeforeRestore =
        sha256::hexDigest(readTextFile(dataFile));
    check(liveShaBeforeRestore != initSha, "live file modified after category delete");

    // 陈旧摘要确认被拒（传旧 initial SHA 当作当前库）
    web::RestoreBackupInput staleCurRestore;
    staleCurRestore.expectedGeneration = gen1;
    staleCurRestore.backupId = bId;
    staleCurRestore.expectedAsOf = fixedToday;
    staleCurRestore.expectedBackupSha256 = initSha;
    staleCurRestore.expectedCurrentState = "Valid";
    staleCurRestore.expectedCurrentSha256 = initSha;
    check(backupSvc.restoreBackup(staleCurRestore).statusCode == 409,
          "stale current file sha rejected");

    // 模拟最终保存替换失败：不修改原文件、不改变 generation，且保留保护副本
    web::RestoreBackupInput failSaveRestore;
    failSaveRestore.expectedGeneration = gen1;
    failSaveRestore.backupId = bId;
    failSaveRestore.expectedAsOf = fixedToday;
    failSaveRestore.expectedBackupSha256 = initSha;
    failSaveRestore.expectedCurrentState = "Valid";
    failSaveRestore.expectedCurrentSha256 = liveShaBeforeRestore;
    failSaveRestore.saveFailurePoint = storage::SaveFailurePoint::Replace;
    check(backupSvc.restoreBackup(failSaveRestore).statusCode == 500,
          "SaveFailed 500 on replace failure");
    check(repo.currentGeneration() == gen1,
          "generation unchanged when restore save failed");
    check(sha256::hexDigest(readTextFile(dataFile)) == liveShaBeforeRestore,
          "live file intact after restore SaveFailed");

    // 正常受控恢复：先更新 expectedCurrentSha256 执行恢复
    web::RestoreBackupInput okRestore = failSaveRestore;
    okRestore.saveFailurePoint = storage::SaveFailurePoint::None;
    const web::HttpQueryResult okRes = backupSvc.restoreBackup(okRestore);
    check(okRes.statusCode == 200, "controlled restore succeeded 200");
    const std::string gen2 = repo.currentGeneration();
    check(gen2 != gen1, "generation rotated after successful restore");
    check(readTextFile(dataFile).rfind("library-data 9\n", 0) == 0,
          "restored library saved in v9");
    check(mgmtSvc.getCategoryDeleteImpact(3).statusCode == 200,
          "category #3 restored after recovery");

    // 旧页面仍持 gen1 发起写操作 -> 必须在锁内被 409 StaleGeneration 拦截
    web::CreateBookInput staleBook;
    staleBook.expectedGeneration = gen1;
    staleBook.title = "陈旧标签页写入";
    staleBook.author = "A";
    staleBook.isbn = "978-stale";
    staleBook.categoryId = 2;
    const web::HttpQueryResult staleWrite = bookSvc.createBook(staleBook);
    check(staleWrite.statusCode == 409 &&
              staleWrite.body.find("\"StaleGeneration\"") != std::string::npos,
          "stale generation rejected inside mutex");

    // 用缺失或损坏正式库验证仍可预览并恢复
    std::filesystem::remove(dataFile);
    const web::HttpQueryResult missingPrev = backupSvc.previewRestore(bId);
    check(missingPrev.statusCode == 200 &&
              missingPrev.body.find("\"state\":\"Missing\"") != std::string::npos,
          "can preview restore when live file missing");
    web::RestoreBackupInput repairMissing;
    repairMissing.expectedGeneration = gen2;
    repairMissing.backupId = bId;
    repairMissing.expectedAsOf = fixedToday;
    repairMissing.expectedBackupSha256 = initSha;
    repairMissing.expectedCurrentState = "Missing";
    repairMissing.expectedCurrentSha256 = "MISSING";
    check(backupSvc.restoreBackup(repairMissing).statusCode == 200,
          "restore from missing live file");
    const std::string gen3 = repo.currentGeneration();
    check(gen3 != gen2, "generation rotated again to gen3");

    // 多线程并发交错：共享锁不丢写
    const std::string genCurr = repo.currentGeneration();
    std::vector<std::thread> workers;
    for (int i = 0; i < 4; ++i) {
        workers.emplace_back([i, &bookSvc, &genCurr]() {
            web::CreateBookInput b;
            b.expectedGeneration = genCurr;
            b.title = "并发书-" + std::to_string(i);
            b.author = "作者";
            b.isbn = "978-thread-" + std::to_string(i);
            b.categoryId = 2;
            const auto r = bookSvc.createBook(b);
            check(r.statusCode == 201, "concurrent createBook succeeds");
        });
    }
    for (auto& t : workers) {
        t.join();
    }
    Library finalLib;
    check(storage::load_library(dataFile, finalLib).ok &&
              finalLib.books().size() == 6,
          "all 4 concurrent writes preserved alongside initial 2 books");
}

}  // namespace

int main() {
    const std::filesystem::path tempDir =
        std::filesystem::temp_directory_path() / "lib_p12i_verify_tmp";
    std::error_code ec;
    std::filesystem::remove_all(tempDir, ec);
    std::filesystem::create_directories(tempDir, ec);

    testDisabledReaderAndWithdrawnCopyRules();
    testStorageV9AndV8Compat(tempDir);
    testBackupRestoreHistoryAndGeneration(tempDir);

    std::filesystem::remove_all(tempDir, ec);
    std::cout << "ALL PHASE 12I C++ MANAGEMENT & BACKUP CHECKS PASSED ("
              << gChecks << " assertions)\n";
    return 0;
}
