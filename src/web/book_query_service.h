#pragma once

#include <optional>
#include <string>

#include "web/library_repository.h"

namespace web {

struct CreateBookInput {
    std::string title;
    std::string author;
    std::string isbn;
    int categoryId = 1;  // kSystemCategoryId: 暂不指定分类
    bool createIfMissing = false;
    std::optional<std::string> expectedGeneration;
};

struct CreateCopyInput {
    int bookId = 0;
    std::string rawReceivedOn;  // 空或全空白表示入库日期未登记
    std::string location;
    std::optional<std::string> expectedGeneration;
};

// 馆藏应用服务：通过注入的共享 LibraryRepository 串行访问数据文件，
// 与读者服务共用同一数据路径与进程内互斥锁，避免跨模块丢写。
class BookQueryService {
public:
    explicit BookQueryService(LibraryRepository& repository);

    HttpQueryResult getHealth() const;
    HttpQueryResult getCategoriesOverview() const;
    HttpQueryResult getBooks(int scopeCategoryId, const std::string& keyword) const;
    HttpQueryResult getBookDetail(int bookId) const;

    HttpQueryResult createBook(const CreateBookInput& input);
    HttpQueryResult createBookCopy(const CreateCopyInput& input);

private:
    LibraryRepository& repository_;
};

}  // namespace web
