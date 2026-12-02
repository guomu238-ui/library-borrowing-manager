cmake_minimum_required(VERSION 3.20)

project(LibraryBorrowingManager LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

# 业务逻辑与持久化：书籍、馆藏副本、读者、借阅、罚金与缴费、统计查询及数据文件读写，不依赖界面代码
add_library(library_core STATIC
    src/model/fine.cpp
    src/model/library.cpp
    src/query/book_catalog.cpp
    src/query/book_catalog_json.cpp
    src/query/borrowing_statistics.cpp
    src/query/fine_query_json.cpp
    src/query/fine_summary.cpp
    src/query/history_query.cpp
    src/query/history_query_json.cpp
    src/query/loan_query.cpp
    src/query/loan_query_json.cpp
    src/query/reader_query.cpp
    src/query/reader_query_json.cpp
    src/query/statistics_query_json.cpp
    src/storage/library_store.cpp
    src/util/sha256.cpp
)
target_include_directories(library_core PUBLIC src)

# 交互程序：菜单与输入输出
add_executable(library_app
    src/main.cpp
    src/ui/console_menu.cpp
)
target_link_libraries(library_app PRIVATE library_core)

# 只读查询验证入口：输出 UTF-8 JSON，链接同一个 library_core
add_executable(library_query
    src/query_cli_main.cpp
)
target_link_libraries(library_query PRIVATE library_core)

# 本机混合模式 HTTP 服务：托管 ui-prototype 白名单文件并提供 /api/* 读写工作台接口
add_executable(library_web
    src/web_main.cpp
    src/web/library_repository.cpp
    src/web/backup_service.cpp
    src/web/book_query_service.cpp
    src/web/cover_service.cpp
    src/web/reader_service.cpp
    src/web/circulation_service.cpp
    src/web/fine_service.cpp
    src/web/management_service.cpp
    src/web/statistics_service.cpp
    src/web/web_server.cpp
)
target_include_directories(library_web PRIVATE third_party/cpp-httplib)
target_link_libraries(library_web PRIVATE library_core)
if(WIN32)
    target_link_libraries(library_web PRIVATE ws2_32)
endif()

# Optional native Windows window. Existing console/web builds remain available.
option(LIBRARY_BUILD_DESKTOP "Build the Win32 WebView2 desktop window" OFF)
if(WIN32 AND LIBRARY_BUILD_DESKTOP)
    if(NOT CMAKE_SIZEOF_VOID_P EQUAL 8)
        message(FATAL_ERROR "The bundled WebView2 loader requires an x64 build")
    endif()
    get_target_property(DESKTOP_SERVER_SOURCES library_web SOURCES)
    list(REMOVE_ITEM DESKTOP_SERVER_SOURCES src/web_main.cpp)
    add_executable(library_desktop WIN32
        src/desktop/desktop_main.cpp
        ${DESKTOP_SERVER_SOURCES}
    )
    target_include_directories(library_desktop PRIVATE
        third_party/cpp-httplib
        third_party/webview2/include
    )
    target_link_libraries(library_desktop PRIVATE library_core
        "${CMAKE_CURRENT_SOURCE_DIR}/third_party/webview2/x64/WebView2LoaderStatic.lib"
        ws2_32 ole32 user32 gdi32 shell32 shlwapi version advapi32
    )
    if(MSVC)
        target_compile_options(library_desktop PRIVATE /utf-8 /W4)
    endif()
endif()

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

# 验证程序：逾期罚金计算、独立缴费、迁移与资格控制
add_executable(fine_verify
    tests/verify_fines.cpp
)
target_link_libraries(fine_verify PRIVATE library_core)

# 验证程序：读者只读查询、日期边界与共享仓库跨模块并发事务
add_executable(reader_query_verify
    tests/verify_reader_query.cpp
    src/web/library_repository.cpp
    src/web/book_query_service.cpp
    src/web/reader_service.cpp
)
target_link_libraries(reader_query_verify PRIVATE library_core)

# 验证程序：借还／续借应用服务、可控时钟边界、陈旧确认与跨模块多线程并发
add_executable(circulation_verify
    tests/verify_circulation_service.cpp
    src/web/library_repository.cpp
    src/web/book_query_service.cpp
    src/web/reader_service.cpp
    src/web/circulation_service.cpp
)
target_link_libraries(circulation_verify PRIVATE library_core)

# 验证程序：费用查询、严格整数解析、全额结算边界与跨模块多线程并发
add_executable(fine_service_verify
    tests/verify_fine_service.cpp
    src/web/library_repository.cpp
    src/web/book_query_service.cpp
    src/web/reader_service.cpp
    src/web/circulation_service.cpp
    src/web/fine_service.cpp
)
target_link_libraries(fine_service_verify PRIVATE library_core)

# 验证程序：统计查询（在借/逾期总览、联系名单与排行榜）、单次快照与边界日期
add_executable(statistics_service_verify
    tests/verify_statistics_service.cpp
    src/web/library_repository.cpp
    src/web/fine_service.cpp
    src/web/circulation_service.cpp
    src/web/statistics_service.cpp
)
target_link_libraries(statistics_service_verify PRIVATE library_core)

# 验证程序：第十二阶段 I 管理完善（v9 存储兼容、停用/下架、资料/分类、历史、备份/恢复与代际锁）
add_executable(management_backup_verify
    tests/verify_management_backup.cpp
    src/web/library_repository.cpp
    src/web/backup_service.cpp
    src/web/book_query_service.cpp
    src/web/cover_service.cpp
    src/web/reader_service.cpp
    src/web/circulation_service.cpp
    src/web/fine_service.cpp
    src/web/management_service.cpp
)
target_link_libraries(management_backup_verify PRIVATE library_core)

if(MSVC)
    # 源码以 UTF-8 保存，强制编译器按 UTF-8 解释字符串字面量
    target_compile_options(library_core PRIVATE /utf-8 /W4)
    target_compile_options(library_app PRIVATE /utf-8 /W4)
    target_compile_options(library_query PRIVATE /utf-8 /W4)
    target_compile_options(library_web PRIVATE /utf-8 /W4)
    target_compile_options(loan_verify PRIVATE /utf-8 /W4)
    target_compile_options(store_verify PRIVATE /utf-8 /W4)
    target_compile_options(statistics_verify PRIVATE /utf-8 /W4)
    target_compile_options(fine_verify PRIVATE /utf-8 /W4)
    target_compile_options(reader_query_verify PRIVATE /utf-8 /W4)
    target_compile_options(circulation_verify PRIVATE /utf-8 /W4)
    target_compile_options(fine_service_verify PRIVATE /utf-8 /W4)
    target_compile_options(statistics_service_verify PRIVATE /utf-8 /W4)
    target_compile_options(management_backup_verify PRIVATE /utf-8 /W4)
else()
    target_compile_options(library_core PRIVATE -Wall -Wextra)
    target_compile_options(library_app PRIVATE -Wall -Wextra)
    target_compile_options(library_query PRIVATE -Wall -Wextra)
    target_compile_options(library_web PRIVATE -Wall -Wextra)
    target_compile_options(loan_verify PRIVATE -Wall -Wextra)
    target_compile_options(store_verify PRIVATE -Wall -Wextra)
    target_compile_options(statistics_verify PRIVATE -Wall -Wextra)
    target_compile_options(fine_verify PRIVATE -Wall -Wextra)
    target_compile_options(reader_query_verify PRIVATE -Wall -Wextra)
    target_compile_options(circulation_verify PRIVATE -Wall -Wextra)
    target_compile_options(fine_service_verify PRIVATE -Wall -Wextra)
    target_compile_options(statistics_service_verify PRIVATE -Wall -Wextra)
    target_compile_options(management_backup_verify PRIVATE -Wall -Wextra)
endif()
