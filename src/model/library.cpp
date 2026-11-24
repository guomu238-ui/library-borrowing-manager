#include "model/library.h"

#include <algorithm>

#include "util/text.h"

AddBookStatus Library::addBook(const std::string& rawTitle,
                               const std::string& rawAuthor,
                               const std::string& rawIsbn,
                               int* outBookId) {
    const std::string title = text::trim(rawTitle);
    const std::string author = text::trim(rawAuthor);
    const std::string isbn = text::trim(rawIsbn);

    if (title.empty()) {
        return AddBookStatus::EmptyTitle;
    }
    if (author.empty()) {
        return AddBookStatus::EmptyAuthor;
    }
    if (isbn.empty()) {
        return AddBookStatus::EmptyIsbn;
    }
    const bool isbnExists =
        std::any_of(books_.begin(), books_.end(),
                    [&isbn](const Book& book) { return book.isbn == isbn; });
    if (isbnExists) {
        return AddBookStatus::DuplicateIsbn;
    }

    Book book;
    book.id = nextBookId_++;
    book.title = title;
    book.author = author;
    book.isbn = isbn;
    books_.push_back(book);

    if (outBookId != nullptr) {
        *outBookId = book.id;
    }
    return AddBookStatus::Ok;
}

AddCopyStatus Library::addCopy(int bookId, int* outCopyId) {
    if (findBook(bookId) == nullptr) {
        return AddCopyStatus::BookNotFound;
    }

    BookCopy copy;
    copy.id = nextCopyId_++;
    copy.bookId = bookId;
    copies_.push_back(copy);

    if (outCopyId != nullptr) {
        *outCopyId = copy.id;
    }
    return AddCopyStatus::Ok;
}

AddReaderStatus Library::addReader(const std::string& rawName,
                                   int* outReaderId) {
    const std::string name = text::trim(rawName);
    if (name.empty()) {
        return AddReaderStatus::EmptyName;
    }

    Reader reader;
    reader.id = nextReaderId_++;
    reader.name = name;
    readers_.push_back(reader);

    if (outReaderId != nullptr) {
        *outReaderId = reader.id;
    }
    return AddReaderStatus::Ok;
}

const Reader* Library::findReader(int readerId) const noexcept {
    for (const Reader& reader : readers_) {
        if (reader.id == readerId) {
            return &reader;
        }
    }
    return nullptr;
}

const Book* Library::findBook(int bookId) const noexcept {
    for (const Book& book : books_) {
        if (book.id == bookId) {
            return &book;
        }
    }
    return nullptr;
}

std::vector<Book> Library::searchByTitle(const std::string& keyword) const {
    std::vector<Book> matches;
    const std::string needle =
        text::toLowerAscii(text::trim(keyword));
    if (needle.empty()) {
        return matches;
    }

    for (const Book& book : books_) {
        if (text::toLowerAscii(book.title).find(needle) !=
            std::string::npos) {
            matches.push_back(book);
        }
    }
    return matches;
}

std::vector<Book> Library::searchByAuthor(const std::string& keyword) const {
    std::vector<Book> matches;
    const std::string needle = text::toLowerAscii(text::trim(keyword));
    if (needle.empty()) {
        return matches;
    }

    for (const Book& book : books_) {
        if (text::toLowerAscii(book.author).find(needle) != std::string::npos) {
            matches.push_back(book);
        }
    }
    return matches;
}

std::vector<BookCopy> Library::copiesOf(int bookId) const {
    std::vector<BookCopy> result;
    for (const BookCopy& copy : copies_) {
        if (copy.bookId == bookId) {
            result.push_back(copy);
        }
    }
    return result;
}

std::size_t Library::copyCountOf(int bookId) const {
    return static_cast<std::size_t>(
        std::count_if(copies_.begin(), copies_.end(),
                      [bookId](const BookCopy& copy) {
                          return copy.bookId == bookId;
                      }));
}

const BookCopy* Library::findCopy(int copyId) const noexcept {
    for (const BookCopy& copy : copies_) {
        if (copy.id == copyId) {
            return &copy;
        }
    }
    return nullptr;
}

const Loan* Library::findLoan(int loanId) const noexcept {
    for (const Loan& loan : loans_) {
        if (loan.id == loanId) {
            return &loan;
        }
    }
    return nullptr;
}

BorrowLoanStatus Library::borrowBook(int readerId,
                                     int copyId,
                                     const date_util::Date& borrowedOn,
                                     int* outLoanId) {
    if (!date_util::isValid(borrowedOn)) {
        return BorrowLoanStatus::InvalidDate;
    }
    if (findReader(readerId) == nullptr) {
        return BorrowLoanStatus::ReaderNotFound;
    }
    if (findCopy(copyId) == nullptr) {
        return BorrowLoanStatus::CopyNotFound;
    }
    if (isCopyOnLoan(copyId)) {
        return BorrowLoanStatus::AlreadyBorrowed;
    }

    // 先算应还日期：借出日期加 30 天后仍须落在有效范围内，否则拒绝。
    const date_util::Date dueOn = date_util::addDays(borrowedOn, 30);
    if (!date_util::isValid(dueOn)) {
        return BorrowLoanStatus::DueDateOutOfRange;
    }

    // 同一册再次借出时，借出日期不得早于该册历史记录中最近的归还日期，
    // 避免出现两条借阅时间重叠的矛盾历史；同一天归还后借出是允许的。
    bool hasReturnedRecord = false;
    date_util::Date latestReturnedOn;
    for (const Loan& loan : loans_) {
        if (loan.copyId != copyId || !loan.returnedOn.has_value()) {
            continue;
        }
        if (!hasReturnedRecord ||
            date_util::compare(loan.returnedOn.value(), latestReturnedOn) > 0) {
            latestReturnedOn = loan.returnedOn.value();
            hasReturnedRecord = true;
        }
    }
    if (hasReturnedRecord &&
        date_util::compare(borrowedOn, latestReturnedOn) < 0) {
        return BorrowLoanStatus::BorrowedBeforePreviousReturn;
    }

    Loan loan;
    loan.id = nextLoanId_++;
    loan.readerId = readerId;
    loan.copyId = copyId;
    loan.borrowedOn = borrowedOn;
    loan.dueOn = dueOn;
    loans_.push_back(loan);

    if (outLoanId != nullptr) {
        *outLoanId = loan.id;
    }
    return BorrowLoanStatus::Ok;
}

ReturnLoanStatus Library::returnBook(int loanId,
                                     const date_util::Date& returnedOn) {
    if (!date_util::isValid(returnedOn)) {
        return ReturnLoanStatus::InvalidDate;
    }

    Loan* target = nullptr;
    for (Loan& loan : loans_) {
        if (loan.id == loanId) {
            target = &loan;
            break;
        }
    }
    if (target == nullptr) {
        return ReturnLoanStatus::LoanNotFound;
    }
    if (target->returnedOn.has_value()) {
        return ReturnLoanStatus::AlreadyReturned;
    }
    if (date_util::compare(returnedOn, target->borrowedOn) < 0) {
        return ReturnLoanStatus::ReturnBeforeBorrow;
    }
    target->returnedOn = returnedOn;
    return ReturnLoanStatus::Ok;
}

bool Library::isCopyOnLoan(int copyId) const noexcept {
    return std::any_of(loans_.begin(), loans_.end(),
                       [copyId](const Loan& loan) {
                           return loan.copyId == copyId &&
                                  !loan.returnedOn.has_value();
                       });
}

std::vector<Loan> Library::loansOfReader(int readerId) const {
    std::vector<Loan> result;
    for (const Loan& loan : loans_) {
        if (loan.readerId == readerId) {
            result.push_back(loan);
        }
    }
    return result;
}

std::size_t Library::unreturnedCountOfReader(int readerId) const {
    return static_cast<std::size_t>(
        std::count_if(loans_.begin(), loans_.end(),
                      [readerId](const Loan& loan) {
                          return loan.readerId == readerId &&
                                 !loan.returnedOn.has_value();
                      }));
}
