#pragma once

#include <filesystem>
#include <string>

#include "model/library.h"

// 持久化层：把整个 Library 保存为可读的 UTF-8 文本，并在启动时整体加载。
// 与业务类、菜单分开，所有接口都允许传入任意文件路径，便于隔离验证。
namespace storage {

// 保存时可以注入的失败点，仅用于验证“保存失败不破坏旧文件、内存可回滚”。
enum class SaveFailurePoint {
    None,
    Write,    // 写临时文件阶段失败
    Replace,  // 临时文件已写好，最终替换正式文件阶段失败
};

struct LoadOutcome {
    bool ok = false;           // 是否成功加载并替换了目标 Library
    bool fileMissing = false;  // 数据文件不存在，按首次使用处理
    std::string error;         // 加载失败原因（ok 为 false 且非 fileMissing 时非空）
};

// 可执行文件所在目录下的 data/library.txt。
// 由可执行文件位置决定，不依赖启动时的工作目录。
std::filesystem::path default_data_path();

// 按给定可执行文件路径推导默认数据文件路径，供验证程序直接检查。
std::filesystem::path data_path_for_exe(
    const std::filesystem::path& executablePath);

// 把文件系统路径转换为可打印的 UTF-8 字符串。
std::string path_to_utf8(const std::filesystem::path& path);

// 加载到 target：先完整解析并做业务校验，全部通过后才整体替换 target。
// 文件不存在时 target 不变并返回 fileMissing=true；其他失败时 target 也不变。
LoadOutcome load_library(const std::filesystem::path& file, Library& target);

// 原子保存：先写同目录临时文件，确认写入并关闭成功后，再替换正式文件。
// 失败时旧文件保持完整，error 说明原因。
bool save_library(const std::filesystem::path& file, const Library& library,
                  std::string& error,
                  SaveFailurePoint failurePoint = SaveFailurePoint::None);

}  // namespace storage
