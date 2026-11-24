#pragma once

#include <optional>
#include <string>

#include "model/library.h"

// 交互层：只负责菜单、提示和输入解析，业务规则全部交给 Library。
class ConsoleMenu {
public:
    explicit ConsoleMenu(Library& library);

    void run();

private:
    // 以下三个返回 false 表示输入流已结束（EOF），调用方应结束程序。
    bool addBookFlow();
    bool addCopyFlow();
    bool searchFlow(bool byAuthor);

    void listBooks() const;
    void printMenu() const;

    static std::optional<std::string> readLine(const std::string& prompt);
    static bool parsePositiveInt(const std::string& text, int& out);

    Library& library_;
};
