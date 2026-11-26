#pragma once

#include <cstddef>
#include <string>

#include "util/text.h"

namespace contact_util {

// 联系方式的校验分类；供业务层录入校验与界面兼容展示共用，不新增持久化字段。
enum class ContactKind {
    Empty,
    MainlandMobile,
    Email,
    Invalid,
};

struct ContactValidation {
    ContactKind kind = ContactKind::Empty;
    // 经 text::trim 裁剪首尾 ASCII / 全角空格 (U+3000) 后的值；
    // 内部大小写与内部字符均保持原样，不自动删除内部空格或转小写。
    std::string normalized;
};

namespace detail {

inline bool isAsciiDigit(unsigned char uc) {
    return uc >= '0' && uc <= '9';
}

inline bool isAsciiAlpha(unsigned char uc) {
    return (uc >= 'A' && uc <= 'Z') || (uc >= 'a' && uc <= 'z');
}

inline bool isAsciiAlnum(unsigned char uc) {
    return isAsciiAlpha(uc) || isAsciiDigit(uc);
}

inline bool isEmailLocalChar(unsigned char uc) {
    return isAsciiAlnum(uc) || uc == '.' || uc == '_' || uc == '+' ||
           uc == '-' || uc == '%';
}

inline bool isMainlandMobile(const std::string& value) {
    if (value.size() != 11 || value[0] != '1') {
        return false;
    }
    for (char ch : value) {
        if (!isAsciiDigit(static_cast<unsigned char>(ch))) {
            return false;
        }
    }
    return true;
}

inline bool isCommonAsciiEmail(const std::string& value) {
    if (value.empty()) {
        return false;
    }
    std::size_t atPos = std::string::npos;
    for (std::size_t i = 0; i < value.size(); ++i) {
        const unsigned char uc = static_cast<unsigned char>(value[i]);
        // 拒绝空格、制表符、换行、控制字符及非 ASCII 字符。
        if (uc < 0x21 || uc > 0x7E) {
            return false;
        }
        if (uc == '@') {
            if (atPos != std::string::npos) {
                return false;  // 出现多个 @
            }
            atPos = i;
        }
    }
    if (atPos == std::string::npos || atPos == 0 ||
        atPos + 1 >= value.size()) {
        return false;
    }

    const std::string local = value.substr(0, atPos);
    if (local.front() == '.' || local.back() == '.') {
        return false;
    }
    char prevLocal = '\0';
    for (char ch : local) {
        if (!isEmailLocalChar(static_cast<unsigned char>(ch))) {
            return false;
        }
        if (ch == '.' && prevLocal == '.') {
            return false;
        }
        prevLocal = ch;
    }

    const std::string domain = value.substr(atPos + 1);
    if (domain.find('.') == std::string::npos || domain.front() == '.' ||
        domain.back() == '.') {
        return false;
    }
    std::size_t start = 0;
    while (start <= domain.size()) {
        const std::size_t dot = domain.find('.', start);
        const std::size_t end =
            (dot == std::string::npos) ? domain.size() : dot;
        const std::size_t len = end - start;
        if (len == 0) {
            return false;
        }
        if (domain[start] == '-' || domain[end - 1] == '-') {
            return false;
        }
        for (std::size_t i = start; i < end; ++i) {
            const unsigned char uc = static_cast<unsigned char>(domain[i]);
            if (!isAsciiAlnum(uc) && uc != '-') {
                return false;
            }
        }
        if (dot == std::string::npos) {
            break;
        }
        start = dot + 1;
    }
    return true;
}

}  // namespace detail

inline ContactValidation validate(const std::string& rawInput) {
    ContactValidation result;
    result.normalized = text::trim(rawInput);
    if (result.normalized.empty()) {
        result.kind = ContactKind::Empty;
        return result;
    }
    if (detail::isMainlandMobile(result.normalized)) {
        result.kind = ContactKind::MainlandMobile;
        return result;
    }
    if (detail::isCommonAsciiEmail(result.normalized)) {
        result.kind = ContactKind::Email;
        return result;
    }
    result.kind = ContactKind::Invalid;
    return result;
}

enum class FieldValidationStatus {
    Valid,
    Empty,
    Invalid,
};

inline FieldValidationStatus validatePhone(const std::string& rawInput,
                                           std::string* outNormalized = nullptr) {
    const ContactValidation result = validate(rawInput);
    if (outNormalized != nullptr) {
        *outNormalized = result.normalized;
    }
    if (result.kind == ContactKind::Empty) {
        return FieldValidationStatus::Empty;
    }
    return result.kind == ContactKind::MainlandMobile
               ? FieldValidationStatus::Valid
               : FieldValidationStatus::Invalid;
}

inline FieldValidationStatus validateEmail(const std::string& rawInput,
                                           std::string* outNormalized = nullptr) {
    const ContactValidation result = validate(rawInput);
    if (outNormalized != nullptr) {
        *outNormalized = result.normalized;
    }
    if (result.kind == ContactKind::Empty) {
        return FieldValidationStatus::Empty;
    }
    return result.kind == ContactKind::Email
               ? FieldValidationStatus::Valid
               : FieldValidationStatus::Invalid;
}

// 将旧版 v6 单列 contact 无损归入新模型三字段：
// - 符合 11 位 1 开头大陆手机号 -> phone
// - 符合常用 ASCII 邮箱 -> email
// - 其它非空旧文字（如备注、含空格号码、错误邮箱） -> legacyContact（不自动删空格凑合法）
inline void classifyLegacyContact(const std::string& rawContact,
                                  std::string& outPhone,
                                  std::string& outEmail,
                                  std::string& outLegacyContact) {
    outPhone.clear();
    outEmail.clear();
    outLegacyContact.clear();
    const ContactValidation result = validate(rawContact);
    switch (result.kind) {
        case ContactKind::Empty:
            break;
        case ContactKind::MainlandMobile:
            outPhone = result.normalized;
            break;
        case ContactKind::Email:
            outEmail = result.normalized;
            break;
        case ContactKind::Invalid:
            outLegacyContact = result.normalized;
            break;
    }
}

inline std::string formatPhoneDisplay(const std::string& phone) {
    return phone.empty() ? "手机号待补齐" : phone;
}

inline std::string formatEmailDisplay(const std::string& email) {
    return email.empty() ? "未填写" : email;
}

// 各查询、列表、详情与联系名单共用的字段展示：优先手机号、邮箱作补充；
// 若存在旧联系资料则保留并标注“旧联系资料，待核实”。
inline std::string formatReaderFields(const std::string& phone,
                                      const std::string& email,
                                      const std::string& legacyContact) {
    std::string text = "手机号：" + formatPhoneDisplay(phone) +
                       " | 邮箱：" + formatEmailDisplay(email);
    if (!legacyContact.empty()) {
        text += " | 旧联系资料：" + legacyContact + "（旧联系资料，待核实）";
    }
    return text;
}

// 统一展示旧资料或已校验的联系方式（保留供纯字符串工具测试/兼容使用）
inline std::string formatForDisplay(const std::string& storedContact,
                                    bool forOverdueList = false) {
    const ContactValidation checked = validate(storedContact);
    if (checked.kind == ContactKind::Empty) {
        return forOverdueList ? "联系方式未登记（待补录）" : "联系方式未登记";
    }
    if (checked.kind == ContactKind::Invalid) {
        return checked.normalized + "（格式待核实）";
    }
    return checked.normalized;
}

}  // namespace contact_util
