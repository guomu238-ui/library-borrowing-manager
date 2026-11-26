#pragma once

#include <optional>
#include <string>

#include "query/reader_query.h"
#include "util/date.h"
#include "web/library_repository.h"

namespace web {

struct CreateReaderInput {
    std::string name;
    std::string phone;
    std::string email;
    std::optional<std::string> expectedGeneration;
};

struct UpdateReaderContactInput {
    int readerId = 0;
    std::string phone;
    std::string email;
    std::optional<std::string> expectedGeneration;
};

// 读者应用服务：通过与馆藏服务共享的 LibraryRepository 执行读／写操作，
// 保证同一进程内所有图书、馆藏、读者修改由同一把互斥锁串行协调，绝不丢写。
class ReaderService {
public:
    explicit ReaderService(LibraryRepository& repository);

    HttpQueryResult listReaders(
        const std::string& keyword,
        query::ReaderFilter filter,
        std::optional<date_util::Date> asOfOverride = std::nullopt) const;

    HttpQueryResult getReaderDetail(
        int readerId,
        std::optional<date_util::Date> asOfOverride = std::nullopt) const;

    HttpQueryResult createReader(
        const CreateReaderInput& input,
        std::optional<date_util::Date> asOfOverride = std::nullopt);

    HttpQueryResult updateReaderContact(
        const UpdateReaderContactInput& input,
        std::optional<date_util::Date> asOfOverride = std::nullopt);

private:
    LibraryRepository& repository_;
};

}  // namespace web
