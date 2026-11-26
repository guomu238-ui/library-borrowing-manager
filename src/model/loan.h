#pragma once

#include <optional>
#include <vector>

#include "util/date.h"

// 一次成功的续借事件。每条借阅记录按发生顺序保存，最多两条。
// previousDueOn 是续借前的应还日期，newDueOn 是续借后的应还日期；
// Loan::dueOn 始终表示当前应还日期，加载时会校验链条一致。
struct Renewal {
    date_util::Date renewedOn;      // 续借发生日期
    date_util::Date previousDueOn;  // 延期前的应还日期
    date_util::Date newDueOn;       // 延期后的应还日期
};

// 一条借阅记录。借阅编号由管理类生成，本次运行内唯一。
// 实际归还日期为空表示尚未归还；归还后保留原记录，只补写 returnedOn。
// 续借次数由 renewals.size() 得出，不另存独立计数器。
// fineApplicable 记录历史计费边界：启用前已归还的历史记录迁移为 false（0），
// 其余记录（迁移时未归还与新产生借阅）均为 true（1），归还不改变该标志。
struct Loan {
    int id = 0;
    int readerId = 0;
    int copyId = 0;
    date_util::Date borrowedOn;  // 借出日期，续借不改变
    date_util::Date dueOn;       // 当前应还日期；未续借时为借出日期 + 30 天
    std::optional<date_util::Date> returnedOn;  // 实际归还日期，未归还时为空
    std::vector<Renewal> renewals;  // 续借事件列表（按发生顺序，最多两条）
    bool fineApplicable = true;
};
