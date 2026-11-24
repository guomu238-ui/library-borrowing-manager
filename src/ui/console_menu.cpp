#include "ui/console_menu.h"

#include <iostream>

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
              << "6. 退出程序\n"
              << "提示：本轮数据仅保存在内存中，退出后本轮数据不保留。\n";
}

void ConsoleMenu::run() {
    std::cout << "图书借阅管理程序 —— 第一阶段：书籍与馆藏副本\n";

    while (true) {
        printMenu();
        const auto input = readLine("\n请选择操作编号（1-6）: ");
        if (!input.has_value()) {
            std::cout << "\n输入结束，程序退出。\n";
            return;
        }

        int choice = 0;
        if (!parsePositiveInt(*input, choice) || choice < 1 || choice > 6) {
            std::cout << "无效的选项，请输入 1 到 6 之间的数字。\n";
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
                std::cout << ", ";
            }
            std::cout << copies[i].id;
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
