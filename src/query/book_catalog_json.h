#pragma once

#include <sstream>
#include <string>

#include "query/book_catalog.h"

namespace query::json {

void appendBookSummaryObject(std::ostringstream& out,
                             const BookSummaryItem& book);
void appendBookCopyDetailObject(std::ostringstream& out,
                                  const BookCopyDetailItem& copy);

// 将任意 UTF-8 字符串转义为合法 JSON 字符串内容（含外层双引号），
// 严格转义双引号、反斜杠与 ASCII 控制字符（0x00～0x1F）。
std::string quoteString(const std::string& value);

// 统一失败 JSON 输出：{"ok":false,"error":{"code":"...","message":"..."}}
std::string serializeError(const std::string& code, const std::string& message);

// 三类图书只读查询结果的 UTF-8 JSON 序列化。
std::string serializeCategoriesOverview(
    const BookCategoriesOverview& overview);
std::string serializeBookList(const BookListResult& list);
std::string serializeBookDetail(const BookDetailResult& detail);

// 新增书籍／新增馆藏成功结果的 UTF-8 JSON 序列化。
std::string serializeBookCreated(const BookSummaryItem& book,
                                 bool createdLibrary);
std::string serializeCopyCreated(const BookSummaryItem& book,
                                 const BookCopyDetailItem& copy);

}  // namespace query::json
