#pragma once

#include <cstddef>
#include <optional>
#include <string>
#include <vector>

#include "model/library.h"
#include "util/date.h"

namespace query {

// 图书与馆藏只读查询结果状态。
enum class BookQueryStatus {
    Ok,
    CategoryNotFound,
    BookNotFound,
};

// 书籍库存可借状态枚举，对应前端“可借 X 册 / 当前暂无可借馆藏 / 本馆暂未收藏”。
enum class BookStockState {
    Available,
    AllBorrowed,
    AllWithdrawn,
    BorrowedAndWithdrawn,
    NoCopies,
};

struct CatalogOverviewSummary {
    int scopeCategoryId = 0;
    std::string scopeName = kOverviewName;
    std::size_t bookCount = 0;
    std::size_t copyCount = 0;
    std::size_t borrowedCount = 0;
    std::size_t availableCount = 0;
    std::size_t withdrawnCount = 0;
};

struct CategoryOverviewItem {
    int id = 0;
    std::string name;
    std::size_t bookCount = 0;
    std::size_t copyCount = 0;
    std::size_t borrowedCount = 0;
    std::size_t availableCount = 0;
    std::size_t withdrawnCount = 0;
};

// 查询 1：全库“全部”汇总 + 普通分类汇总（不含系统内部“未分类”，空普通分类保留为 0）。
struct BookCategoriesOverview {
    BookQueryStatus status = BookQueryStatus::Ok;
    CatalogOverviewSummary catalog;
    std::vector<CategoryOverviewItem> categories;
};

struct BookSummaryItem {
    int id = 0;
    int categoryId = kSystemCategoryId;
    // 普通分类名称；属于系统内部“未分类”时为空字符串，展示层不显示普通分类标签。
    std::string categoryLabel;
    std::string title;
    std::string author;
    std::string isbn;
    CopyAvailability availability;
    BookStockState stockState = BookStockState::NoCopies;
};

// 查询 2：指定范围内浏览与书名／作者关键词合并去重搜索。
struct BookListResult {
    BookQueryStatus status = BookQueryStatus::Ok;
    int scopeCategoryId = 0;
    std::string scopeName;
    std::string keyword;  // 裁剪首尾普通／全角空白后的关键词
    // 整个当前范围的数量汇总，不随 keyword 缩小；matchedCount 为 items.size()。
    CatalogSummary scopeSummary;
    std::size_t matchedCount = 0;
    std::vector<BookSummaryItem> items;
};

struct BookCopyDetailItem {
    int id = 0;
    int bookId = 0;
    // 入库日期；未登记时为空。
    std::optional<date_util::Date> receivedOn;
    // 存放位置；未登记时为空字符串。
    std::string location;
    bool withdrawn = false;
    bool onLoan = false;
    std::optional<int> activeLoanId;
    std::optional<int> borrowerId;
    std::string borrowerName;
    std::optional<date_util::Date> dueOn;
};

// 查询 3：单本书籍基本信息与全部实体馆藏明细。
struct BookDetailResult {
    BookQueryStatus status = BookQueryStatus::BookNotFound;
    BookSummaryItem book;
    std::vector<BookCopyDetailItem> copies;
};

// 构建“全部”及普通分类只读总览；系统“未分类”不列为普通分类，但其书籍计入全部。
BookCategoriesOverview build_book_categories_overview(const Library& library);

// 在指定范围（0 表示全部，正数表示普通分类编号）内检索书目；
// 关键词裁剪首尾空白后同时匹配书名与作者并去重，按书籍编号升序返回。
// 传入不存在分类或系统内部“未分类”编号时返回 CategoryNotFound。
BookListResult list_books(const Library& library,
                          int scopeCategoryId = 0,
                          const std::string& keyword = "");

// 查询单本书籍及其全部实体副本状态与当前活动借阅信息。
BookDetailResult get_book_detail(const Library& library, int bookId);

}  // namespace query
