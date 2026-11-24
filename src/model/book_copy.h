#pragma once

// 具体的一册馆藏。id 由管理类生成，全局唯一；bookId 指向所属书籍。
struct BookCopy {
    int id = 0;
    int bookId = 0;
};
