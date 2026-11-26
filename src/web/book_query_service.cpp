#include "web/book_query_service.h"

#include <optional>
#include <sstream>

#include "model/library.h"
#include "query/book_catalog.h"
#include "query/book_catalog_json.h"
#include "storage/library_store.h"
#include "util/date.h"
#include "util/text.h"

namespace web {

BookQueryService::BookQueryService(LibraryRepository& repository)
    : repository_(repository) {}

HttpQueryResult BookQueryService::getHealth() const {
    std::ostringstream out;
    out << "{\"ok\":true,\"app\":\"library-borrowing-manager\""
        << ",\"phase\":\"phase12i\""
        << ",\"mode\":\"local-workbench\""
        << ",\"localDate\":"
        << query::json::quoteString(date_util::format(repository_.currentDate()))
        << ",\"generation\":"
        << query::json::quoteString(repository_.currentGeneration())
        << ",\"dataPath\":"
        << query::json::quoteString(
               storage::path_to_utf8(repository_.dataPath()))
        << "}";
    return HttpQueryResult{200, out.str()};
}

HttpQueryResult BookQueryService::getCategoriesOverview() const {
    return repository_.read([](const Library& lib, const date_util::Date&) {
        const query::BookCategoriesOverview overview =
            query::build_book_categories_overview(lib);
        return HttpQueryResult{
            200, query::json::serializeCategoriesOverview(overview)};
    });
}

HttpQueryResult BookQueryService::getBooks(int scopeCategoryId,
                                           const std::string& keyword) const {
    return repository_.read(
        [scopeCategoryId, &keyword](const Library& lib,
                                    const date_util::Date&) {
            const query::BookListResult result =
                query::list_books(lib, scopeCategoryId, keyword);
            const int statusCode =
                (result.status == query::BookQueryStatus::CategoryNotFound)
                    ? 404
                    : 200;
            return HttpQueryResult{statusCode,
                                   query::json::serializeBookList(result)};
        });
}

HttpQueryResult BookQueryService::getBookDetail(int bookId) const {
    return repository_.read([bookId](const Library& lib,
                                     const date_util::Date&) {
        const query::BookDetailResult result =
            query::get_book_detail(lib, bookId);
        const int statusCode =
            (result.status == query::BookQueryStatus::BookNotFound) ? 404 : 200;
        return HttpQueryResult{statusCode,
                               query::json::serializeBookDetail(result)};
    });
}

HttpQueryResult BookQueryService::createBook(const CreateBookInput& input) {
    HttpQueryResult fieldErr;
    if (!validateSingleLineField(input.title, "InvalidTitle", "书名", fieldErr) ||
        !validateSingleLineField(input.author, "InvalidAuthor", "作者",
                                 fieldErr) ||
        !validateSingleLineField(input.isbn, "InvalidIsbn", "ISBN", fieldErr)) {
        return fieldErr;
    }
    if (input.categoryId == 0) {
        return HttpQueryResult{
            400, query::json::serializeError(
                     "InvalidArguments",
                     "“全部”（0）仅是浏览范围，不能作为书籍归属分类。")};
    }

    int newBookId = 0;
    return repository_.write(
        input.createIfMissing,
        [&input, &newBookId](Library& lib, const date_util::Date&, bool,
                             HttpQueryResult& errOut) {
            const AddBookStatus addStatus = lib.addBook(
                input.title, input.author, input.isbn, input.categoryId,
                &newBookId);
            switch (addStatus) {
                case AddBookStatus::Ok:
                    return WriteDecision::Commit;
                case AddBookStatus::EmptyTitle:
                    errOut = HttpQueryResult{
                        400,
                        query::json::serializeError("EmptyTitle", "书名不能为空。")};
                    return WriteDecision::Abort;
                case AddBookStatus::EmptyAuthor:
                    errOut = HttpQueryResult{
                        400, query::json::serializeError("EmptyAuthor",
                                                         "作者不能为空。")};
                    return WriteDecision::Abort;
                case AddBookStatus::EmptyIsbn:
                    errOut = HttpQueryResult{
                        400, query::json::serializeError("EmptyIsbn",
                                                         "ISBN 不能为空。")};
                    return WriteDecision::Abort;
                case AddBookStatus::DuplicateIsbn:
                    errOut = HttpQueryResult{
                        409,
                        query::json::serializeError(
                            "DuplicateIsbn", "已存在相同 ISBN 的书籍，不能重复添加。")};
                    return WriteDecision::Abort;
                case AddBookStatus::CategoryNotFound:
                    errOut = HttpQueryResult{
                        404,
                        query::json::serializeError(
                            "CategoryNotFound",
                            "指定的分类编号不存在或不可用：" +
                                std::to_string(input.categoryId))};
                    return WriteDecision::Abort;
                case AddBookStatus::BookIdExhausted:
                    errOut = HttpQueryResult{
                        409,
                        query::json::serializeError(
                            "BookIdExhausted",
                            "书籍编号已达到上限，无法继续分配。")};
                    return WriteDecision::Abort;
            }
            return WriteDecision::Abort;
        },
        [&newBookId](const Library& savedLib, const date_util::Date&,
                     bool createdLibrary) {
            const query::BookDetailResult savedDetail =
                query::get_book_detail(savedLib, newBookId);
            if (savedDetail.status != query::BookQueryStatus::Ok) {
                return HttpQueryResult{
                    500, query::json::serializeError(
                             "InternalError", "书籍保存成功但未能构造返回详情。")};
            }
            return HttpQueryResult{
                201, query::json::serializeBookCreated(savedDetail.book,
                                                       createdLibrary)};
        },
        input.expectedGeneration);
}

HttpQueryResult BookQueryService::createBookCopy(const CreateCopyInput& input) {
    HttpQueryResult fieldErr;
    if (!validateSingleLineField(input.location, "InvalidLocation", "存放位置",
                                 fieldErr)) {
        return fieldErr;
    }

    const std::string trimmedDate = text::trim(input.rawReceivedOn);
    std::optional<date_util::Date> receivedOn;
    if (!trimmedDate.empty()) {
        date_util::Date parsed{};
        if (!date_util::tryParse(trimmedDate, parsed)) {
            return HttpQueryResult{
                400,
                query::json::serializeError(
                    "InvalidDate",
                    "入库日期不合法（请填写 YYYY-MM-DD 格式，或留空表示未登记）。")};
        }
        receivedOn = parsed;
    }

    int newCopyId = 0;
    return repository_.write(
        false,
        [&input, &receivedOn, &newCopyId](Library& lib,
                                          const date_util::Date&, bool,
                                          HttpQueryResult& errOut) {
            const AddCopyStatus addStatus = lib.addCopy(
                input.bookId, receivedOn, input.location, &newCopyId);
            switch (addStatus) {
                case AddCopyStatus::Ok:
                    return WriteDecision::Commit;
                case AddCopyStatus::BookNotFound:
                    errOut = HttpQueryResult{
                        404, query::json::serializeError("BookNotFound",
                                                         "指定的书籍编号不存在。")};
                    return WriteDecision::Abort;
                case AddCopyStatus::InvalidDate:
                    errOut = HttpQueryResult{
                        400, query::json::serializeError(
                                 "InvalidDate", "入库日期超出公历有效范围。")};
                    return WriteDecision::Abort;
                case AddCopyStatus::CopyIdExhausted:
                    errOut = HttpQueryResult{
                        409,
                        query::json::serializeError(
                            "CopyIdExhausted",
                            "馆藏编号已达到上限，无法继续分配。")};
                    return WriteDecision::Abort;
            }
            return WriteDecision::Abort;
        },
        [&input, &newCopyId](const Library& savedLib, const date_util::Date&,
                             bool) {
            const query::BookDetailResult savedDetail =
                query::get_book_detail(savedLib, input.bookId);
            if (savedDetail.status != query::BookQueryStatus::Ok) {
                return HttpQueryResult{
                    500, query::json::serializeError(
                             "InternalError", "馆藏保存成功但未能构造书籍摘要。")};
            }
            for (const query::BookCopyDetailItem& copy : savedDetail.copies) {
                if (copy.id == newCopyId) {
                    return HttpQueryResult{
                        201,
                        query::json::serializeCopyCreated(savedDetail.book, copy)};
                }
            }
            return HttpQueryResult{
                500, query::json::serializeError(
                         "InternalError", "馆藏保存成功但未定位到新副本明细。")};
        },
        input.expectedGeneration);
}

}  // namespace web
