#pragma once

#include <cctype>
#include <string>

// 轻量文本工具：按 ASCII 空白裁剪、忽略 ASCII 大小写比较。
// 注意：按字节处理，UTF-8 多字节字符会被原样保留。
namespace text {

inline bool isAsciiSpace(unsigned char c) {
    return c == ' ' || c == '\t' || c == '\r' || c == '\n' ||
           c == '\v' || c == '\f';
}

inline std::string trim(const std::string& value) {
    std::size_t begin = 0;
    while (begin < value.size() &&
           isAsciiSpace(static_cast<unsigned char>(value[begin]))) {
        ++begin;
    }
    std::size_t end = value.size();
    while (end > begin &&
           isAsciiSpace(static_cast<unsigned char>(value[end - 1]))) {
        --end;
    }
    return value.substr(begin, end - begin);
}

inline bool isBlank(const std::string& value) {
    return trim(value).empty();
}

inline std::string toLowerAscii(std::string value) {
    for (char& c : value) {
        const unsigned char uc = static_cast<unsigned char>(c);
        if (uc >= 'A' && uc <= 'Z') {
            c = static_cast<char>(uc - 'A' + 'a');
        }
    }
    return value;
}

}  // namespace text
