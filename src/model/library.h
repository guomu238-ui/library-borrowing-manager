#pragma once

#include <cstddef>
#include <string>
#include <vector>

#include "model/book.h"
#include "model/book_copy.h"
#include "model/loan.h"
#include "model/reader.h"
#include "util/date.h"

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

enum class AddReaderStatus {
    Ok,
    EmptyName,
};

enum class BorrowLoanStatus {
    Ok,
    ReaderNotFound,
    CopyNotFound,
    AlreadyBorrowed,
    // 借出日期加 30 天后的应还日期超出 0001-01-01～9999-12-31。
    DueDateOutOfRange,
    // 借出日期早于该册已有记录中最近的归还日期（借阅时间会重叠）。
    BorrowedBeforePreviousReturn,
    InvalidDate,
};

enum class ReturnLoanStatus {
    Ok,
    LoanNotFound,
    AlreadyReturned,
    ReturnBeforeBorrow,
    InvalidDate,
};

// 馆藏管理：书籍目录 + 各书籍下的馆藏副本 + 借阅记录，只使用内存容器。
// 馆藏的“可借／已借出”状态不单独存储，每次都从未归还的借阅记录计算出来。
class Library {
public:
    // 添加一种书籍；成功时通过 outBookId 返回生成的书籍编号。
    AddBookStatus addBook(const std::string& title,
                          const std::string& author,
                          const std::string& isbn,
                          int* outBookId = nullptr);

    // 为已有书籍增加一册馆藏；成功时通过 outCopyId 返回生成的馆藏编号。
    AddCopyStatus addCopy(int bookId, int* outCopyId = nullptr);

    // 添加读者；成功后通过 outReaderId 返回生成的读者编号。
    // 姓名去空白后为空会被拒绝，且不消耗编号。
    AddReaderStatus addReader(const std::string& name,
                              int* outReaderId = nullptr);

    // 借书：日期由调用方传入（便于以后验证逾期规则），应还日期由
    // 借出日期加 30 个日历日自动计算，计算后必须仍落在有效范围内；
    // 同一册再次借出时，借出日期不得早于该册最近一次归还日期（同一天允许）。
    // 失败时不新增记录、不消耗借阅编号。
    BorrowLoanStatus borrowBook(int readerId,
                                int copyId,
                                const date_util::Date& borrowedOn,
                                int* outLoanId = nullptr);

    // 还书：只允许归还尚未归还的记录；归还日期不得早于借出日期。
    // 失败时不修改原记录。
    ReturnLoanStatus returnBook(int loanId, const date_util::Date& returnedOn);

    const std::vector<Book>& books() const noexcept { return books_; }
    const std::vector<BookCopy>& copies() const noexcept { return copies_; }
    const std::vector<Reader>& readers() const noexcept { return readers_; }
    const std::vector<Loan>& loans() const noexcept { return loans_; }

    const Book* findBook(int bookId) const noexcept;
    const BookCopy* findCopy(int copyId) const noexcept;
    const Reader* findReader(int readerId) const noexcept;
    const Loan* findLoan(int loanId) const noexcept;

    // 该册馆藏是否存在尚未归还的借阅记录。
    bool isCopyOnLoan(int copyId) const noexcept;

    // 某读者的全部借阅历史（含已归还记录）。
    std::vector<Loan> loansOfReader(int readerId) const;

    // 某读者当前未归还册数。
    std::size_t unreturnedCountOfReader(int readerId) const;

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
    std::vector<Reader> readers_;
    std::vector<Loan> loans_;
    int nextBookId_ = 1;
    int nextCopyId_ = 1;
    int nextReaderId_ = 1;
    int nextLoanId_ = 1;
};
