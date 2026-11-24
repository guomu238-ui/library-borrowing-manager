#include "ui/console_menu.h"

#include <ctime>
#include <iostream>

#include "util/date.h"
#include "util/text.h"

ConsoleMenu::ConsoleMenu(Library& library) : library_(library) {}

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
              << "3. 列出所有书籍（显示馆藏总册数）\n"
              << "4. 按书名关键词搜索\n"
              << "5. 按作者姓名关键词搜索\n"
              << "6. 添加读者\n"
              << "7. 列出所有读者\n"
              << "8. 按编号查询读者\n"
              << "9. 借书\n"
              << "10. 还书\n"
              << "11. 查询指定读者的借阅记录\n"
              << "12. 退出程序\n"
              << "提示：本轮数据仅保存在内存中，退出后本轮数据不保留。\n";
}

void ConsoleMenu::run() {
    std::cout << "图书借阅管理程序 —— 书籍、馆藏副本、读者与借还管理\n";

    while (true) {
        printMenu();
        const auto input = readLine("\n请选择操作编号（1-12）: ");
        if (!input.has_value()) {
            std::cout << "\n输入结束，程序退出。\n";
            return;
        }

        int choice = 0;
        if (!parsePositiveInt(*input, choice) || choice < 1 || choice > 12) {
            std::cout << "无效的选项，请输入 1 到 12 之间的数字。\n";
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
                if (!borrowFlow()) {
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
            case 12:
                std::cout << "已退出程序，本轮数据不保留。\n";
                return;
            default:
                break;
        }
    }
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

    int bookId = 0;
    switch (library_.addBook(*title, *author, *isbn, &bookId)) {
        case AddBookStatus::Ok:
            std::cout << "已添加书籍，编号 " << bookId << "。\n";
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
    }
    return true;
}

bool ConsoleMenu::addCopyFlow() {
    std::cout << "\n-- 增加馆藏 --\n";
    const auto input = readLine("所属书籍编号: ");
    if (!input.has_value()) {
        return false;
    }

    int bookId = 0;
    if (!parsePositiveInt(*input, bookId)) {
        std::cout << "请输入有效的数字编号。\n";
        return true;
    }

    int copyId = 0;
    switch (library_.addCopy(bookId, &copyId)) {
        case AddCopyStatus::Ok:
            std::cout << "已添加馆藏，馆藏编号 " << copyId
                      << "（所属书籍 " << bookId << "）。\n";
            break;
        case AddCopyStatus::BookNotFound:
            std::cout << "书籍编号 " << bookId << " 不存在，未添加馆藏。\n";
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
                  << book.author << "  ISBN: " << book.isbn << "\n";
        const std::vector<BookCopy> copies = library_.copiesOf(book.id);
        if (copies.empty()) {
            std::cout << "        馆藏：暂无\n";
            continue;
        }
        std::cout << "        馆藏编号: ";
        for (std::size_t i = 0; i < copies.size(); ++i) {
            if (i != 0) {
                std::cout << "，";
            }
            std::cout << copies[i].id
                      << (library_.isCopyOnLoan(copies[i].id) ? "（已借出）"
                                                              : "（可借）");
        }
        std::cout << "\n";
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
                  << book.author << "  ISBN: " << book.isbn << "  | 馆藏 "
                  << library_.copyCountOf(book.id) << " 册\n";
    }
}

bool ConsoleMenu::addReaderFlow() {
    std::cout << "\n-- 添加读者 --\n";
    const auto name = readLine("姓名: ");
    if (!name.has_value()) {
        return false;
    }

    int readerId = 0;
    switch (library_.addReader(*name, &readerId)) {
        case AddReaderStatus::Ok:
            std::cout << "已添加读者，编号 " << readerId << "，姓名："
                      << text::trim(*name) << "。\n";
            break;
        case AddReaderStatus::EmptyName:
            std::cout << "姓名不能为空（或全为空白），未添加。\n";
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
    std::cout << "\n-- 按编号查询读者 --\n";
    const auto input = readLine("读者编号: ");
    if (!input.has_value()) {
        return false;
    }

    int readerId = 0;
    if (!parsePositiveInt(*input, readerId)) {
        std::cout << "请输入有效的数字编号。\n";
        return true;
    }

    const Reader* reader = library_.findReader(readerId);
    if (reader == nullptr) {
        std::cout << "读者编号 " << readerId << " 不存在。\n";
        return true;
    }
    std::cout << "读者编号 " << reader->id << "，姓名：" << reader->name
              << "。\n";
    return true;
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

bool ConsoleMenu::borrowFlow() {
    std::cout << "\n-- 借书 --\n";
    const auto readerInput = readLine("读者编号: ");
    if (!readerInput.has_value()) {
        return false;
    }
    const auto copyInput = readLine("馆藏编号: ");
    if (!copyInput.has_value()) {
        return false;
    }

    int readerId = 0;
    int copyId = 0;
    if (!parsePositiveInt(*readerInput, readerId) ||
        !parsePositiveInt(*copyInput, copyId)) {
        std::cout << "请输入有效的数字编号，借书失败。\n";
        return true;
    }

    int loanId = 0;
    switch (library_.borrowBook(readerId, copyId, localToday(), &loanId)) {
        case BorrowLoanStatus::Ok: {
            const Loan* loan = library_.findLoan(loanId);
            const BookCopy* copy = library_.findCopy(copyId);
            const Book* book =
                copy != nullptr ? library_.findBook(copy->bookId) : nullptr;
            const Reader* reader = library_.findReader(readerId);
            std::cout << "借阅成功：借阅编号 " << loanId;
            if (book != nullptr) {
                std::cout << "，书籍《" << book->title << "》";
            }
            if (reader != nullptr) {
                std::cout << "，读者 " << reader->name;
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
    }
    return true;
}

bool ConsoleMenu::returnFlow() {
    std::cout << "\n-- 还书 --\n";
    const auto input = readLine("借阅编号: ");
    if (!input.has_value()) {
        return false;
    }

    int loanId = 0;
    if (!parsePositiveInt(*input, loanId)) {
        std::cout << "请输入有效的数字编号，还书失败。\n";
        return true;
    }

    const date_util::Date today = localToday();
    switch (library_.returnBook(loanId, today)) {
        case ReturnLoanStatus::Ok:
            std::cout << "归还成功：借阅编号 " << loanId << "，归还日期 "
                      << date_util::format(today) << "。\n";
            break;
        case ReturnLoanStatus::LoanNotFound:
            std::cout << "借阅编号 " << loanId << " 不存在，还书失败。\n";
            break;
        case ReturnLoanStatus::AlreadyReturned: {
            const Loan* loan = library_.findLoan(loanId);
            std::cout << "该借阅记录已于 "
                      << date_util::format(loan->returnedOn.value())
                      << " 归还，还书失败。\n";
            break;
        }
        case ReturnLoanStatus::ReturnBeforeBorrow:
            std::cout << "归还日期不能早于借出日期，还书失败。\n";
            break;
        case ReturnLoanStatus::InvalidDate:
            std::cout << "归还日期不合法，还书失败。\n";
            break;
    }
    return true;
}

bool ConsoleMenu::readerLoansFlow() {
    std::cout << "\n-- 查询读者借阅记录 --\n";
    const auto input = readLine("读者编号: ");
    if (!input.has_value()) {
        return false;
    }

    int readerId = 0;
    if (!parsePositiveInt(*input, readerId)) {
        std::cout << "请输入有效的数字编号。\n";
        return true;
    }

    const Reader* reader = library_.findReader(readerId);
    if (reader == nullptr) {
        std::cout << "读者编号 " << readerId << " 不存在。\n";
        return true;
    }

    const std::vector<Loan> loans = library_.loansOfReader(readerId);
    if (loans.empty()) {
        std::cout << "暂无借阅记录。\n";
        return true;
    }

    std::cout << "读者编号 " << reader->id << "，姓名：" << reader->name
              << "，当前未归还 "
              << library_.unreturnedCountOfReader(readerId) << " 册。\n";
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
                  << date_util::format(loan.dueOn) << "，归还日期：";
        if (loan.returnedOn.has_value()) {
            std::cout << date_util::format(loan.returnedOn.value());
        } else {
            std::cout << "未归还";
        }
        std::cout << "\n";
    }
    return true;
}
