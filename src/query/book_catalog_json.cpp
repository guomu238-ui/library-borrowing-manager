#include "query/book_catalog_json.h"

#include <cstdio>
#include <sstream>

namespace query::json {

namespace {

const char* stockStateString(BookStockState state) {
    switch (state) {
        case BookStockState::Available:
            return "Available";
        case BookStockState::AllBorrowed:
            return "AllBorrowed";
        case BookStockState::AllWithdrawn:
            return "AllWithdrawn";
        case BookStockState::BorrowedAndWithdrawn:
            return "BorrowedAndWithdrawn";
        case BookStockState::NoCopies:
            return "NoCopies";
    }
    return "NoCopies";
}

void appendOptionalInt(std::ostringstream& out, const std::optional<int>& val) {
    if (val.has_value()) {
        out << *val;
    } else {
        out << "null";
    }
}

void appendOptionalDate(std::ostringstream& out,
                        const std::optional<date_util::Date>& val) {
    if (val.has_value()) {
        out << quoteString(date_util::format(*val));
    } else {
        out << "null";
    }
}

}  // namespace

void appendBookSummaryObject(std::ostringstream& out,
                             const BookSummaryItem& book) {
    out << "{\"id\":" << book.id
        << ",\"categoryId\":" << book.categoryId
        << ",\"categoryLabel\":" << quoteString(book.categoryLabel)
        << ",\"title\":" << quoteString(book.title)
        << ",\"author\":" << quoteString(book.author)
        << ",\"isbn\":" << quoteString(book.isbn)
        << ",\"availability\":{\"total\":" << book.availability.total
        << ",\"borrowed\":" << book.availability.borrowed
        << ",\"available\":" << book.availability.available
        << ",\"withdrawn\":" << book.availability.withdrawn
        << "},\"stockState\":" << quoteString(stockStateString(book.stockState))
        << "}";
}

void appendBookCopyDetailObject(std::ostringstream& out,
                                  const BookCopyDetailItem& copy) {
    out << "{\"id\":" << copy.id
        << ",\"bookId\":" << copy.bookId
        << ",\"receivedOn\":";
    appendOptionalDate(out, copy.receivedOn);
    out << ",\"location\":" << quoteString(copy.location)
        << ",\"withdrawn\":" << (copy.withdrawn ? "true" : "false")
        << ",\"onLoan\":" << (copy.onLoan ? "true" : "false")
        << ",\"activeLoanId\":";
    appendOptionalInt(out, copy.activeLoanId);
    out << ",\"borrowerId\":";
    appendOptionalInt(out, copy.borrowerId);
    out << ",\"borrowerName\":" << quoteString(copy.borrowerName)
        << ",\"dueOn\":";
    appendOptionalDate(out, copy.dueOn);
    out << "}";
}

std::string quoteString(const std::string& value) {
    std::string out;
    out.reserve(value.size() + 2);
    out.push_back('"');
    for (const char ch : value) {
        const unsigned char uc = static_cast<unsigned char>(ch);
        switch (uc) {
            case '"':
                out.append("\\\"");
                break;
            case '\\':
                out.append("\\\\");
                break;
            case '\b':
                out.append("\\b");
                break;
            case '\f':
                out.append("\\f");
                break;
            case '\n':
                out.append("\\n");
                break;
            case '\r':
                out.append("\\r");
                break;
            case '\t':
                out.append("\\t");
                break;
            default:
                if (uc < 0x20) {
                    char hex[7];
                    std::snprintf(hex, sizeof(hex), "\\u%04x",
                                  static_cast<unsigned int>(uc));
                    out.append(hex);
                } else {
                    out.push_back(ch);
                }
                break;
        }
    }
    out.push_back('"');
    return out;
}

std::string serializeError(const std::string& code,
                           const std::string& message) {
    std::ostringstream out;
    out << "{\"ok\":false,\"error\":{\"code\":" << quoteString(code)
        << ",\"message\":" << quoteString(message) << "}}";
    return out.str();
}

std::string serializeCategoriesOverview(
    const BookCategoriesOverview& overview) {
    std::ostringstream out;
    out << "{\"ok\":true,\"catalog\":{\"scopeCategoryId\":"
        << overview.catalog.scopeCategoryId
        << ",\"scopeName\":" << quoteString(overview.catalog.scopeName)
        << ",\"bookCount\":" << overview.catalog.bookCount
        << ",\"copyCount\":" << overview.catalog.copyCount
        << ",\"borrowedCount\":" << overview.catalog.borrowedCount
        << ",\"availableCount\":" << overview.catalog.availableCount
        << ",\"withdrawnCount\":" << overview.catalog.withdrawnCount
        << "},\"categories\":[";

    for (std::size_t i = 0; i < overview.categories.size(); ++i) {
        if (i > 0) {
            out << ',';
        }
        const CategoryOverviewItem& cat = overview.categories[i];
        out << "{\"id\":" << cat.id
            << ",\"name\":" << quoteString(cat.name)
            << ",\"bookCount\":" << cat.bookCount
            << ",\"copyCount\":" << cat.copyCount
            << ",\"borrowedCount\":" << cat.borrowedCount
            << ",\"availableCount\":" << cat.availableCount
            << ",\"withdrawnCount\":" << cat.withdrawnCount << "}";
    }
    out << "]}";
    return out.str();
}

std::string serializeBookList(const BookListResult& list) {
    if (list.status == BookQueryStatus::CategoryNotFound) {
        return serializeError(
            "CategoryNotFound",
            "指定的分类编号不存在或不可作为普通分类筛选：" +
                std::to_string(list.scopeCategoryId));
    }

    std::ostringstream out;
    out << "{\"ok\":true,\"scopeCategoryId\":" << list.scopeCategoryId
        << ",\"scopeName\":" << quoteString(list.scopeName)
        << ",\"keyword\":" << quoteString(list.keyword)
        << ",\"scopeSummary\":{\"bookCount\":" << list.scopeSummary.bookCount
        << ",\"copyCount\":" << list.scopeSummary.copyCount
        << ",\"borrowedCount\":" << list.scopeSummary.borrowedCount
        << ",\"availableCount\":" << list.scopeSummary.availableCount
        << ",\"withdrawnCount\":" << list.scopeSummary.withdrawnCount
        << "},\"matchedCount\":" << list.matchedCount << ",\"items\":[";

    for (std::size_t i = 0; i < list.items.size(); ++i) {
        if (i > 0) {
            out << ',';
        }
        appendBookSummaryObject(out, list.items[i]);
    }
    out << "]}";
    return out.str();
}

std::string serializeBookDetail(const BookDetailResult& detail) {
    if (detail.status == BookQueryStatus::BookNotFound) {
        return serializeError("BookNotFound", "指定的书籍编号不存在。");
    }

    std::ostringstream out;
    out << "{\"ok\":true,\"book\":";
    appendBookSummaryObject(out, detail.book);
    out << ",\"copies\":[";

    for (std::size_t i = 0; i < detail.copies.size(); ++i) {
        if (i > 0) {
            out << ',';
        }
        appendBookCopyDetailObject(out, detail.copies[i]);
    }
    out << "]}";
    return out.str();
}

std::string serializeBookCreated(const BookSummaryItem& book,
                                 bool createdLibrary) {
    std::ostringstream out;
    out << "{\"ok\":true,\"createdLibrary\":"
        << (createdLibrary ? "true" : "false")
        << ",\"bookId\":" << book.id
        << ",\"book\":";
    appendBookSummaryObject(out, book);
    out << "}";
    return out.str();
}

std::string serializeCopyCreated(const BookSummaryItem& book,
                                 const BookCopyDetailItem& copy) {
    std::ostringstream out;
    out << "{\"ok\":true,\"copyId\":" << copy.id
        << ",\"bookId\":" << book.id
        << ",\"book\":";
    appendBookSummaryObject(out, book);
    out << ",\"copy\":";
    appendBookCopyDetailObject(out, copy);
    out << "}";
    return out.str();
}

}  // namespace query::json
