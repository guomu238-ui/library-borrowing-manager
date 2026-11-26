#include "model/fine.h"

#include <limits>
#include <sstream>

namespace fine {

bool checkedAdd(std::int64_t a, std::int64_t b, std::int64_t& out) noexcept {
    constexpr std::int64_t kMax = std::numeric_limits<std::int64_t>::max();
    constexpr std::int64_t kMin = std::numeric_limits<std::int64_t>::min();
    if (b > 0 && a > kMax - b) {
        return false;
    }
    if (b < 0 && a < kMin - b) {
        return false;
    }
    out = a + b;
    return true;
}

bool checkedMultiply(std::int64_t a, std::int64_t b, std::int64_t& out) noexcept {
    if (a == 0 || b == 0) {
        out = 0;
        return true;
    }
    constexpr std::int64_t kMax = std::numeric_limits<std::int64_t>::max();
    constexpr std::int64_t kMin = std::numeric_limits<std::int64_t>::min();
    if (a > 0) {
        if (b > 0) {
            if (a > kMax / b) {
                return false;
            }
        } else {
            if (b < kMin / a) {
                return false;
            }
        }
    } else {
        if (b > 0) {
            if (a < kMin / b) {
                return false;
            }
        } else {
            if (a < kMax / b) {
                return false;
            }
        }
    }
    out = a * b;
    return true;
}

LoanFineDetail calculateLoanFine(const Loan& loan,
                                 const date_util::Date& asOf,
                                 std::int64_t paidCents) {
    LoanFineDetail detail;
    detail.paidCents = paidCents;
    if (!date_util::isValid(asOf)) {
        detail.status = LoanFineStatus::InvalidDate;
        return detail;
    }
    if (paidCents < 0) {
        detail.status = LoanFineStatus::Overpaid;
        return detail;
    }

    if (!loan.fineApplicable) {
        detail.exemptLegacyReturned = true;
        if (paidCents != 0) {
            detail.status = LoanFineStatus::Overpaid;
            return detail;
        }
        detail.status = LoanFineStatus::Ok;
        return detail;
    }

    if (loan.returnedOn.has_value() &&
        date_util::compare(asOf, loan.returnedOn.value()) < 0) {
        detail.status = LoanFineStatus::InvalidDate;
        return detail;
    }

    const date_util::Date endDate =
        loan.returnedOn.has_value() ? loan.returnedOn.value() : asOf;
    const long long diff = date_util::diffDays(loan.dueOn, endDate);
    detail.overdueDays = diff > 0 ? diff : 0;

    std::int64_t accrued = 0;
    if (!checkedMultiply(detail.overdueDays, kDailyFineCents, accrued)) {
        detail.status = LoanFineStatus::Overflow;
        return detail;
    }
    detail.accruedCents = accrued;

    if (paidCents > accrued) {
        detail.status = LoanFineStatus::Overpaid;
        return detail;
    }
    detail.unpaidCents = accrued - paidCents;
    detail.status = LoanFineStatus::Ok;
    return detail;
}

std::string formatYuan(std::int64_t cents) {
    std::ostringstream out;
    std::int64_t magnitude = cents;
    if (cents < 0) {
        out << '-';
        // 避免 min() 直接取负溢出
        const std::int64_t yuan = -(cents / 100);
        const std::int64_t remainder = -(cents % 100);
        out << yuan << '.';
        if (remainder < 10) {
            out << '0';
        }
        out << remainder;
        return out.str();
    }
    const std::int64_t yuan = magnitude / 100;
    const std::int64_t remainder = magnitude % 100;
    out << yuan << '.';
    if (remainder < 10) {
        out << '0';
    }
    out << remainder;
    return out.str();
}

}  // namespace fine
