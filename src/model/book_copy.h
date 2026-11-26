#pragma once

#include <optional>
#include <string>

#include "util/date.h"

// 具体的一册馆藏。id 由管理类生成，全局唯一；bookId 指向所属书籍。
// 入库日期与存放位置属于本副本，与内容分类（在 Book 上）分开记录。
struct BookCopy {
    int id = 0;
    int bookId = 0;
    // 入库日期；未知时为空，不使用虚构日期或推算值代替。
    std::optional<date_util::Date> receivedOn;
    // 存放位置；保存前已去首尾空白，空字符串表示未登记。
    std::string location;
    // 馆藏下架状态：下架后禁止借出且拒绝在借状态下下架，历史记录仍保留（v1～v8 默认未下架）。
    bool withdrawn = false;
};
