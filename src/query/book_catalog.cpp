#include "query/book_catalog.h"

#include <algorithm>
#include <unordered_set>

#include "util/text.h"

namespace query {

namespace {

BookStockState resolveStockState(const CopyAvailability& availability) {
    if (availability.total == 0) {
        return BookStockState::NoCopies;
    }
    if (availability.available > 0) {
        return BookStockState::Available;
    }
    if (availability.withdrawn == availability.total) {
        return BookStockState::AllWithdrawn;
    }
    if (availability.withdrawn > 0) {
        return BookStockState::BorrowedAndWithdrawn;
    }
    return BookStockState::AllBorrowed;
}

std::string publicCategoryLabel(const Library& library, int categoryId) {
    if (categoryId == kSystemCategoryId) {
        return "";
    }
    const Category* category = library.findCategory(categoryId);
    return category ? category->name : "";
}

BookSummaryItem buildBookSummary(const Library& library, const Book& book) {
    BookSummaryItem item;
    item.id = book.id;
    item.categoryId = book.categoryId;
    item.categoryLabel = publicCategoryLabel(library, book.categoryId);
    item.title = book.title;
    item.author = book.author;
    item.isbn = book.isbn;
    item.availability = library.copyAvailabilityOf(book.id);
    item.stockState = resolveStockState(item.availability);
    return item;
}

}  // namespace

BookCategoriesOverview build_book_categories_overview(const Library& library) {
    BookCategoriesOverview result;
    result.status = BookQueryStatus::Ok;

    const CatalogSummary catalog = library.catalogSummary();
    result.catalog.scopeCategoryId = 0;
    result.catalog.scopeName = kOverviewName;
    result.catalog.bookCount = catalog.bookCount;
    result.catalog.copyCount = catalog.copyCount;
    result.catalog.borrowedCount = catalog.borrowedCount;
    result.catalog.availableCount = catalog.availableCount;
    result.catalog.withdrawnCount = catalog.withdrawnCount;

    const std::vector<CategorySummary> summaries = library.categorySummaries();
    for (const CategorySummary& summary : summaries) {
        if (summary.categoryId == kSystemCategoryId) {
            continue;
        }
        CategoryOverviewItem item;
        item.id = summary.categoryId;
        item.name = summary.name;
        item.bookCount = summary.bookCount;
        item.copyCount = summary.copyCount;
        item.borrowedCount = summary.borrowedCount;
        item.availableCount = summary.availableCount;
        item.withdrawnCount = summary.withdrawnCount;
        result.categories.push_back(std::move(item));
    }
    return result;
}

BookListResult list_books(const Library& library, int scopeCategoryId,
                          const std::string& keyword) {
    BookListResult result;
    result.scopeCategoryId = scopeCategoryId;
    result.keyword = text::trim(keyword);

    if (scopeCategoryId < 0 || scopeCategoryId == kSystemCategoryId) {
        result.status = BookQueryStatus::CategoryNotFound;
        return result;
    }

    if (scopeCategoryId == 0) {
        result.scopeName = kOverviewName;
        result.scopeSummary = library.catalogSummary();
    } else {
        const Category* category = library.findCategory(scopeCategoryId);
        if (!category) {
            result.status = BookQueryStatus::CategoryNotFound;
            return result;
        }
        result.scopeName = category->name;
        for (const CategorySummary& summary : library.categorySummaries()) {
            if (summary.categoryId == scopeCategoryId) {
                result.scopeSummary.bookCount = summary.bookCount;
                result.scopeSummary.copyCount = summary.copyCount;
                result.scopeSummary.borrowedCount = summary.borrowedCount;
                result.scopeSummary.availableCount = summary.availableCount;
                result.scopeSummary.withdrawnCount = summary.withdrawnCount;
                break;
            }
        }
    }

    std::vector<Book> matchedBooks;
    if (result.keyword.empty()) {
        matchedBooks = library.booksInScope(scopeCategoryId);
    } else {
        const std::vector<Book> byTitle =
            library.searchByTitleInScope(scopeCategoryId, result.keyword);
        const std::vector<Book> byAuthor =
            library.searchByAuthorInScope(scopeCategoryId, result.keyword);
        std::unordered_set<int> seenIds;
        seenIds.reserve(byTitle.size() + byAuthor.size());
        for (const Book& book : byTitle) {
            if (seenIds.insert(book.id).second) {
                matchedBooks.push_back(book);
            }
        }
        for (const Book& book : byAuthor) {
            if (seenIds.insert(book.id).second) {
                matchedBooks.push_back(book);
            }
        }
    }

    std::sort(matchedBooks.begin(), matchedBooks.end(),
              [](const Book& left, const Book& right) {
                  return left.id < right.id;
              });

    result.items.reserve(matchedBooks.size());
    for (const Book& book : matchedBooks) {
        result.items.push_back(buildBookSummary(library, book));
    }
    result.matchedCount = result.items.size();
    result.status = BookQueryStatus::Ok;
    return result;
}

BookDetailResult get_book_detail(const Library& library, int bookId) {
    BookDetailResult result;
    const Book* book = library.findBook(bookId);
    if (!book) {
        result.status = BookQueryStatus::BookNotFound;
        return result;
    }

    result.status = BookQueryStatus::Ok;
    result.book = buildBookSummary(library, *book);

    std::vector<BookCopy> copies = library.copiesOf(bookId);
    std::sort(copies.begin(), copies.end(),
              [](const BookCopy& left, const BookCopy& right) {
                  return left.id < right.id;
              });

    result.copies.reserve(copies.size());
    for (const BookCopy& copy : copies) {
        BookCopyDetailItem item;
        item.id = copy.id;
        item.bookId = copy.bookId;
        item.receivedOn = copy.receivedOn;
        item.location = copy.location;
        item.withdrawn = copy.withdrawn;

        const Loan* activeLoan = library.findActiveLoanByCopy(copy.id);
        if (activeLoan != nullptr) {
            item.onLoan = true;
            item.activeLoanId = activeLoan->id;
            item.borrowerId = activeLoan->readerId;
            const Reader* reader = library.findReader(activeLoan->readerId);
            item.borrowerName = reader ? reader->name : "";
            item.dueOn = activeLoan->dueOn;
        }
        result.copies.push_back(std::move(item));
    }
    return result;
}

}  // namespace query
