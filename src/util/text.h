#pragma once

#include <cstddef>
#include <string>

// 轻量文本工具：按空白裁剪、忽略 ASCII 大小写比较。
// 这里把“空白”定义为：ASCII 空白（空格、制表、换行、回车、垂直制表、换页）
// 以及全角空格 U+3000（UTF-8 编码为 E3 80 80）。
// 注意：按字节处理，UTF-8 多字节字符会被原样保留。
namespace text {

inline bool isAsciiSpace(unsigned char c) {
    return c == ' ' || c == '\t' || c == '\r' || c == '\n' ||
           c == '\v' || c == '\f';
}

// 判断 [pos, end) 处是否是一个完整的 U+3000 字符。
// 0xE3 是 UTF-8 三字节字符的首字节，因此命中时一定对齐在字符起点。
inline bool isFullWidthSpaceAt(const std::string& value, std::size_t pos,
                               std::size_t end) {
    if (pos + 3 > end) {
        return false;
    }
    const unsigned char b0 = static_cast<unsigned char>(value[pos]);
    const unsigned char b1 = static_cast<unsigned char>(value[pos + 1]);
    const unsigned char b2 = static_cast<unsigned char>(value[pos + 2]);
    return b0 == 0xE3 && b1 == 0x80 && b2 == 0x80;
}

inline std::string trim(const std::string& value) {
    std::size_t begin = 0;
    std::size_t end = value.size();
    bool changed = true;
    while (changed) {
        changed = false;
        // 开头：ASCII 空白或全角空格。
        if (begin < end &&
            isAsciiSpace(static_cast<unsigned char>(value[begin]))) {
            ++begin;
            changed = true;
        } else if (isFullWidthSpaceAt(value, begin, end)) {
            begin += 3;
            changed = true;
        }
        // 结尾：ASCII 空白或全角空格（末尾三字节正好是 E3 80 80）。
        if (end > begin &&
            isAsciiSpace(static_cast<unsigned char>(value[end - 1]))) {
            --end;
            changed = true;
        } else if (end - begin >= 3 &&
                   isFullWidthSpaceAt(value, end - 3, end)) {
            end -= 3;
            changed = true;
        }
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
