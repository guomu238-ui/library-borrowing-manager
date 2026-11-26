#pragma once

#include <string>
#include <string_view>

namespace sha256 {

// 计算输入字节序列的标准 SHA-256 小写十六进制摘要（64 字符）。
std::string hexDigest(std::string_view data);

}  // namespace sha256
