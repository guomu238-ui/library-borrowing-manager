#pragma once

#ifdef _WIN32

#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>

#include <cwchar>
#include <filesystem>
#include <limits>
#include <string>
#include <utility>

namespace win_utf8 {

// 使用一致的显式字符长度将 UTF-16 转为 UTF-8：
// 空字符串合法返回 true 且结果为空；遇到非法代理项或 API 失败返回 false，不保留部分结果。
inline bool wideToUtf8(const wchar_t* wide, std::string& out) {
    out.clear();
    if (!wide || *wide == L'\0') {
        return true;
    }
    const std::size_t wideLen = std::wcslen(wide);
    if (wideLen > static_cast<std::size_t>(std::numeric_limits<int>::max())) {
        return false;
    }
    const int srcLen = static_cast<int>(wideLen);
    const int needed = WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, wide,
                                           srcLen, nullptr, 0, nullptr, nullptr);
    if (needed <= 0) {
        return false;
    }
    std::string buffer(static_cast<std::size_t>(needed), '\0');
    const int written =
        WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, wide, srcLen,
                            buffer.data(), needed, nullptr, nullptr);
    if (written != needed) {
        return false;
    }
    out = std::move(buffer);
    return true;
}

// 将 UTF-8 字节串严格转为 Windows 文件路径，检查测长、实际转换值及非法字节。
inline bool utf8ToPath(const std::string& utf8, std::filesystem::path& out) {
    out.clear();
    if (utf8.empty()) {
        return true;
    }
    if (utf8.size() > static_cast<std::size_t>(std::numeric_limits<int>::max())) {
        return false;
    }
    const int srcLen = static_cast<int>(utf8.size());
    const int needed = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS,
                                           utf8.data(), srcLen, nullptr, 0);
    if (needed <= 0) {
        return false;
    }
    std::wstring wide(static_cast<std::size_t>(needed), L'\0');
    const int written = MultiByteToWideChar(
        CP_UTF8, MB_ERR_INVALID_CHARS, utf8.data(), srcLen, wide.data(), needed);
    if (written != needed) {
        return false;
    }
    out = std::filesystem::path(std::move(wide));
    return true;
}

}  // namespace win_utf8

#endif
