#pragma once

#include <cstddef>
#include <optional>
#include <string>

#include "web/library_repository.h"

namespace web {

struct CreateCategoryInput {
    std::string name;
    std::optional<std::string> expectedGeneration;
};

struct RenameCategoryInput {
    int categoryId = 0;
    std::string name;
    std::string expectedName;
    std::optional<std::string> expectedGeneration;
};

struct DeleteCategoryInput {
    int categoryId = 0;
    int targetCategoryId = 0;
    std::size_t expectedBookCount = 0;
    std::size_t expectedCopyCount = 0;
    std::optional<std::string> expectedGeneration;
};

struct UpdateBookInput {
    int bookId = 0;
    std::string title;
    std::string author;
    std::string isbn;
    int categoryId = 0;
    std::string expectedTitle;
    std::string expectedAuthor;
    std::string expectedIsbn;
    int expectedCategoryId = 0;
    std::optional<std::string> expectedGeneration;
};

struct UpdateCopyInput {
    int copyId = 0;
    std::string rawReceivedOn;
    std::string location;
    std::string expectedRawReceivedOn;
    std::string expectedLocation;
    std::optional<std::string> expectedGeneration;
};

struct SetCopyWithdrawnInput {
    int copyId = 0;
    bool withdrawn = false;
    bool expectedWithdrawn = false;
    std::optional<std::string> expectedGeneration;
};

struct RenameReaderInput {
    int readerId = 0;
    std::string name;
    std::string expectedName;
    std::optional<std::string> expectedGeneration;
};

struct SetReaderEnabledInput {
    int readerId = 0;
    bool enabled = true;
    bool expectedEnabled = true;
    std::optional<std::string> expectedGeneration;
};

// 资料维护、分类管理、读者启停、馆藏上下架及完整历史只读查询应用服务。
// 全部经由唯一共享 LibraryRepository 串行加锁协调。
class ManagementService {
public:
    explicit ManagementService(LibraryRepository& repository);

    HttpQueryResult getReaderHistory(int readerId) const;
    HttpQueryResult getBookHistory(int bookId) const;
    HttpQueryResult getCopyHistory(int copyId) const;

    HttpQueryResult getCategoryDeleteImpact(int categoryId) const;
    HttpQueryResult createCategory(const CreateCategoryInput& input);
    HttpQueryResult renameCategory(const RenameCategoryInput& input);
    HttpQueryResult deleteCategory(const DeleteCategoryInput& input);

    HttpQueryResult updateBook(const UpdateBookInput& input);
    HttpQueryResult updateCopy(const UpdateCopyInput& input);
    HttpQueryResult setCopyWithdrawn(const SetCopyWithdrawnInput& input);

    HttpQueryResult renameReader(const RenameReaderInput& input);
    HttpQueryResult setReaderEnabled(const SetReaderEnabledInput& input);

private:
    LibraryRepository& repository_;
};

}  // namespace web
