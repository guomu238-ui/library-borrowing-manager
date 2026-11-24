cmake_minimum_required(VERSION 3.20)

project(LibraryBorrowingManager LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

# 业务逻辑：书籍、馆藏副本及其管理，不依赖任何界面代码
add_library(library_core STATIC
    src/model/library.cpp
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

if(MSVC)
    # 源码以 UTF-8 保存，强制编译器按 UTF-8 解释字符串字面量
    target_compile_options(library_core PRIVATE /utf-8 /W4)
    target_compile_options(library_app PRIVATE /utf-8 /W4)
    target_compile_options(loan_verify PRIVATE /utf-8 /W4)
else()
    target_compile_options(library_core PRIVATE -Wall -Wextra)
    target_compile_options(library_app PRIVATE -Wall -Wextra)
    target_compile_options(loan_verify PRIVATE -Wall -Wextra)
endif()
