#pragma once

#include <string>

// 一种书籍的目录信息。id 由管理类生成，全局唯一。
struct Book {
    int id = 0;
    std::string title;   // 书名
    std::string author;  // 作者
    std::string isbn;    // ISBN，按字符串保存，本轮只校验非空且不重复
};
