cmake_minimum_required(VERSION 3.20)

project(LibraryBorrowingManager LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

# 业务逻辑与持久化：书籍、馆藏副本、读者、借阅、统计查询及数据文件读写，不依赖界面代码
add_library(library_core STATIC
    src/model/library.cpp
    src/query/borrowing_statistics.cpp
    src/storage/library_store.cpp
)
target_include_directories(library_core PUBLIC src)

# 交互程序：菜单与输入输出
add_executable(library_app
    src/main.cpp
    src/ui/console_menu.cpp
)
target_link_libraries(library_app PRIVATE library_core)

# 验证程序：直接调用日期模块与业务层，用于指定日期的借还规则验证
add_executable(loan_verify
    tests/verify_loans.cpp
)
target_link_libraries(loan_verify PRIVATE library_core)

# 验证程序：数据文件保存、加载、破损文件与保存失败场景
add_executable(store_verify
    tests/verify_store.cpp
)
target_link_libraries(store_verify PRIVATE library_core)

# 验证程序：书籍借阅排行榜独立只读统计模块
add_executable(statistics_verify
    tests/verify_statistics.cpp
)
target_link_libraries(statistics_verify PRIVATE library_core)

if(MSVC)
    # 源码以 UTF-8 保存，强制编译器按 UTF-8 解释字符串字面量
    target_compile_options(library_core PRIVATE /utf-8 /W4)
    target_compile_options(library_app PRIVATE /utf-8 /W4)
    target_compile_options(loan_verify PRIVATE /utf-8 /W4)
    target_compile_options(store_verify PRIVATE /utf-8 /W4)
    target_compile_options(statistics_verify PRIVATE /utf-8 /W4)
else()
    target_compile_options(library_core PRIVATE -Wall -Wextra)
    target_compile_options(library_app PRIVATE -Wall -Wextra)
    target_compile_options(loan_verify PRIVATE -Wall -Wextra)
    target_compile_options(store_verify PRIVATE -Wall -Wextra)
    target_compile_options(statistics_verify PRIVATE -Wall -Wextra)
endif()
