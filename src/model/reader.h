#pragma once

#include <string>

// 读者：一种图书馆会员记录。编号由 Library 统一生成并保证本次运行内唯一，
// 姓名只要求去掉首尾空白后非空，允许同名读者靠编号区分。
// phone 与 email 为独立联络字段：新登记手机号必填、邮箱选填；
// 旧版迁移的缺手机号读者允许暂空（phone.empty()），无法识别的旧联系文字
// 保存在 legacyContact 作为兼容备注，不另存“是否补齐”标志字段。
struct Reader {
    int id = 0;
    std::string name;
    std::string phone;
    std::string email;
    std::string legacyContact;
    // 读者启用状态：停用后禁止新借与续借，仍可查询、改资料、还书与缴费（v1～v8 默认启用）。
    bool enabled = true;
};
