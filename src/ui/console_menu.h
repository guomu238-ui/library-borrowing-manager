#pragma once

#include <filesystem>
#include <optional>
#include <string>
#include <vector>

#include "model/library.h"
#include "util/date.h"

// 交互层：只负责菜单、提示和输入解析，业务规则全部交给 Library。
// 每次修改先用候选副本执行业务操作，保存成功后才替换内存状态，
// 保存失败时屏幕、内存和磁盘保持一致，不会出现“显示成功但没保存”。
class ConsoleMenu {
public:
    ConsoleMenu(Library& library, std::filesystem::path dataFile);

    void run();

private:
    // 以下返回 false 表示输入流已结束（EOF），调用方应结束程序。
    bool addBookFlow();
    bool addCopyFlow();
    bool searchFlow(bool byAuthor);
    bool addReaderFlow();
    bool findReaderFlow();
    // 借书栏目：在“全部/普通分类 + 搜索条件”的范围内浏览、查看详情并确认借阅，
    // 也保留直接输入馆藏编号的快捷借书。所有修改仍先走候选状态与自动保存。
    bool borrowBrowserFlow();
    bool chooseBorrowScope(int& scopeCategoryId,
                           std::string& titleKeyword,
                           std::string& authorKeyword);
    bool borrowDetailFlow(int scopeCategoryId,
                          const std::string& titleKeyword,
                          const std::string& authorKeyword);
    bool quickBorrowFlow();
    bool borrowConfirmationFlow(int copyId);
    std::vector<Book> borrowResults(int scopeCategoryId,
                                    const std::string& titleKeyword,
                                    const std::string& authorKeyword) const;
    void printBorrowResults(int scopeCategoryId,
                            const std::string& titleKeyword,
                            const std::string& authorKeyword) const;
    bool returnFlow();
    bool readerLoansFlow();

    // 分类管理子菜单及各操作；返回 false 同样表示 EOF。
    bool categoryMenuFlow();
    bool addCategoryFlow();
    bool renameCategoryFlow();
    bool deleteCategoryFlow();
    bool changeBookCategoryFlow();

    // 馆藏信息管理子菜单及各操作；返回 false 同样表示 EOF。
    bool copyInfoMenuFlow();
    bool queryCopyFlow();
    bool updateCopyInfoFlow();

    void listBooks() const;
    void listCategories() const;
    void listReaders() const;
    void printMenu() const;

    // 保存候选状态；失败时打印原因和路径，返回 false。
    bool saveCandidate(const Library& candidate);

    static std::optional<std::string> readLine(const std::string& prompt);
    static bool parsePositiveInt(const std::string& text, int& out);
    static bool confirmed(const std::string& answer);
    static date_util::Date localToday();

    Library& library_;
    std::filesystem::path dataFile_;
};
