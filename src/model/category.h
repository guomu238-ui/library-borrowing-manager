#pragma once

#include <string>

// 书籍分类。id 由管理类生成，全局唯一；“未分类”使用固定系统编号。
struct Category {
    int id = 0;
    std::string name;  // 已去首尾空白（普通空格与全角空格），内部字符保留
};
