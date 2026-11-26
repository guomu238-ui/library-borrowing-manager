#pragma once

#include <cstddef>
#include <optional>
#include <string>

#include "query/loan_query.h"
#include "util/date.h"
#include "web/library_repository.h"

namespace web {

struct BorrowBookInput {
    int readerId = 0;
    int copyId = 0;
    date_util::Date expectedAsOf{};
    std::optional<std::string> expectedGeneration;
};

struct ReturnLoanInput {
    int loanId = 0;
    date_util::Date expectedAsOf{};
    date_util::Date expectedDueOn{};
    std::size_t expectedRenewalCount = 0;
    std::optional<std::string> expectedGeneration;
};

struct RenewLoanInput {
    int loanId = 0;
    date_util::Date expectedAsOf{};
    date_util::Date expectedDueOn{};
    std::size_t expectedRenewalCount = 0;
    std::optional<std::string> expectedGeneration;
};

// 借还与续借应用服务：通过共享 LibraryRepository（与图书、馆藏、读者共用唯一互斥锁与数据路径）
// 协调只读预览与原子写入；写入前统一在锁内取得当日后台日期并比对前端确认单快照（expected*）。
class CirculationService {
public:
    explicit CirculationService(LibraryRepository& repository);

    HttpQueryResult listLoansByReader(int readerId,
                                      query::LoanListStateFilter filter) const;
    HttpQueryResult findActiveLoanByCopy(int copyId) const;
    HttpQueryResult getLoanDetail(int loanId) const;
    HttpQueryResult previewBorrow(int readerId, int copyId) const;

    HttpQueryResult borrowBook(const BorrowBookInput& input);
    HttpQueryResult returnLoan(const ReturnLoanInput& input);
    HttpQueryResult renewLoan(const RenewLoanInput& input);

private:
    LibraryRepository& repository_;
};

}  // namespace web
