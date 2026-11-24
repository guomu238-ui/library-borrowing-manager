#pragma once

#include <optional>

#include "util/date.h"

// 一条借阅记录。借阅编号由管理类生成，本次运行内唯一。
// 实际归还日期为空表示尚未归还；归还后保留原记录，只补写 returnedOn。
struct Loan {
    int id = 0;
    int readerId = 0;
    int copyId = 0;
    date_util::Date borrowedOn;  // 借出日期
    date_util::Date dueOn;       // 应还日期 = 借出日期 + 30 个日历日
    std::optional<date_util::Date> returnedOn;  // 实际归还日期，未归还时为空
};
