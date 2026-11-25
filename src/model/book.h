#pragma once

#include <string>

// “未分类”的系统分类编号。旧版本数据与未指定分类的书籍都归入这里。
inline constexpr int kUncategorizedCategoryId = 1;

// 一种书籍的目录信息。id 由管理类生成，全局唯一。
// categoryId 指向一个已存在的分类；同一本书的馆藏副本共享该分类。
struct Book {
    int id = 0;
    std::string title;   // 书名
    std::string author;  // 作者
    std::string isbn;    // ISBN，按字符串保存，本轮只校验非空且不重复
    int categoryId = kUncategorizedCategoryId;  // 所属分类编号
};
