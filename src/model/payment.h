#pragma once

#include <cstdint>
#include <vector>

#include "util/date.h"

// 一笔缴费事件中的单条借阅分配明细。
// amountCents 必须严格大于 0 且所属借阅记录属于该笔付款的读者。
struct PaymentAllocation {
    int loanId = 0;
    std::int64_t amountCents = 0;
};

// 一次真实收款后登记的不可覆盖缴费事实。
// totalCents 始终等于所有 allocations 的 amountCents 之和且严格大于 0。
struct PaymentRecord {
    int id = 0;
    int readerId = 0;
    date_util::Date paidOn;
    std::int64_t totalCents = 0;
    std::vector<PaymentAllocation> allocations;
};
