#pragma once

#include <string>

// 读者：一种图书馆会员记录。编号由 Library 统一生成并保证本次运行内唯一，
// 姓名只要求去掉首尾空白后非空，允许同名读者靠编号区分。
struct Reader {
    int id = 0;
    std::string name;
};
