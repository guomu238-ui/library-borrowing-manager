#pragma once

#include <cstddef>
#include <cstdint>
#include <limits>
#include <optional>
#include <string>
#include <vector>

#include "model/book.h"
#include "model/book_copy.h"
#include "model/category.h"
#include "model/loan.h"
#include "model/payment.h"
#include "model/reader.h"
#include "util/date.h"

// 四类编号（书籍、馆藏、读者、借阅）与分类编号统一的可分配范围为 1～kMaxId。
// 用尽后对应的新增操作返回明确的“编号已用尽”，不改动容器、不消耗编号，
// 也不会写出下次启动无法加载的数据；已有记录仍可查询、归还。
inline constexpr int kMaxId = std::numeric_limits<int>::max();

// 系统分类“未分类”固定编号为 1，旧数据与未指定分类的书籍都归入这里。
// 它不可改名、不可删除，也不能再创建同名的普通分类。
inline constexpr int kSystemCategoryId = kUncategorizedCategoryId;
inline constexpr const char* kSystemCategoryName = "未分类";
// 界面“全部”总览的固定名称；不是 Category，也不能用于普通分类命名。
inline constexpr const char* kOverviewName = "全部";

enum class AddBookStatus {
    Ok,
    EmptyTitle,
    EmptyAuthor,
    EmptyIsbn,
    DuplicateIsbn,
    // 指定的分类编号不存在；此时不新增书籍、不消耗书籍编号。
    CategoryNotFound,
    // 书籍编号已用尽（可分配范围上限为 kMaxId）。
    BookIdExhausted,
};

enum class UpdateBookInfoStatus {
    Ok,
    NotFound,
    EmptyTitle,
    EmptyAuthor,
    EmptyIsbn,
    DuplicateIsbn,
    CategoryNotFound,
};

enum class AddCopyStatus {
    Ok,
    BookNotFound,
    // 传入的入库日期本身不合法（年月日超出公历范围）。
    InvalidDate,
    // 馆藏编号已用尽。
    CopyIdExhausted,
};

enum class UpdateCopyInfoStatus {
    Ok,
    NotFound,
    // 传入的入库日期本身不合法（年月日超出公历范围）。
    InvalidDate,
};

enum class SetCopyWithdrawnStatus {
    Ok,
    NotFound,
    // 当前正在借出中的副本拒绝下架，须先办理归还。
    CopyOnLoan,
};

enum class AddReaderStatus {
    Ok,
    EmptyName,
    EmptyPhone,
    // 手机号须为 11 位以 1 开头的 ASCII 数字（不含空格或 +86）。
    InvalidPhone,
    // 非空邮箱须符合常用 ASCII 邮箱格式。
    InvalidEmail,
    // 读者编号已用尽。
    ReaderIdExhausted,
};

enum class RenameReaderStatus {
    Ok,
    NotFound,
    EmptyName,
};

enum class SetReaderEnabledStatus {
    Ok,
    NotFound,
};

enum class UpdateReaderContactStatus {
    Ok,
    NotFound,
    // 已有手机号的读者不允许清空手机号（旧读者原本为空时可保留为空）。
    CannotClearPhone,
    InvalidPhone,
    InvalidEmail,
};

enum class AddCategoryStatus {
    Ok,
    EmptyName,
    // 去掉首尾空白后与已有分类同名。
    DuplicateName,
    // 去掉首尾空白后是保留的总览名称“全部”。
    ReservedName,
    // 分类编号已用尽。
    CategoryIdExhausted,
};

enum class RenameCategoryStatus {
    Ok,
    NotFound,
    // 系统分类“未分类”是内部归属，不能改名。
    SystemCategory,
    EmptyName,
    DuplicateName,
    // 去掉首尾空白后是保留的总览名称“全部”。
    ReservedName,
};

enum class DeleteCategoryStatus {
    Ok,
    NotFound,
    SystemCategory,
    // 目标分类不存在。
    TargetNotFound,
    // 目标分类与源分类相同。
    TargetIsSource,
};

enum class ChangeCategoryStatus {
    Ok,
    BookNotFound,
    CategoryNotFound,
};

// 每个分类的实时汇总。bookCount 为分类下书籍种数，copyCount 为这些书的
// 馆藏总册数，borrowedCount 为其中当前未归还的册数，availableCount 为可借数。
struct CategorySummary {
    int categoryId = 0;
    std::string name;
    std::size_t bookCount = 0;
    std::size_t copyCount = 0;
    std::size_t borrowedCount = 0;
    std::size_t availableCount = 0;
    std::size_t withdrawnCount = 0;
};

// 删除分类前展示的影响面；有书时必须先选择迁移目标。
struct CategoryDeleteImpact {
    bool exists = false;
    bool isSystem = false;
    std::size_t bookCount = 0;
    std::size_t copyCount = 0;
};

// 全库总览（界面的“全部”）：从全部书籍、馆藏副本与当前未归还记录计算，
// 包含暂未指定分类的书籍；它不是 Category，也不能用于归类。
struct CatalogSummary {
    std::size_t bookCount = 0;
    std::size_t copyCount = 0;
    std::size_t borrowedCount = 0;
    std::size_t availableCount = 0;
    std::size_t withdrawnCount = 0;
};

// 每名读者最多同时持有的未归还册数；提示文字和业务判断都引用这一处，
// 避免上限散落在多处产生不一致。
inline constexpr std::size_t kMaxActiveLoans = 3;

// 借书资格：存在逾期未还记录或未结清逾期费用时均受限；全部还清且费用结清后恢复。
enum class BorrowEligibilityStatus {
    Ok,
    ReaderNotFound,
    // 日期非法，或早于该读者已经登记的关联归还/付款事件。
    InvalidDate,
    // 读者已被停用：禁止新借与续借，仍保留真实在借/逾期/欠费并允许还书、缴费与改资料。
    ReaderDisabled,
    // 仅有逾期未还（例如已先缴清截至今日费用但仍未还书）。
    HasOverdue,
    // 已还清全部逾期书籍，但仍有未结清的逾期费用。
    HasUnpaidFine,
    // 同时存在逾期未还与未结清费用。
    HasOverdueAndUnpaidFine,
    LimitReached,
};

struct BorrowEligibility {
    std::size_t activeCount = 0;       // 当前未归还册数
    std::size_t overdueCount = 0;      // 其中已逾期的册数
    std::int64_t unpaidFineCents = 0;  // 截至查询日未结清逾期费用（分）
    bool canBorrow = false;            // 当前能否继续借书
    BorrowEligibilityStatus status = BorrowEligibilityStatus::ReaderNotFound;
};

// 某本书的馆藏数量汇总：由现有馆藏副本与借阅记录实时计算，
// 不保存额外字段，也不受某个读者是否被冻结或借满的影响。
struct CopyAvailability {
    std::size_t total = 0;      // 该书全部馆藏副本数（含下架）
    std::size_t borrowed = 0;   // 其中当前有未归还借阅记录的册数
    std::size_t available = 0;  // 可借册数（总册数 - 已借出 - 已下架）
    std::size_t withdrawn = 0;  // 已下架副本数
};

// 借阅记录在指定“今天”下的展示状态：已归还、未归还、未归还且逾期。
enum class LoanDisplayState {
    Returned,
    Active,
    Overdue,
};

enum class BorrowLoanStatus {
    Ok,
    ReaderNotFound,
    ReaderDisabled,
    CopyNotFound,
    CopyWithdrawn,
    AlreadyBorrowed,
    // 读者有逾期未还记录，处于逾期冻结状态（无未结清欠费）。
    HasOverdue,
    // 读者无逾期未还，但存在未结清逾期费用。
    HasUnpaidFine,
    // 读者同时有逾期未还记录与未结清逾期费用。
    HasOverdueAndUnpaidFine,
    // 读者未逾期且无欠费，但未归还册数已经达到上限。
    LimitReached,
    // 借出日期加 30 天后的应还日期超出 0001-01-01～9999-12-31。
    DueDateOutOfRange,
    // 借出日期早于该册已有记录中最近的归还日期（借阅时间会重叠）。
    BorrowedBeforePreviousReturn,
    InvalidDate,
    // 借阅编号已用尽。
    LoanIdExhausted,
};

enum class ReturnLoanStatus {
    Ok,
    LoanNotFound,
    AlreadyReturned,
    ReturnBeforeBorrow,
    // 归还日期早于该记录已经发生的续借日期。
    ReturnBeforeRenewal,
    // 归还日期早于该记录已经登记的最后一次付款日期。
    ReturnBeforePayment,
    InvalidDate,
};

// 每条借阅记录最多成功续借次数、续借开放窗口（距当前应还日剩余天数）与每次延长天数。
inline constexpr std::size_t kMaxRenewals = 2;
inline constexpr int kRenewalWindowDays = 15;
inline constexpr int kRenewalExtendDays = 30;

// 续借资格查询的结果。eligible 为真时 currentDueOn 是当前应还日期、
// newDueOn 是续借后的应还日期；status 为 NotYetOpen 时 daysUntilDue 与
// openOn 标明距离应还日剩余天数和最早可续借日期。
enum class RenewalEligibilityStatus {
    Ok,
    LoanNotFound,
    ReaderNotFound,
    ReaderDisabled,
    AlreadyReturned,
    // 已达到最大续借次数（kMaxRenewals）。
    RenewalLimitReached,
    // 距离当前应还日期仍超过 kRenewalWindowDays 天，尚未开放续借。
    NotYetOpen,
    // 该读者有任意一册未归还且已逾期的记录（无未结清欠费）。
    ReaderHasOverdue,
    // 该读者已还清逾期书但仍有未结清费用。
    ReaderHasUnpaidFine,
    // 该读者同时有逾期未还记录与未结清费用。
    ReaderHasOverdueAndUnpaidFine,
    // 续借日期不合法，或早于本次借出日期、最后一次续借日期或已登记付款日期。
    InvalidDate,
    // 当前应还日期加 30 天后超出 0001-01-01～9999-12-31。
    DueDateOutOfRange,
};

enum class SettleFinesStatus {
    Ok,
    ReaderNotFound,
    // 付款日期非法，或早于产生欠费/已有归还或最后付款日期。
    InvalidDate,
    // 截至指定日期没有未结清欠费，不创建 0 元事件、不消耗编号。
    NoUnpaidFine,
    Overflow,
    // 缴费编号已用尽。
    PaymentIdExhausted,
};

struct RenewalEligibility {
    bool eligible = false;
    RenewalEligibilityStatus status = RenewalEligibilityStatus::Ok;
    std::size_t renewalCount = 0;      // 当前已续借次数
    std::int64_t unpaidFineCents = 0;  // 截至续借日未结清费用（分）
    long long daysUntilDue = 0;        // 距离当前应还日期剩余天数（dueOn - renewedOn）
    date_util::Date openOn;            // 最早开放续借日期（NotYetOpen 时有效）
    date_util::Date currentDueOn;      // 当前应还日期
    date_util::Date newDueOn;          // 续借后的应还日期
};

// 全库在借与逾期只读总览的状态与条目。
// 不写入数据文件，不重放历史，按当前存储状态与指定日期实时计算。
enum class ActiveLoansOverviewStatus {
    Ok,
    InvalidDate,
};

struct ActiveLoanOverviewItem {
    int loanId = 0;
    int readerId = 0;
    std::string readerName;
    int copyId = 0;
    int bookId = 0;
    std::string bookTitle;
    date_util::Date borrowedOn;
    date_util::Date dueOn;
    bool overdue = false;
    // overdue 为真时是逾期天数（严格大于 0）；为假时是剩余天数（大于等于 0，0 表示今天应还）。
    long long daysDelta = 0;
};

struct OverdueReaderContactItem {
    int readerId = 0;
    std::string readerName;
    std::string phone;
    std::string email;
    std::string legacyContact;
    std::size_t overdueCount = 0;
    date_util::Date earliestDueOn;
};

struct ActiveLoansOverview {
    ActiveLoansOverviewStatus status = ActiveLoansOverviewStatus::InvalidDate;
    date_util::Date asOf;
    // 以下四项始终为全库摘要，不随 overdueOnly 筛选变化；人数按 readerId 去重。
    std::size_t activeLoanCount = 0;
    std::size_t activeReaderCount = 0;
    std::size_t overdueLoanCount = 0;
    std::size_t overdueReaderCount = 0;
    // 按当前筛选结果列出，按当前应还日期升序、同日按借阅编号升序排列。
    std::vector<ActiveLoanOverviewItem> items;
    // 当前全部逾期读者联系名单（一名逾期读者一行），按最早应还日期、读者编号升序排列。
    std::vector<OverdueReaderContactItem> overdueContacts;
};

// 持久化层使用的完整快照。加载时先把它校验通过，再整体替换内存内容；
// 不让普通调用方拿到可随意修改的业务容器引用。
// legacyV1 仅由存储层读取旧版 library-data 1 文件时置真：此时快照里没有
// 分类，恢复时按规则初始化系统与预设分类，全部旧书归入“未分类”。
struct LibrarySnapshot {
    std::vector<Book> books;
    std::vector<BookCopy> copies;
    std::vector<Reader> readers;
    std::vector<Loan> loans;
    std::vector<Category> categories;
    std::vector<PaymentRecord> payments;
    bool legacyV1 = false;
};

// 馆藏管理：书籍目录 + 各书籍下的馆藏副本 + 借阅记录 + 分类，只使用内存容器。
// 馆藏的“可借／已借出”状态不单独存储，每次都从未归还的借阅记录计算出来；
// 分类的数量汇总同样实时计算，不写入数据文件。
class Library {
public:
    // 新库默认带有系统分类“未分类”和五个普通预设分类。
    Library();

    // 用完整快照整体恢复数据：先校验编号、唯一性、关联、日期与借阅规则，
    // 全部通过后才替换当前内容，并把各类编号恢复为“最大已存在编号加 1”。
    // 最大编号已到 kMaxId 时仍允许加载，只是该类编号用尽；失败时不修改
    // 当前对象，error 返回可定位到记录类型或编号的原因。
    // 书籍 ISBN 在恢复时按与新增相同的规则去掉首尾空白（普通空格与 U+3000），
    // 去重与保存都使用规范化后的值。
    bool restoreFromSnapshot(const LibrarySnapshot& snapshot, std::string& error);

    // 添加一种书籍（默认归入“未分类”）；成功时通过 outBookId 返回生成的书籍编号。
    AddBookStatus addBook(const std::string& title,
                          const std::string& author,
                          const std::string& isbn,
                          int* outBookId = nullptr);

    // 添加一种书籍并指定分类；分类不存在时返回 CategoryNotFound，
    // 不新增书籍、不消耗书籍编号。
    AddBookStatus addBook(const std::string& title,
                          const std::string& author,
                          const std::string& isbn,
                          int categoryId,
                          int* outBookId = nullptr);

    // 修改已有书目的书名、作者、ISBN 与所属分类，保持同一 bookId；
    // 编辑本人 ISBN 不与自身冲突，与其他书籍重复则返回 DuplicateIsbn。
    // 无变化时 changed 置假并跳过修改，任一字段非法整体拒绝。
    UpdateBookInfoStatus updateBookInfo(int bookId,
                                        const std::string& title,
                                        const std::string& author,
                                        const std::string& isbn,
                                        int categoryId,
                                        bool* changed = nullptr);

    // 为已有书籍增加一册馆藏；成功时通过 outCopyId 返回生成的馆藏编号。
    // 本重载创建的副本入库日期与存放位置均为未知（旧测试与兼容调用使用），
    // 界面新增馆藏走带元数据的重载，不会暗中用当天日期填充。
    AddCopyStatus addCopy(int bookId, int* outCopyId = nullptr);

    // 增加一册馆藏并登记入库日期（空表示未知）与存放位置。
    // 位置去首尾空白（普通空格与 U+3000）；日期非法时返回 InvalidDate，
    // 不新增副本、不消耗馆藏编号。日期先后与当前日期不受限制。
    AddCopyStatus addCopy(int bookId,
                          const std::optional<date_util::Date>& receivedOn,
                          const std::string& location,
                          int* outCopyId = nullptr);

    // 修改单册馆藏的入库日期与存放位置（两者可同时传入，也可只改一个，
    // 未传入的新值由调用方以原值表示）。日期非法返回 InvalidDate；
    // 副本不存在返回 NotFound。无变化时不修改内存，changed 置假。
    // 不改变馆藏编号、所属书籍、借阅记录与借还状态，已借出副本也可修改。
    UpdateCopyInfoStatus updateCopyInfo(
        int copyId,
        const std::optional<date_util::Date>& receivedOn,
        const std::string& location,
        bool* changed = nullptr);

    // 馆藏副本下架/恢复上架：在借副本拒绝下架（CopyOnLoan），历史与所属书籍不变。
    SetCopyWithdrawnStatus setCopyWithdrawn(int copyId,
                                            bool withdrawn,
                                            bool* changed = nullptr);

    // 添加读者；成功后通过 outReaderId 返回生成的读者编号。
    // 姓名去首尾空白（普通空格与 U+3000）后必须非空；手机号必填且须为
    // 11 位 1 开头 ASCII 数字，邮箱选填（非空时须符合常用 ASCII 邮箱），
    // 任一项校验失败均不创建读者、不消耗编号。
    AddReaderStatus addReader(const std::string& name,
                              const std::string& phone,
                              const std::string& email,
                              int* outReaderId = nullptr);

    // 修改读者姓名（允许旧缺手机号读者单独改名），保持 readerId、联系方式与历史不变。
    RenameReaderStatus updateReaderName(int readerId,
                                        const std::string& name,
                                        bool* changed = nullptr);

    // 停用或重新启用读者，保持历史在借、欠费与联系资料不变。
    SetReaderEnabledStatus setReaderEnabled(int readerId,
                                            bool enabled,
                                            bool* changed = nullptr);

    // 补录或修改已有读者的手机号与邮箱；仅当两字段都校验合法且不清空已有
    // 手机号时才会整体提交更新（保留 legacyContact 原样不删）。
    // 两字段均未变化时返回 Ok 且 changed 置假；任一失败都不修改记录。
    UpdateReaderContactStatus updateReaderContact(int readerId,
                                                  const std::string& phone,
                                                  const std::string& email,
                                                  bool* changed = nullptr);

    // 分类管理。名称去首尾空白（普通空格与 U+3000）后必须非空；
    // 裁剪后同名拒绝，不额外做大小写或 Unicode 归一化。
    AddCategoryStatus addCategory(const std::string& name,
                                  int* outCategoryId = nullptr);
    RenameCategoryStatus renameCategory(int categoryId,
                                        const std::string& name);
    CategoryDeleteImpact categoryDeleteImpact(int categoryId) const;
    // 删除普通分类：空分类忽略 targetCategoryId；有书时必须把全部书籍
    // 整体迁移到 targetCategoryId（可为“未分类”），不删除任何书籍或记录。
    DeleteCategoryStatus deleteCategory(int categoryId, int targetCategoryId);
    // 更换某本书的分类；书籍、馆藏、读者、借阅记录的编号与数据均不变。
    ChangeCategoryStatus changeBookCategory(int bookId, int categoryId);

    // 借书：日期由调用方传入（便于以后验证逾期规则），应还日期由
    // 借出日期加 30 个日历日自动计算，计算后必须仍落在有效范围内；
    // 同一册再次借出时，借出日期不得早于该册最近一次归还日期（同一天允许）。
    // 读者有逾期记录时返回 HasOverdue（优先于上限），否则未还满
    // kMaxActiveLoans 册时才允许借出。失败时不新增记录、不消耗借阅编号。
    BorrowLoanStatus borrowBook(int readerId,
                                int copyId,
                                const date_util::Date& borrowedOn,
                                int* outLoanId = nullptr);

    // 借书资格查询：以 today 为判断当前日期，返回在借册数、逾期册数、
    // 能否继续借以及受限原因。读者不存在或日期非法时不做默认放行。
    BorrowEligibility borrowEligibility(int readerId,
                                        const date_util::Date& today) const;

    // 某读者当前（指定日期下）未归还的册数与其中已逾期的册数。
    std::size_t activeLoanCount(int readerId) const noexcept;
    std::size_t overdueLoanCount(int readerId,
                                 const date_util::Date& today) const noexcept;

    // 单条借阅记录在 today 下是否逾期：未归还且 today 严格晚于应还日期，
    // 应还当天不算逾期。
    bool isLoanOverdue(const Loan& loan,
                       const date_util::Date& today) const noexcept;

    // 单条借阅记录的展示状态，供菜单和验证程序使用同一判断。
    LoanDisplayState loanDisplayState(const Loan& loan,
                                      const date_util::Date& today) const noexcept;

    // 还书：只允许归还尚未归还的记录；归还日期不得早于借出日期，
    // 也不得早于已经发生的续借日期（同日允许）。失败时不修改原记录。
    ReturnLoanStatus returnBook(int loanId, const date_util::Date& returnedOn);

    // 续借资格查询：以 renewedOn 为续借当天，返回能否续借、原因，
    // 以及当前与续借后的应还日期（未开放时附带剩余天数与最早开放日期）。只读、无副作用。
    // 规则：未归还、已续借次数小于 kMaxRenewals（2 次）、距离当前应还日期剩余
    // 0～kRenewalWindowDays（15）天、不早于借出日期或最后一次续借日期、
    // 该读者无任何逾期未还记录、新应还日期仍在有效范围内。
    RenewalEligibility renewalEligibility(int loanId,
                                          const date_util::Date& renewedOn) const;

    // 续借：再次执行资格判断，通过后把当前应还日期加 30 个日历日，
    // 并记录续借日期、延期前应还日期与延期后应还日期。
    // 不新增借阅记录、不消耗任何编号；失败时不修改任何状态。
    RenewalEligibilityStatus renewLoan(int loanId,
                                       const date_util::Date& renewedOn);

    // 登记一次全额缴费：截至 paidOn 重新核对读者全部未结清逾期借阅与分配金额，
    // 创建不可覆盖的缴费事件。无欠费或失败时不创建事件、不消耗编号。
    SettleFinesStatus settleAllReaderFines(int readerId,
                                            const date_util::Date& paidOn,
                                            PaymentRecord* outPayment = nullptr);

    const std::vector<Book>& books() const noexcept { return books_; }
    const std::vector<BookCopy>& copies() const noexcept { return copies_; }
    const std::vector<Reader>& readers() const noexcept { return readers_; }
    const std::vector<Loan>& loans() const noexcept { return loans_; }
    const std::vector<Category>& categories() const noexcept {
        return categories_;
    }
    const std::vector<PaymentRecord>& payments() const noexcept {
        return payments_;
    }

    const Book* findBook(int bookId) const noexcept;
    const BookCopy* findCopy(int copyId) const noexcept;
    const Reader* findReader(int readerId) const noexcept;
    const Loan* findLoan(int loanId) const noexcept;
    const Category* findCategory(int categoryId) const noexcept;
    const PaymentRecord* findPayment(int paymentId) const noexcept;

    // 该册馆藏是否存在尚未归还的借阅记录。
    bool isCopyOnLoan(int copyId) const noexcept;

    // 某读者的全部借阅历史（含已归还记录）。
    std::vector<Loan> loansOfReader(int readerId) const;

    // 某读者当前未归还册数。
    std::size_t unreturnedCountOfReader(int readerId) const;

    // 按书名关键词（忽略 ASCII 大小写）搜索，返回匹配书籍的副本列表。
    std::vector<Book> searchByTitle(const std::string& keyword) const;

    // 按作者姓名关键词（忽略 ASCII 大小写）搜索。
    std::vector<Book> searchByAuthor(const std::string& keyword) const;

    // 借书栏目的浏览与筛选（只读）。scopeCategoryId 为 0 表示“全部”，
    // 包含已分类与暂未指定分类的所有书籍；为普通分类编号时只返回该分类
    // 下的书籍。系统内部归属不作为可选范围对外提供，但底层仍可传入 1 过滤。
    std::vector<Book> booksInScope(int scopeCategoryId) const;
    // 在指定范围内按书名/作者关键词搜索；关键词去首尾空白并忽略 ASCII
    // 大小写，空白关键词返回空结果。搜索不改变任何记录。
    std::vector<Book> searchByTitleInScope(int scopeCategoryId,
                                           const std::string& keyword) const;
    std::vector<Book> searchByAuthorInScope(int scopeCategoryId,
                                            const std::string& keyword) const;

    // 按姓名关键词查找读者（只读）。关键词去首尾空白（普通空格与 U+3000）
    // 后忽略 ASCII 大小写，支持中文子串；空白关键词返回空结果。
    // 结果按读者编号升序返回，调用方据此展示并让管理员按编号选择。
    std::vector<Reader> searchReadersByName(const std::string& keyword) const;

    // 某册馆藏当前未归还的借阅记录（同一册至多一条未归还记录）；
    // 没有未归还记录时返回 nullptr。只读，供“按馆藏编号归还”读取。
    const Loan* findActiveLoanByCopy(int copyId) const noexcept;

    // 全库未归还与当前逾期只读总览：today 非法时返回 InvalidDate。
    // overdueOnly 为 false 返回全部未归还，为 true 只返回已逾期记录；
    // 全库摘要始终统计全部未归还与逾期册数/人数（按 readerId 去重）。
    ActiveLoansOverview activeLoansOverview(const date_util::Date& today,
                                            bool overdueOnly = false) const;

    // 某本书下的所有馆藏副本。
    std::vector<BookCopy> copiesOf(int bookId) const;

    // 某本书的馆藏总册数。
    std::size_t copyCountOf(int bookId) const;

    // 某本书的馆藏数量汇总（总数/已借出/可借）。只统计当前未归还的
    // 借阅记录：历史已归还记录、失败借阅尝试都不计入。
    CopyAvailability copyAvailabilityOf(int bookId) const;

    // 全部分类的数量汇总，按分类编号升序；包括空分类与系统内部归属。
    std::vector<CategorySummary> categorySummaries() const;

    // 全库总览（“全部”）：所有书籍与馆藏，包括暂未指定分类的书。
    CatalogSummary catalogSummary() const;

private:
    std::vector<Book> books_;
    std::vector<BookCopy> copies_;
    std::vector<Reader> readers_;
    std::vector<Loan> loans_;
    std::vector<Category> categories_;
    std::vector<PaymentRecord> payments_;
    // 下一个待分配编号。用 64 位保存：超过 kMaxId 表示该类编号已经用尽，
    // 这样“最大编号恰为 int 上限的合法数据”可以加载，只是不能再新增。
    long long nextBookId_ = 1;
    long long nextCopyId_ = 1;
    long long nextReaderId_ = 1;
    long long nextLoanId_ = 1;
    long long nextCategoryId_ = 7;  // 1 为系统分类，2～6 为预设分类
    long long nextPaymentId_ = 1;

    // 在空分类列表上建立系统分类与五个预设普通分类。
    void initializeDefaultCategories();
};
