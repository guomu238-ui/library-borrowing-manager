#include <algorithm>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <limits>
#include <optional>
#include <sstream>
#include <string>
#include <vector>

#include "model/library.h"
#include "storage/library_store.h"
#include "util/date.h"
#include "util/text.h"

#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>

namespace fs = std::filesystem;

namespace {

int gChecks = 0;
int gFailures = 0;

void check(bool condition, const std::string& name) {
    ++gChecks;
    if (!condition) {
        ++gFailures;
        std::cout << "FAIL: " << name << "\n";
    }
}

std::string pathText(const fs::path& path) {
    return storage::path_to_utf8(path);
}

fs::path makeTempRoot(const std::string& tag) {
    const fs::path root =
        fs::temp_directory_path() / "library_store_verify" /
        (tag + "_" + std::to_string(GetCurrentProcessId()));
    std::error_code ec;
    fs::remove_all(root, ec);
    fs::create_directories(root, ec);
    return root;
}

std::string readFileBytes(const fs::path& file) {
    std::ifstream in(file, std::ios::binary);
    std::ostringstream buffer;
    buffer << in.rdbuf();
    return buffer.str();
}

void writeFileBytes(const fs::path& file, const std::string& bytes) {
    std::error_code ec;
    if (!file.parent_path().empty()) {
        fs::create_directories(file.parent_path(), ec);
    }
    std::ofstream out(file, std::ios::binary | std::ios::trunc);
    out.write(bytes.data(), static_cast<std::streamsize>(bytes.size()));
}

date_util::Date date(int year, int month, int day) {
    return date_util::Date{year, month, day};
}

bool sameDate(const date_util::Date& left, const date_util::Date& right) {
    return date_util::compare(left, right) == 0;
}

Loan makeLoan(int id, int readerId, int copyId, const date_util::Date& borrowed,
              const std::optional<date_util::Date>& returned) {
    Loan loan;
    loan.id = id;
    loan.readerId = readerId;
    loan.copyId = copyId;
    loan.borrowedOn = borrowed;
    loan.dueOn = date_util::addDays(borrowed, 30);
    loan.returnedOn = returned;
    return loan;
}

// 新库默认分类：1 未分类（系统）与 2～6 五个预设普通分类。
std::vector<Category> defaultCategories() {
    return {Category{1, "未分类"}, Category{2, "文学"}, Category{3, "计算机"},
            Category{4, "历史"}, Category{5, "科学"}, Category{6, "艺术"}};
}

bool loadFailsWithoutChanges(const fs::path& file, const std::string& label,
                             const std::string& expectedKeyword) {
    Library target;
    target.addBook("哨兵", "哨兵作者", "SENTINEL-ISBN");
    const std::string before = readFileBytes(file);

    const storage::LoadOutcome outcome = storage::load_library(file, target);
    bool ok = !outcome.ok && !outcome.fileMissing && !outcome.error.empty();
    if (ok && !expectedKeyword.empty()) {
        ok = outcome.error.find(expectedKeyword) != std::string::npos;
    }
    if (ok) {
        ok = target.books().size() == 1 &&
             target.books().front().isbn == "SENTINEL-ISBN" &&
             target.copies().empty() && target.readers().empty() &&
             target.loans().empty();
    }
    if (ok) {
        ok = readFileBytes(file) == before;
    }
    if (!ok) {
        std::error_code existsError;
        const bool existsNow = fs::exists(file, existsError);
        std::cout << "  case: " << label << "  error: " << outcome.error
                  << "  [ok=" << (outcome.ok ? 1 : 0)
                  << " fileMissing=" << (outcome.fileMissing ? 1 : 0)
                  << " fileExists=" << (existsNow ? 1 : 0)
                  << " bytes=" << before.size() << "]\n";
    }
    check(ok, "拒绝加载：" + label);
    return ok;
}

// 一段完全合法的最小 v2 数据，用作破损场景的底本局部替换。
std::string minimalValidV2() {
    return "library-data 2\n"
           "categories 6\n"
           "1 \"未分类\"\n"
           "2 \"文学\"\n"
           "3 \"计算机\"\n"
           "4 \"历史\"\n"
           "5 \"科学\"\n"
           "6 \"艺术\"\n"
           "books 1\n"
           "1 2 \"T\" \"A\" \"ISBN-1\"\n"
           "copies 1\n"
           "1 1\n"
           "readers 1\n"
           "1 \"R\"\n"
           "loans 0\n"
           "end\n";
}

std::string minimalWithLoansV2(const std::string& loansSection) {
    std::string content = minimalValidV2();
    const std::string tail = "loans 0\nend\n";
    const std::size_t position = content.rfind(tail);
    content.replace(position, tail.size(), loansSection);
    return content;
}

void testPathHelpers(const fs::path& root) {
    const fs::path exe = root / L"程序 目录" / L"library_app.exe";
    check(storage::data_path_for_exe(exe) ==
              exe.parent_path() / "data" / "library.txt",
          "默认数据路径在可执行文件目录下 data/library.txt");
    const std::string expectedUtf8 = u8"程序 目录";
    check(storage::path_to_utf8(fs::path(L"程序 目录")) == expectedUtf8,
          "中文与空格路径可转换为 UTF-8 文本");
    check(storage::path_to_utf8(exe).find(expectedUtf8) != std::string::npos,
          "可执行文件路径保留中文目录的 UTF-8 表示");
}

void testRoundTrip(const fs::path& root) {
    const fs::path file = root / "roundtrip" / "library.txt";

    Library original;
    int bookA = 0;
    int bookB = 0;
    int copyA = 0;
    int copyB = 0;
    int readerA = 0;
    int readerB = 0;
    int loanA = 0;
    check(original.addBook("C++ Primer Plus \"第2版\"", "张三　李四",
                           "ISBN\"42\\X", 3, &bookA) == AddBookStatus::Ok,
          "准备含转义字符的书籍 A");
    check(original.addBook("中文 书名", "作者 名", "ISBN-2", 2, &bookB) ==
              AddBookStatus::Ok,
          "准备书籍 B");
    check(original.addCopy(bookA, date(2024, 2, 29), " 三楼 A 架 ", &copyA) ==
                  AddCopyStatus::Ok &&
              original.addCopy(bookB, &copyB) == AddCopyStatus::Ok,
          "准备馆藏（含闰日日期与带空白的位置）");
    check(original.addReader("王 五　赵", "　 13800000001 　", "", &readerA) ==
                  AddReaderStatus::Ok &&
              original.addReader("　李四 　", "13800000002",
                                 "User+Tag@Example.COM", &readerB) ==
                  AddReaderStatus::Ok,
          "准备读者");
    check(original.borrowBook(readerA, copyA, date(2026, 1, 1), &loanA) ==
              BorrowLoanStatus::Ok,
          "准备借阅记录");
    check(original.renewLoan(loanA, date(2026, 1, 20)) ==
              RenewalEligibilityStatus::Ok,
          "准备第一次续借事件");
    check(original.renewLoan(loanA, date(2026, 2, 20)) ==
              RenewalEligibilityStatus::Ok,
          "准备第二次续借事件");
    check(original.returnBook(loanA, date(2026, 2, 25)) ==
              ReturnLoanStatus::Ok,
          "归还准备用记录");

    std::string error;
    check(storage::save_library(file, original, error),
          "保存中文/引号/反斜杠数据：" + error);

    const std::string saved = readFileBytes(file);
    check(saved.rfind("library-data 9\ncategories 6\n", 0) == 0,
          "保存文件以新格式标识与分类段开头");
    check(saved.find("\nbooks 2\n") != std::string::npos,
          "新格式保存书籍数量");
    check(saved.find("C++ Primer Plus \\\"第2版\\\"") != std::string::npos,
          "保存文件对引号与反斜杠做转义");
    check(saved.find("\n1 3 \"") != std::string::npos,
          "书籍记录保存分类编号");
    check(saved.find("\n1 1 2024-02-29 \"三楼 A 架\" 0\n") != std::string::npos,
          "v9 馆藏行保存入库日期、存放位置与下架标志");
    check(saved.find("\n2 2 - \"\" 0\n") != std::string::npos,
          "未登记日期与空位置按 v9 格式写出");
    check(saved.find("\n1 \"王 五　赵\" \"13800000001\" \"\" \"\" 1\n") !=
              std::string::npos,
          "v9 读者行保存裁剪后的合法手机号、空邮箱、空 legacyContact 与启用标志");
    check(saved.find("\n2 \"李四\" \"13800000002\" \"User+Tag@Example.COM\" \"\" 1\n") !=
              std::string::npos,
          "v9 读者行保存手机号、保留大小写的邮箱与启用标志");
    check(saved.find("\n1 1 1 2026-01-01 2026-04-01 2026-02-25 2 "
                     "2026-01-20 2026-01-31 2026-03-02 "
                     "2026-02-20 2026-03-02 2026-04-01 1\n") !=
              std::string::npos,
          "v8 借阅行保存两条续借事件与计费标志 1");
    check(saved.find("\npayments 0\nend\n") != std::string::npos,
          "v8 文件末尾写出 payments 段与 end");

    Library loaded;
    const storage::LoadOutcome outcome = storage::load_library(file, loaded);
    check(outcome.ok, "加载往返文件成功：" + outcome.error);
    if (!outcome.ok) {
        return;
    }

    bool fieldsMatch = loaded.books().size() == 2 &&
                       loaded.copies().size() == 2 &&
                       loaded.readers().size() == 2 &&
                       loaded.loans().size() == 1 &&
                       loaded.categories().size() == 6;
    if (fieldsMatch) {
        fieldsMatch = loaded.books()[0].id == bookA &&
                      loaded.books()[0].title == "C++ Primer Plus \"第2版\"" &&
                      loaded.books()[0].author == "张三　李四" &&
                      loaded.books()[0].isbn == "ISBN\"42\\X" &&
                      loaded.books()[0].categoryId == 3 &&
                      loaded.books()[1].categoryId == 2;
    }
    if (fieldsMatch) {
        fieldsMatch = loaded.loans()[0].id == loanA &&
                      sameDate(loaded.loans()[0].borrowedOn, date(2026, 1, 1)) &&
                      sameDate(loaded.loans()[0].dueOn, date(2026, 4, 1)) &&
                      loaded.loans()[0].returnedOn.has_value() &&
                      sameDate(loaded.loans()[0].returnedOn.value(),
                               date(2026, 2, 25));
    }
    if (fieldsMatch) {
        fieldsMatch = loaded.loans()[0].renewals.size() == 2 &&
                      sameDate(loaded.loans()[0].renewals[0].renewedOn,
                               date(2026, 1, 20)) &&
                      sameDate(loaded.loans()[0].renewals[0].previousDueOn,
                               date(2026, 1, 31)) &&
                      sameDate(loaded.loans()[0].renewals[0].newDueOn,
                               date(2026, 3, 2)) &&
                      sameDate(loaded.loans()[0].renewals[1].renewedOn,
                               date(2026, 2, 20)) &&
                      sameDate(loaded.loans()[0].renewals[1].previousDueOn,
                               date(2026, 3, 2)) &&
                      sameDate(loaded.loans()[0].renewals[1].newDueOn,
                               date(2026, 4, 1));
    }
    if (fieldsMatch) {
        const BookCopy* first = loaded.findCopy(copyA);
        const BookCopy* second = loaded.findCopy(copyB);
        fieldsMatch = first != nullptr && first->receivedOn.has_value() &&
                      sameDate(first->receivedOn.value(), date(2024, 2, 29)) &&
                      first->location == "三楼 A 架" &&
                      second != nullptr && !second->receivedOn.has_value() &&
                      second->location.empty();
    }
    if (fieldsMatch) {
        const Reader* rA = loaded.findReader(readerA);
        const Reader* rB = loaded.findReader(readerB);
        fieldsMatch = rA != nullptr && rA->name == "王 五　赵" &&
                      rA->phone == "13800000001" && rA->email.empty() &&
                      rA->legacyContact.empty() && rB != nullptr &&
                      rB->name == "李四" && rB->phone == "13800000002" &&
                      rB->email == "User+Tag@Example.COM" &&
                      rB->legacyContact.empty();
    }
    check(fieldsMatch, "加载后所有字段（含分类、馆藏元数据与读者联系方式）与保存前完全一致");

    int newBookId = 0;
    check(loaded.addBook("新书", "新作者", "ISBN-NEW", &newBookId) ==
                  AddBookStatus::Ok &&
              newBookId == 3,
          "书籍编号恢复为最大编号 2 加 1");
    int newCopyId = 0;
    loaded.addCopy(bookB, &newCopyId);
    check(newCopyId == 3, "馆藏编号恢复为最大编号 2 加 1");
    int newCategoryId = 0;
    check(loaded.addCategory("旅行", &newCategoryId) == AddCategoryStatus::Ok &&
              newCategoryId == 7,
          "分类编号恢复为最大编号 6 加 1");
}

void testLegacyV1Migration(const fs::path& root) {
    const fs::path file = root / "legacy" / "library.txt";
    const std::string v1 =
        "library-data 1\n"
        "books 2\n"
        "1 \"旧书A\" \"作者A\" \"ISBN-A\"\n"
        "2 \"旧书B\" \"作者B\" \"ISBN-B\"\n"
        "copies 2\n"
        "1 1\n"
        "2 2\n"
        "readers 1\n"
        "1 \"张三\"\n"
        "loans 1\n"
        "1 1 1 2026-01-01 2026-01-31 -\n"
        "end\n";
    writeFileBytes(file, v1);

    Library loaded;
    const storage::LoadOutcome outcome = storage::load_library(file, loaded);
    check(outcome.ok, "v1 数据文件可加载：" + outcome.error);
    if (!outcome.ok) {
        return;
    }
    check(readFileBytes(file) == v1, "加载 v1 后不自动覆盖原文件");
    check(loaded.categories().size() == 6 &&
              loaded.categories().front().id == 1 &&
              loaded.categories().front().name == kSystemCategoryName,
          "v1 迁移建立系统与五个预设分类");
    check(loaded.books().size() == 2 &&
              loaded.books()[0].categoryId == 1 &&
              loaded.books()[1].categoryId == 1,
          "v1 旧书全部归入“未分类”");
    const date_util::Date today = date(2026, 2, 5);
    check(loaded.borrowEligibility(1, today).status ==
              BorrowEligibilityStatus::HasOverdueAndUnpaidFine,
          "v1 迁移后未还逾期记录冻结读者并计费");

    int bookId = 0;
    std::string error;
    check(loaded.addBook("新书", "新作者", "ISBN-C", 2, &bookId) ==
              AddBookStatus::Ok,
          "v1 数据上可新增分类书籍");
    check(storage::save_library(file, loaded, error),
          "保存 v1 数据成功升级为 v8：" + error);
    const std::string upgraded = readFileBytes(file);
    check(upgraded.rfind("library-data 9\ncategories 6\n", 0) == 0 &&
              upgraded.find("\nbooks 3\n") != std::string::npos,
          "保存结果使用 v9 格式且分类不重复");
    check(upgraded.find("\n1 1 - \"\" 0\n") != std::string::npos,
          "v1 升级后馆藏默认未登记日期、空位置与未下架标志");
    check(upgraded.find("\n1 \"张三\" \"\" \"\" \"\" 1\n") != std::string::npos,
          "v1 升级后旧读者三字段均为空字符串且默认启用");
    check(upgraded.find("\n1 1 1 2026-01-01 2026-01-31 - 0 1\n") !=
              std::string::npos,
          "v1 升级后未归还借阅记录写入 0 次续借且计费标志为 1");

    Library reloaded;
    const storage::LoadOutcome again = storage::load_library(file, reloaded);
    check(again.ok, "升级后的 v8 文件可重新加载：" + again.error);
    check(reloaded.categories().size() == 6 &&
              reloaded.books().size() == 3 &&
              reloaded.books()[2].categoryId == 2,
          "升级重载后分类、书籍归类与预设数量一致");
    check(reloaded.loans().size() == 1 &&
              reloaded.loans()[0].renewals.empty(),
          "v1 升级的借阅记录没有续借事件");
}

void testEmptyAndNonContiguous(const fs::path& root) {
    const fs::path file = root / "empty" / "library.txt";
    Library empty;
    std::string error;
    check(storage::save_library(file, empty, error), "空数据可保存：" + error);

    Library loaded;
    const storage::LoadOutcome outcome = storage::load_library(file, loaded);
    check(outcome.ok, "空数据可加载：" + outcome.error);
    check(loaded.books().empty() && loaded.copies().empty() &&
              loaded.readers().empty() && loaded.loans().empty() &&
              loaded.categories().size() == 6,
          "空数据加载后仍是空库，分类为默认 6 个");
    int bookId = 0;
    loaded.addBook("第一本", "作者", "ISBN-FIRST", &bookId);
    check(bookId == 1, "空库新建书籍编号从 1 开始");

    LibrarySnapshot snapshot;
    snapshot.categories = defaultCategories();
    snapshot.books.push_back(Book{3, "A", "B", "C", 1});
    snapshot.books.push_back(Book{9, "D", "E", "F", 2});
    Library nonContiguous;
    check(nonContiguous.restoreFromSnapshot(snapshot, error),
          "非连续编号快照可恢复：" + error);
    int nextId = 0;
    nonContiguous.addBook("新", "新", "新", &nextId);
    check(nextId == 10, "非连续编号后新建书籍编号取最大值加 1");
}

void testOverduePersistence(const fs::path& root) {
    const fs::path file = root / "overdue" / "library.txt";

    LibrarySnapshot snapshot;
    snapshot.legacyV1 = true;
    snapshot.books.push_back(Book{1, "书", "作者", "ISBN-1"});
    snapshot.copies.push_back(BookCopy{1, 1});
    snapshot.copies.push_back(BookCopy{2, 1});
    snapshot.copies.push_back(BookCopy{3, 1});
    snapshot.readers.push_back(Reader{1, "读者"});
    snapshot.loans.push_back(makeLoan(1, 1, 1, date(2026, 1, 1), std::nullopt));
    snapshot.loans.push_back(
        makeLoan(2, 1, 2, date(2026, 1, 20), std::nullopt));
    snapshot.loans.push_back(
        makeLoan(3, 1, 3, date(2025, 12, 1), date(2025, 12, 20)));

    Library saved;
    std::string error;
    check(saved.restoreFromSnapshot(snapshot, error),
          "两册逾期一册到期数据合法：" + error);
    check(storage::save_library(file, saved, error), "保存逾期数据：" + error);

    Library loaded;
    storage::LoadOutcome outcome = storage::load_library(file, loaded);
    check(outcome.ok, "加载逾期数据成功：" + outcome.error);
    BorrowEligibility eligibility = loaded.borrowEligibility(1, date(2026, 2, 1));
    check(eligibility.status ==
                  BorrowEligibilityStatus::HasOverdueAndUnpaidFine &&
              eligibility.activeCount == 2 && eligibility.overdueCount == 1,
          "重启后仍按日期计算逾期与欠费并冻结");

    check(loaded.returnBook(2, date(2026, 2, 1)) == ReturnLoanStatus::Ok,
          "归还一册未到期书");
    check(storage::save_library(file, loaded, error), "保存归还结果：" + error);
    Library afterFirst;
    outcome = storage::load_library(file, afterFirst);
    check(outcome.ok, "再次加载成功：" + outcome.error);
    eligibility = afterFirst.borrowEligibility(1, date(2026, 2, 1));
    check(eligibility.status ==
              BorrowEligibilityStatus::HasOverdueAndUnpaidFine,
          "还一册逾期外的书后仍冻结");

    check(afterFirst.returnBook(1, date(2026, 2, 1)) == ReturnLoanStatus::Ok,
          "归还最后一册逾期书");
    check(afterFirst.borrowEligibility(1, date(2026, 2, 1)).status ==
              BorrowEligibilityStatus::HasUnpaidFine,
          "归还逾期书后仍有未结清欠费时仍限制借书");
    check(afterFirst.settleAllReaderFines(1, date(2026, 2, 1)) ==
              SettleFinesStatus::Ok,
          "结清逾期费用");
    check(storage::save_library(file, afterFirst, error),
          "保存还清与结清结果：" + error);
    Library afterAll;
    outcome = storage::load_library(file, afterAll);
    check(outcome.ok, "还清后加载成功：" + outcome.error);
    eligibility = afterAll.borrowEligibility(1, date(2026, 2, 1));
    check(eligibility.status == BorrowEligibilityStatus::Ok &&
              eligibility.activeCount == 0 && eligibility.overdueCount == 0 &&
              eligibility.unpaidFineCents == 0,
          "还清逾期书并结清欠费重启后恢复借书资格");
}

void testSaveFailure(const fs::path& root) {
    const fs::path file = root / "savefail" / "library.txt";
    Library library;
    library.addBook("书", "作者", "ISBN-1");
    std::string error;
    check(storage::save_library(file, library, error), "准备有效数据：" + error);
    const std::string before = readFileBytes(file);

    check(!storage::save_library(file, library, error,
                                 storage::SaveFailurePoint::Write),
          "注入写入失败时保存返回失败");
    check(!error.empty(), "写入失败带原因");
    check(readFileBytes(file) == before, "写入失败后旧文件字节不变");

    check(!storage::save_library(file, library, error,
                                 storage::SaveFailurePoint::Replace),
          "注入替换失败时保存返回失败");
    check(!error.empty(), "替换失败带原因");
    check(readFileBytes(file) == before, "替换失败后旧文件字节不变");

    fs::path temporary = file;
    temporary += ".tmp";
    check(!fs::exists(temporary), "失败后临时文件不残留");
}

void testCorruptFiles(const fs::path& root) {
    const fs::path dir = root / "corrupt";
    std::error_code ec;
    fs::create_directories(dir, ec);

    auto write = [&dir](const std::string& name, const std::string& bytes) {
        const fs::path file = dir / name;
        writeFileBytes(file, bytes);
        return file;
    };
    const std::string minimal = minimalValidV2();

    loadFailsWithoutChanges(write("empty.txt", ""), "空文件", "空");
    loadFailsWithoutChanges(write("truncated.txt", minimal.substr(0, 80)),
                            "截断文件", "");
    loadFailsWithoutChanges(
        write("version.txt",
              "library-data 99\ncategories 0\nbooks 0\ncopies 0\nreaders 0\n"
              "loans 0\nend\n"),
        "未知格式版本", "版本");
    loadFailsWithoutChanges(
        write("no-categories.txt",
              "library-data 2\nbooks 0\ncopies 0\nreaders 0\nloans 0\nend\n"),
        "缺少分类段", "categories");
    loadFailsWithoutChanges(
        write("empty-categories.txt",
              "library-data 2\ncategories 0\nbooks 0\ncopies 0\nreaders 0\n"
              "loans 0\nend\n"),
        "分类段为空", "分类");
    loadFailsWithoutChanges(
        write("dup-category-id.txt",
              "library-data 2\ncategories 3\n1 \"未分类\"\n2 \"文学\"\n2 \"历史\"\n"
              "books 0\ncopies 0\nreaders 0\nloans 0\nend\n"),
        "重复分类编号", "重复");
    loadFailsWithoutChanges(
        write("dup-category-name.txt",
              "library-data 2\ncategories 3\n1 \"未分类\"\n2 \"文学\"\n3 \" 文学 \"\n"
              "books 0\ncopies 0\nreaders 0\nloans 0\nend\n"),
        "裁剪后重复分类名称", "名称");
    loadFailsWithoutChanges(
        write("missing-system.txt",
              "library-data 2\ncategories 2\n2 \"文学\"\n3 \"计算机\"\n"
              "books 0\ncopies 0\nreaders 0\nloans 0\nend\n"),
        "缺少系统分类", "系统分类");
    loadFailsWithoutChanges(
        write("wrong-system-name.txt",
              "library-data 2\ncategories 1\n1 \"其他\"\n"
              "books 0\ncopies 0\nreaders 0\nloans 0\nend\n"),
        "系统分类名称错误", "未分类");
    loadFailsWithoutChanges(
        write("dangling-category.txt",
              "library-data 2\ncategories 1\n1 \"未分类\"\n"
              "books 1\n1 99 \"T\" \"A\" \"ISBN-1\"\n"
              "copies 0\nreaders 0\nloans 0\nend\n"),
        "书籍引用不存在的分类", "分类编号 99");
    loadFailsWithoutChanges(
        write("bad-date.txt",
              minimalWithLoansV2("loans 1\n1 1 1 2026-02-30 2026-03-02 -\nend\n")),
        "非法日期", "日期");
    loadFailsWithoutChanges(
        write("dup-isbn.txt",
              "library-data 2\ncategories 1\n1 \"未分类\"\n"
              "books 2\n1 1 \"T\" \"A\" \"I1\"\n2 1 \"U\" \"B\" \" I1 \"\n"
              "copies 0\nreaders 0\nloans 0\nend\n"),
        "重复 ISBN（含首尾空白）", "ISBN");
    loadFailsWithoutChanges(
        write("dangling-copy.txt",
              "library-data 2\ncategories 1\n1 \"未分类\"\n"
              "books 1\n1 1 \"T\" \"A\" \"I1\"\n"
              "copies 1\n1 99\nreaders 0\nloans 0\nend\n"),
        "悬空馆藏所属书籍", "所属书籍");
    loadFailsWithoutChanges(
        write("dangling-loan.txt",
              minimalWithLoansV2("loans 1\n1 99 1 2026-01-01 2026-01-31 -\nend\n")),
        "悬空借阅读者", "读者编号");
    loadFailsWithoutChanges(
        write("two-unreturned.txt",
              minimalWithLoansV2(
                  "loans 2\n1 1 1 2026-01-01 2026-01-31 -\n"
                  "2 1 1 2026-02-01 2026-03-03 -\nend\n")),
        "同册两条未归还", "尚未归还");
    loadFailsWithoutChanges(write("no-end.txt", minimalWithLoansV2("loans 0\n")),
                            "缺少结束标识", "end");
    loadFailsWithoutChanges(
        write("trailing.txt", minimal + "多出来的内容\n"),
        "结束标识后的多余内容", "多余");
    loadFailsWithoutChanges(
        write("count-mismatch.txt",
              "library-data 2\ncategories 1\n1 \"未分类\"\n"
              "books 2\n1 1 \"T\" \"A\" \"I1\"\n"
              "copies 0\nreaders 0\nloans 0\nend\n"),
        "记录数量不符", "");
    loadFailsWithoutChanges(
        write("return-early.txt",
              minimalWithLoansV2(
                  "loans 1\n1 1 1 2026-02-01 2026-03-03 2026-01-15\nend\n")),
        "归还早于借出", "归还日期");
    loadFailsWithoutChanges(
        write("bad-due.txt",
              minimalWithLoansV2(
                  "loans 1\n1 1 1 2026-02-01 2026-03-01 -\nend\n")),
        "应还日期不是借出加 30 天", "30 天");
    loadFailsWithoutChanges(
        write("over-limit.txt",
              "library-data 2\ncategories 1\n1 \"未分类\"\n"
              "books 1\n1 1 \"T\" \"A\" \"I1\"\n"
              "copies 4\n1 1\n2 1\n3 1\n4 1\n"
              "readers 1\n1 \"R\"\n"
              "loans 4\n"
              "1 1 1 2026-01-01 2026-01-31 -\n"
              "2 1 2 2026-01-01 2026-01-31 -\n"
              "3 1 3 2026-01-01 2026-01-31 -\n"
              "4 1 4 2026-01-01 2026-01-31 -\n"
              "end\n"),
        "未归还册数超上限", "上限");
    loadFailsWithoutChanges(
        write("bad-id.txt",
              "library-data 2\ncategories 1\n1 \"未分类\"\n"
              "books 1\n0 1 \"T\" \"A\" \"I1\"\n"
              "copies 0\nreaders 0\nloans 0\nend\n"),
        "非正整数编号", "");
    loadFailsWithoutChanges(
        write("empty-title.txt",
              "library-data 2\ncategories 1\n1 \"未分类\"\n"
              "books 1\n1 1 \"\" \"A\" \"I1\"\n"
              "copies 0\nreaders 0\nloans 0\nend\n"),
        "空书名", "书名");
    loadFailsWithoutChanges(
        write("unquoted.txt",
              "library-data 2\ncategories 1\n1 \"未分类\"\n"
              "books 1\n1 1 T \"A\" \"I1\"\n"
              "copies 0\nreaders 0\nloans 0\nend\n"),
        "未加引号的文本字段", "格式");

    const std::string v3Head =
        "library-data 3\n"
        "categories 6\n1 \"未分类\"\n2 \"文学\"\n3 \"计算机\"\n4 \"历史\"\n"
        "5 \"科学\"\n6 \"艺术\"\n"
        "books 1\n1 1 \"T\" \"A\" \"I1\"\n"
        "copies 1\n";
    const std::string v3Tail = "readers 0\nloans 0\nend\n";
    loadFailsWithoutChanges(
        write("v3-bad-date.txt", v3Head + "1 1 2024-02-30 \"S\"\n" + v3Tail),
        "v3 入库日期非法", "入库日期不合法");
    loadFailsWithoutChanges(
        write("v3-bad-date-format.txt", v3Head + "1 1 2024-1-2 \"S\"\n" + v3Tail),
        "v3 入库日期格式错误", "入库日期不合法");
    loadFailsWithoutChanges(
        write("v3-missing-date.txt", v3Head + "1 1\n" + v3Tail),
        "v3 缺少入库日期字段", "缺少入库日期");
    loadFailsWithoutChanges(
        write("v3-unquoted-location.txt", v3Head + "1 1 - S\n" + v3Tail),
        "v3 存放位置未加引号", "存放位置格式错误");
    loadFailsWithoutChanges(
        write("v3-extra-field.txt", v3Head + "1 1 - \"S\" extra\n" + v3Tail),
        "v3 馆藏记录多余字段", "多余");
    loadFailsWithoutChanges(
        write("v3-truncated.txt", (v3Head + "1 1 2024-01-02 \"S\"\n").substr(0, 120)),
        "v3 截断文件", "");
    loadFailsWithoutChanges(
        write("v3-version.txt",
              "library-data 99\ncategories 1\n1 \"未分类\"\n"
              "books 0\ncopies 0\nreaders 0\nloans 0\nend\n"),
        "不支持的新版本", "版本");

    const std::string v4Head =
        "library-data 4\n"
        "categories 1\n1 \"未分类\"\n"
        "books 1\n1 1 \"T\" \"A\" \"I1\"\n"
        "copies 1\n1 1 - \"\"\n"
        "readers 1\n1 \"R\"\n"
        "loans 1\n";
    const std::string v4LoanPrefix = "1 1 1 2026-01-01 2026-03-02 - ";
    loadFailsWithoutChanges(
        write("v4-renewal-count.txt",
              v4Head + v4LoanPrefix + "2 2026-01-05 2026-01-31 2026-03-02\nend\n"),
        "v4 续借次数非法", "续借字段");
    loadFailsWithoutChanges(
        write("v4-zero-with-dates.txt",
              v4Head + v4LoanPrefix + "0 2026-01-05 2026-01-31 2026-03-02\nend\n"),
        "v4 次数 0 却带日期", "三个「-」");
    loadFailsWithoutChanges(
        write("v4-one-with-dash.txt",
              v4Head + v4LoanPrefix + "1 - - -\nend\n"),
        "v4 次数 1 缺少日期", "必须填写续借日期");
    loadFailsWithoutChanges(
        write("v4-bad-previous.txt",
              v4Head + v4LoanPrefix + "1 2026-01-05 2026-02-01 2026-03-02\nend\n"),
        "v4 延期前应还不等于借出加 30", "延期前应还日期");
    loadFailsWithoutChanges(
        write("v4-bad-new.txt",
              v4Head + v4LoanPrefix + "1 2026-01-05 2026-01-31 2026-03-03\nend\n"),
        "v4 延期后应还不等于延期前加 30", "延期后应还日期不等于");
    loadFailsWithoutChanges(
        write("v4-due-mismatch.txt",
              v4Head + "1 1 1 2026-01-01 2026-03-05 - "
                       "1 2026-01-05 2026-01-31 2026-03-02\nend\n"),
        "v4 当前应还与事件不一致", "当前应还日期与最后一次续借事件不一致");
    loadFailsWithoutChanges(
        write("v4-renew-before-borrow.txt",
              v4Head + "1 1 1 2026-01-01 2026-03-02 - "
                       "1 2025-12-31 2026-01-31 2026-03-02\nend\n"),
        "v4 续借日期早于借出", "续借日期不在允许的历史时间顺序范围内");
    loadFailsWithoutChanges(
        write("v4-return-before-renewal.txt",
              v4Head + "1 1 1 2026-01-01 2026-03-02 2026-01-03 "
                       "1 2026-01-05 2026-01-31 2026-03-02\nend\n"),
        "v4 归还早于续借", "归还日期早于最后一次续借日期");
    loadFailsWithoutChanges(
        write("v4-extra-field.txt",
              v4Head + v4LoanPrefix + "0 - - - extra\nend\n"),
        "v4 借阅记录多余字段", "多余");

    const std::string v5Head =
        "library-data 5\n"
        "categories 1\n1 \"未分类\"\n"
        "books 1\n1 1 \"T\" \"A\" \"I1\"\n"
        "copies 1\n1 1 - \"\"\n"
        "readers 1\n1 \"R\"\n"
        "loans 1\n";
    loadFailsWithoutChanges(
        write("v5-count-3.txt",
              v5Head + "1 1 1 2026-01-01 2026-05-01 - 3 "
                       "2026-01-20 2026-01-31 2026-03-02 "
                       "2026-02-20 2026-03-02 2026-04-01 "
                       "2026-03-20 2026-04-01 2026-05-01\nend\n"),
        "v5 事件数量超过 2", "只允许 0、1 或 2");
    loadFailsWithoutChanges(
        write("v5-zero-extra.txt",
              v5Head + "1 1 1 2026-01-01 2026-01-31 - 0 - - -\nend\n"),
        "v5 次数 0 后带占位符", "多余");
    loadFailsWithoutChanges(
        write("v5-missing-event-date.txt",
              v5Head + "1 1 1 2026-01-01 2026-04-01 - 2 "
                       "2026-01-20 2026-01-31 2026-03-02 "
                       "2026-02-20 2026-03-02\nend\n"),
        "v5 第二条事件缺日期", "字段缺失");
    loadFailsWithoutChanges(
        write("v5-broken-chain.txt",
              v5Head + "1 1 1 2026-01-01 2026-04-02 - 2 "
                       "2026-01-20 2026-01-31 2026-03-02 "
                       "2026-02-20 2026-03-03 2026-04-02\nend\n"),
        "v5 两次续借日期链断裂", "延期前应还日期");
    loadFailsWithoutChanges(
        write("v5-second-before-first.txt",
              v5Head + "1 1 1 2026-01-01 2026-04-01 - 2 "
                       "2026-01-20 2026-01-31 2026-03-02 "
                       "2026-01-19 2026-03-02 2026-04-01\nend\n"),
        "v5 第二次续借早于第一次续借", "允许的历史时间顺序");
    loadFailsWithoutChanges(
        write("v5-due-mismatch.txt",
              v5Head + "1 1 1 2026-01-01 2026-03-02 - 2 "
                       "2026-01-20 2026-01-31 2026-03-02 "
                       "2026-02-20 2026-03-02 2026-04-01\nend\n"),
        "v5 当前应还与第二次事件不一致", "最后一次续借事件不一致");
    loadFailsWithoutChanges(
        write("v5-return-before-second.txt",
              v5Head + "1 1 1 2026-01-01 2026-04-01 2026-02-19 2 "
                       "2026-01-20 2026-01-31 2026-03-02 "
                       "2026-02-20 2026-03-02 2026-04-01\nend\n"),
        "v5 归还早于第二次续借", "归还日期早于最后一次续借日期");

    const std::string v6Head =
        "library-data 6\n"
        "categories 1\n1 \"未分类\"\n"
        "books 0\ncopies 0\nreaders 1\n";
    loadFailsWithoutChanges(
        write("v6-missing-contact.txt",
              v6Head + "1 \"R\"\nloans 0\nend\n"),
        "v6 读者缺少联系方式", "联系方式");
    loadFailsWithoutChanges(
        write("v6-unquoted-contact.txt",
              v6Head + "1 \"R\" 13800000001\nloans 0\nend\n"),
        "v6 读者联系方式未加引号", "联系方式");
    loadFailsWithoutChanges(
        write("v6-extra-reader-field.txt",
              v6Head + "1 \"R\" \"13800000001\" extra\nloans 0\nend\n"),
        "v6 读者记录多余字段", "多余");

    const std::string v7Head =
        "library-data 7\n"
        "categories 1\n1 \"未分类\"\n"
        "books 0\ncopies 0\nreaders 1\n";
    loadFailsWithoutChanges(
        write("v7-missing-field.txt",
              v7Head + "1 \"R\" \"13800000001\" \"\"\nloans 0\nend\n"),
        "v7 读者缺少旧联系资料字段", "旧联系资料");
    loadFailsWithoutChanges(
        write("v7-unquoted-field.txt",
              v7Head + "1 \"R\" 13800000001 \"\" \"\"\nloans 0\nend\n"),
        "v7 读者字段未加引号", "读者记录");
    loadFailsWithoutChanges(
        write("v7-extra-field.txt",
              v7Head + "1 \"R\" \"13800000001\" \"\" \"\" extra\nloans 0\nend\n"),
        "v7 读者记录多余字段", "多余");
    loadFailsWithoutChanges(
        write("v7-bad-phone.txt",
              v7Head + "1 \"R\" \"138 0000 0001\" \"\" \"\"\nloans 0\nend\n"),
        "v7 读者非空非法手机号拒绝启动", "手机号");
    loadFailsWithoutChanges(
        write("v7-bad-email.txt",
              v7Head + "1 \"R\" \"\" \"bad@.com\" \"\"\nloans 0\nend\n"),
        "v7 读者非空非法邮箱拒绝启动", "邮箱");

    const std::string v8BasePrefix =
        "library-data 8\n"
        "categories 1\n1 \"未分类\"\n"
        "books 1\n1 1 \"T\" \"A\" \"I1\"\n"
        "copies 2\n1 1 - \"\"\n2 1 - \"\"\n"
        "readers 2\n1 \"R1\" \"13800000001\" \"\" \"\"\n2 \"R2\" \"13800000002\" \"\" \"\"\n";
    loadFailsWithoutChanges(
        write("v8-missing-fine-flag.txt",
              v8BasePrefix + "loans 1\n1 1 1 2026-01-01 2026-01-31 - 0\npayments 0\nend\n"),
        "v8 借阅缺少历史计费标志", "计费标志");
    loadFailsWithoutChanges(
        write("v8-bad-fine-flag.txt",
              v8BasePrefix + "loans 1\n1 1 1 2026-01-01 2026-01-31 - 0 2\npayments 0\nend\n"),
        "v8 借阅非法计费标志 2", "计费标志");
    loadFailsWithoutChanges(
        write("v8-exempt-open-loan.txt",
              v8BasePrefix + "loans 1\n1 1 1 2026-01-01 2026-01-31 - 0 0\npayments 0\nend\n"),
        "v8 未归还记录禁止伪造免追收标志 0", "免追收");
    loadFailsWithoutChanges(
        write("v8-missing-payments.txt",
              v8BasePrefix + "loans 0\nend\n"),
        "v8 缺少 payments 段", "payments");
    loadFailsWithoutChanges(
        write("v8-neg-payment.txt",
              v8BasePrefix + "loans 1\n1 1 1 2026-01-01 2026-01-31 - 0 1\n"
                             "payments 1\n1 1 2026-02-05 -10 1\n1 10\nend\n"),
        "v8 负数缴费金额拒绝", "总金额");
    loadFailsWithoutChanges(
        write("v8-overpay-early.txt",
              v8BasePrefix + "loans 1\n1 1 1 2026-01-01 2026-01-31 2026-02-10 0 1\n"
                             "payments 1\n1 1 2026-02-05 100 1\n1 100\nend\n"),
        "v8 超额缴费拒绝（不能用 02-10 滞纳金证明 02-05 可收 1.00 元）", "超过");
    loadFailsWithoutChanges(
        write("v8-duplicate-alloc.txt",
              v8BasePrefix + "loans 1\n1 1 1 2026-01-01 2026-01-31 - 0 1\n"
                             "payments 1\n1 1 2026-02-05 20 2\n1 10\n1 10\nend\n"),
        "v8 同笔缴费重复分配同一借阅拒绝", "重复分配");
    loadFailsWithoutChanges(
        write("v8-wrong-reader.txt",
              v8BasePrefix + "loans 1\n1 1 1 2026-01-01 2026-01-31 - 0 1\n"
                             "payments 1\n1 2 2026-02-05 10 1\n1 10\nend\n"),
        "v8 分配借阅不属于付款读者拒绝", "不属于该读者");
    loadFailsWithoutChanges(
        write("v8-sum-mismatch.txt",
              v8BasePrefix + "loans 1\n1 1 1 2026-01-01 2026-01-31 - 0 1\n"
                             "payments 1\n1 1 2026-02-05 50 1\n1 10\nend\n"),
        "v8 总金额与分配之和不符拒绝", "不一致");
    loadFailsWithoutChanges(
        write("v8-pay-exempt.txt",
              v8BasePrefix + "loans 1\n1 1 1 2026-01-01 2026-01-31 2026-02-05 0 0\n"
                             "payments 1\n1 1 2026-02-05 10 1\n1 10\nend\n"),
        "v8 向免追收历史分配费用拒绝", "免追收");
    loadFailsWithoutChanges(
        write("v8-truncated-payment.txt",
              v8BasePrefix + "loans 1\n1 1 1 2026-01-01 2026-01-31 - 0 1\n"
                             "payments 1\n1 1 2026-02-05 10 1\nend\n"),
        "v8 缴费分配行数不符/截断拒绝", "");
    loadFailsWithoutChanges(
        write("v8-trailing.txt",
              v8BasePrefix + "loans 0\npayments 0\nend\nextra\n"),
        "v8 结束标识后存在尾随数据拒绝", "多余");

    // UTF-8 BOM 是常见编辑器行为，应能正常加载。
    const fs::path bomFile =
        write("bom.txt", "\xEF\xBB\xBF" + minimal);
    Library bomLoaded;
    const storage::LoadOutcome bomOutcome =
        storage::load_library(bomFile, bomLoaded);
    check(bomOutcome.ok && bomLoaded.books().size() == 1,
          "带 BOM 的数据文件可加载：" + bomOutcome.error);

    // 存在但无法读取的路径：数据位置是一个目录。
    const fs::path unreadable = dir / "unreadable.txt";
    fs::create_directories(unreadable, ec);
    Library target;
    target.addBook("哨兵", "哨兵作者", "SENTINEL-ISBN");
    const storage::LoadOutcome unreadableOutcome =
        storage::load_library(unreadable, target);
    check(!unreadableOutcome.ok && !unreadableOutcome.fileMissing &&
              !unreadableOutcome.error.empty(),
          "无法读取的路径明确失败而不是当作首次使用");
    check(target.books().size() == 1 &&
              target.books().front().isbn == "SENTINEL-ISBN",
          "加载失败时调用方原有内存不变");
}

void testChinesePath(const fs::path& root) {
    const fs::path dir = root / L"数据 目录 测试 示例";
    const fs::path file = dir / L"library.txt";
    Library library;
    int bookId = 0;
    library.addBook("中文书名", "中文作者", "ISBN-中文", &bookId);
    library.addReader("王　五 赵", "13800000009", "", nullptr);
    std::string error;
    check(storage::save_library(file, library, error),
          "中文与空格路径可保存：" + pathText(file) + " " + error);
    Library loaded;
    const storage::LoadOutcome outcome = storage::load_library(file, loaded);
    check(outcome.ok && loaded.books().size() == 1 &&
              loaded.books().front().title == "中文书名" &&
              loaded.readers().size() == 1 &&
              loaded.readers().front().name == "王　五 赵",
          "中文与空格路径往返一致：" + outcome.error);
}

void testDefaultPathIsAbsolute() {
    const fs::path path = storage::default_data_path();
    check(path.is_absolute(), "默认数据路径是绝对路径");
    check(path.filename() == "library.txt" &&
              path.parent_path().filename() == "data",
          "默认数据路径以 data/library.txt 结尾");
}

void testIsbnNormalization(const fs::path& root) {
    const fs::path file = root / "isbn" / "library.txt";

    LibrarySnapshot snapshot;
    snapshot.legacyV1 = true;
    snapshot.books.push_back(Book{1, "书", "作者", "  I  "});
    Library library;
    std::string error;
    check(library.restoreFromSnapshot(snapshot, error),
          "ISBN 首尾空白合法可恢复：" + error);
    check(library.books().front().isbn == "I", "恢复时 ISBN 去掉首尾空白");

    int newId = -1;
    check(library.addBook("第二本", "作者", "I", &newId) ==
              AddBookStatus::DuplicateIsbn,
          "裁剪后重复的 ISBN 被拒绝新增");
    check(newId == -1, "ISBN 重复被拒绝时不写回编号");

    LibrarySnapshot bad;
    bad.legacyV1 = true;
    bad.books.push_back(Book{1, "A", "作者", " I "});
    bad.books.push_back(Book{2, "B", "作者", "I"});
    Library rejected;
    std::string rejectError;
    check(!rejected.restoreFromSnapshot(bad, rejectError),
          "加载时裁剪后重复的 ISBN 被拒绝");
    check(rejectError.find("ISBN") != std::string::npos,
          "ISBN 重复错误可定位");
}

void testIdExhaustion(const fs::path& root) {
    const int maxId = std::numeric_limits<int>::max();
    const fs::path file = root / "exhaust" / "library.txt";

    LibrarySnapshot snapshot;
    snapshot.legacyV1 = true;
    snapshot.books.push_back(Book{maxId, "上限书", "作者", "ISBN-MAX"});
    snapshot.copies.push_back(BookCopy{maxId, maxId});
    snapshot.readers.push_back(Reader{maxId, "上限读者"});
    snapshot.loans.push_back(
        makeLoan(maxId, maxId, maxId, date(2026, 1, 1), date(2026, 1, 10)));
    Library library;
    std::string error;
    check(library.restoreFromSnapshot(snapshot, error),
          "最大编号为 int 上限的数据可恢复：" + error);

    int newId = -1;
    check(library.addBook("新", "新", "ISBN-NEW", &newId) ==
              AddBookStatus::BookIdExhausted,
          "书籍编号用尽时新增返回明确失败");
    check(newId == -1 && library.books().size() == 1,
          "书籍编号用尽时不写回编号、不新增");
    check(library.addCopy(maxId, &newId) == AddCopyStatus::CopyIdExhausted,
          "馆藏编号用尽时新增返回明确失败");
    check(library.addReader("新读者", "13800000010", "", &newId) ==
              AddReaderStatus::ReaderIdExhausted,
          "读者编号用尽时新增返回明确失败");
    check(library.borrowBook(maxId, maxId, date(2026, 2, 1), &newId) ==
              BorrowLoanStatus::LoanIdExhausted,
          "借阅编号用尽时借书返回明确失败");
    LibrarySnapshot openLoan;
    openLoan.legacyV1 = true;
    openLoan.books.push_back(Book{maxId, "上限书", "作者", "ISBN-MAX"});
    openLoan.copies.push_back(BookCopy{maxId, maxId});
    openLoan.readers.push_back(Reader{maxId, "上限读者"});
    openLoan.loans.push_back(
        makeLoan(maxId, maxId, maxId, date(2026, 1, 1), std::nullopt));
    Library withOpenLoan;
    check(withOpenLoan.restoreFromSnapshot(openLoan, error),
          "含未归还记录的编号用尽数据可恢复：" + error);
    check(withOpenLoan.returnBook(maxId, date(2026, 2, 1)) ==
              ReturnLoanStatus::Ok,
          "编号用尽后已有借阅记录仍可归还");
    openLoan.payments.push_back(PaymentRecord{
        maxId, maxId, date(2026, 2, 5), 10, {PaymentAllocation{maxId, 10}}});
    Library withMaxPayment;
    check(withMaxPayment.restoreFromSnapshot(openLoan, error),
          "缴费编号达 int 上限数据可恢复：" + error);
    // 借出逾期产生新欠费前先验证归还另一条或新增：若给上限读者再挂一条未还逾期则可测 PaymentIdExhausted
    LibrarySnapshot maxPaySnap;
    maxPaySnap.legacyV1 = true;
    maxPaySnap.books.push_back(Book{1, "B1", "A", "I-PMAX"});
    maxPaySnap.copies.push_back(BookCopy{1, 1});
    maxPaySnap.copies.push_back(BookCopy{2, 1});
    maxPaySnap.readers.push_back(Reader{1, "R", "13800000001", "", ""});
    Loan paidLoan = makeLoan(1, 1, 1, date(2026, 1, 1), std::nullopt);
    Loan unpaidLoan = makeLoan(2, 1, 2, date(2026, 1, 1), std::nullopt);
    maxPaySnap.loans.push_back(paidLoan);
    maxPaySnap.loans.push_back(unpaidLoan);
    maxPaySnap.payments.push_back(PaymentRecord{
        maxId, 1, date(2026, 2, 5), 50, {PaymentAllocation{1, 50}}});
    Library exhaustPayLib;
    check(exhaustPayLib.restoreFromSnapshot(maxPaySnap, error),
          "缴费编号用尽前提加载：" + error);
    check(exhaustPayLib.settleAllReaderFines(1, date(2026, 2, 5)) ==
              SettleFinesStatus::PaymentIdExhausted,
          "缴费编号用尽后登记缴费失败，不改动付款列表");
    check(exhaustPayLib.payments().size() == 1 &&
              exhaustPayLib.returnBook(2, date(2026, 2, 5)) ==
                  ReturnLoanStatus::Ok,
          "缴费编号用尽后仍允许正常还书");

    check(storage::save_library(file, library, error), "编号用尽数据可保存：" + error);
    Library reloaded;
    const storage::LoadOutcome outcome = storage::load_library(file, reloaded);
    check(outcome.ok, "编号用尽数据可重新加载：" + outcome.error);
    int stillId = -1;
    check(reloaded.addBook("再试", "再试", "ISBN-X", &stillId) ==
              AddBookStatus::BookIdExhausted,
          "重新加载后编号用尽状态保持");

    LibrarySnapshot nearSnapshot;
    nearSnapshot.legacyV1 = true;
    nearSnapshot.books.push_back(
        Book{maxId - 1, "接近上限", "作者", "ISBN-NEAR"});
    Library nearLibrary;
    check(nearLibrary.restoreFromSnapshot(nearSnapshot, error),
          "最大编号为上限减 1 的数据可恢复：" + error);
    int lastId = -1;
    check(nearLibrary.addBook("最后", "作者", "ISBN-LAST", &lastId) ==
                  AddBookStatus::Ok &&
              lastId == maxId,
          "最大编号为上限减 1 时可分配到 int 上限");
    int overId = -1;
    check(nearLibrary.addBook("越界", "作者", "ISBN-OVER", &overId) ==
              AddBookStatus::BookIdExhausted,
          "分配到 int 上限后再次新增返回编号用尽");
}

void testCategoryRules() {
    Library library;
    int ignoreId = 0;

    check(library.addCategory("   ", &ignoreId) == AddCategoryStatus::EmptyName,
          "全空白分类名被拒绝");
    check(library.addCategory(" 文学 ", &ignoreId) ==
              AddCategoryStatus::DuplicateName,
          "裁剪后与预设分类同名的名称被拒绝");
    check(library.renameCategory(1, "其他") ==
              RenameCategoryStatus::SystemCategory,
          "系统分类不可改名");
    check(library.deleteCategory(1, kSystemCategoryId) ==
              DeleteCategoryStatus::SystemCategory,
          "系统分类不可删除");
    check(library.renameCategory(99, "其他") == RenameCategoryStatus::NotFound,
          "改名不存在的分类返回 NotFound");

    int bookId = 0;
    check(library.addBook("书A", "作者", "ISBN-A", 99, &bookId) ==
                  AddBookStatus::CategoryNotFound &&
              bookId == 0 && library.books().empty(),
          "不存在的分类不能添加书籍且不消耗书籍编号");
    check(library.changeBookCategory(99, 2) ==
              ChangeCategoryStatus::BookNotFound,
          "调整不存在书籍的分类返回 BookNotFound");

    check(library.addBook("书A", "作者", "ISBN-A", 2, &bookId) ==
              AddBookStatus::Ok,
          "书籍可归入指定分类");
    int copy1 = 0;
    int copy2 = 0;
    library.addCopy(bookId, &copy1);
    library.addCopy(bookId, &copy2);
    int readerId = 0;
    library.addReader("读者", "13800000011", "", &readerId);
    int loanId = 0;
    check(library.borrowBook(readerId, copy1, date(2026, 1, 1), &loanId) ==
              BorrowLoanStatus::Ok,
          "准备一条在借记录");

    std::vector<CategorySummary> summaries = library.categorySummaries();
    auto findSummary = [&summaries](int id) -> const CategorySummary* {
        for (const CategorySummary& summary : summaries) {
            if (summary.categoryId == id) {
                return &summary;
            }
        }
        return nullptr;
    };
    const CategorySummary* literature = findSummary(2);
    check(literature != nullptr && literature->bookCount == 1 &&
              literature->copyCount == 2 && literature->borrowedCount == 1 &&
              literature->availableCount == 1,
          "分类汇总按未归还记录计算 1 种 / 2 册 / 已借 1 / 可借 1");
    const CategorySummary* empty = findSummary(6);
    check(empty != nullptr && empty->bookCount == 0 && empty->copyCount == 0 &&
              empty->borrowedCount == 0 && empty->availableCount == 0,
          "空分类汇总全为 0");

    // 已借出的书也可以更换分类，借阅记录与编号保持不变。
    check(library.changeBookCategory(bookId, 3) == ChangeCategoryStatus::Ok,
          "已借出的书可更换分类");
    summaries = library.categorySummaries();
    literature = findSummary(2);
    const CategorySummary* computer = findSummary(3);
    check(literature != nullptr && literature->bookCount == 0 &&
              computer != nullptr && computer->bookCount == 1 &&
              computer->borrowedCount == 1 && computer->availableCount == 1,
          "换分类后源与目标分类统计立即变化");
    check(library.findLoan(loanId) != nullptr &&
              library.findLoan(loanId)->copyId == copy1,
          "换分类不影响借阅记录");
    check(library.returnBook(loanId, date(2026, 1, 10)) ==
              ReturnLoanStatus::Ok,
          "换分类后原借阅记录仍可归还");

    int targetBookId = 0;
    library.addBook("书B", "作者", "ISBN-B", 2, &targetBookId);
    check(library.deleteCategory(2, 2) == DeleteCategoryStatus::TargetIsSource,
          "迁移目标不能是分类自身");
    check(library.deleteCategory(2, 99) ==
              DeleteCategoryStatus::TargetNotFound,
          "迁移目标不存在时删除失败");
    check(library.deleteCategory(2, 3) == DeleteCategoryStatus::Ok &&
              library.findBook(targetBookId)->categoryId == 3,
          "有书分类删除时整体迁移到目标分类");
    check(library.findCategory(2) == nullptr &&
              library.findBook(bookId)->categoryId == 3,
          "删除分类后原书籍归类改为目标分类，书籍本身保留");

    // 全部分类合计与全库一致。
    summaries = library.categorySummaries();
    std::size_t books = 0;
    std::size_t copies = 0;
    std::size_t borrowed = 0;
    std::size_t available = 0;
    for (const CategorySummary& summary : summaries) {
        books += summary.bookCount;
        copies += summary.copyCount;
        borrowed += summary.borrowedCount;
        available += summary.availableCount;
    }
    check(books == library.books().size() &&
              copies == library.copies().size(),
          "分类汇总合计与全库书籍、馆藏数量一致");
    check(borrowed + available == copies,
          "分类汇总中已借出与可借之和等于馆藏册数");

    // 冻结/借满的读者是否借书不影响分类可借册数。
    const std::size_t beforeBorrow = library.categorySummaries().front().copyCount;
    library.returnBook(loanId, date(2026, 1, 10));
    const std::size_t afterReturn = library.categorySummaries().front().copyCount;
    check(beforeBorrow == afterReturn,
          "借还操作不改变分类馆藏总数统计口径");
}

void testCategoryPersistence(const fs::path& root) {
    const fs::path file = root / "categories" / "library.txt";
    Library library;
    int travelId = 0;
    check(library.addCategory("旅行", &travelId) == AddCategoryStatus::Ok &&
              travelId == 7,
          "新增分类编号从现有最大值加 1 开始");
    check(library.renameCategory(3, "电脑") == RenameCategoryStatus::Ok,
          "普通分类可改名");
    int bookId = 0;
    check(library.addBook("游记", "作者", "ISBN-T", travelId, &bookId) ==
              AddBookStatus::Ok,
          "新书可归入新增分类");
    int migrateBookId = 0;
    check(library.addBook("文学书", "作者", "ISBN-L", 2, &migrateBookId) ==
              AddBookStatus::Ok,
          "准备待迁移书籍");
    check(library.deleteCategory(5, kSystemCategoryId) ==
              DeleteCategoryStatus::Ok,
          "空分类可直接删除");
    check(library.deleteCategory(2, travelId) == DeleteCategoryStatus::Ok,
          "有书分类可迁移后删除");
    check(library.findBook(migrateBookId)->categoryId == travelId,
          "删除有书分类后书籍整体迁移到目标分类");
    check(library.findCategory(3) != nullptr &&
              library.findCategory(3)->name == "电脑",
          "改名后分类编号不变、名称保持");

    std::string error;
    check(storage::save_library(file, library, error), "保存分类数据：" + error);
    Library loaded;
    const storage::LoadOutcome outcome = storage::load_library(file, loaded);
    check(outcome.ok, "分类数据可重新加载：" + outcome.error);
    if (!outcome.ok) {
        return;
    }
    bool namesMatch = loaded.categories().size() == 5;
    bool hasComputer = false;
    bool hasTravel = false;
    bool hasHistory = false;
    bool hasScience = false;
    for (const Category& category : loaded.categories()) {
        hasComputer = hasComputer || category.name == "电脑";
        hasTravel = hasTravel || category.name == "旅行";
        hasHistory = hasHistory || category.name == "历史";
        hasScience = hasScience || category.name == "科学";
    }
    check(namesMatch && hasComputer && hasTravel && hasHistory && !hasScience,
          "重启后分类改名、新增与删除结果保持，已删分类不复活");
    check(loaded.findBook(migrateBookId)->categoryId == travelId,
          "重启后书籍归类保持");
    int nextCategoryId = 0;
    check(loaded.addCategory("新分类", &nextCategoryId) ==
                  AddCategoryStatus::Ok &&
              nextCategoryId == 8,
          "删除后的分类编号空缺不影响安全分配");
}

// B2a：总览“全部”汇总全库（含暂未指定分类）；保留名称不能新建/改名；
// 旧文件里已有的普通分类“全部”仍能加载、保留归属，不被静默处理。
void testOverviewAndReservedName(const fs::path& root) {
    Library library;
    check(library.addCategory(" 全部 ") == AddCategoryStatus::ReservedName,
          "总览：新增带空白包围的“全部”被拒绝");
    check(library.addCategory("　全部　") == AddCategoryStatus::ReservedName,
          "总览：新增全角空白包围的“全部”被拒绝");
    check(library.addCategory("全部") == AddCategoryStatus::ReservedName,
          "总览：新增“全部”被拒绝");
    check(library.renameCategory(2, " 全部 ") ==
              RenameCategoryStatus::ReservedName,
          "总览：改名到“全部”被拒绝");
    int newCategory = 0;
    check(library.addCategory("旅行", &newCategory) == AddCategoryStatus::Ok &&
              newCategory == 7,
          "总览：保留名称被拒后分类编号未被消耗");

    int categorized = 0;
    int uncategorized = 0;
    library.addBook("已归类", "作者A", "ISBN-A", newCategory, &categorized);
    library.addBook("暂未指定", "作者B", "ISBN-B", &uncategorized);
    library.addCopy(categorized);
    library.addCopy(uncategorized);
    const CatalogSummary all = library.catalogSummary();
    check(all.bookCount == 2 && all.copyCount == 2 && all.borrowedCount == 0 &&
              all.availableCount == 2,
          "总览：全库计数包含暂未指定分类的书籍");
    std::size_t bookSum = 0;
    for (const CategorySummary& summary : library.categorySummaries()) {
        bookSum += summary.bookCount;
    }
    check(bookSum == all.bookCount,
          "总览：各分类汇总之和与全库书籍种数一致");

    // 旧 v2 文件里已有普通分类“全部”（编号 7），必须原样加载并保留归类。
    const fs::path file = root / "overview" / "library.txt";
    writeFileBytes(file,
                   "library-data 2\n"
                   "categories 7\n"
                   "1 \"未分类\"\n"
                   "2 \"文学\"\n"
                   "3 \"计算机\"\n"
                   "4 \"历史\"\n"
                   "5 \"科学\"\n"
                   "6 \"艺术\"\n"
                   "7 \"全部\"\n"
                   "books 1\n"
                   "1 7 \"备用书\" \"作者C\" \"ISBN-C\"\n"
                   "copies 0\n"
                   "readers 0\n"
                   "loans 0\n"
                   "end\n");
    Library loaded;
    const storage::LoadOutcome outcome = storage::load_library(file, loaded);
    check(outcome.ok, "总览：旧文件中的普通分类“全部”仍可加载：" +
                          outcome.error);
    if (!outcome.ok) {
        return;
    }
    check(loaded.findCategory(7) != nullptr &&
              loaded.findCategory(7)->name == "全部",
          "总览：旧文件“全部”分类的编号与名称保留");
    const Book* book = loaded.findBook(1);
    check(book != nullptr && book->categoryId == 7,
          "总览：旧文件“全部”分类中的书归类保留");
    const CatalogSummary loadedAll = loaded.catalogSummary();
    check(loadedAll.bookCount == 1 && loadedAll.copyCount == 0,
          "总览：旧文件“全部”分类中的书计入全库总览");
    check(loaded.renameCategory(7, "综合") == RenameCategoryStatus::Ok,
          "总览：旧文件“全部”分类可按普通分类改名");
    check(loaded.findCategory(kSystemCategoryId) != nullptr &&
              loaded.findCategory(kSystemCategoryId)->name ==
                  kSystemCategoryName,
          "总览：系统内部归属名称保持兼容");
}

void testV2Upgrade(const fs::path& root) {
    const fs::path dir = root / "v2-upgrade";
    std::error_code ec;
    fs::create_directories(dir, ec);
    const fs::path file = dir / "library.txt";
    const std::string legacyV2 = minimalValidV2();
    writeFileBytes(file, legacyV2);

    Library loaded;
    const storage::LoadOutcome outcome = storage::load_library(file, loaded);
    check(outcome.ok, "v2 文件可加载：" + outcome.error);
    if (!outcome.ok) {
        return;
    }
    check(readFileBytes(file) == legacyV2,
          "v2 只读加载不修改文件字节");
    check(loaded.copies().size() == 1 &&
              !loaded.copies()[0].receivedOn.has_value() &&
              loaded.copies()[0].location.empty(),
          "v2 馆藏的入库日期与存放位置保持未登记");

    int readerId = 0;
    std::string error;
    check(loaded.addReader("升级读者", "13800000012", "", &readerId) ==
              AddReaderStatus::Ok,
          "v2 数据上可新增读者");
    check(storage::save_library(file, loaded, error), "v2 保存升级为 v8：" + error);
    const std::string upgraded = readFileBytes(file);
    check(upgraded.rfind("library-data 9\n", 0) == 0 &&
              upgraded.find("\n1 1 - \"\" 0\n") != std::string::npos,
          "v2 升级后为 v9 且馆藏元数据未知");
    Library reloaded;
    const storage::LoadOutcome again = storage::load_library(file, reloaded);
    check(again.ok && reloaded.readers().size() == 2 &&
              reloaded.findReader(2) != nullptr &&
              reloaded.findReader(2)->name == "升级读者" &&
              reloaded.findReader(2)->phone == "13800000012" &&
              reloaded.findReader(1)->phone.empty() &&
              reloaded.findReader(1)->email.empty() &&
              reloaded.findReader(1)->legacyContact.empty(),
          "升级后的 v8 文件可重新加载：" + again.error);
}

void testV3Upgrade(const fs::path& root) {
    const fs::path dir = root / "v3-upgrade";
    std::error_code ec;
    fs::create_directories(dir, ec);
    const fs::path file = dir / "library.txt";
    const std::string legacyV3 =
        "library-data 3\n"
        "categories 1\n"
        "1 \"未分类\"\n"
        "books 1\n"
        "1 1 \"旧书\" \"作者\" \"ISBN-V3\"\n"
        "copies 1\n"
        "1 1 2024-02-29 \"三楼 A 架\"\n"
        "readers 1\n"
        "1 \"旧读者\"\n"
        "loans 1\n"
        "1 1 1 2026-01-01 2026-01-31 -\n"
        "end\n";
    writeFileBytes(file, legacyV3);

    Library loaded;
    const storage::LoadOutcome outcome = storage::load_library(file, loaded);
    check(outcome.ok, "v3 文件可加载：" + outcome.error);
    if (!outcome.ok) {
        return;
    }
    check(readFileBytes(file) == legacyV3, "v3 只读加载不修改文件字节");
    check(loaded.loans().size() == 1 && loaded.loans()[0].renewals.empty(),
          "v3 借阅记录续借事件为空");

    int readerId = 0;
    std::string error;
    loaded.addReader("升级读者", "13800000013", "", &readerId);
    check(storage::save_library(file, loaded, error), "v3 保存升级为 v8：" + error);
    const std::string upgraded = readFileBytes(file);
    check(upgraded.rfind("library-data 9\n", 0) == 0 &&
              upgraded.find("\n1 1 1 2026-01-01 2026-01-31 - 0 1\n") !=
                  std::string::npos,
          "v3 升级后未归还借阅行写入 0 次续借与计费标志 1");
    Library reloaded;
    const storage::LoadOutcome again = storage::load_library(file, reloaded);
    check(again.ok && reloaded.findLoan(1) != nullptr &&
              reloaded.findLoan(1)->renewals.empty(),
          "升级后的 v8 文件可重新加载：" + again.error);
}

void testV4EarlyRenewalUpgrade(const fs::path& root) {
    const fs::path dir = root / "v4-upgrade";
    std::error_code ec;
    fs::create_directories(dir, ec);
    const fs::path file = dir / "library.txt";
    // 旧 v4 允许在借出第 5 天就续借（剩 26 天），新版本必须兼容加载且不追溯拒绝。
    const std::string legacyV4 =
        "library-data 4\n"
        "categories 1\n"
        "1 \"未分类\"\n"
        "books 1\n"
        "1 1 \"旧书V4\" \"作者\" \"ISBN-V4\"\n"
        "copies 1\n"
        "1 1 2024-02-29 \"二楼 B 架\"\n"
        "readers 1\n"
        "1 \"V4读者\"\n"
        "loans 1\n"
        "1 1 1 2026-01-01 2026-03-02 - 1 2026-01-05 2026-01-31 2026-03-02\n"
        "end\n";
    writeFileBytes(file, legacyV4);

    Library loaded;
    const storage::LoadOutcome outcome = storage::load_library(file, loaded);
    check(outcome.ok, "旧 v4 早期续借文件可兼容加载：" + outcome.error);
    if (!outcome.ok) {
        return;
    }
    check(readFileBytes(file) == legacyV4, "v4 只读加载不修改文件字节");
    check(loaded.loans().size() == 1 &&
              loaded.loans()[0].renewals.size() == 1 &&
              sameDate(loaded.loans()[0].renewals[0].renewedOn,
                       date(2026, 1, 5)),
          "v4 早期续借记录完整转换为 1 条事件");

    // 该记录第二次续借仍受新 15 天窗口约束：2026-02-10 剩 20 天拒绝，2026-02-20 剩 10 天允许
    check(loaded.renewalEligibility(1, date(2026, 2, 10)).status ==
              RenewalEligibilityStatus::NotYetOpen,
          "v4 升级前二次续借未入窗口被拒绝");
    check(loaded.renewLoan(1, date(2026, 2, 20)) ==
              RenewalEligibilityStatus::Ok,
          "v4 早期续借记录进入第二窗口后可续借第二次");

    std::string error;
    check(storage::save_library(file, loaded, error),
          "v4 保存升级为 v8：" + error);
    const std::string upgraded = readFileBytes(file);
    check(upgraded.rfind("library-data 9\n", 0) == 0 &&
              upgraded.find("\n1 1 1 2026-01-01 2026-04-01 - 2 "
                            "2026-01-05 2026-01-31 2026-03-02 "
                            "2026-02-20 2026-03-02 2026-04-01 1\n") !=
                  std::string::npos,
          "v4 升级为 v9 后保留早期历史、第二次续借事件与计费标志 1");

    Library reloaded;
    const storage::LoadOutcome again = storage::load_library(file, reloaded);
    check(again.ok && reloaded.findLoan(1) != nullptr &&
              reloaded.findLoan(1)->renewals.size() == 2 &&
              sameDate(reloaded.findLoan(1)->dueOn, date(2026, 4, 1)),
          "含早期历史的 v8 文件可再次加载：" + again.error);
}

void testV5UpgradeAndEmptyContact(const fs::path& root) {
    const fs::path dir = root / "v5-upgrade";
    std::error_code ec;
    fs::create_directories(dir, ec);
    const fs::path file = dir / "library.txt";
    const std::string legacyV5 =
        "library-data 5\n"
        "categories 1\n"
        "1 \"未分类\"\n"
        "books 1\n"
        "1 1 \"旧书V5\" \"作者\" \"ISBN-V5\"\n"
        "copies 1\n"
        "1 1 2024-02-29 \"三楼\"\n"
        "readers 1\n"
        "1 \"V5读者\"\n"
        "loans 1\n"
        "1 1 1 2026-01-01 2026-04-01 - 2 "
        "2026-01-20 2026-01-31 2026-03-02 "
        "2026-02-20 2026-03-02 2026-04-01\n"
        "end\n";
    writeFileBytes(file, legacyV5);

    Library loaded;
    const storage::LoadOutcome outcome = storage::load_library(file, loaded);
    check(outcome.ok, "v5 文件可兼容加载：" + outcome.error);
    if (!outcome.ok) {
        return;
    }
    check(readFileBytes(file) == legacyV5, "v5 只读加载不修改文件字节");
    check(loaded.readers().size() == 1 &&
              loaded.readers()[0].phone.empty() &&
              loaded.readers()[0].email.empty() &&
              loaded.readers()[0].legacyContact.empty(),
          "v5 旧读者三字段均恢复为空且不编造");

    std::string error;
    check(loaded.updateReaderContact(1, "  13900001111  ", "") ==
              UpdateReaderContactStatus::Ok,
          "可补录旧读者手机号");
    check(storage::save_library(file, loaded, error),
          "v5 补录联系方式后升级为 v8：" + error);
    const std::string upgraded = readFileBytes(file);
    check(upgraded.rfind("library-data 9\n", 0) == 0 &&
              upgraded.find("\n1 \"V5读者\" \"13900001111\" \"\" \"\" 1\n") !=
                  std::string::npos,
          "v5 升级为 v9 后保留两次续借历史并写出三字段与启用标志");

    Library reloaded;
    const storage::LoadOutcome again = storage::load_library(file, reloaded);
    check(again.ok && reloaded.findReader(1) != nullptr &&
              reloaded.findReader(1)->phone == "13900001111" &&
              reloaded.findLoan(1)->renewals.size() == 2,
          "升级后的 v8 文件可重新加载：" + again.error);
}

void testV6MigrationAndV7RoundTrip(const fs::path& root) {
    const fs::path dir = root / "v6-migration";
    std::error_code ec;
    fs::create_directories(dir, ec);
    const fs::path file = dir / "library.txt";
    const std::string v6Mixed =
        "library-data 6\n"
        "categories 6\n"
        "1 \"未分类\"\n"
        "2 \"文学\"\n"
        "3 \"计算机\"\n"
        "4 \"历史\"\n"
        "5 \"科学\"\n"
        "6 \"艺术\"\n"
        "books 0\n"
        "copies 0\n"
        "readers 6\n"
        "1 \"空读者\" \"\"\n"
        "2 \"手机号读者\" \" 13800000002 \"\n"
        "3 \"邮箱读者\" \"User+Tag@Sub.Example.COM\"\n"
        "4 \"带引号备注\" \"分机 \\\"A\\\" \\\\ 42\"\n"
        "5 \"带空格号\" \"138 0000 0005\"\n"
        "6 \"错邮箱\" \"bad@.com\"\n"
        "loans 0\n"
        "end\n";
    writeFileBytes(file, v6Mixed);

    Library loaded;
    const storage::LoadOutcome outcome = storage::load_library(file, loaded);
    check(outcome.ok, "既有 v6 混合联系方式文件可兼容加载：" + outcome.error);
    if (!outcome.ok) {
        return;
    }
    check(readFileBytes(file) == v6Mixed, "v6 混合联系方式只读加载不修改原文件");
    check(loaded.readers().size() == 6 &&
              loaded.findReader(1)->phone.empty() &&
              loaded.findReader(1)->email.empty() &&
              loaded.findReader(1)->legacyContact.empty() &&
              loaded.findReader(2)->phone == "13800000002" &&
              loaded.findReader(2)->email.empty() &&
              loaded.findReader(2)->legacyContact.empty() &&
              loaded.findReader(3)->phone.empty() &&
              loaded.findReader(3)->email == "User+Tag@Sub.Example.COM" &&
              loaded.findReader(3)->legacyContact.empty() &&
              loaded.findReader(4)->phone.empty() &&
              loaded.findReader(4)->email.empty() &&
              loaded.findReader(4)->legacyContact == "分机 \"A\" \\ 42" &&
              loaded.findReader(5)->phone.empty() &&
              loaded.findReader(5)->legacyContact == "138 0000 0005" &&
              loaded.findReader(6)->phone.empty() &&
              loaded.findReader(6)->legacyContact == "bad@.com",
          "v6 迁移准确拆分 phone / email / legacyContact，邮箱不入 phone、空格旧号不清洗");

    // 迁移库上新登记依然严格强制 phone 必填且合法、email 选填合法
    int badId = -1;
    check(loaded.addReader("新用户", "", "a@b.com", &badId) ==
                  AddReaderStatus::EmptyPhone &&
              badId == -1,
          "v6 迁移库新增读者仍拒绝空手机号");

    // 其他写操作（加书、修改第 3 位仅邮箱旧读者补全邮箱、保留第 4 位 legacyContact）升级保存为 v7
    int bookId = 0;
    check(loaded.addBook("新书", "作者", "ISBN-MIX-1", 2, &bookId) ==
              AddBookStatus::Ok,
          "v6 迁移库新增书籍准备");
    check(loaded.updateReaderContact(3, "", "New@Example.COM") ==
              UpdateReaderContactStatus::Ok,
          "缺手机号旧读者允许只修改邮箱");
    check(loaded.updateReaderContact(4, "13900000004", "") ==
              UpdateReaderContactStatus::Ok,
          "补录带旧备注读者手机号时保留其 legacyContact");
    std::string error;
    check(storage::save_library(file, loaded, error),
          "v6 迁移库保存升级为 v8：" + error);

    const std::string saved = readFileBytes(file);
    check(saved.rfind("library-data 9\n", 0) == 0 &&
              saved.find("\n4 \"带引号备注\" \"13900000004\" \"\" \"分机 \\\"A\\\" \\\\ 42\" 1\n") !=
                  std::string::npos,
          "升级 v9 后同时保存新手机号、旧转义备注与启用标志");

    Library reloaded;
    const storage::LoadOutcome again = storage::load_library(file, reloaded);
    check(again.ok && reloaded.readers().size() == 6 &&
              reloaded.findReader(1)->phone.empty() &&
              reloaded.findReader(3)->phone.empty() &&
              reloaded.findReader(3)->email == "New@Example.COM" &&
              reloaded.findReader(4)->phone == "13900000004" &&
              reloaded.findReader(4)->legacyContact == "分机 \"A\" \\ 42" &&
              reloaded.findReader(5)->legacyContact == "138 0000 0005" &&
              reloaded.findReader(6)->legacyContact == "bad@.com",
          "v8 文件二次加载后全部三字段与历史往返一致：" + again.error);
}

void testV7FineMigrationAndPaymentRoundTrip(const fs::path& root) {
    const fs::path dir = root / "v7-fine-migration";
    std::error_code ec;
    fs::create_directories(dir, ec);
    const fs::path file = dir / "library.txt";
    // v7 包含：1) 启用前已归还且当时逾期过的历史记录（应免追收 fineApplicable=0）；
    // 2) 启用时仍未归还的逾期记录（fineApplicable=1，正常计费且归还后仍计费并固定金额）。
    const std::string legacyV7 =
        "library-data 7\n"
        "categories 6\n"
        "1 \"未分类\"\n"
        "2 \"文学\"\n"
        "3 \"计算机\"\n"
        "4 \"历史\"\n"
        "5 \"科学\"\n"
        "6 \"艺术\"\n"
        "books 1\n"
        "1 3 \"编译原理\" \"Aho\" \"ISBN-V7-FINE\"\n"
        "copies 2\n"
        "1 1 2025-01-01 \"A1\"\n"
        "2 1 2025-01-01 \"A2\"\n"
        "readers 1\n"
        "1 \"迁移读者\" \"13800000077\" \"\" \"\"\n"
        "loans 2\n"
        "1 1 1 2025-10-01 2025-10-31 2025-11-10 0\n"
        "2 1 2 2025-12-01 2025-12-31 - 0\n"
        "end\n";
    writeFileBytes(file, legacyV7);

    Library loaded;
    const storage::LoadOutcome outcome = storage::load_library(file, loaded);
    check(outcome.ok, "v7 迁移文件可加载：" + outcome.error);
    if (!outcome.ok) {
        return;
    }
    check(readFileBytes(file) == legacyV7, "v7 只读加载不修改原文件字节");
    check(!loaded.findLoan(1)->fineApplicable &&
              loaded.findLoan(2)->fineApplicable,
          "v7 迁移：已归还历史免追收（false），仍未归还继续计费（true）");

    // 对未还的第 2 条先归还（2026-01-05，逾期 5 天 = 50 分）再登记付款，写回 v8 并重载
    check(loaded.returnBook(2, date(2026, 1, 5)) == ReturnLoanStatus::Ok,
          "迁移后归还第 2 条逾期借阅");
    check(loaded.findLoan(2)->fineApplicable,
          "归还后历史计费标志仍保持 true，不能重置成免追收");
    PaymentRecord pay;
    check(loaded.settleAllReaderFines(1, date(2026, 1, 5), &pay) ==
              SettleFinesStatus::Ok &&
              pay.id == 1 && pay.totalCents == 50 &&
              pay.allocations.size() == 1 &&
              pay.allocations[0].loanId == 2 &&
              pay.allocations[0].amountCents == 50,
          "只对第 2 条计费借阅收款 50 分，不追收第 1 条已还旧历史");

    std::string error;
    check(storage::save_library(file, loaded, error),
          "保存迁移与缴费为 v8：" + error);
    const std::string v8Text = readFileBytes(file);
    check(v8Text.rfind("library-data 9\n", 0) == 0 &&
              v8Text.find("\n1 1 1 2025-10-01 2025-10-31 2025-11-10 0 0\n") !=
                  std::string::npos &&
              v8Text.find("\n2 1 2 2025-12-01 2025-12-31 2026-01-05 0 1\n") !=
                  std::string::npos &&
              v8Text.find("\npayments 1\n1 1 2026-01-05 50 1\n2 50\nend\n") !=
                  std::string::npos,
          "v9 正确持久化 fineApplicable 0/1 与 payments 分配明细");

    Library reloaded;
    const storage::LoadOutcome again = storage::load_library(file, reloaded);
    check(again.ok && !reloaded.findLoan(1)->fineApplicable &&
              reloaded.findLoan(2)->fineApplicable &&
              reloaded.payments().size() == 1 &&
              reloaded.payments()[0].totalCents == 50,
          "v8 重载后免追收身份、已还计费身份与缴费事实完整保留：" + again.error);
}

}  // namespace

int main() {
    const fs::path root = makeTempRoot("main");
    testPathHelpers(root);
    testRoundTrip(root);
    testLegacyV1Migration(root);
    testV2Upgrade(root);
    testV3Upgrade(root);
    testV4EarlyRenewalUpgrade(root);
    testV5UpgradeAndEmptyContact(root);
    testV6MigrationAndV7RoundTrip(root);
    testV7FineMigrationAndPaymentRoundTrip(root);
    testEmptyAndNonContiguous(root);
    testOverduePersistence(root);
    testSaveFailure(root);
    testCorruptFiles(root);
    testChinesePath(root);
    testDefaultPathIsAbsolute();
    testIsbnNormalization(root);
    testIdExhaustion(root);
    testCategoryRules();
    testCategoryPersistence(root);
    testOverviewAndReservedName(root);

    std::cout << "CHECKS: " << gChecks << ", FAILURES: " << gFailures << "\n";
    return gFailures == 0 ? 0 : 1;
}
