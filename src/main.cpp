#include <filesystem>
#include <iostream>

#include "model/library.h"
#include "storage/library_store.h"
#include "ui/console_menu.h"

#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#endif

int main() {
#ifdef _WIN32
    // 让控制台按 UTF-8 收发文本，中文提示才不会乱码。
    SetConsoleOutputCP(CP_UTF8);
    SetConsoleCP(CP_UTF8);
#endif

    Library library;
    const std::filesystem::path dataFile = storage::default_data_path();
    const std::string displayPath = storage::path_to_utf8(dataFile);

    const storage::LoadOutcome outcome =
        storage::load_library(dataFile, library);
    if (outcome.fileMissing) {
        // 只有“文件不存在”才视为首次使用，从空数据开始。
        std::cout << "未找到数据文件，将从空数据开始。\n";
        std::cout << "数据文件路径（首次保存时自动创建）：" << displayPath
                  << "\n";
    } else if (!outcome.ok) {
        std::cout << "加载数据失败：" << outcome.error << "\n";
        std::cout << "数据文件路径：" << displayPath << "\n";
        std::cout << "为避免覆盖原有数据，程序退出。\n";
        return 1;
    } else {
        std::cout << "已加载数据文件：" << displayPath << "\n";
        std::cout << "当前数据：书籍 " << library.books().size() << " 种，馆藏 "
                  << library.copies().size() << " 册，读者 "
                  << library.readers().size() << " 位，借阅记录 "
                  << library.loans().size() << " 条。\n";
    }

    ConsoleMenu menu(library, dataFile);
    menu.run();
    return 0;
}
