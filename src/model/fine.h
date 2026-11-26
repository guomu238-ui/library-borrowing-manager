#pragma once

#include <cstdint>
#include <string>

#include "model/loan.h"
#include "util/date.h"

namespace fine {

// 每册每日 0.10 元（10 分），底层全部使用整数分，避免浮点金额误差。
inline constexpr std::int64_t kDailyFineCents = 10;

enum class LoanFineStatus {
    Ok,
    InvalidDate,
    Overflow,
    // 已缴金额严格大于截至计算日应计费用，拒绝用 clamp(0) 掩盖超收或历史矛盾。
    Overpaid,
};

struct LoanFineDetail {
    LoanFineStatus status = LoanFineStatus::InvalidDate;
    bool exemptLegacyReturned = false;
    std::int64_t overdueDays = 0;
    std::int64_t accruedCents = 0;
    std::int64_t paidCents = 0;
    std::int64_t unpaidCents = 0;
};

// 有符号 64 位整数安全加/乘检查。
bool checkedAdd(std::int64_t a, std::int64_t b, std::int64_t& out) noexcept;
bool checkedMultiply(std::int64_t a, std::int64_t b, std::int64_t& out) noexcept;

// 计算单条借阅记录在 asOf 下的已发生逾期天数、应收费用与未结清金额（分）。
// - loan.fineApplicable 为 false（启用前已归还历史）且 paidCents == 0 时不追收，费用为 0。
// - 已归还记录使用 returnedOn 作为计费结束日期，且要求 asOf >= returnedOn。
// - 未归还记录使用 asOf 作为计费结束日期。
// - 若 paidCents > accruedCents，返回 Overpaid。
LoanFineDetail calculateLoanFine(const Loan& loan,
                                 const date_util::Date& asOf,
                                 std::int64_t paidCents);

// 按“分 -> 两位小数元”纯整数格式化，例如 0 -> "0.00"，10 -> "0.10"。
std::string formatYuan(std::int64_t cents);

}  // namespace fine
