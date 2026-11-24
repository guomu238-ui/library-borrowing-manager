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
