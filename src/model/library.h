#pragma once

#include <cstddef>
#include <string>
#include <vector>

#include "model/book.h"
#include "model/book_copy.h"

enum class AddBookStatus {
    Ok,
    EmptyTitle,
    EmptyAuthor,
    EmptyIsbn,
    DuplicateIsbn,
};

enum class AddCopyStatus {
    Ok,
    BookNotFound,
};

// 馆藏管理：书籍目录 + 各书籍下的馆藏副本，只使用内存容器。
class Library {
public:
    // 添加一种书籍；成功时通过 outBookId 返回生成的书籍编号。
    AddBookStatus addBook(const std::string& title,
                          const std::string& author,
                          const std::string& isbn,
                          int* outBookId = nullptr);

    // 为已有书籍增加一册馆藏；成功时通过 outCopyId 返回生成的馆藏编号。
    AddCopyStatus addCopy(int bookId, int* outCopyId = nullptr);

    const std::vector<Book>& books() const noexcept { return books_; }
    const std::vector<BookCopy>& copies() const noexcept { return copies_; }

    const Book* findBook(int bookId) const noexcept;

    // 按书名关键词（忽略 ASCII 大小写）搜索，返回匹配书籍的副本列表。
    std::vector<Book> searchByTitle(const std::string& keyword) const;

    // 按作者姓名关键词（忽略 ASCII 大小写）搜索。
    std::vector<Book> searchByAuthor(const std::string& keyword) const;

    // 某本书下的所有馆藏副本。
    std::vector<BookCopy> copiesOf(int bookId) const;

    // 某本书的馆藏总册数。
    std::size_t copyCountOf(int bookId) const;

private:
    std::vector<Book> books_;
    std::vector<BookCopy> copies_;
    int nextBookId_ = 1;
    int nextCopyId_ = 1;
};
