#pragma once

#include <cstdint>
#include <optional>
#include <string>

#include "util/date.h"
#include "web/library_repository.h"

namespace web {

struct SettleFinesInput {
    int readerId = 0;
    date_util::Date expectedAsOf{};
    std::int64_t expectedTotalUnpaidCents = 0;
    std::optional<std::string> expectedGeneration;
};

// 严格解析非负十进制 int64（仅允许 [0-9]+，拒绝前导/尾随空白、正负号、小数点、科学计数法与 int64 溢出）。
bool parseStrictNonNegativeInt64(const std::string& raw, std::int64_t& out);

// 费用查询与全额缴费应用服务：复用唯一共享 LibraryRepository，与图书、读者、借还共用一把互斥锁。
class FineService {
public:
    explicit FineService(LibraryRepository& repository);

    HttpQueryResult getReaderFines(int readerId) const;
    HttpQueryResult getUnpaidOverview() const;
    HttpQueryResult settleReaderFines(const SettleFinesInput& input);

private:
    LibraryRepository& repository_;
};

}  // namespace web
