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

struct FileInspectOutcome {
    bool ok = false;
    bool exists = false;
    int formatVersion = 0;
    std::size_t sizeBytes = 0;
    std::string sha256;
    std::string error;
    Library library;
};

// 可执行文件所在目录下的 data/library.txt。
// 由可执行文件位置决定，不依赖启动时的工作目录。
std::filesystem::path default_data_path();

// 按给定可执行文件路径推导默认数据文件路径，供验证程序直接检查。
std::filesystem::path data_path_for_exe(
    const std::filesystem::path& executablePath);

// 把文件系统路径转换为可打印的 UTF-8 字符串。
std::string path_to_utf8(const std::filesystem::path& path);

// 读取原始文件字节与 SHA-256（只读）。
bool read_raw_file(const std::filesystem::path& file,
                   std::string& bytesOut,
                   std::string& sha256Out,
                   std::string& error);

// 原样原子写入指定字节到目标路径，用于独立备份文件创建与保护副本留存。
bool save_raw_bytes_atomic(const std::filesystem::path& file,
                           const std::string& bytes,
                           std::string& error);

// 仅解析并校验指定数据文件或备份文件：返回存在状态、版本号、字节长度、SHA-256 及候选库。
FileInspectOutcome inspect_library_file(const std::filesystem::path& file);

// 加载到 target：先完整解析并做业务校验，全部通过后才整体替换 target。
// 文件不存在时 target 不变并返回 fileMissing=true；其他失败时 target 也不变。
LoadOutcome load_library(const std::filesystem::path& file, Library& target);

// 原子保存：先写同目录临时文件，确认写入并关闭成功后，再替换正式文件。
// 失败时旧文件保持完整，error 说明原因。
bool save_library(const std::filesystem::path& file, const Library& library,
                  std::string& error,
                  SaveFailurePoint failurePoint = SaveFailurePoint::None);

}  // namespace storage
