#include "web/management_service.h"

#include <algorithm>
#include <optional>
#include <sstream>
#include <string>

#include "model/library.h"
#include "query/book_catalog.h"
#include "query/book_catalog_json.h"
#include "query/history_query.h"
#include "query/history_query_json.h"
#include "query/reader_query.h"
#include "query/reader_query_json.h"
#include "util/date.h"
#include "util/text.h"

namespace web {

namespace {

bool datesEqual(const std::optional<date_util::Date>& left,
                const std::optional<date_util::Date>& right) {
    if (left.has_value() != right.has_value()) {
        return false;
    }
    if (!left.has_value()) {
        return true;
    }
    return date_util::compare(*left, *right) == 0;
}

void appendCategoryOverviewJson(std::ostringstream& out,
                                const query::CategoryOverviewItem& cat) {
    out << "{\"id\":" << cat.id
        << ",\"name\":" << query::json::quoteString(cat.name)
        << ",\"bookCount\":" << cat.bookCount
        << ",\"copyCount\":" << cat.copyCount
        << ",\"borrowedCount\":" << cat.borrowedCount
        << ",\"availableCount\":" << cat.availableCount
        << ",\"withdrawnCount\":" << cat.withdrawnCount << '}';
}

query::CategoryOverviewItem buildCategoryJsonItem(const Library& lib,
                                                  int categoryId) {
    const query::BookCategoriesOverview all =
        query::build_book_categories_overview(lib);
    for (const query::CategoryOverviewItem& c : all.categories) {
        if (c.id == categoryId) {
            return c;
        }
    }
    query::CategoryOverviewItem fallback;
    fallback.id = categoryId;
    if (const Category* raw = lib.findCategory(categoryId)) {
        fallback.name = raw->name;
    }
    return fallback;
}

}  // namespace

ManagementService::ManagementService(LibraryRepository& repository)
    : repository_(repository) {}

HttpQueryResult ManagementService::getReaderHistory(int readerId) const {
    return repository_.read([readerId](const Library& lib,
                                       const date_util::Date& today) {
        const query::ReaderHistoryResult result =
            query::build_reader_history(lib, readerId, today);
        const int statusCode =
            (result.status == query::HistoryQueryStatus::ReaderNotFound) ? 404
                                                                         : 200;
        return HttpQueryResult{statusCode,
                               query::json::serializeReaderHistory(result)};
    });
}

HttpQueryResult ManagementService::getBookHistory(int bookId) const {
    return repository_.read(
        [bookId](const Library& lib, const date_util::Date& today) {
            const query::BookHistoryResult result =
                query::build_book_history(lib, bookId, today);
            const int statusCode =
                (result.status == query::HistoryQueryStatus::BookNotFound) ? 404
                                                                           : 200;
            return HttpQueryResult{statusCode,
                                   query::json::serializeBookHistory(result)};
        });
}

HttpQueryResult ManagementService::getCopyHistory(int copyId) const {
    return repository_.read(
        [copyId](const Library& lib, const date_util::Date& today) {
            const query::CopyHistoryResult result =
                query::build_copy_history(lib, copyId, today);
            const int statusCode =
                (result.status == query::HistoryQueryStatus::CopyNotFound) ? 404
                                                                           : 200;
            return HttpQueryResult{statusCode,
                                   query::json::serializeCopyHistory(result)};
        });
}

HttpQueryResult ManagementService::getCategoryDeleteImpact(
    int categoryId) const {
    return repository_.read(
        [categoryId](const Library& lib, const date_util::Date&) {
            const Category* cat = lib.findCategory(categoryId);
            if (cat == nullptr) {
                return HttpQueryResult{
                    404, query::json::serializeError("NotFound",
                                                     "指定的分类编号不存在。")};
            }
            const CategoryDeleteImpact impact =
                lib.categoryDeleteImpact(categoryId);
            std::vector<Category> targets;
            for (const Category& c : lib.categories()) {
                if (c.id == categoryId) {
                    continue;
                }
                targets.push_back(c);
            }
            std::sort(targets.begin(), targets.end(),
                      [](const Category& a, const Category& b) {
                          return a.id < b.id;
                      });

            std::ostringstream out;
            out << "{\"ok\":true,\"categoryId\":" << cat->id
                << ",\"exists\":true"
                << ",\"isSystem\":" << (impact.isSystem ? "true" : "false")
                << ",\"name\":" << query::json::quoteString(cat->name)
                << ",\"bookCount\":" << impact.bookCount
                << ",\"copyCount\":" << impact.copyCount
                << ",\"canDelete\":" << (!impact.isSystem ? "true" : "false")
                << ",\"availableTargets\":[";
            for (std::size_t i = 0; i < targets.size(); ++i) {
                if (i > 0) out << ',';
                const bool isSys = (targets[i].id == kSystemCategoryId);
                const std::string displayName =
                    isSys ? std::string("暂不指定（在全部中显示）")
                          : targets[i].name;
                out << "{\"id\":" << targets[i].id
                    << ",\"name\":" << query::json::quoteString(displayName)
                    << ",\"isSystem\":" << (isSys ? "true" : "false") << '}';
            }
            out << "]}";
            return HttpQueryResult{200, out.str()};
        });
}

HttpQueryResult ManagementService::createCategory(
    const CreateCategoryInput& input) {
    HttpQueryResult fieldErr;
    if (!validateSingleLineField(input.name, "InvalidName", "分类名称",
                                 fieldErr)) {
        return fieldErr;
    }
    int newCategoryId = 0;
    return repository_.write(
        false,
        [&input, &newCategoryId](Library& lib, const date_util::Date&, bool,
                                 HttpQueryResult& errOut) {
            switch (lib.addCategory(input.name, &newCategoryId)) {
                case AddCategoryStatus::Ok:
                    return WriteDecision::Commit;
                case AddCategoryStatus::EmptyName:
                    errOut = HttpQueryResult{
                        400, query::json::serializeError("EmptyName",
                                                         "分类名称不能为空。")};
                    return WriteDecision::Abort;
                case AddCategoryStatus::DuplicateName:
                    errOut = HttpQueryResult{
                        409, query::json::serializeError("DuplicateName",
                                                         "已存在同名分类。")};
                    return WriteDecision::Abort;
                case AddCategoryStatus::ReservedName:
                    errOut = HttpQueryResult{
                        409,
                        query::json::serializeError(
                            "ReservedName",
                            "“全部”为系统保留总览名称，不能用作普通分类名。")};
                    return WriteDecision::Abort;
                case AddCategoryStatus::CategoryIdExhausted:
                    errOut = HttpQueryResult{
                        409,
                        query::json::serializeError(
                            "CategoryIdExhausted",
                            "分类编号已达到上限，无法继续分配。")};
                    return WriteDecision::Abort;
            }
            return WriteDecision::Abort;
        },
        [&newCategoryId](const Library& savedLib, const date_util::Date&, bool) {
            const query::CategoryOverviewItem item =
                buildCategoryJsonItem(savedLib, newCategoryId);
            std::ostringstream out;
            out << "{\"ok\":true,\"categoryId\":" << newCategoryId
                << ",\"category\":";
            appendCategoryOverviewJson(out, item);
            out << '}';
            return HttpQueryResult{201, out.str()};
        },
        input.expectedGeneration);
}

HttpQueryResult ManagementService::renameCategory(
    const RenameCategoryInput& input) {
    if (input.categoryId <= 0) {
        return HttpQueryResult{
            400, query::json::serializeError("InvalidArguments",
                                             "分类编号必须是正整数。")};
    }
    HttpQueryResult fieldErr;
    if (!validateSingleLineField(input.name, "InvalidName", "分类名称",
                                 fieldErr)) {
        return fieldErr;
    }

    bool changed = false;
    return repository_.write(
        false,
        [&input, &changed](Library& lib, const date_util::Date&, bool,
                           HttpQueryResult& errOut) {
            const Category* existing = lib.findCategory(input.categoryId);
            if (existing == nullptr) {
                errOut = HttpQueryResult{
                    404, query::json::serializeError("NotFound",
                                                     "指定的分类编号不存在。")};
                return WriteDecision::Abort;
            }
            if (existing->name != text::trim(input.expectedName)) {
                errOut = HttpQueryResult{
                    409,
                    query::json::serializeError(
                        "StaleConfirmation",
                        "该分类名称在确认前已被修改为「" + existing->name +
                            "」，请刷新分类列表后再提交。")};
                return WriteDecision::Abort;
            }
            const std::string normalizedNew = text::trim(input.name);
            if (existing->name == normalizedNew) {
                changed = false;
                return WriteDecision::NoChange;
            }
            switch (lib.renameCategory(input.categoryId, input.name)) {
                case RenameCategoryStatus::Ok:
                    changed = true;
                    return WriteDecision::Commit;
                case RenameCategoryStatus::NotFound:
                    errOut = HttpQueryResult{
                        404, query::json::serializeError("NotFound",
                                                         "指定的分类编号不存在。")};
                    return WriteDecision::Abort;
                case RenameCategoryStatus::SystemCategory:
                    errOut = HttpQueryResult{
                        409, query::json::serializeError(
                                 "SystemCategory",
                                 "系统内部分类不能改名。")};
                    return WriteDecision::Abort;
                case RenameCategoryStatus::EmptyName:
                    errOut = HttpQueryResult{
                        400, query::json::serializeError("EmptyName",
                                                         "分类名称不能为空。")};
                    return WriteDecision::Abort;
                case RenameCategoryStatus::DuplicateName:
                    errOut = HttpQueryResult{
                        409, query::json::serializeError("DuplicateName",
                                                         "已存在同名分类。")};
                    return WriteDecision::Abort;
                case RenameCategoryStatus::ReservedName:
                    errOut = HttpQueryResult{
                        409,
                        query::json::serializeError(
                            "ReservedName",
                            "“全部”为系统保留总览名称，不能用作普通分类名。")};
                    return WriteDecision::Abort;
            }
            return WriteDecision::Abort;
        },
        [&input, &changed](const Library& savedLib, const date_util::Date&,
                           bool) {
            const query::CategoryOverviewItem item =
                buildCategoryJsonItem(savedLib, input.categoryId);
            std::ostringstream out;
            out << "{\"ok\":true,\"changed\":"
                << (changed ? "true" : "false") << ",\"category\":";
            appendCategoryOverviewJson(out, item);
            out << '}';
            return HttpQueryResult{200, out.str()};
        },
        input.expectedGeneration);
}

HttpQueryResult ManagementService::deleteCategory(
    const DeleteCategoryInput& input) {
    if (input.categoryId <= 0) {
        return HttpQueryResult{
            400, query::json::serializeError("InvalidArguments",
                                             "分类编号必须是正整数。")};
    }

    int effectiveTarget = input.targetCategoryId;
    return repository_.write(
        false,
        [&input, &effectiveTarget](Library& lib, const date_util::Date&, bool,
                                   HttpQueryResult& errOut) {
            const Category* cat = lib.findCategory(input.categoryId);
            if (cat == nullptr) {
                errOut = HttpQueryResult{
                    404, query::json::serializeError("NotFound",
                                                     "指定的分类编号不存在。")};
                return WriteDecision::Abort;
            }
            const CategoryDeleteImpact impact =
                lib.categoryDeleteImpact(input.categoryId);
            if (impact.isSystem) {
                errOut = HttpQueryResult{
                    409, query::json::serializeError("SystemCategory",
                                                     "系统内部分类不能删除。")};
                return WriteDecision::Abort;
            }
            if (impact.bookCount != input.expectedBookCount ||
                impact.copyCount != input.expectedCopyCount) {
                errOut = HttpQueryResult{
                    409,
                    query::json::serializeError(
                        "StaleConfirmation",
                        "该分类下的书籍或馆藏数量已发生变化（当前共 " +
                            std::to_string(impact.bookCount) + " 种 / " +
                            std::to_string(impact.copyCount) +
                            " 册），请重新预览影响后再确认删除。")};
                return WriteDecision::Abort;
            }
            if (impact.bookCount == 0 && effectiveTarget == 0) {
                effectiveTarget = kSystemCategoryId;
            }
            switch (lib.deleteCategory(input.categoryId, effectiveTarget)) {
                case DeleteCategoryStatus::Ok:
                    return WriteDecision::Commit;
                case DeleteCategoryStatus::NotFound:
                    errOut = HttpQueryResult{
                        404, query::json::serializeError("NotFound",
                                                         "指定的分类编号不存在。")};
                    return WriteDecision::Abort;
                case DeleteCategoryStatus::SystemCategory:
                    errOut = HttpQueryResult{
                        409, query::json::serializeError("SystemCategory",
                                                         "系统内部分类不能删除。")};
                    return WriteDecision::Abort;
                case DeleteCategoryStatus::TargetNotFound:
                    errOut = HttpQueryResult{
                        404, query::json::serializeError(
                                 "TargetNotFound", "指定的迁移目标分类不存在。")};
                    return WriteDecision::Abort;
                case DeleteCategoryStatus::TargetIsSource:
                    errOut = HttpQueryResult{
                        409,
                        query::json::serializeError(
                            "TargetIsSource", "迁移目标分类不能与待删除分类相同。")};
                    return WriteDecision::Abort;
            }
            return WriteDecision::Abort;
        },
        [&input, &effectiveTarget](const Library&, const date_util::Date&, bool) {
            std::ostringstream out;
            out << "{\"ok\":true,\"deletedCategoryId\":" << input.categoryId
                << ",\"targetCategoryId\":" << effectiveTarget
                << ",\"migratedBookCount\":" << input.expectedBookCount
                << ",\"migratedCopyCount\":" << input.expectedCopyCount << '}';
            return HttpQueryResult{200, out.str()};
        },
        input.expectedGeneration);
}

HttpQueryResult ManagementService::updateBook(const UpdateBookInput& input) {
    if (input.bookId <= 0 || input.categoryId == 0) {
        return HttpQueryResult{
            400, query::json::serializeError(
                     "InvalidArguments",
                     "书籍编号须为正整数，且“全部”（0）不能作为书籍归属分类。")};
    }
    HttpQueryResult fieldErr;
    if (!validateSingleLineField(input.title, "InvalidTitle", "书名", fieldErr) ||
        !validateSingleLineField(input.author, "InvalidAuthor", "作者",
                                 fieldErr) ||
        !validateSingleLineField(input.isbn, "InvalidIsbn", "ISBN", fieldErr)) {
        return fieldErr;
    }

    bool changed = false;
    return repository_.write(
        false,
        [&input, &changed](Library& lib, const date_util::Date&, bool,
                           HttpQueryResult& errOut) {
            const Book* existing = lib.findBook(input.bookId);
            if (existing == nullptr) {
                errOut = HttpQueryResult{
                    404, query::json::serializeError("BookNotFound",
                                                     "指定的书籍编号不存在。")};
                return WriteDecision::Abort;
            }
            if (existing->title != text::trim(input.expectedTitle) ||
                existing->author != text::trim(input.expectedAuthor) ||
                existing->isbn != text::trim(input.expectedIsbn) ||
                existing->categoryId != input.expectedCategoryId) {
                errOut = HttpQueryResult{
                    409,
                    query::json::serializeError(
                        "StaleConfirmation",
                        "该书籍资料或分类在确认前已被修改，请刷新详情后再保存。")};
                return WriteDecision::Abort;
            }
            const UpdateBookInfoStatus st = lib.updateBookInfo(
                input.bookId, input.title, input.author, input.isbn,
                input.categoryId, &changed);
            switch (st) {
                case UpdateBookInfoStatus::Ok:
                    return changed ? WriteDecision::Commit
                                   : WriteDecision::NoChange;
                case UpdateBookInfoStatus::NotFound:
                    errOut = HttpQueryResult{
                        404, query::json::serializeError("BookNotFound",
                                                         "指定的书籍编号不存在。")};
                    return WriteDecision::Abort;
                case UpdateBookInfoStatus::EmptyTitle:
                    errOut = HttpQueryResult{
                        400, query::json::serializeError("EmptyTitle",
                                                         "书名不能为空。")};
                    return WriteDecision::Abort;
                case UpdateBookInfoStatus::EmptyAuthor:
                    errOut = HttpQueryResult{
                        400, query::json::serializeError("EmptyAuthor",
                                                         "作者不能为空。")};
                    return WriteDecision::Abort;
                case UpdateBookInfoStatus::EmptyIsbn:
                    errOut = HttpQueryResult{
                        400, query::json::serializeError("EmptyIsbn",
                                                         "ISBN 不能为空。")};
                    return WriteDecision::Abort;
                case UpdateBookInfoStatus::DuplicateIsbn:
                    errOut = HttpQueryResult{
                        409,
                        query::json::serializeError(
                            "DuplicateIsbn",
                            "其他书目已使用相同 ISBN，不能重复。")};
                    return WriteDecision::Abort;
                case UpdateBookInfoStatus::CategoryNotFound:
                    errOut = HttpQueryResult{
                        404,
                        query::json::serializeError(
                            "CategoryNotFound", "指定的目标分类不存在。")};
                    return WriteDecision::Abort;
            }
            return WriteDecision::Abort;
        },
        [&input, &changed](const Library& savedLib, const date_util::Date&,
                           bool) {
            const query::BookDetailResult detail =
                query::get_book_detail(savedLib, input.bookId);
            if (detail.status != query::BookQueryStatus::Ok) {
                return HttpQueryResult{
                    500, query::json::serializeError(
                             "InternalError", "书目保存后未能构造返回详情。")};
            }
            std::ostringstream out;
            out << "{\"ok\":true,\"changed\":"
                << (changed ? "true" : "false") << ",\"book\":";
            query::json::appendBookSummaryObject(out, detail.book);
            out << '}';
            return HttpQueryResult{200, out.str()};
        },
        input.expectedGeneration);
}

HttpQueryResult ManagementService::updateCopy(const UpdateCopyInput& input) {
    if (input.copyId <= 0) {
        return HttpQueryResult{
            400, query::json::serializeError("InvalidArguments",
                                             "馆藏编号必须是正整数。")};
    }
    HttpQueryResult fieldErr;
    if (!validateSingleLineField(input.location, "InvalidLocation", "存放位置",
                                 fieldErr)) {
        return fieldErr;
    }

    const std::string trimmedNewDate = text::trim(input.rawReceivedOn);
    std::optional<date_util::Date> newReceivedOn;
    if (!trimmedNewDate.empty()) {
        date_util::Date parsed{};
        if (!date_util::tryParse(trimmedNewDate, parsed)) {
            return HttpQueryResult{
                400, query::json::serializeError(
                         "InvalidDate",
                         "入库日期不合法（请使用 YYYY-MM-DD 格式，或留空表示未登记）。")};
        }
        newReceivedOn = parsed;
    }

    const std::string trimmedExpDate = text::trim(input.expectedRawReceivedOn);
    std::optional<date_util::Date> expReceivedOn;
    if (!trimmedExpDate.empty()) {
        date_util::Date parsed{};
        if (!date_util::tryParse(trimmedExpDate, parsed)) {
            return HttpQueryResult{
                400, query::json::serializeError("InvalidArguments",
                                                 "确认原入库日期格式无效。")};
        }
        expReceivedOn = parsed;
    }

    bool changed = false;
    int bookId = 0;
    return repository_.write(
        false,
        [&input, &newReceivedOn, &expReceivedOn, &changed, &bookId](
            Library& lib, const date_util::Date&, bool,
            HttpQueryResult& errOut) {
            const BookCopy* existing = lib.findCopy(input.copyId);
            if (existing == nullptr) {
                errOut = HttpQueryResult{
                    404, query::json::serializeError("CopyNotFound",
                                                     "指定的馆藏编号不存在。")};
                return WriteDecision::Abort;
            }
            bookId = existing->bookId;
            if (!datesEqual(existing->receivedOn, expReceivedOn) ||
                existing->location != text::trim(input.expectedLocation)) {
                errOut = HttpQueryResult{
                    409,
                    query::json::serializeError(
                        "StaleConfirmation",
                        "该单册入库日期或存放位置在确认前已被修改，请刷新后再保存。")};
                return WriteDecision::Abort;
            }
            const UpdateCopyInfoStatus st = lib.updateCopyInfo(
                input.copyId, newReceivedOn, input.location, &changed);
            switch (st) {
                case UpdateCopyInfoStatus::Ok:
                    return changed ? WriteDecision::Commit
                                   : WriteDecision::NoChange;
                case UpdateCopyInfoStatus::NotFound:
                    errOut = HttpQueryResult{
                        404, query::json::serializeError("CopyNotFound",
                                                         "指定的馆藏编号不存在。")};
                    return WriteDecision::Abort;
                case UpdateCopyInfoStatus::InvalidDate:
                    errOut = HttpQueryResult{
                        400, query::json::serializeError(
                                 "InvalidDate", "入库日期超出有效公历范围。")};
                    return WriteDecision::Abort;
            }
            return WriteDecision::Abort;
        },
        [&input, &changed, &bookId](const Library& savedLib,
                                    const date_util::Date&, bool) {
            const query::BookDetailResult detail =
                query::get_book_detail(savedLib, bookId);
            if (detail.status != query::BookQueryStatus::Ok) {
                return HttpQueryResult{
                    500, query::json::serializeError(
                             "InternalError", "馆藏修改后未能构造所属书目详情。")};
            }
            for (const query::BookCopyDetailItem& copy : detail.copies) {
                if (copy.id == input.copyId) {
                    std::ostringstream out;
                    out << "{\"ok\":true,\"changed\":"
                        << (changed ? "true" : "false") << ",\"book\":";
                    query::json::appendBookSummaryObject(out, detail.book);
                    out << ",\"copy\":";
                    query::json::appendBookCopyDetailObject(out, copy);
                    out << '}';
                    return HttpQueryResult{200, out.str()};
                }
            }
            return HttpQueryResult{
                500, query::json::serializeError(
                         "InternalError", "馆藏修改后未定位到单册明细。")};
        },
        input.expectedGeneration);
}

HttpQueryResult ManagementService::setCopyWithdrawn(
    const SetCopyWithdrawnInput& input) {
    if (input.copyId <= 0) {
        return HttpQueryResult{
            400, query::json::serializeError("InvalidArguments",
                                             "馆藏编号必须是正整数。")};
    }

    bool changed = false;
    int bookId = 0;
    return repository_.write(
        false,
        [&input, &changed, &bookId](Library& lib, const date_util::Date&, bool,
                                    HttpQueryResult& errOut) {
            const BookCopy* existing = lib.findCopy(input.copyId);
            if (existing == nullptr) {
                errOut = HttpQueryResult{
                    404, query::json::serializeError("CopyNotFound",
                                                     "指定的馆藏编号不存在。")};
                return WriteDecision::Abort;
            }
            bookId = existing->bookId;
            if (existing->withdrawn != input.expectedWithdrawn) {
                errOut = HttpQueryResult{
                    409,
                    query::json::serializeError(
                        "StaleConfirmation",
                        "该馆藏副本的上架／下架状态在确认前已变化，请刷新后再操作。")};
                return WriteDecision::Abort;
            }
            switch (lib.setCopyWithdrawn(input.copyId, input.withdrawn,
                                         &changed)) {
                case SetCopyWithdrawnStatus::Ok:
                    return changed ? WriteDecision::Commit
                                   : WriteDecision::NoChange;
                case SetCopyWithdrawnStatus::NotFound:
                    errOut = HttpQueryResult{
                        404, query::json::serializeError("CopyNotFound",
                                                         "指定的馆藏编号不存在。")};
                    return WriteDecision::Abort;
                case SetCopyWithdrawnStatus::CopyOnLoan:
                    errOut = HttpQueryResult{
                        409,
                        query::json::serializeError(
                            "CopyOnLoan",
                            "该册馆藏当前正在借出中，拒绝直接下架，请先办理归还后再下架。")};
                    return WriteDecision::Abort;
            }
            return WriteDecision::Abort;
        },
        [&input, &changed, &bookId](const Library& savedLib,
                                    const date_util::Date&, bool) {
            const query::BookDetailResult detail =
                query::get_book_detail(savedLib, bookId);
            if (detail.status != query::BookQueryStatus::Ok) {
                return HttpQueryResult{
                    500, query::json::serializeError(
                             "InternalError", "馆藏状态更新后未能构造书目详情。")};
            }
            for (const query::BookCopyDetailItem& copy : detail.copies) {
                if (copy.id == input.copyId) {
                    std::ostringstream out;
                    out << "{\"ok\":true,\"changed\":"
                        << (changed ? "true" : "false") << ",\"book\":";
                    query::json::appendBookSummaryObject(out, detail.book);
                    out << ",\"copy\":";
                    query::json::appendBookCopyDetailObject(out, copy);
                    out << '}';
                    return HttpQueryResult{200, out.str()};
                }
            }
            return HttpQueryResult{
                500, query::json::serializeError(
                         "InternalError", "馆藏状态更新后未定位到单册明细。")};
        },
        input.expectedGeneration);
}

HttpQueryResult ManagementService::renameReader(
    const RenameReaderInput& input) {
    if (input.readerId <= 0) {
        return HttpQueryResult{
            400, query::json::serializeError("InvalidArguments",
                                             "读者编号必须是正整数。")};
    }
    HttpQueryResult fieldErr;
    if (!validateSingleLineField(input.name, "InvalidName", "读者姓名",
                                 fieldErr)) {
        return fieldErr;
    }

    bool changed = false;
    return repository_.write(
        false,
        [&input, &changed](Library& lib, const date_util::Date&, bool,
                           HttpQueryResult& errOut) {
            const Reader* existing = lib.findReader(input.readerId);
            if (existing == nullptr) {
                errOut = HttpQueryResult{
                    404, query::json::serializeError("ReaderNotFound",
                                                     "指定的读者编号不存在。")};
                return WriteDecision::Abort;
            }
            if (existing->name != text::trim(input.expectedName)) {
                errOut = HttpQueryResult{
                    409, query::json::serializeError(
                             "StaleConfirmation",
                             "该读者姓名在确认前已被修改为「" + existing->name +
                                 "」，请刷新详情后再提交。")};
                return WriteDecision::Abort;
            }
            switch (lib.updateReaderName(input.readerId, input.name, &changed)) {
                case RenameReaderStatus::Ok:
                    return changed ? WriteDecision::Commit
                                   : WriteDecision::NoChange;
                case RenameReaderStatus::NotFound:
                    errOut = HttpQueryResult{
                        404, query::json::serializeError("ReaderNotFound",
                                                         "指定的读者编号不存在。")};
                    return WriteDecision::Abort;
                case RenameReaderStatus::EmptyName:
                    errOut = HttpQueryResult{
                        400, query::json::serializeError("EmptyName",
                                                         "读者姓名不能为空。")};
                    return WriteDecision::Abort;
            }
            return WriteDecision::Abort;
        },
        [&input, &changed](const Library& savedLib, const date_util::Date& today,
                           bool) {
            const Reader* reader = savedLib.findReader(input.readerId);
            if (reader == nullptr) {
                return HttpQueryResult{
                    500, query::json::serializeError(
                             "InternalError", "读者改名后未能构造读者资料。")};
            }
            const query::ReaderSummaryItem summary =
                query::build_reader_summary(savedLib, *reader, today);
            std::ostringstream out;
            out << "{\"ok\":true,\"asOf\":"
                << query::json::quoteString(date_util::format(today))
                << ",\"changed\":" << (changed ? "true" : "false")
                << ",\"reader\":";
            query::json::appendReaderObject(out, summary);
            out << '}';
            return HttpQueryResult{200, out.str()};
        },
        input.expectedGeneration);
}

HttpQueryResult ManagementService::setReaderEnabled(
    const SetReaderEnabledInput& input) {
    if (input.readerId <= 0) {
        return HttpQueryResult{
            400, query::json::serializeError("InvalidArguments",
                                             "读者编号必须是正整数。")};
    }

    bool changed = false;
    return repository_.write(
        false,
        [&input, &changed](Library& lib, const date_util::Date&, bool,
                           HttpQueryResult& errOut) {
            const Reader* existing = lib.findReader(input.readerId);
            if (existing == nullptr) {
                errOut = HttpQueryResult{
                    404, query::json::serializeError("ReaderNotFound",
                                                     "指定的读者编号不存在。")};
                return WriteDecision::Abort;
            }
            if (existing->enabled != input.expectedEnabled) {
                errOut = HttpQueryResult{
                    409,
                    query::json::serializeError(
                        "StaleConfirmation",
                        "该读者的启用／停用状态在确认前已变化，请刷新后再提交。")};
                return WriteDecision::Abort;
            }
            switch (lib.setReaderEnabled(input.readerId, input.enabled,
                                         &changed)) {
                case SetReaderEnabledStatus::Ok:
                    return changed ? WriteDecision::Commit
                                   : WriteDecision::NoChange;
                case SetReaderEnabledStatus::NotFound:
                    errOut = HttpQueryResult{
                        404, query::json::serializeError("ReaderNotFound",
                                                         "指定的读者编号不存在。")};
                    return WriteDecision::Abort;
            }
            return WriteDecision::Abort;
        },
        [&input, &changed](const Library& savedLib, const date_util::Date& today,
                           bool) {
            const Reader* reader = savedLib.findReader(input.readerId);
            if (reader == nullptr) {
                return HttpQueryResult{
                    500, query::json::serializeError(
                             "InternalError", "状态保存后未能构造读者资料。")};
            }
            const query::ReaderSummaryItem summary =
                query::build_reader_summary(savedLib, *reader, today);
            std::ostringstream out;
            out << "{\"ok\":true,\"asOf\":"
                << query::json::quoteString(date_util::format(today))
                << ",\"changed\":" << (changed ? "true" : "false")
                << ",\"reader\":";
            query::json::appendReaderObject(out, summary);
            out << '}';
            return HttpQueryResult{200, out.str()};
        },
        input.expectedGeneration);
}

}  // namespace web
