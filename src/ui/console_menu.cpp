#include "ui/console_menu.h"

#include <algorithm>
#include <ctime>
#include <iostream>
#include <sstream>
#include <utility>

#include "query/borrowing_statistics.h"
#include "storage/library_store.h"
#include "util/date.h"
#include "util/text.h"

namespace {

// 馆藏状态补充标注：总数为 0 与“有册但全部借出”是两种不同情况，
// 列表、搜索、借书浏览与详情统一使用这里生成的文字。
std::string availabilityNote(const CopyAvailability& availability) {
    if (availability.total == 0) {
        return "（本馆暂未收藏）";
    }
    if (availability.available == 0) {
        return "（当前暂无可借馆藏）";
    }
    return std::string();
}

// 菜单 3/4/5 与借书栏目共用的馆藏数量摘要，保证输出格式一致。
std::string availabilitySummary(const Library& library, int bookId) {
    const CopyAvailability availability = library.copyAvailabilityOf(bookId);
    std::ostringstream summary;
    summary << "馆藏 " << availability.total << " 册，已借出 "
            << availability.borrowed << " 册，可借 " << availability.available
            << " 册" << availabilityNote(availability);
    return summary.str();
}

// 借书栏目当前范围（全部或某个分类）的整库/整分类数量摘要。
CatalogSummary scopeSummaryOf(const Library& library, int scopeCategoryId) {
    CatalogSummary summary;
    for (const Book& book : library.booksInScope(scopeCategoryId)) {
        ++summary.bookCount;
        const CopyAvailability availability = library.copyAvailabilityOf(book.id);
        summary.copyCount += availability.total;
        summary.borrowedCount += availability.borrowed;
        summary.availableCount += availability.available;
    }
    return summary;
}

// 面向用户的分类标签：系统内部归属（暂未指定分类）不显示标签；旧文件中
// 已有普通分类“全部”时附加说明，与只读总览“全部”区分。
std::string categoryLabelOf(const Library& library, int categoryId) {
    if (categoryId == kSystemCategoryId) {
        return std::string();
    }
    const Category* category = library.findCategory(categoryId);
    if (category == nullptr) {
        return std::string();
    }
    if (category->name == kOverviewName) {
        return std::string(kOverviewName) + "（自定义分类，编号 " +
               std::to_string(category->id) + "）";
    }
    return category->name;
}

// 归类目标的可读名称：系统内部归属显示为“暂不指定分类”。
std::string categoryTargetNameOf(const Library& library, int categoryId) {
    const std::string label = categoryLabelOf(library, categoryId);
    return label.empty() ? "暂不指定分类（在“全部”中可见）" : label;
}

// 借书栏目的范围名称：0 表示只读总览“全部”，否则是分类名称。
std::string scopeNameOf(const Library& library, int scopeCategoryId) {
    if (scopeCategoryId == 0) {
        return kOverviewName;
    }
    const std::string label = categoryLabelOf(library, scopeCategoryId);
    return label.empty() ? "未知分类" : label;
}

// 单册馆藏的入库日期与存放位置：未知时明确写“未登记”，不使用虚构值。
// 菜单 4/5 的馆藏明细、借书详情、快捷借书与馆藏信息查询共用。
std::string copyMetadataText(const BookCopy& copy) {
    std::ostringstream text;
    if (copy.receivedOn.has_value()) {
        text << "入库日期：" << date_util::format(*copy.receivedOn);
    } else {
        text << "入库日期未登记";
    }
    text << "，存放位置：";
    if (copy.location.empty()) {
        text << "未登记";
    } else {
        text << copy.location;
    }
    return text.str();
}

// 单册馆藏的展示行：编号、可借状态、入库日期与存放位置。
std::string copyDisplayLine(const Library& library, const BookCopy& copy) {
    return "馆藏编号 " + std::to_string(copy.id) + "（" +
           (library.isCopyOnLoan(copy.id) ? "已借出" : "可借") + "），" +
           copyMetadataText(copy);
}

// 馆藏信息查询的完整展示：编号、所属书籍、分类（沿用显示规则）、
// 入库日期、存放位置与借还状态。
void printCopyDetail(const Library& library, const BookCopy& copy) {
    const Book* book = library.findBook(copy.bookId);
    std::cout << "馆藏编号 " << copy.id;
    if (book != nullptr) {
        std::cout << "，所属书籍《" << book->title << "》";
        const std::string label = categoryLabelOf(library, book->categoryId);
        if (!label.empty()) {
            std::cout << "，分类：" << label;
        }
    }
    std::cout << "，" << copyMetadataText(copy) << "，状态："
              << (library.isCopyOnLoan(copy.id) ? "已借出" : "可借") << "。\n";
}

// 借阅资格的结论文案：读者查询结果与读者摘要共用，避免两处说法不一致。
std::string eligibilityText(BorrowEligibilityStatus status) {
    switch (status) {
        case BorrowEligibilityStatus::Ok:
            return "可以继续借书。";
        case BorrowEligibilityStatus::HasOverdue:
            return "逾期冻结中，暂时不能借书。";
        case BorrowEligibilityStatus::LimitReached:
            return "已借满，暂时不能借书。";
        case BorrowEligibilityStatus::ReaderNotFound:
        case BorrowEligibilityStatus::InvalidDate:
            return "暂时不能借书。";
    }
    return "暂时不能借书。";
}

}  // namespace

ConsoleMenu::ConsoleMenu(Library& library, std::filesystem::path dataFile)
    : library_(library), dataFile_(std::move(dataFile)) {}

std::optional<std::string> ConsoleMenu::readLine(const std::string& prompt) {
    std::cout << prompt << std::flush;
    std::string line;
    if (!std::getline(std::cin, line)) {
        return std::nullopt;
    }
    return line;
}

bool ConsoleMenu::parsePositiveInt(const std::string& raw, int& out) {
    const std::string value = text::trim(raw);
    if (value.empty()) {
        return false;
    }
    long long number = 0;
    for (const char c : value) {
        if (c < '0' || c > '9') {
            return false;
        }
        number = number * 10 + (c - '0');
        if (number > 2147483647LL) {
            return false;
        }
    }
    if (number <= 0) {
        return false;
    }
    out = static_cast<int>(number);
    return true;
}

void ConsoleMenu::printMenu() const {
    std::cout << "\n==== 图书借阅管理菜单 ====\n"
              << "1. 添加书籍信息\n"
              << "2. 给已有书籍增加一册馆藏\n"
              << "3. 列出所有书籍（显示馆藏数量汇总）\n"
              << "4. 按书名关键词搜索\n"
              << "5. 按作者姓名关键词搜索\n"
              << "6. 添加读者\n"
              << "7. 列出所有读者\n"
              << "8. 读者查询（按编号／姓名）\n"
              << "9. 借书（浏览、搜索并确认借阅）\n"
              << "10. 还书（馆藏编号／借阅编号）\n"
              << "11. 查询指定读者的借阅记录\n"
              << "12. 退出程序\n"
              << "13. 分类管理\n"
              << "14. 馆藏信息管理\n"
              << "15. 在借与逾期总览\n"
              << "16. 书籍借阅排行榜\n"
              << "提示：添加书籍、增加馆藏、添加读者、借书、还书、分类管理或馆藏信息管理\n"
              << "      修改成功后，数据会自动保存到数据文件，重启程序后仍然有效。\n";
}

void ConsoleMenu::run() {
    std::cout << "图书借阅管理程序 —— 书籍、馆藏副本、读者与借还管理\n";

    while (true) {
        printMenu();
        const auto input = readLine("\n请选择操作编号（1-16）: ");
        if (!input.has_value()) {
            std::cout << "\n输入结束，程序退出。\n";
            return;
        }

        int choice = 0;
        if (!parsePositiveInt(*input, choice) || choice < 1 || choice > 16) {
            std::cout << "无效的选项，请输入 1 到 16 之间的数字。\n";
            continue;
        }

        switch (choice) {
            case 1:
                if (!addBookFlow()) {
                    std::cout << "\n输入结束，程序退出。\n";
                    return;
                }
                break;
            case 2:
                if (!addCopyFlow()) {
                    std::cout << "\n输入结束，程序退出。\n";
                    return;
                }
                break;
            case 3:
                listBooks();
                break;
            case 4:
                if (!searchFlow(false)) {
                    std::cout << "\n输入结束，程序退出。\n";
                    return;
                }
                break;
            case 5:
                if (!searchFlow(true)) {
                    std::cout << "\n输入结束，程序退出。\n";
                    return;
                }
                break;
            case 6:
                if (!addReaderFlow()) {
                    std::cout << "\n输入结束，程序退出。\n";
                    return;
                }
                break;
            case 7:
                listReaders();
                break;
            case 8:
                if (!findReaderFlow()) {
                    std::cout << "\n输入结束，程序退出。\n";
                    return;
                }
                break;
            case 9:
                if (!borrowBrowserFlow()) {
                    std::cout << "\n输入结束，程序退出。\n";
                    return;
                }
                break;
            case 10:
                if (!returnFlow()) {
                    std::cout << "\n输入结束，程序退出。\n";
                    return;
                }
                break;
            case 11:
                if (!readerLoansFlow()) {
                    std::cout << "\n输入结束，程序退出。\n";
                    return;
                }
                break;
            case 13:
                if (!categoryMenuFlow()) {
                    std::cout << "\n输入结束，程序退出。\n";
                    return;
                }
                break;
            case 14:
                if (!copyInfoMenuFlow()) {
                    std::cout << "\n输入结束，程序退出。\n";
                    return;
                }
                break;
            case 15:
                if (!activeLoansOverviewFlow()) {
                    std::cout << "\n输入结束，程序退出。\n";
                    return;
                }
                break;
            case 16:
                if (!borrowingRankingFlow()) {
                    std::cout << "\n输入结束，程序退出。\n";
                    return;
                }
                break;
            case 12:
                std::cout << "已退出程序，数据已自动保存。\n";
                return;
            default:
                break;
        }
    }
}

bool ConsoleMenu::saveCandidate(const Library& candidate) {
    std::string error;
    if (storage::save_library(dataFile_, candidate, error)) {
        return true;
    }
    std::cout << "保存失败：" << error << "\n数据文件路径："
              << storage::path_to_utf8(dataFile_)
              << "\n本次修改未保存成功，内存与数据文件均保持原状。\n";
    return false;
}

bool ConsoleMenu::addBookFlow() {
    std::cout << "\n-- 添加书籍 --\n";
    const auto title = readLine("书名: ");
    if (!title.has_value()) {
        return false;
    }
    const auto author = readLine("作者: ");
    if (!author.has_value()) {
        return false;
    }
    const auto isbn = readLine("ISBN: ");
    if (!isbn.has_value()) {
        return false;
    }
    const auto categoryInput =
        readLine("分类编号（直接回车则暂不指定分类，在“全部”中可见；"
                 "可先在 13 分类管理中查看编号）: ");
    if (!categoryInput.has_value()) {
        return false;
    }

    int categoryId = kSystemCategoryId;
    if (!text::isBlank(*categoryInput)) {
        if (!parsePositiveInt(*categoryInput, categoryId)) {
            std::cout << "请输入有效的分类编号（直接回车则暂不指定分类）。\n";
            return true;
        }
    }

    int bookId = 0;
    Library candidate = library_;
    switch (candidate.addBook(*title, *author, *isbn, categoryId, &bookId)) {
        case AddBookStatus::Ok:
            if (!saveCandidate(candidate)) {
                return true;
            }
            library_ = std::move(candidate);
            std::cout << "已添加书籍，编号 " << bookId;
            if (categoryId == kSystemCategoryId) {
                std::cout << "，暂未指定分类（在“全部”中可见）。\n";
            } else {
                std::cout << "，分类："
                          << categoryTargetNameOf(library_, categoryId)
                          << "。\n";
            }
            break;
        case AddBookStatus::EmptyTitle:
            std::cout << "书名不能为空（或全为空白），未添加。\n";
            break;
        case AddBookStatus::EmptyAuthor:
            std::cout << "作者不能为空（或全为空白），未添加。\n";
            break;
        case AddBookStatus::EmptyIsbn:
            std::cout << "ISBN 不能为空（或全为空白），未添加。\n";
            break;
        case AddBookStatus::DuplicateIsbn:
            std::cout << "该 ISBN 已存在，未添加。\n";
            break;
        case AddBookStatus::CategoryNotFound:
            std::cout << "分类编号 " << categoryId
                      << " 不存在，未添加书籍。\n";
            break;
        case AddBookStatus::BookIdExhausted:
            std::cout << "书籍编号已用尽，无法继续添加书籍。\n";
            break;
    }
    return true;
}

bool ConsoleMenu::addCopyFlow() {
    std::cout << "\n-- 增加馆藏 --\n";
    const auto bookInput = readLine("所属书籍编号（输入 0 返回）: ");
    if (!bookInput.has_value()) {
        return false;
    }
    const std::string bookValue = text::trim(*bookInput);
    if (bookValue == "0") {
        std::cout << "已取消，未做任何修改。\n";
        return true;
    }
    int bookId = 0;
    if (!parsePositiveInt(bookValue, bookId)) {
        std::cout << "请输入有效的数字编号。\n";
        return true;
    }
    const Book* book = library_.findBook(bookId);
    if (book == nullptr) {
        std::cout << "书籍编号 " << bookId << " 不存在，未添加馆藏。\n";
        return true;
    }
    std::cout << "所属书籍：《" << book->title << "》";
    const std::string categoryLabel = categoryLabelOf(library_, book->categoryId);
    if (!categoryLabel.empty()) {
        std::cout << "  分类：" << categoryLabel;
    }
    std::cout << "\n";

    const auto dateInput =
        readLine("入库日期（直接回车使用今天，输入 - 表示未登记）: ");
    if (!dateInput.has_value()) {
        return false;
    }
    const std::string dateValue = text::trim(*dateInput);
    std::optional<date_util::Date> receivedOn;
    if (dateValue == "-") {
        receivedOn.reset();
    } else if (dateValue.empty()) {
        receivedOn = localToday();
    } else {
        date_util::Date parsed;
        if (!date_util::tryParse(dateValue, parsed)) {
            std::cout << "入库日期不合法，请输入 YYYY-MM-DD、- 或直接回车。\n";
            return true;
        }
        receivedOn = parsed;
    }

    const auto locationInput = readLine("存放位置（直接回车表示未登记）: ");
    if (!locationInput.has_value()) {
        return false;
    }
    const std::string location = text::trim(*locationInput);

    BookCopy preview;
    preview.receivedOn = receivedOn;
    preview.location = location;
    std::cout << "新增馆藏确认：所属书籍《" << book->title << "》，"
              << copyMetadataText(preview) << "。\n";
    const auto answer = readLine("确认新增吗？(y/N): ");
    if (!answer.has_value()) {
        return false;
    }
    if (!confirmed(*answer)) {
        std::cout << "已取消，未做任何修改。\n";
        return true;
    }

    int copyId = 0;
    Library candidate = library_;
    switch (candidate.addCopy(bookId, receivedOn, location, &copyId)) {
        case AddCopyStatus::Ok: {
            if (!saveCandidate(candidate)) {
                return true;
            }
            library_ = std::move(candidate);
            const BookCopy* added = library_.findCopy(copyId);
            std::cout << "已添加馆藏，馆藏编号 " << copyId << "（所属书籍 "
                      << bookId << "）";
            if (added != nullptr) {
                std::cout << "，" << copyMetadataText(*added);
            }
            std::cout << "。\n";
            break;
        }
        case AddCopyStatus::BookNotFound:
            std::cout << "书籍编号 " << bookId << " 不存在，未添加馆藏。\n";
            break;
        case AddCopyStatus::InvalidDate:
            std::cout << "入库日期不合法，未添加馆藏。\n";
            break;
        case AddCopyStatus::CopyIdExhausted:
            std::cout << "馆藏编号已用尽，无法继续添加馆藏。\n";
            break;
    }
    return true;
}

bool ConsoleMenu::searchFlow(bool byAuthor) {
    std::cout << (byAuthor ? "\n-- 按作者搜索书籍 --\n" : "\n-- 按书名搜索书籍 --\n");
    const auto keyword = readLine(byAuthor ? "作者姓名关键词: " : "书名关键词: ");
    if (!keyword.has_value()) {
        return false;
    }
    if (text::isBlank(*keyword)) {
        std::cout << "关键词不能为空。\n";
        return true;
    }

    const std::vector<Book> matches = byAuthor
        ? library_.searchByAuthor(*keyword)
        : library_.searchByTitle(*keyword);
    if (matches.empty()) {
        std::cout << "没有找到匹配的书籍。\n";
        return true;
    }

    std::cout << "找到 " << matches.size() << " 种匹配书籍：\n";
    for (const Book& book : matches) {
        std::cout << "  [" << book.id << "] 《" << book.title << "》 作者: "
                  << book.author << "  ISBN: " << book.isbn;
        const std::string categoryLabel =
            categoryLabelOf(library_, book.categoryId);
        if (!categoryLabel.empty()) {
            std::cout << "  分类：" << categoryLabel;
        }
        std::cout << "\n";
        std::cout << "        " << availabilitySummary(library_, book.id)
                  << "\n";
        const std::vector<BookCopy> copies = library_.copiesOf(book.id);
        if (copies.empty()) {
            std::cout << "        馆藏：暂无（本馆暂未收藏）\n";
            continue;
        }
        for (const BookCopy& copy : copies) {
            std::cout << "        " << copyDisplayLine(library_, copy) << "\n";
        }
    }
    return true;
}

bool ConsoleMenu::confirmed(const std::string& answer) {
    const std::string value = text::trim(answer);
    return value == "y" || value == "Y";
}

bool ConsoleMenu::categoryMenuFlow() {
    while (true) {
        std::cout << "\n-- 分类管理 --\n"
                  << "1. 查看分类及数量汇总\n"
                  << "2. 新增分类\n"
                  << "3. 修改分类名称\n"
                  << "4. 删除普通分类\n"
                  << "5. 按书籍编号调整归类\n"
                  << "0. 返回主菜单\n";
        const auto input = readLine("请选择操作编号（0-5）: ");
        if (!input.has_value()) {
            return false;
        }
        if (text::trim(*input) == "0") {
            return true;
        }
        int choice = 0;
        if (!parsePositiveInt(*input, choice) || choice < 1 || choice > 5) {
            std::cout << "无效的选项，请输入 0 到 5 之间的数字。\n";
            continue;
        }
        switch (choice) {
            case 1:
                listCategories();
                break;
            case 2:
                if (!addCategoryFlow()) {
                    return false;
                }
                break;
            case 3:
                if (!renameCategoryFlow()) {
                    return false;
                }
                break;
            case 4:
                if (!deleteCategoryFlow()) {
                    return false;
                }
                break;
            case 5:
                if (!changeBookCategoryFlow()) {
                    return false;
                }
                break;
            default:
                break;
        }
    }
}

void ConsoleMenu::listCategories() const {
    std::cout << "\n-- 分类及数量汇总 --\n";
    // “全部”是只读总览，汇总全库（含暂未指定分类的书籍），不是可编辑分类。
    const CatalogSummary all = library_.catalogSummary();
    std::cout << "  " << kOverviewName << "：" << all.bookCount
              << " 种书，馆藏 " << all.copyCount << " 册，已借出 "
              << all.borrowedCount << " 册，可借 " << all.availableCount
              << " 册\n";
    const std::vector<CategorySummary> summaries = library_.categorySummaries();
    for (const CategorySummary& summary : summaries) {
        if (summary.categoryId == kSystemCategoryId) {
            continue;  // 系统内部归属不作为普通分类行显示。
        }
        std::cout << "  [" << summary.categoryId << "] "
                  << categoryLabelOf(library_, summary.categoryId) << "："
                  << summary.bookCount << " 种书，馆藏 " << summary.copyCount
                  << " 册，已借出 " << summary.borrowedCount << " 册，可借 "
                  << summary.availableCount << " 册\n";
    }
}

bool ConsoleMenu::addCategoryFlow() {
    std::cout << "\n-- 新增分类 --\n";
    const auto name = readLine("分类名称: ");
    if (!name.has_value()) {
        return false;
    }

    int categoryId = 0;
    Library candidate = library_;
    switch (candidate.addCategory(*name, &categoryId)) {
        case AddCategoryStatus::Ok:
            if (!saveCandidate(candidate)) {
                return true;
            }
            library_ = std::move(candidate);
            std::cout << "已新增分类：编号 " << categoryId << "，名称："
                      << text::trim(*name) << "。\n";
            break;
        case AddCategoryStatus::EmptyName:
            std::cout << "分类名称不能为空（或全为空白），未新增。\n";
            break;
        case AddCategoryStatus::DuplicateName:
            std::cout << "已存在同名分类，未新增。\n";
            break;
        case AddCategoryStatus::ReservedName:
            std::cout << "“全部”是只读总览的保留名称，不能用于普通分类。\n";
            break;
        case AddCategoryStatus::CategoryIdExhausted:
            std::cout << "分类编号已用尽，无法继续新增分类。\n";
            break;
    }
    return true;
}

bool ConsoleMenu::renameCategoryFlow() {
    std::cout << "\n-- 修改分类名称 --\n";
    const auto idInput = readLine("分类编号: ");
    if (!idInput.has_value()) {
        return false;
    }
    const auto name = readLine("新的分类名称: ");
    if (!name.has_value()) {
        return false;
    }

    int categoryId = 0;
    if (!parsePositiveInt(*idInput, categoryId)) {
        std::cout << "请输入有效的数字编号。\n";
        return true;
    }

    Library candidate = library_;
    switch (candidate.renameCategory(categoryId, *name)) {
        case RenameCategoryStatus::Ok:
            if (!saveCandidate(candidate)) {
                return true;
            }
            library_ = std::move(candidate);
            std::cout << "已将分类编号 " << categoryId << " 改名为："
                      << text::trim(*name) << "。\n";
            break;
        case RenameCategoryStatus::NotFound:
            std::cout << "分类编号 " << categoryId << " 不存在。\n";
            break;
        case RenameCategoryStatus::SystemCategory:
            std::cout << "这是系统保留项，不能修改。\n";
            break;
        case RenameCategoryStatus::EmptyName:
            std::cout << "分类名称不能为空（或全为空白），未修改。\n";
            break;
        case RenameCategoryStatus::DuplicateName:
            std::cout << "已存在同名分类，未修改。\n";
            break;
        case RenameCategoryStatus::ReservedName:
            std::cout << "“全部”是只读总览的保留名称，不能用于普通分类。\n";
            break;
    }
    return true;
}

bool ConsoleMenu::deleteCategoryFlow() {
    std::cout << "\n-- 删除普通分类 --\n";
    const auto idInput = readLine("分类编号: ");
    if (!idInput.has_value()) {
        return false;
    }

    int categoryId = 0;
    if (!parsePositiveInt(*idInput, categoryId)) {
        std::cout << "请输入有效的数字编号。\n";
        return true;
    }

    const CategoryDeleteImpact impact = library_.categoryDeleteImpact(categoryId);
    if (!impact.exists) {
        std::cout << "分类编号 " << categoryId << " 不存在。\n";
        return true;
    }
    if (impact.isSystem) {
        std::cout << "这是系统保留项，不能删除。\n";
        return true;
    }

    const std::string sourceName = categoryLabelOf(library_, categoryId);
    int targetId = kSystemCategoryId;
    if (impact.bookCount != 0) {
        std::cout << "该分类下有 " << impact.bookCount << " 种书籍、"
                  << impact.copyCount
                  << " 册馆藏。请选择迁移目标分类编号（可输入 1 表示"
                     "暂不指定分类，在“全部”中可见）：";
        std::string targetInput;
        if (!std::getline(std::cin, targetInput)) {
            return false;
        }
        if (!parsePositiveInt(targetInput, targetId)) {
            std::cout << "请输入有效的数字编号。\n";
            return true;
        }
        if (targetId == categoryId) {
            std::cout << "迁移目标不能是正在删除的分类自身。\n";
            return true;
        }
        const Category* target = library_.findCategory(targetId);
        if (target == nullptr) {
            std::cout << "分类编号 " << targetId << " 不存在。\n";
            return true;
        }
        std::cout << "确认删除分类“" << sourceName << "”并将 "
                  << impact.bookCount << " 种书迁移到“"
                  << categoryTargetNameOf(library_, targetId)
                  << "”吗？(y/N): ";
    } else {
        std::cout << "确认删除空分类“" << sourceName << "”吗？(y/N): ";
    }

    std::string answer;
    if (!std::getline(std::cin, answer)) {
        return false;
    }
    if (!confirmed(answer)) {
        std::cout << "已取消，未做任何修改。\n";
        return true;
    }

    Library candidate = library_;
    switch (candidate.deleteCategory(categoryId, targetId)) {
        case DeleteCategoryStatus::Ok:
            if (!saveCandidate(candidate)) {
                return true;
            }
            library_ = std::move(candidate);
            if (impact.bookCount != 0) {
                std::cout << "已删除分类“" << sourceName << "”，"
                          << impact.bookCount << " 种书已迁移到“"
                          << categoryTargetNameOf(library_, targetId) << "”。\n";
            } else {
                std::cout << "已删除空分类“" << sourceName << "”。\n";
            }
            break;
        case DeleteCategoryStatus::NotFound:
            std::cout << "分类编号 " << categoryId << " 不存在。\n";
            break;
        case DeleteCategoryStatus::SystemCategory:
            std::cout << "这是系统保留项，不能删除。\n";
            break;
        case DeleteCategoryStatus::TargetNotFound:
            std::cout << "分类编号 " << targetId << " 不存在。\n";
            break;
        case DeleteCategoryStatus::TargetIsSource:
            std::cout << "迁移目标不能是正在删除的分类自身。\n";
            break;
    }
    return true;
}

bool ConsoleMenu::changeBookCategoryFlow() {
    std::cout << "\n-- 按书籍编号调整归类 --\n";
    const auto bookInput = readLine("书籍编号: ");
    if (!bookInput.has_value()) {
        return false;
    }
    const auto categoryInput =
        readLine("新的分类编号（输入 1 表示暂不指定分类，在“全部”中可见）: ");
    if (!categoryInput.has_value()) {
        return false;
    }

    int bookId = 0;
    int categoryId = 0;
    if (!parsePositiveInt(*bookInput, bookId) ||
        !parsePositiveInt(*categoryInput, categoryId)) {
        std::cout << "请输入有效的数字编号。\n";
        return true;
    }

    Library candidate = library_;
    switch (candidate.changeBookCategory(bookId, categoryId)) {
        case ChangeCategoryStatus::Ok: {
            if (!saveCandidate(candidate)) {
                return true;
            }
            library_ = std::move(candidate);
            const Book* book = library_.findBook(bookId);
            std::cout << "已调整归类：书籍";
            if (book != nullptr) {
                std::cout << "《" << book->title << "》（编号 " << bookId
                          << "）";
            } else {
                std::cout << "编号 " << bookId;
            }
            std::cout << " → 分类“"
                      << categoryTargetNameOf(library_, categoryId)
                      << "”。\n";
            break;
        }
        case ChangeCategoryStatus::BookNotFound:
            std::cout << "书籍编号 " << bookId << " 不存在。\n";
            break;
        case ChangeCategoryStatus::CategoryNotFound:
            std::cout << "分类编号 " << categoryId << " 不存在，未修改。\n";
            break;
    }
    return true;
}

bool ConsoleMenu::copyInfoMenuFlow() {
    while (true) {
        std::cout << "\n-- 馆藏信息管理 --\n"
                  << "1. 按馆藏编号查询\n"
                  << "2. 修改馆藏的入库日期与存放位置\n"
                  << "0. 返回主菜单\n";
        const auto input = readLine("请选择操作编号（0-2）: ");
        if (!input.has_value()) {
            return false;
        }
        const std::string value = text::trim(*input);
        if (value == "0") {
            return true;
        }
        int choice = 0;
        if (!parsePositiveInt(value, choice) || choice < 1 || choice > 2) {
            std::cout << "无效的选项，请输入 0 到 2 之间的数字。\n";
            continue;
        }
        if (choice == 1) {
            if (!queryCopyFlow()) {
                return false;
            }
        } else if (!updateCopyInfoFlow()) {
            return false;
        }
    }
}

bool ConsoleMenu::queryCopyFlow() {
    std::cout << "\n-- 按馆藏编号查询 --\n";
    const auto input = readLine("馆藏编号（输入 0 返回）: ");
    if (!input.has_value()) {
        return false;
    }
    const std::string value = text::trim(*input);
    if (value == "0") {
        std::cout << "已返回。\n";
        return true;
    }
    int copyId = 0;
    if (!parsePositiveInt(value, copyId)) {
        std::cout << "请输入有效的数字编号。\n";
        return true;
    }
    const BookCopy* copy = library_.findCopy(copyId);
    if (copy == nullptr) {
        std::cout << "馆藏编号 " << copyId << " 不存在。\n";
        return true;
    }
    printCopyDetail(library_, *copy);
    return true;
}

bool ConsoleMenu::updateCopyInfoFlow() {
    std::cout << "\n-- 修改馆藏信息 --\n";
    const auto idInput = readLine("馆藏编号（输入 0 返回）: ");
    if (!idInput.has_value()) {
        return false;
    }
    const std::string idValue = text::trim(*idInput);
    if (idValue == "0") {
        std::cout << "已返回。\n";
        return true;
    }
    int copyId = 0;
    if (!parsePositiveInt(idValue, copyId)) {
        std::cout << "请输入有效的数字编号。\n";
        return true;
    }
    const BookCopy* copy = library_.findCopy(copyId);
    if (copy == nullptr) {
        std::cout << "馆藏编号 " << copyId << " 不存在。\n";
        return true;
    }
    std::cout << "当前信息：\n";
    printCopyDetail(library_, *copy);

    const auto dateInput = readLine(
        "入库日期（直接回车保留原值，输入 - 清空为未登记，或输入 "
        "YYYY-MM-DD）: ");
    if (!dateInput.has_value()) {
        return false;
    }
    const std::string dateValue = text::trim(*dateInput);
    std::optional<date_util::Date> newDate = copy->receivedOn;
    if (dateValue == "-") {
        newDate.reset();
    } else if (!dateValue.empty()) {
        date_util::Date parsed;
        if (!date_util::tryParse(dateValue, parsed)) {
            std::cout << "入库日期不合法，本次修改已取消，未做任何改动。\n";
            return true;
        }
        newDate = parsed;
    }

    const auto locationInput = readLine(
        "存放位置（直接回车保留原值，输入 - 清空为未登记，或输入新位置）: ");
    if (!locationInput.has_value()) {
        return false;
    }
    const std::string locationValue = text::trim(*locationInput);
    std::string newLocation = copy->location;
    if (locationValue == "-") {
        newLocation.clear();
    } else if (!locationValue.empty()) {
        newLocation = locationValue;
    }

    BookCopy preview = *copy;
    preview.receivedOn = newDate;
    preview.location = text::trim(newLocation);
    bool dateDiffers = preview.receivedOn.has_value() != copy->receivedOn.has_value();
    if (!dateDiffers && preview.receivedOn.has_value()) {
        dateDiffers = date_util::compare(preview.receivedOn.value(),
                                         copy->receivedOn.value()) != 0;
    }
    if (!dateDiffers && preview.location == copy->location) {
        std::cout << "未做任何修改，数据文件未改变。\n";
        return true;
    }

    std::cout << "修改后信息：馆藏编号 " << preview.id << "（"
              << (library_.isCopyOnLoan(preview.id) ? "已借出" : "可借")
              << "），" << copyMetadataText(preview) << "。\n";
    const auto answer = readLine("确认修改吗？(y/N): ");
    if (!answer.has_value()) {
        return false;
    }
    if (!confirmed(*answer)) {
        std::cout << "已取消，未做任何修改。\n";
        return true;
    }

    Library candidate = library_;
    bool changed = false;
    switch (candidate.updateCopyInfo(copyId, newDate, newLocation, &changed)) {
        case UpdateCopyInfoStatus::Ok: {
            if (!changed) {
                std::cout << "未做任何修改，数据文件未改变。\n";
                return true;
            }
            if (!saveCandidate(candidate)) {
                return true;
            }
            library_ = std::move(candidate);
            const BookCopy* updated = library_.findCopy(copyId);
            std::cout << "已更新馆藏信息，馆藏编号 " << copyId;
            if (updated != nullptr) {
                std::cout << "，" << copyMetadataText(*updated);
            }
            std::cout << "。\n";
            break;
        }
        case UpdateCopyInfoStatus::NotFound:
            std::cout << "馆藏编号 " << copyId << " 不存在。\n";
            break;
        case UpdateCopyInfoStatus::InvalidDate:
            std::cout << "入库日期不合法，未做任何修改。\n";
            break;
    }
    return true;
}

void ConsoleMenu::listBooks() const {
    std::cout << "\n-- 书籍列表 --\n";
    const std::vector<Book>& books = library_.books();
    if (books.empty()) {
        std::cout << "暂无书籍。\n";
        return;
    }

    std::cout << "共 " << books.size() << " 种书籍，馆藏总册数 "
              << library_.copies().size() << " 册：\n";
    for (const Book& book : books) {
        std::cout << "  [" << book.id << "] 《" << book.title << "》 作者: "
                  << book.author << "  ISBN: " << book.isbn;
        const std::string categoryLabel =
            categoryLabelOf(library_, book.categoryId);
        if (!categoryLabel.empty()) {
            std::cout << "  分类：" << categoryLabel;
        }
        std::cout << "  | " << availabilitySummary(library_, book.id) << "\n";
    }
}

bool ConsoleMenu::addReaderFlow() {
    std::cout << "\n-- 添加读者 --\n";
    const auto name = readLine("姓名: ");
    if (!name.has_value()) {
        return false;
    }

    int readerId = 0;
    Library candidate = library_;
    switch (candidate.addReader(*name, &readerId)) {
        case AddReaderStatus::Ok:
            if (!saveCandidate(candidate)) {
                return true;
            }
            library_ = std::move(candidate);
            std::cout << "已添加读者，编号 " << readerId << "，姓名："
                      << text::trim(*name) << "。\n";
            break;
        case AddReaderStatus::EmptyName:
            std::cout << "姓名不能为空（或全为空白），未添加。\n";
            break;
        case AddReaderStatus::ReaderIdExhausted:
            std::cout << "读者编号已用尽，无法继续添加读者。\n";
            break;
    }
    return true;
}

void ConsoleMenu::listReaders() const {
    std::cout << "\n-- 读者列表 --\n";
    const std::vector<Reader>& readers = library_.readers();
    if (readers.empty()) {
        std::cout << "暂无读者。\n";
        return;
    }

    std::cout << "共 " << readers.size() << " 位读者：\n";
    for (const Reader& reader : readers) {
        std::cout << "  [" << reader.id << "] " << reader.name << "\n";
    }
}

bool ConsoleMenu::findReaderFlow() {
    for (;;) {
        std::cout << "\n-- 读者查询 --\n";
        std::cout << "1. 按读者编号查询\n";
        std::cout << "2. 按姓名关键词查找\n";
        std::cout << "0. 返回主菜单\n";
        const auto choice = readLine("请选择操作编号（0-2）: ");
        if (!choice.has_value()) {
            return false;
        }
        const std::string choiceValue = text::trim(*choice);
        if (choiceValue == "0") {
            return true;
        }
        if (choiceValue == "1") {
            const auto input = readLine("读者编号（输入 0 返回）: ");
            if (!input.has_value()) {
                return false;
            }
            const std::string value = text::trim(*input);
            if (value == "0") {
                std::cout << "已取消。\n";
                continue;
            }
            int readerId = 0;
            if (!parsePositiveInt(value, readerId)) {
                std::cout << "请输入有效的数字编号。\n";
                continue;
            }
            if (library_.findReader(readerId) == nullptr) {
                std::cout << "读者编号 " << readerId << " 不存在。\n";
                continue;
            }
            if (!readerDetailFlow(readerId)) {
                return false;
            }
            continue;
        }
        if (choiceValue == "2") {
            const auto input = readLine("姓名关键词（输入 0 返回）: ");
            if (!input.has_value()) {
                return false;
            }
            const std::string keyword = text::trim(*input);
            if (keyword == "0") {
                std::cout << "已取消。\n";
                continue;
            }
            if (keyword.empty()) {
                std::cout << "关键词不能为空。\n";
                continue;
            }
            const std::vector<Reader> matches =
                library_.searchReadersByName(keyword);
            if (matches.empty()) {
                std::cout << "没有找到匹配的读者。\n";
                continue;
            }
            std::cout << "共 " << matches.size() << " 位读者：\n";
            for (const Reader& reader : matches) {
                const BorrowEligibility eligibility =
                    library_.borrowEligibility(reader.id, localToday());
                std::cout << "  [" << reader.id << "] " << reader.name
                          << "：当前在借 " << eligibility.activeCount
                          << " 册（上限 " << kMaxActiveLoans << " 册），逾期 "
                          << eligibility.overdueCount << " 册，"
                          << eligibilityText(eligibility.status) << "\n";
            }
            const auto pick = readLine("选择读者编号（输入 0 返回）: ");
            if (!pick.has_value()) {
                return false;
            }
            const std::string pickValue = text::trim(*pick);
            if (pickValue == "0") {
                std::cout << "已取消。\n";
                continue;
            }
            int readerId = 0;
            if (!parsePositiveInt(pickValue, readerId)) {
                std::cout << "请输入有效的数字编号。\n";
                continue;
            }
            const bool inResults = std::any_of(
                matches.begin(), matches.end(),
                [readerId](const Reader& reader) {
                    return reader.id == readerId;
                });
            if (!inResults) {
                std::cout << "读者编号 " << readerId << " 不在查询结果中。\n";
                continue;
            }
            if (!readerDetailFlow(readerId)) {
                return false;
            }
            continue;
        }
        std::cout << "请输入 0 到 2 之间的数字。\n";
    }
}

void ConsoleMenu::printReaderSummary(int readerId) const {
    const Reader* reader = library_.findReader(readerId);
    if (reader == nullptr) {
        return;
    }
    const BorrowEligibility eligibility =
        library_.borrowEligibility(readerId, localToday());
    std::cout << "读者编号 " << reader->id << "，姓名：" << reader->name
              << "，当前在借 " << eligibility.activeCount << " 册（上限 "
              << kMaxActiveLoans << " 册），逾期 " << eligibility.overdueCount
              << " 册，" << eligibilityText(eligibility.status) << "\n";
}

void ConsoleMenu::printUnreturnedLoans(int readerId) const {
    const date_util::Date today = localToday();
    bool any = false;
    for (const Loan& loan : library_.loans()) {
        if (loan.readerId != readerId || loan.returnedOn.has_value()) {
            continue;
        }
        if (!any) {
            std::cout << "当前未归还借阅：\n";
        }
        any = true;
        const BookCopy* copy = library_.findCopy(loan.copyId);
        const Book* book =
            copy != nullptr ? library_.findBook(copy->bookId) : nullptr;
        std::cout << "  [" << loan.id << "] ";
        if (book != nullptr) {
            std::cout << "《" << book->title << "》 ";
        }
        std::cout << "馆藏编号 " << loan.copyId << "，借出日期 "
                  << date_util::format(loan.borrowedOn) << "，当前应还日期 "
                  << date_util::format(loan.dueOn) << "，"
                  << (library_.isLoanOverdue(loan, today) ? "已逾期" : "未逾期")
                  << "，续借次数 " << loan.renewals.size() << "/"
                  << kMaxRenewals << "\n";
    }
    if (!any) {
        std::cout << "当前没有未归还的借阅记录。\n";
    }
}

void ConsoleMenu::printReaderHistory(int readerId) const {
    const date_util::Date today = localToday();
    const std::vector<Loan> loans = library_.loansOfReader(readerId);
    if (loans.empty()) {
        std::cout << "暂无借阅记录。\n";
        return;
    }
    std::cout << "历史借阅记录：\n";
    for (const Loan& loan : loans) {
        const BookCopy* copy = library_.findCopy(loan.copyId);
        const Book* book =
            copy != nullptr ? library_.findBook(copy->bookId) : nullptr;
        std::cout << "  [" << loan.id << "] ";
        if (book != nullptr) {
            std::cout << "《" << book->title << "》 ";
        }
        std::cout << "馆藏编号 " << loan.copyId << "，借出日期 "
                  << date_util::format(loan.borrowedOn) << "，应还日期 "
                  << date_util::format(loan.dueOn) << "，续借次数 "
                  << loan.renewals.size() << "/" << kMaxRenewals;
        for (std::size_t idx = 0; idx < loan.renewals.size(); ++idx) {
            const Renewal& renewal = loan.renewals[idx];
            std::cout << "；第 " << (idx + 1) << " 次续借：续借日期 "
                      << date_util::format(renewal.renewedOn)
                      << "，延期前应还日期 "
                      << date_util::format(renewal.previousDueOn)
                      << "，延期后应还日期 "
                      << date_util::format(renewal.newDueOn);
        }
        std::cout << "，归还日期：";
        switch (library_.loanDisplayState(loan, today)) {
            case LoanDisplayState::Returned:
                std::cout << date_util::format(loan.returnedOn.value());
                break;
            case LoanDisplayState::Active:
                std::cout << "未归还";
                break;
            case LoanDisplayState::Overdue:
                std::cout << "未归还（逾期）";
                break;
        }
        std::cout << "\n";
    }
}

bool ConsoleMenu::readerDetailFlow(int readerId) {
    for (;;) {
        if (library_.findReader(readerId) == nullptr) {
            std::cout << "读者编号 " << readerId << " 不存在。\n";
            return true;
        }
        std::cout << "\n-- 读者详情 --\n";
        printReaderSummary(readerId);
        printUnreturnedLoans(readerId);
        std::cout << "1. 归还所选借阅\n";
        std::cout << "2. 续借所选借阅\n";
        std::cout << "3. 查看完整历史\n";
        std::cout << "0. 返回\n";
        const auto choice = readLine("请选择操作编号（0-3）: ");
        if (!choice.has_value()) {
            return false;
        }
        const std::string choiceValue = text::trim(*choice);
        if (choiceValue == "0") {
            return true;
        }
        if (choiceValue == "1") {
            if (!selectLoanForReturn(readerId)) {
                return false;
            }
            continue;
        }
        if (choiceValue == "2") {
            if (!renewLoanFlow(readerId)) {
                return false;
            }
            continue;
        }
        if (choiceValue == "3") {
            printReaderHistory(readerId);
            continue;
        }
        std::cout << "请输入 0 到 3 之间的数字。\n";
    }
}

bool ConsoleMenu::selectLoanForReturn(int readerId) {
    const auto input = readLine("借阅编号（输入 0 返回）: ");
    if (!input.has_value()) {
        return false;
    }
    const std::string value = text::trim(*input);
    if (value == "0") {
        std::cout << "已取消。\n";
        return true;
    }
    int loanId = 0;
    if (!parsePositiveInt(value, loanId)) {
        std::cout << "请输入有效的数字编号。\n";
        return true;
    }
    const Loan* loan = library_.findLoan(loanId);
    if (loan == nullptr) {
        std::cout << "借阅编号 " << loanId << " 不存在。\n";
        return true;
    }
    if (loan->readerId != readerId) {
        std::cout << "借阅编号 " << loanId << " 不属于读者 " << readerId
                  << "，不能归还。\n";
        return true;
    }
    if (loan->returnedOn.has_value()) {
        std::cout << "该借阅记录已归还，不能重复归还。\n";
        return true;
    }
    return confirmAndReturnLoan(loanId);
}

date_util::Date ConsoleMenu::localToday() {
    const std::time_t now = std::time(nullptr);
    std::tm local{};
#ifdef _WIN32
    localtime_s(&local, &now);
#else
    localtime_r(&now, &local);
#endif
    return date_util::Date{local.tm_year + 1900, local.tm_mon + 1,
                           local.tm_mday};
}

std::vector<Book> ConsoleMenu::borrowResults(
    int scopeCategoryId,
    const std::string& titleKeyword,
    const std::string& authorKeyword) const {
    if (!authorKeyword.empty()) {
        return library_.searchByAuthorInScope(scopeCategoryId, authorKeyword);
    }
    if (!titleKeyword.empty()) {
        return library_.searchByTitleInScope(scopeCategoryId, titleKeyword);
    }
    return library_.booksInScope(scopeCategoryId);
}

void ConsoleMenu::printBorrowResults(int scopeCategoryId,
                                     const std::string& titleKeyword,
                                     const std::string& authorKeyword) const {
    std::cout << "\n-- 借书：浏览与筛选 --\n";
    const CatalogSummary scope = scopeSummaryOf(library_, scopeCategoryId);
    std::cout << "当前范围：" << scopeNameOf(library_, scopeCategoryId)
              << "（书籍 " << scope.bookCount << " 种，馆藏 " << scope.copyCount
              << " 册，已借出 " << scope.borrowedCount << " 册，可借 "
              << scope.availableCount << " 册）\n";
    if (!authorKeyword.empty()) {
        std::cout << "搜索条件：作者姓名包含“" << authorKeyword << "”\n";
    } else if (!titleKeyword.empty()) {
        std::cout << "搜索条件：书名包含“" << titleKeyword << "”\n";
    } else {
        std::cout << "搜索条件：无\n";
    }

    const std::vector<Book> results =
        borrowResults(scopeCategoryId, titleKeyword, authorKeyword);
    if (results.empty()) {
        if (!titleKeyword.empty() || !authorKeyword.empty()) {
            std::cout << "没有找到匹配的书籍。\n";
        } else if (scopeCategoryId == 0) {
            std::cout << "暂无书籍。\n";
        } else {
            std::cout << "当前分类暂无书籍。\n";
        }
        return;
    }

    std::cout << "共 " << results.size() << " 种书籍：\n";
    for (const Book& book : results) {
        std::cout << "  [" << book.id << "] 《" << book.title << "》 作者: "
                  << book.author << "  ISBN: " << book.isbn;
        const std::string categoryLabel =
            categoryLabelOf(library_, book.categoryId);
        if (!categoryLabel.empty()) {
            std::cout << "  分类：" << categoryLabel;
        }
        std::cout << "  | " << availabilitySummary(library_, book.id) << "\n";
    }
}

bool ConsoleMenu::chooseBorrowScope(int& scopeCategoryId,
                                    std::string& titleKeyword,
                                    std::string& authorKeyword) {
    std::cout << "\n-- 选择分类范围 --\n";
    const std::vector<CategorySummary> summaries = library_.categorySummaries();
    for (const CategorySummary& summary : summaries) {
        if (summary.categoryId == kSystemCategoryId) {
            continue;  // 系统内部归属不作为可选筛选范围展示。
        }
        std::cout << "  [" << summary.categoryId << "] "
                  << categoryLabelOf(library_, summary.categoryId) << "："
                  << summary.bookCount << " 种书，馆藏 " << summary.copyCount
                  << " 册\n";
    }
    const auto input = readLine(
        "分类编号（输入 0 取消，切回全部请使用“切回全部”操作）: ");
    if (!input.has_value()) {
        return false;
    }
    const std::string value = text::trim(*input);
    if (value == "0") {
        std::cout << "已取消，当前范围不变。\n";
        return true;
    }
    int categoryId = 0;
    if (!parsePositiveInt(value, categoryId) ||
        categoryId == kSystemCategoryId ||
        library_.findCategory(categoryId) == nullptr) {
        std::cout << "分类编号无效或不是可筛选的普通分类。\n";
        return true;
    }
    scopeCategoryId = categoryId;
    titleKeyword.clear();
    authorKeyword.clear();
    std::cout << "已切换到分类“" << categoryLabelOf(library_, categoryId)
              << "”，搜索条件已清空。\n";
    return true;
}

bool ConsoleMenu::borrowDetailFlow(int scopeCategoryId,
                                   const std::string& titleKeyword,
                                   const std::string& authorKeyword) {
    std::cout << "\n-- 书籍详情与借阅 --\n";
    const auto bookInput = readLine("输入书籍编号查看详情（输入 0 取消）: ");
    if (!bookInput.has_value()) {
        return false;
    }
    const std::string bookValue = text::trim(*bookInput);
    if (bookValue == "0") {
        std::cout << "已取消。\n";
        return true;
    }
    int bookId = 0;
    if (!parsePositiveInt(bookValue, bookId)) {
        std::cout << "请输入有效的数字编号。\n";
        return true;
    }

    const std::vector<Book> results =
        borrowResults(scopeCategoryId, titleKeyword, authorKeyword);
    const Book* book = nullptr;
    for (const Book& candidate : results) {
        if (candidate.id == bookId) {
            book = &candidate;
            break;
        }
    }
    if (book == nullptr) {
        std::cout << "书籍编号 " << bookId << " 不在当前结果中。\n";
        return true;
    }

    std::cout << "\n书籍详情：\n  [" << book->id << "] 《" << book->title
              << "》 作者: " << book->author << "  ISBN: " << book->isbn;
    const std::string categoryLabel =
        categoryLabelOf(library_, book->categoryId);
    if (!categoryLabel.empty()) {
        std::cout << "  分类：" << categoryLabel;
    }
    std::cout << "\n  " << availabilitySummary(library_, bookId) << "\n";

    const std::vector<BookCopy> copies = library_.copiesOf(bookId);
    if (copies.empty()) {
        std::cout << "  馆藏：暂无（本馆暂未收藏），无法借阅。\n";
        return true;
    }
    std::cout << "  馆藏明细：\n";
    for (const BookCopy& copy : copies) {
        std::cout << "  " << copyDisplayLine(library_, copy) << "\n";
    }
    if (library_.copyAvailabilityOf(bookId).available == 0) {
        std::cout << "  当前暂无可借馆藏，无法确认借阅。\n";
        return true;
    }

    const auto copyInput = readLine("选择要借出的馆藏编号（输入 0 取消）: ");
    if (!copyInput.has_value()) {
        return false;
    }
    const std::string copyValue = text::trim(*copyInput);
    if (copyValue == "0") {
        std::cout << "已取消。\n";
        return true;
    }
    int copyId = 0;
    if (!parsePositiveInt(copyValue, copyId)) {
        std::cout << "请输入有效的数字编号。\n";
        return true;
    }
    const BookCopy* copy = library_.findCopy(copyId);
    if (copy == nullptr || copy->bookId != bookId) {
        std::cout << "馆藏编号 " << copyId << " 不属于该书籍。\n";
        return true;
    }
    if (library_.isCopyOnLoan(copyId)) {
        std::cout << "馆藏编号 " << copyId << " 已借出且尚未归还。\n";
        return true;
    }
    return borrowConfirmationFlow(copyId);
}

bool ConsoleMenu::quickBorrowFlow() {
    std::cout << "\n-- 快捷借书 --\n";
    const auto copyInput = readLine("输入馆藏编号（输入 0 返回）: ");
    if (!copyInput.has_value()) {
        return false;
    }
    const std::string value = text::trim(*copyInput);
    if (value == "0") {
        std::cout << "已取消。\n";
        return true;
    }
    int copyId = 0;
    if (!parsePositiveInt(value, copyId)) {
        std::cout << "请输入有效的数字编号。\n";
        return true;
    }
    const BookCopy* copy = library_.findCopy(copyId);
    if (copy == nullptr) {
        std::cout << "馆藏编号 " << copyId << " 不存在。\n";
        return true;
    }
    const Book* book = library_.findBook(copy->bookId);
    std::cout << "快捷借书：";
    if (book != nullptr) {
        std::cout << "《" << book->title << "》，";
    }
    std::cout << "馆藏编号 " << copyId;
    if (library_.isCopyOnLoan(copyId)) {
        std::cout << " 已借出且尚未归还（" << copyMetadataText(*copy)
                  << "）。\n";
        return true;
    }
    std::cout << "，可借（" << copyMetadataText(*copy) << "）。\n";
    return borrowConfirmationFlow(copyId);
}

bool ConsoleMenu::borrowConfirmationFlow(int copyId) {
    const auto readerInput = readLine("读者编号（输入 0 取消）: ");
    if (!readerInput.has_value()) {
        return false;
    }
    const std::string readerValue = text::trim(*readerInput);
    if (readerValue == "0") {
        std::cout << "已取消借阅，未做任何修改。\n";
        return true;
    }
    int readerId = 0;
    if (!parsePositiveInt(readerValue, readerId)) {
        std::cout << "请输入有效的数字编号。\n";
        return true;
    }
    const Reader* reader = library_.findReader(readerId);
    if (reader == nullptr) {
        std::cout << "读者编号 " << readerId << " 不存在。\n";
        return true;
    }

    const BookCopy* copy = library_.findCopy(copyId);
    const Book* book =
        copy != nullptr ? library_.findBook(copy->bookId) : nullptr;
    const date_util::Date today = localToday();
    const date_util::Date due = date_util::addDays(today, 30);
    std::cout << "\n借阅确认：读者 " << reader->name << "（编号 " << readerId
              << "）";
    if (book != nullptr) {
        std::cout << "，《" << book->title << "》";
    }
    std::cout << "，馆藏编号 " << copyId;
    if (copy != nullptr) {
        std::cout << "（" << copyMetadataText(*copy) << "）";
    }
    std::cout << "，借出日期 "
              << date_util::format(today) << "，应还日期 "
              << date_util::format(due) << "。\n";
    const auto answer = readLine("确认借阅吗？(y/N): ");
    if (!answer.has_value()) {
        return false;
    }
    if (!confirmed(*answer)) {
        std::cout << "已取消借阅，未做任何修改。\n";
        return true;
    }

    int loanId = 0;
    Library candidate = library_;
    switch (candidate.borrowBook(readerId, copyId, today, &loanId)) {
        case BorrowLoanStatus::Ok: {
            if (!saveCandidate(candidate)) {
                return true;
            }
            library_ = std::move(candidate);
            const Loan* loan = library_.findLoan(loanId);
            const BookCopy* borrowedCopy = library_.findCopy(copyId);
            const Book* borrowedBook =
                borrowedCopy != nullptr ? library_.findBook(borrowedCopy->bookId)
                                        : nullptr;
            const Reader* borrowedReader = library_.findReader(readerId);
            std::cout << "借阅成功：借阅编号 " << loanId;
            if (borrowedBook != nullptr) {
                std::cout << "，书籍《" << borrowedBook->title << "》";
            }
            if (borrowedReader != nullptr) {
                std::cout << "，读者 " << borrowedReader->name;
            }
            std::cout << "，馆藏编号 " << copyId << "，借出日期 "
                      << date_util::format(loan->borrowedOn) << "，应还日期 "
                      << date_util::format(loan->dueOn) << "。\n";
            break;
        }
        case BorrowLoanStatus::ReaderNotFound:
            std::cout << "读者编号 " << readerId << " 不存在，借书失败。\n";
            break;
        case BorrowLoanStatus::CopyNotFound:
            std::cout << "馆藏编号 " << copyId << " 不存在，借书失败。\n";
            break;
        case BorrowLoanStatus::AlreadyBorrowed:
            std::cout << "馆藏编号 " << copyId << " 已借出且尚未归还，"
                      << "借书失败。\n";
            break;
        case BorrowLoanStatus::HasOverdue: {
            const BorrowEligibility eligibility =
                library_.borrowEligibility(readerId, today);
            std::cout << "读者编号 " << readerId << " 有 "
                      << eligibility.overdueCount
                      << " 册逾期未还，处于逾期冻结状态，借书失败。\n";
            break;
        }
        case BorrowLoanStatus::LimitReached:
            std::cout << "读者编号 " << readerId << " 已借满 "
                      << kMaxActiveLoans << " 册，借书失败。\n";
            break;
        case BorrowLoanStatus::DueDateOutOfRange:
            std::cout << "应还日期超出有效范围（0001 到 9999 年），"
                      << "借书失败。\n";
            break;
        case BorrowLoanStatus::BorrowedBeforePreviousReturn:
            std::cout << "借出日期早于该册最近一次归还日期，借书失败。\n";
            break;
        case BorrowLoanStatus::InvalidDate:
            std::cout << "借出日期不合法，借书失败。\n";
            break;
        case BorrowLoanStatus::LoanIdExhausted:
            std::cout << "借阅编号已用尽，无法继续借书。\n";
            break;
    }
    return true;
}

bool ConsoleMenu::borrowBrowserFlow() {
    int scopeCategoryId = 0;  // 0 表示“全部”
    std::string titleKeyword;
    std::string authorKeyword;

    while (true) {
        printBorrowResults(scopeCategoryId, titleKeyword, authorKeyword);
        std::cout << "操作：\n"
                  << "1. 选择分类范围\n"
                  << "2. 切回全部\n"
                  << "3. 按书名关键词查找\n"
                  << "4. 按作者关键词查找\n"
                  << "5. 清除搜索条件\n"
                  << "6. 查看书籍详情并借阅\n"
                  << "7. 快捷借书（直接输入馆藏编号）\n"
                  << "0. 返回主菜单\n";
        const auto input = readLine("请选择操作编号（0-7）: ");
        if (!input.has_value()) {
            return false;
        }
        if (text::trim(*input) == "0") {
            return true;
        }
        int choice = 0;
        if (!parsePositiveInt(*input, choice) || choice < 1 || choice > 7) {
            std::cout << "无效的选项，请输入 0 到 7 之间的数字。\n";
            continue;
        }
        switch (choice) {
            case 1:
                if (!chooseBorrowScope(scopeCategoryId, titleKeyword,
                                       authorKeyword)) {
                    return false;
                }
                break;
            case 2:
                if (scopeCategoryId == 0 && titleKeyword.empty() &&
                    authorKeyword.empty()) {
                    std::cout << "当前已经是“全部”，也没有搜索条件。\n";
                } else {
                    scopeCategoryId = 0;
                    titleKeyword.clear();
                    authorKeyword.clear();
                    std::cout << "已切回全部，搜索条件已清空。\n";
                }
                break;
            case 3: {
                const auto keyword = readLine("书名关键词（输入 0 取消）: ");
                if (!keyword.has_value()) {
                    return false;
                }
                const std::string value = text::trim(*keyword);
                if (value == "0") {
                    std::cout << "已取消。\n";
                    break;
                }
                if (value.empty()) {
                    std::cout << "关键词不能为空。\n";
                    break;
                }
                titleKeyword = value;
                authorKeyword.clear();
                std::cout << "已按书名筛选。\n";
                break;
            }
            case 4: {
                const auto keyword = readLine("作者关键词（输入 0 取消）: ");
                if (!keyword.has_value()) {
                    return false;
                }
                const std::string value = text::trim(*keyword);
                if (value == "0") {
                    std::cout << "已取消。\n";
                    break;
                }
                if (value.empty()) {
                    std::cout << "关键词不能为空。\n";
                    break;
                }
                authorKeyword = value;
                titleKeyword.clear();
                std::cout << "已按作者筛选。\n";
                break;
            }
            case 5:
                if (titleKeyword.empty() && authorKeyword.empty()) {
                    std::cout << "当前没有搜索条件。\n";
                } else {
                    titleKeyword.clear();
                    authorKeyword.clear();
                    std::cout << "已清除搜索条件，当前分类范围保持不变。\n";
                }
                break;
            case 6:
                if (!borrowDetailFlow(scopeCategoryId, titleKeyword,
                                      authorKeyword)) {
                    return false;
                }
                break;
            case 7:
                if (!quickBorrowFlow()) {
                    return false;
                }
                break;
            default:
                break;
        }
    }
}

bool ConsoleMenu::returnFlow() {
    for (;;) {
        std::cout << "\n-- 还书 --\n";
        std::cout << "1. 按馆藏编号归还\n";
        std::cout << "2. 按借阅编号归还\n";
        std::cout << "0. 返回主菜单\n";
        const auto choice = readLine("请选择操作编号（0-2）: ");
        if (!choice.has_value()) {
            return false;
        }
        const std::string choiceValue = text::trim(*choice);
        if (choiceValue == "0") {
            return true;
        }
        if (choiceValue == "1") {
            const auto input = readLine("馆藏编号（输入 0 返回）: ");
            if (!input.has_value()) {
                return false;
            }
            const std::string value = text::trim(*input);
            if (value == "0") {
                std::cout << "已取消，未做任何修改。\n";
                continue;
            }
            int copyId = 0;
            if (!parsePositiveInt(value, copyId)) {
                std::cout << "请输入有效的数字编号。\n";
                continue;
            }
            if (library_.findCopy(copyId) == nullptr) {
                std::cout << "馆藏编号 " << copyId << " 不存在。\n";
                continue;
            }
            const Loan* loan = library_.findActiveLoanByCopy(copyId);
            if (loan == nullptr) {
                std::cout << "该馆藏当前没有待归还借阅。\n";
                continue;
            }
            if (!confirmAndReturnLoan(loan->id)) {
                return false;
            }
            continue;
        }
        if (choiceValue == "2") {
            const auto input = readLine("借阅编号（输入 0 返回）: ");
            if (!input.has_value()) {
                return false;
            }
            const std::string value = text::trim(*input);
            if (value == "0") {
                std::cout << "已取消，未做任何修改。\n";
                continue;
            }
            int loanId = 0;
            if (!parsePositiveInt(value, loanId)) {
                std::cout << "请输入有效的数字编号。\n";
                continue;
            }
            const Loan* loan = library_.findLoan(loanId);
            if (loan == nullptr) {
                std::cout << "借阅编号 " << loanId << " 不存在，还书失败。\n";
                continue;
            }
            if (loan->returnedOn.has_value()) {
                std::cout << "该借阅记录已于 "
                          << date_util::format(loan->returnedOn.value())
                          << " 归还，不能重复归还。\n";
                continue;
            }
            if (!confirmAndReturnLoan(loanId)) {
                return false;
            }
            continue;
        }
        std::cout << "请输入 0 到 2 之间的数字。\n";
    }
}

bool ConsoleMenu::confirmAndReturnLoan(int loanId) {
    const Loan* loan = library_.findLoan(loanId);
    if (loan == nullptr) {
        std::cout << "借阅编号 " << loanId << " 不存在。\n";
        return true;
    }
    if (loan->returnedOn.has_value()) {
        std::cout << "该借阅记录已归还，不能重复归还。\n";
        return true;
    }

    const int copyId = loan->copyId;
    const int readerId = loan->readerId;
    const BookCopy* copy = library_.findCopy(copyId);
    const Book* book =
        copy != nullptr ? library_.findBook(copy->bookId) : nullptr;
    const Reader* reader = library_.findReader(readerId);
    const date_util::Date today = localToday();
    const std::string title =
        book != nullptr ? book->title : std::string("未知书籍");

    std::cout << "归还确认：读者编号 " << readerId;
    if (reader != nullptr) {
        std::cout << "（" << reader->name << "）";
    }
    std::cout << "，书籍《" << title << "》，馆藏编号 " << copyId
              << "，借阅编号 " << loan->id << "，当前应还日期 "
              << date_util::format(loan->dueOn) << "，"
              << (library_.isLoanOverdue(*loan, today) ? "已逾期" : "未逾期")
              << "。\n";
    const auto confirm = readLine("确认归还吗？(y/N): ");
    if (!confirm.has_value()) {
        return false;
    }
    if (!confirmed(*confirm)) {
        std::cout << "已取消归还，未做任何修改。\n";
        return true;
    }

    Library candidate = library_;
    switch (candidate.returnBook(loanId, today)) {
        case ReturnLoanStatus::Ok:
            if (!saveCandidate(candidate)) {
                return true;
            }
            library_ = std::move(candidate);
            std::cout << "归还成功：借阅编号 " << loanId << "，书籍《" << title
                      << "》，馆藏编号 " << copyId << "，归还日期 "
                      << date_util::format(today) << "。\n";
            break;
        case ReturnLoanStatus::LoanNotFound:
            std::cout << "借阅编号 " << loanId << " 不存在，还书失败。\n";
            break;
        case ReturnLoanStatus::AlreadyReturned:
            std::cout << "该借阅记录已经归还，不能重复归还。\n";
            break;
        case ReturnLoanStatus::ReturnBeforeBorrow:
            std::cout << "归还日期不能早于借出日期，还书失败。\n";
            break;
        case ReturnLoanStatus::ReturnBeforeRenewal:
            std::cout << "归还日期不能早于续借日期，还书失败。\n";
            break;
        case ReturnLoanStatus::InvalidDate:
            std::cout << "归还日期不合法，还书失败。\n";
            break;
    }
    return true;
}

bool ConsoleMenu::readerLoansFlow() {
    std::cout << "\n-- 查询读者借阅记录 --\n";
    const auto input = readLine("读者编号（输入 0 返回）: ");
    if (!input.has_value()) {
        return false;
    }

    const std::string inputValue = text::trim(*input);
    if (inputValue == "0") {
        std::cout << "已取消。\n";
        return true;
    }

    int readerId = 0;
    if (!parsePositiveInt(inputValue, readerId)) {
        std::cout << "请输入有效的数字编号。\n";
        return true;
    }
    if (library_.findReader(readerId) == nullptr) {
        std::cout << "读者编号 " << readerId << " 不存在。\n";
        return true;
    }

    for (;;) {
        printReaderSummary(readerId);
        printReaderHistory(readerId);
        if (library_.loansOfReader(readerId).empty()) {
            return true;
        }
        std::cout << "请选择操作：1. 归还所选借阅  2. 续借  0. 返回主菜单\n";
        const auto choice = readLine("请选择操作编号（0-2）: ");
        if (!choice.has_value()) {
            return false;
        }
        const std::string choiceValue = text::trim(*choice);
        if (choiceValue == "0") {
            return true;
        }
        if (choiceValue == "1") {
            if (!selectLoanForReturn(readerId)) {
                return false;
            }
            continue;
        }
        if (choiceValue == "2") {
            if (!renewLoanFlow(readerId)) {
                return false;
            }
            continue;
        }
        std::cout << "请输入 0 到 2 之间的数字。\n";
    }
}

bool ConsoleMenu::renewLoanFlow(int readerId) {
    std::cout << "\n-- 续借 --\n";
    const auto input = readLine("借阅编号（输入 0 返回）: ");
    if (!input.has_value()) {
        return false;
    }
    if (text::trim(*input) == "0") {
        return true;
    }

    int loanId = 0;
    if (!parsePositiveInt(*input, loanId)) {
        std::cout << "请输入有效的数字编号。\n";
        return true;
    }

    const Loan* loan = library_.findLoan(loanId);
    if (loan == nullptr) {
        std::cout << "借阅编号 " << loanId << " 不存在，续借失败。\n";
        return true;
    }
    if (loan->readerId != readerId) {
        std::cout << "借阅编号 " << loanId << " 不属于读者 " << readerId
                  << "，续借失败。\n";
        return true;
    }

    const date_util::Date today = localToday();
    const RenewalEligibility eligibility =
        library_.renewalEligibility(loanId, today);
    if (!eligibility.eligible) {
        switch (eligibility.status) {
            case RenewalEligibilityStatus::AlreadyReturned:
                std::cout << "该借阅记录已归还，不能续借。\n";
                break;
            case RenewalEligibilityStatus::RenewalLimitReached:
                std::cout << "该借阅记录已达到最大续借次数（" << kMaxRenewals
                          << "/" << kMaxRenewals << "），不能再次续借。\n";
                break;
            case RenewalEligibilityStatus::NotYetOpen:
                std::cout << "尚未开放续借：距离应还日期还剩 "
                          << eligibility.daysUntilDue << " 天，剩余 "
                          << kRenewalWindowDays << " 天以内可续借（最早可于 "
                          << date_util::format(eligibility.openOn)
                          << " 续借）。\n";
                break;
            case RenewalEligibilityStatus::ReaderHasOverdue:
                std::cout << "读者有逾期未还的图书，需先归还全部逾期图书后"
                             "才能续借。\n";
                break;
            case RenewalEligibilityStatus::InvalidDate:
                std::cout << "续借日期不合法，不能续借。\n";
                break;
            case RenewalEligibilityStatus::DueDateOutOfRange:
                std::cout << "续借后的应还日期超出有效范围，续借失败。\n";
                break;
            default:
                std::cout << "该借阅记录当前不能续借。\n";
                break;
        }
        return true;
    }

    const std::size_t currentCount = eligibility.renewalCount;
    const std::size_t nextCount = currentCount + 1;
    const BookCopy* copy = library_.findCopy(loan->copyId);
    const Book* book =
        copy != nullptr ? library_.findBook(copy->bookId) : nullptr;
    const Reader* reader = library_.findReader(readerId);
    std::cout << "续借确认：读者编号 " << readerId;
    if (reader != nullptr) {
        std::cout << "（" << reader->name << "）";
    }
    std::cout << "，";
    if (book != nullptr) {
        std::cout << "书籍《" << book->title << "》，";
    }
    std::cout << "馆藏编号 " << loan->copyId << "，当前续借次数 "
              << currentCount << "/" << kMaxRenewals << "，原应还日期 "
              << date_util::format(eligibility.currentDueOn) << "，新应还日期 "
              << date_util::format(eligibility.newDueOn) << "，续借后次数 "
              << nextCount << "/" << kMaxRenewals << "。\n";

    const auto confirm = readLine("确认续借吗？(y/N): ");
    if (!confirm.has_value()) {
        return false;
    }
    if (!confirmed(*confirm)) {
        std::cout << "已取消续借，未做任何修改。\n";
        return true;
    }

    Library candidate = library_;
    switch (candidate.renewLoan(loanId, today)) {
        case RenewalEligibilityStatus::Ok: {
            if (!saveCandidate(candidate)) {
                return true;
            }
            library_ = std::move(candidate);
            const Loan* updated = library_.findLoan(loanId);
            const std::size_t updatedCount =
                updated != nullptr ? updated->renewals.size() : nextCount;
            std::cout << "续借成功：借阅编号 " << loanId << "，新应还日期 "
                      << date_util::format(eligibility.newDueOn)
                      << "，续借次数 " << updatedCount << "/" << kMaxRenewals
                      << "。\n";
            break;
        }
        case RenewalEligibilityStatus::AlreadyReturned:
            std::cout << "该借阅记录已归还，不能续借。\n";
            break;
        case RenewalEligibilityStatus::RenewalLimitReached:
            std::cout << "该借阅记录已达到最大续借次数（" << kMaxRenewals
                      << "/" << kMaxRenewals << "），不能再次续借。\n";
            break;
        case RenewalEligibilityStatus::NotYetOpen:
            std::cout << "尚未开放续借：距离应还日期还剩 "
                      << eligibility.daysUntilDue << " 天，剩余 "
                      << kRenewalWindowDays << " 天以内可续借（最早可于 "
                      << date_util::format(eligibility.openOn)
                      << " 续借）。\n";
            break;
        case RenewalEligibilityStatus::ReaderHasOverdue:
            std::cout << "读者有逾期未还的图书，需先归还全部逾期图书后才能"
                         "续借。\n";
            break;
        case RenewalEligibilityStatus::DueDateOutOfRange:
            std::cout << "续借后的应还日期超出有效范围，续借失败。\n";
            break;
        case RenewalEligibilityStatus::InvalidDate:
            std::cout << "续借日期不合法，不能续借。\n";
            break;
        default:
            std::cout << "续借失败。\n";
            break;
    }
    return true;
}

bool ConsoleMenu::activeLoansOverviewFlow() {
    bool overdueOnly = false;  // 默认展示“全部未归还”

    for (;;) {
        const date_util::Date today = localToday();
        const ActiveLoansOverview overview =
            library_.activeLoansOverview(today, overdueOnly);

        std::cout << "\n-- 在借与逾期总览（只读） --\n";
        if (overview.status != ActiveLoansOverviewStatus::Ok) {
            std::cout << "统计日期不合法，无法生成总览。\n";
            return true;
        }

        std::cout << "统计日期：" << date_util::format(overview.asOf)
                  << "  |  当前范围："
                  << (overdueOnly ? "当前逾期" : "全部未归还") << "\n";
        std::cout << "全库摘要：未归还 " << overview.activeLoanCount
                  << " 册（涉及 " << overview.activeReaderCount
                  << " 位读者），其中逾期 " << overview.overdueLoanCount
                  << " 册（涉及 " << overview.overdueReaderCount
                  << " 位读者）。\n";

        if (overview.items.empty()) {
            if (overview.activeLoanCount == 0) {
                std::cout << "当前没有未归还记录。\n";
            } else {
                std::cout << "当前没有逾期未还记录。\n";
            }
        } else {
            std::cout << "当前结果共 " << overview.items.size() << " 条：\n";
            for (const ActiveLoanOverviewItem& item : overview.items) {
                const std::string readerName =
                    item.readerName.empty() ? "未知读者" : item.readerName;
                const std::string bookTitle =
                    item.bookTitle.empty() ? "未知书籍" : item.bookTitle;
                std::cout << "  [" << item.loanId << "] 读者 " << readerName
                          << "（编号 " << item.readerId << "） | 《"
                          << bookTitle << "》 馆藏编号 " << item.copyId
                          << " | 借出 " << date_util::format(item.borrowedOn)
                          << " | 应还 " << date_util::format(item.dueOn)
                          << " | ";
                if (item.overdue) {
                    std::cout << "逾期 " << item.daysDelta << " 天";
                } else if (item.daysDelta == 0) {
                    std::cout << "今天应还";
                } else {
                    std::cout << "剩余 " << item.daysDelta << " 天";
                }
                std::cout << "\n";
            }
        }

        std::cout << "操作：\n"
                  << "1. 切换到“当前逾期”\n"
                  << "2. 切回“全部未归还”\n"
                  << "3. 刷新\n"
                  << "0. 返回主菜单\n";
        const auto input = readLine("请选择操作编号（0-3）: ");
        if (!input.has_value()) {
            return false;
        }
        const std::string value = text::trim(*input);
        if (value == "0") {
            return true;
        }
        if (value == "1") {
            overdueOnly = true;
            continue;
        }
        if (value == "2") {
            overdueOnly = false;
            continue;
        }
        if (value == "3") {
            continue;
        }
        std::cout << "无效的选项，请输入 0 到 3 之间的数字。\n";
    }
}

bool ConsoleMenu::borrowingRankingFlow() {
    query::RankingScope scope = query::RankingScope::AllTime;
    bool showAll = false;  // 默认仅展示前 10 项；同一入口内切换范围时保留该偏好。

    for (;;) {
        const date_util::Date today = localToday();
        const query::BookBorrowRanking ranking =
            query::build_book_borrow_ranking(library_, today, scope);

        std::cout << "\n-- 书籍借阅排行榜（只读） --\n";
        if (ranking.status != query::BorrowingStatisticsStatus::Ok) {
            std::cout << "统计日期不合法，无法生成排行榜。\n";
            return true;
        }

        std::cout << "统计日期：" << date_util::format(ranking.asOf)
                  << "  |  时间范围：";
        if (ranking.scope == query::RankingScope::AllTime) {
            std::cout << "累计（截至 "
                      << date_util::format(ranking.rangeEnd) << "）\n";
        } else {
            std::cout << "最近 30 天（"
                      << date_util::format(ranking.rangeStart.value()) << " 至 "
                      << date_util::format(ranking.rangeEnd) << "）\n";
        }

        constexpr std::size_t kTopLimit = 10;
        const std::size_t displayCount =
            showAll ? ranking.items.size()
                    : std::min<std::size_t>(ranking.items.size(), kTopLimit);

        std::cout << "全量摘要：命中书籍 " << ranking.matchedBookCount
                  << " 种，范围内成功借阅共 " << ranking.totalBorrowCount
                  << " 次  |  当前展示："
                  << (showAll ? "全部结果" : "前 10 项") << "（"
                  << displayCount << "/" << ranking.items.size() << " 条）\n";

        if (ranking.items.empty()) {
            std::cout << "该范围内暂无借阅记录。\n";
        } else {
            for (std::size_t i = 0; i < displayCount; ++i) {
                const query::BookBorrowRankItem& item = ranking.items[i];
                std::cout << "  " << (i + 1) << ". [书籍 " << item.bookId
                          << "] 《" << item.title << "》 作者：" << item.author
                          << "  | 成功借阅 " << item.borrowCount
                          << " 次  | 当前馆藏状态：总 "
                          << item.availability.total << " 册，已借出 "
                          << item.availability.borrowed << " 册，可借 "
                          << item.availability.available << " 册"
                          << availabilityNote(item.availability) << "\n";
            }
        }

        std::cout << "操作：\n"
                  << "1. 切换到“累计榜”\n"
                  << "2. 切换到“最近 30 天榜”\n"
                  << "3. 切换“仅前 10 项／全部结果”\n"
                  << "4. 刷新\n"
                  << "0. 返回主菜单\n";
        const auto input = readLine("请选择操作编号（0-4）: ");
        if (!input.has_value()) {
            return false;
        }
        const std::string value = text::trim(*input);
        if (value == "0") {
            return true;
        }
        if (value == "1") {
            scope = query::RankingScope::AllTime;
            continue;
        }
        if (value == "2") {
            scope = query::RankingScope::Last30Days;
            continue;
        }
        if (value == "3") {
            showAll = !showAll;
            continue;
        }
        if (value == "4") {
            continue;
        }
        std::cout << "无效的选项，请输入 0 到 4 之间的数字。\n";
    }
}
