#include <iostream>

#include "model/library.h"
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
    ConsoleMenu menu(library);
    menu.run();
    return 0;
}
