#include "model/library.h"

#include <algorithm>
#include <limits>
#include <map>
#include <set>
#include <string>
#include <unordered_map>
#include <unordered_set>

#include "util/text.h"

Library::Library() { initializeDefaultCategories(); }

void Library::initializeDefaultCategories() {
    categories_.clear();
    categories_.push_back(Category{kSystemCategoryId, kSystemCategoryName});
    categories_.push_back(Category{2, "文学"});
    categories_.push_back(Category{3, "计算机"});
    categories_.push_back(Category{4, "历史"});
    categories_.push_back(Category{5, "科学"});
    categories_.push_back(Category{6, "艺术"});
    nextCategoryId_ = 7;
}

AddBookStatus Library::addBook(const std::string& title,
                               const std::string& author,
                               const std::string& isbn,
                               int* outBookId) {
    return addBook(title, author, isbn, kSystemCategoryId, outBookId);
}

AddBookStatus Library::addBook(const std::string& rawTitle,
                               const std::string& rawAuthor,
                               const std::string& rawIsbn,
                               int categoryId,
                               int* outBookId) {
    const std::string title = text::trim(rawTitle);
    const std::string author = text::trim(rawAuthor);
    const std::string isbn = text::trim(rawIsbn);

    if (title.empty()) {
        return AddBookStatus::EmptyTitle;
    }
    if (author.empty()) {
        return AddBookStatus::EmptyAuthor;
    }
    if (isbn.empty()) {
        return AddBookStatus::EmptyIsbn;
    }
    const bool isbnExists =
        std::any_of(books_.begin(), books_.end(),
                    [&isbn](const Book& book) { return book.isbn == isbn; });
    if (isbnExists) {
        return AddBookStatus::DuplicateIsbn;
    }
    if (findCategory(categoryId) == nullptr) {
        return AddBookStatus::CategoryNotFound;
    }

    // 编号用尽后返回明确失败，不递增计数器、不修改已有数据。
    if (nextBookId_ > kMaxId) {
        return AddBookStatus::BookIdExhausted;
    }

    Book book;
    book.id = static_cast<int>(nextBookId_);
    ++nextBookId_;
    book.title = title;
    book.author = author;
    book.isbn = isbn;
    book.categoryId = categoryId;
    books_.push_back(book);

    if (outBookId != nullptr) {
        *outBookId = book.id;
    }
    return AddBookStatus::Ok;
}

AddCopyStatus Library::addCopy(int bookId, int* outCopyId) {
    // 兼容入口：创建的副本入库日期与存放位置均未知。
    return addCopy(bookId, std::nullopt, std::string(), outCopyId);
}

AddCopyStatus Library::addCopy(int bookId,
                               const std::optional<date_util::Date>& receivedOn,
                               const std::string& location,
                               int* outCopyId) {
    if (findBook(bookId) == nullptr) {
        return AddCopyStatus::BookNotFound;
    }
    if (receivedOn.has_value() && !date_util::isValid(receivedOn.value())) {
        return AddCopyStatus::InvalidDate;
    }
    if (nextCopyId_ > kMaxId) {
        return AddCopyStatus::CopyIdExhausted;
    }

    BookCopy copy;
    copy.id = static_cast<int>(nextCopyId_);
    ++nextCopyId_;
    copy.bookId = bookId;
    copy.receivedOn = receivedOn;
    copy.location = text::trim(location);
    copies_.push_back(copy);

    if (outCopyId != nullptr) {
        *outCopyId = copy.id;
    }
    return AddCopyStatus::Ok;
}

UpdateCopyInfoStatus Library::updateCopyInfo(
    int copyId,
    const std::optional<date_util::Date>& receivedOn,
    const std::string& location,
    bool* changed) {
    if (changed != nullptr) {
        *changed = false;
    }
    if (receivedOn.has_value() && !date_util::isValid(receivedOn.value())) {
        return UpdateCopyInfoStatus::InvalidDate;
    }
    for (BookCopy& copy : copies_) {
        if (copy.id != copyId) {
            continue;
        }
        const std::string normalizedLocation = text::trim(location);
        bool dateDiffers = copy.receivedOn.has_value() != receivedOn.has_value();
        if (!dateDiffers && copy.receivedOn.has_value()) {
            dateDiffers = date_util::compare(copy.receivedOn.value(),
                                             receivedOn.value()) != 0;
        }
        if (!dateDiffers && copy.location == normalizedLocation) {
            return UpdateCopyInfoStatus::Ok;
        }
        copy.receivedOn = receivedOn;
        copy.location = normalizedLocation;
        if (changed != nullptr) {
            *changed = true;
        }
        return UpdateCopyInfoStatus::Ok;
    }
    return UpdateCopyInfoStatus::NotFound;
}

AddReaderStatus Library::addReader(const std::string& rawName,
                                   int* outReaderId) {
    const std::string name = text::trim(rawName);
    if (name.empty()) {
        return AddReaderStatus::EmptyName;
    }
    if (nextReaderId_ > kMaxId) {
        return AddReaderStatus::ReaderIdExhausted;
    }

    Reader reader;
    reader.id = static_cast<int>(nextReaderId_);
    ++nextReaderId_;
    reader.name = name;
    readers_.push_back(reader);

    if (outReaderId != nullptr) {
        *outReaderId = reader.id;
    }
    return AddReaderStatus::Ok;
}

const Category* Library::findCategory(int categoryId) const noexcept {
    for (const Category& category : categories_) {
        if (category.id == categoryId) {
            return &category;
        }
    }
    return nullptr;
}

AddCategoryStatus Library::addCategory(const std::string& rawName,
                                       int* outCategoryId) {
    const std::string name = text::trim(rawName);
    if (name.empty()) {
        return AddCategoryStatus::EmptyName;
    }
    if (name == kOverviewName) {
        return AddCategoryStatus::ReservedName;
    }
    const bool nameExists =
        std::any_of(categories_.begin(), categories_.end(),
                    [&name](const Category& category) {
                        return category.name == name;
                    });
    if (nameExists) {
        return AddCategoryStatus::DuplicateName;
    }
    if (nextCategoryId_ > kMaxId) {
        return AddCategoryStatus::CategoryIdExhausted;
    }

    Category category;
    category.id = static_cast<int>(nextCategoryId_);
    ++nextCategoryId_;
    category.name = name;
    categories_.push_back(category);

    if (outCategoryId != nullptr) {
        *outCategoryId = category.id;
    }
    return AddCategoryStatus::Ok;
}

RenameCategoryStatus Library::renameCategory(int categoryId,
                                             const std::string& rawName) {
    if (findCategory(categoryId) == nullptr) {
        return RenameCategoryStatus::NotFound;
    }
    if (categoryId == kSystemCategoryId) {
        return RenameCategoryStatus::SystemCategory;
    }
    const std::string name = text::trim(rawName);
    if (name.empty()) {
        return RenameCategoryStatus::EmptyName;
    }
    if (name == kOverviewName) {
        return RenameCategoryStatus::ReservedName;
    }
    const bool nameExists =
        std::any_of(categories_.begin(), categories_.end(),
                    [&name, categoryId](const Category& category) {
                        return category.id != categoryId &&
                               category.name == name;
                    });
    if (nameExists) {
        return RenameCategoryStatus::DuplicateName;
    }

    for (Category& category : categories_) {
        if (category.id == categoryId) {
            category.name = name;
            break;
        }
    }
    return RenameCategoryStatus::Ok;
}

CategoryDeleteImpact Library::categoryDeleteImpact(int categoryId) const {
    CategoryDeleteImpact impact;
    const Category* category = findCategory(categoryId);
    if (category == nullptr) {
        return impact;
    }
    impact.exists = true;
    impact.isSystem = categoryId == kSystemCategoryId;
    for (const Book& book : books_) {
        if (book.categoryId != categoryId) {
            continue;
        }
        ++impact.bookCount;
        impact.copyCount += copyCountOf(book.id);
    }
    return impact;
}

DeleteCategoryStatus Library::deleteCategory(int categoryId,
                                             int targetCategoryId) {
    if (findCategory(categoryId) == nullptr) {
        return DeleteCategoryStatus::NotFound;
    }
    if (categoryId == kSystemCategoryId) {
        return DeleteCategoryStatus::SystemCategory;
    }

    const bool hasBooks =
        std::any_of(books_.begin(), books_.end(),
                    [categoryId](const Book& book) {
                        return book.categoryId == categoryId;
                    });
    if (hasBooks) {
        if (targetCategoryId == categoryId) {
            return DeleteCategoryStatus::TargetIsSource;
        }
        if (findCategory(targetCategoryId) == nullptr) {
            return DeleteCategoryStatus::TargetNotFound;
        }
        for (Book& book : books_) {
            if (book.categoryId == categoryId) {
                book.categoryId = targetCategoryId;
            }
        }
    }

    categories_.erase(
        std::remove_if(categories_.begin(), categories_.end(),
                       [categoryId](const Category& category) {
                           return category.id == categoryId;
                       }),
        categories_.end());
    return DeleteCategoryStatus::Ok;
}

ChangeCategoryStatus Library::changeBookCategory(int bookId,
                                                 int categoryId) {
    if (findBook(bookId) == nullptr) {
        return ChangeCategoryStatus::BookNotFound;
    }
    if (findCategory(categoryId) == nullptr) {
        return ChangeCategoryStatus::CategoryNotFound;
    }
    for (Book& book : books_) {
        if (book.id == bookId) {
            book.categoryId = categoryId;
            break;
        }
    }
    return ChangeCategoryStatus::Ok;
}

std::vector<CategorySummary> Library::categorySummaries() const {
    std::vector<CategorySummary> summaries;
    summaries.reserve(categories_.size());
    for (const Category& category : categories_) {
        CategorySummary summary;
        summary.categoryId = category.id;
        summary.name = category.name;
        for (const Book& book : books_) {
            if (book.categoryId != category.id) {
                continue;
            }
            ++summary.bookCount;
            const CopyAvailability availability = copyAvailabilityOf(book.id);
            summary.copyCount += availability.total;
            summary.borrowedCount += availability.borrowed;
            summary.availableCount += availability.available;
        }
        summaries.push_back(std::move(summary));
    }
    std::sort(summaries.begin(), summaries.end(),
              [](const CategorySummary& left, const CategorySummary& right) {
                  return left.categoryId < right.categoryId;
              });
    return summaries;
}

CatalogSummary Library::catalogSummary() const {
    CatalogSummary summary;
    summary.bookCount = books_.size();
    for (const BookCopy& copy : copies_) {
        ++summary.copyCount;
        if (isCopyOnLoan(copy.id)) {
            ++summary.borrowedCount;
        }
    }
    summary.availableCount = summary.copyCount - summary.borrowedCount;
    return summary;
}

const Reader* Library::findReader(int readerId) const noexcept {
    for (const Reader& reader : readers_) {
        if (reader.id == readerId) {
            return &reader;
        }
    }
    return nullptr;
}

const Book* Library::findBook(int bookId) const noexcept {
    for (const Book& book : books_) {
        if (book.id == bookId) {
            return &book;
        }
    }
    return nullptr;
}

std::vector<Book> Library::searchByTitle(const std::string& keyword) const {
    std::vector<Book> matches;
    const std::string needle =
        text::toLowerAscii(text::trim(keyword));
    if (needle.empty()) {
        return matches;
    }

    for (const Book& book : books_) {
        if (text::toLowerAscii(book.title).find(needle) !=
            std::string::npos) {
            matches.push_back(book);
        }
    }
    return matches;
}

std::vector<Book> Library::searchByAuthor(const std::string& keyword) const {
    std::vector<Book> matches;
    const std::string needle = text::toLowerAscii(text::trim(keyword));
    if (needle.empty()) {
        return matches;
    }

    for (const Book& book : books_) {
        if (text::toLowerAscii(book.author).find(needle) != std::string::npos) {
            matches.push_back(book);
        }
    }
    return matches;
}

std::vector<Book> Library::booksInScope(int scopeCategoryId) const {
    std::vector<Book> matches;
    for (const Book& book : books_) {
        if (scopeCategoryId == 0 || book.categoryId == scopeCategoryId) {
            matches.push_back(book);
        }
    }
    return matches;
}

std::vector<Book> Library::searchByTitleInScope(
    int scopeCategoryId, const std::string& keyword) const {
    std::vector<Book> matches;
    const std::string needle = text::toLowerAscii(text::trim(keyword));
    if (needle.empty()) {
        return matches;
    }
    for (const Book& book : books_) {
        if (scopeCategoryId != 0 && book.categoryId != scopeCategoryId) {
            continue;
        }
        if (text::toLowerAscii(book.title).find(needle) !=
            std::string::npos) {
            matches.push_back(book);
        }
    }
    return matches;
}

std::vector<Book> Library::searchByAuthorInScope(
    int scopeCategoryId, const std::string& keyword) const {
    std::vector<Book> matches;
    const std::string needle = text::toLowerAscii(text::trim(keyword));
    if (needle.empty()) {
        return matches;
    }
    for (const Book& book : books_) {
        if (scopeCategoryId != 0 && book.categoryId != scopeCategoryId) {
            continue;
        }
        if (text::toLowerAscii(book.author).find(needle) !=
            std::string::npos) {
            matches.push_back(book);
        }
    }
    return matches;
}

std::vector<Reader> Library::searchReadersByName(
    const std::string& keyword) const {
    std::vector<Reader> matches;
    const std::string needle = text::toLowerAscii(text::trim(keyword));
    if (needle.empty()) {
        return matches;
    }
    for (const Reader& reader : readers_) {
        if (text::toLowerAscii(reader.name).find(needle) !=
            std::string::npos) {
            matches.push_back(reader);
        }
    }
    std::sort(matches.begin(), matches.end(),
              [](const Reader& left, const Reader& right) {
                  return left.id < right.id;
              });
    return matches;
}

const Loan* Library::findActiveLoanByCopy(int copyId) const noexcept {
    for (const Loan& loan : loans_) {
        if (loan.copyId == copyId && !loan.returnedOn.has_value()) {
            return &loan;
        }
    }
    return nullptr;
}

ActiveLoansOverview Library::activeLoansOverview(const date_util::Date& today,
                                                 bool overdueOnly) const {
    ActiveLoansOverview overview;
    if (!date_util::isValid(today)) {
        overview.status = ActiveLoansOverviewStatus::InvalidDate;
        return overview;
    }

    // 一次性建立局部编号索引，避免逐条记录反复扫描读者、馆藏与书籍。
    std::unordered_map<int, const Reader*> readerIndex;
    readerIndex.reserve(readers_.size());
    for (const Reader& reader : readers_) {
        readerIndex.emplace(reader.id, &reader);
    }
    std::unordered_map<int, const BookCopy*> copyIndex;
    copyIndex.reserve(copies_.size());
    for (const BookCopy& copy : copies_) {
        copyIndex.emplace(copy.id, &copy);
    }
    std::unordered_map<int, const Book*> bookIndex;
    bookIndex.reserve(books_.size());
    for (const Book& book : books_) {
        bookIndex.emplace(book.id, &book);
    }

    std::unordered_set<int> activeReaders;
    std::unordered_set<int> overdueReaders;

    for (const Loan& loan : loans_) {
        if (loan.returnedOn.has_value()) {
            continue;
        }
        const bool overdue = isLoanOverdue(loan, today);
        ++overview.activeLoanCount;
        activeReaders.insert(loan.readerId);
        if (overdue) {
            ++overview.overdueLoanCount;
            overdueReaders.insert(loan.readerId);
        }
        if (overdueOnly && !overdue) {
            continue;
        }

        ActiveLoanOverviewItem item;
        item.loanId = loan.id;
        item.readerId = loan.readerId;
        const auto readerIt = readerIndex.find(loan.readerId);
        if (readerIt != readerIndex.end()) {
            item.readerName = readerIt->second->name;
        }
        item.copyId = loan.copyId;
        const auto copyIt = copyIndex.find(loan.copyId);
        if (copyIt != copyIndex.end()) {
            item.bookId = copyIt->second->bookId;
            const auto bookIt = bookIndex.find(item.bookId);
            if (bookIt != bookIndex.end()) {
                item.bookTitle = bookIt->second->title;
            }
        }
        item.borrowedOn = loan.borrowedOn;
        item.dueOn = loan.dueOn;
        item.overdue = overdue;
        item.daysDelta = overdue ? date_util::diffDays(loan.dueOn, today)
                                 : date_util::diffDays(today, loan.dueOn);
        overview.items.push_back(std::move(item));
    }

    std::sort(overview.items.begin(), overview.items.end(),
              [](const ActiveLoanOverviewItem& left,
                 const ActiveLoanOverviewItem& right) {
                  const int cmp = date_util::compare(left.dueOn, right.dueOn);
                  if (cmp != 0) {
                      return cmp < 0;
                  }
                  return left.loanId < right.loanId;
              });

    overview.status = ActiveLoansOverviewStatus::Ok;
    overview.asOf = today;
    overview.activeReaderCount = activeReaders.size();
    overview.overdueReaderCount = overdueReaders.size();
    return overview;
}

std::vector<BookCopy> Library::copiesOf(int bookId) const {
    std::vector<BookCopy> result;
    for (const BookCopy& copy : copies_) {
        if (copy.bookId == bookId) {
            result.push_back(copy);
        }
    }
    return result;
}

std::size_t Library::copyCountOf(int bookId) const {
    return static_cast<std::size_t>(
        std::count_if(copies_.begin(), copies_.end(),
                      [bookId](const BookCopy& copy) {
                          return copy.bookId == bookId;
                      }));
}

CopyAvailability Library::copyAvailabilityOf(int bookId) const {
    CopyAvailability availability;
    for (const BookCopy& copy : copies_) {
        if (copy.bookId != bookId) {
            continue;
        }
        ++availability.total;
        if (isCopyOnLoan(copy.id)) {
            ++availability.borrowed;
        }
    }
    availability.available = availability.total - availability.borrowed;
    return availability;
}

const BookCopy* Library::findCopy(int copyId) const noexcept {
    for (const BookCopy& copy : copies_) {
        if (copy.id == copyId) {
            return &copy;
        }
    }
    return nullptr;
}

const Loan* Library::findLoan(int loanId) const noexcept {
    for (const Loan& loan : loans_) {
        if (loan.id == loanId) {
            return &loan;
        }
    }
    return nullptr;
}

BorrowLoanStatus Library::borrowBook(int readerId,
                                     int copyId,
                                     const date_util::Date& borrowedOn,
                                     int* outLoanId) {
    if (!date_util::isValid(borrowedOn)) {
        return BorrowLoanStatus::InvalidDate;
    }
    if (findReader(readerId) == nullptr) {
        return BorrowLoanStatus::ReaderNotFound;
    }

    // 读者资格在业务层判断：有逾期记录优先提示冻结，未逾期才看上限。
    const BorrowEligibility eligibility = borrowEligibility(readerId, borrowedOn);
    if (eligibility.status == BorrowEligibilityStatus::HasOverdue) {
        return BorrowLoanStatus::HasOverdue;
    }
    if (eligibility.status == BorrowEligibilityStatus::LimitReached) {
        return BorrowLoanStatus::LimitReached;
    }

    if (findCopy(copyId) == nullptr) {
        return BorrowLoanStatus::CopyNotFound;
    }
    if (isCopyOnLoan(copyId)) {
        return BorrowLoanStatus::AlreadyBorrowed;
    }

    // 先算应还日期：借出日期加 30 天后仍须落在有效范围内，否则拒绝。
    const date_util::Date dueOn = date_util::addDays(borrowedOn, 30);
    if (!date_util::isValid(dueOn)) {
        return BorrowLoanStatus::DueDateOutOfRange;
    }

    // 同一册再次借出时，借出日期不得早于该册历史记录中最近的归还日期，
    // 避免出现两条借阅时间重叠的矛盾历史；同一天归还后借出是允许的。
    bool hasReturnedRecord = false;
    date_util::Date latestReturnedOn;
    for (const Loan& loan : loans_) {
        if (loan.copyId != copyId || !loan.returnedOn.has_value()) {
            continue;
        }
        if (!hasReturnedRecord ||
            date_util::compare(loan.returnedOn.value(), latestReturnedOn) > 0) {
            latestReturnedOn = loan.returnedOn.value();
            hasReturnedRecord = true;
        }
    }
    if (hasReturnedRecord &&
        date_util::compare(borrowedOn, latestReturnedOn) < 0) {
        return BorrowLoanStatus::BorrowedBeforePreviousReturn;
    }

    // 借阅编号用尽时返回明确失败，不新增记录、不改动已有数据。
    if (nextLoanId_ > kMaxId) {
        return BorrowLoanStatus::LoanIdExhausted;
    }

    Loan loan;
    loan.id = static_cast<int>(nextLoanId_);
    ++nextLoanId_;
    loan.readerId = readerId;
    loan.copyId = copyId;
    loan.borrowedOn = borrowedOn;
    loan.dueOn = dueOn;
    loans_.push_back(loan);

    if (outLoanId != nullptr) {
        *outLoanId = loan.id;
    }
    return BorrowLoanStatus::Ok;
}

ReturnLoanStatus Library::returnBook(int loanId,
                                     const date_util::Date& returnedOn) {
    if (!date_util::isValid(returnedOn)) {
        return ReturnLoanStatus::InvalidDate;
    }

    Loan* target = nullptr;
    for (Loan& loan : loans_) {
        if (loan.id == loanId) {
            target = &loan;
            break;
        }
    }
    if (target == nullptr) {
        return ReturnLoanStatus::LoanNotFound;
    }
    if (target->returnedOn.has_value()) {
        return ReturnLoanStatus::AlreadyReturned;
    }
    if (date_util::compare(returnedOn, target->borrowedOn) < 0) {
        return ReturnLoanStatus::ReturnBeforeBorrow;
    }
    // 发生续借后，归还日期不得早于最后一次续借日期，避免出现“先归还后续借”。
    if (!target->renewals.empty() &&
        date_util::compare(returnedOn, target->renewals.back().renewedOn) < 0) {
        return ReturnLoanStatus::ReturnBeforeRenewal;
    }
    target->returnedOn = returnedOn;
    return ReturnLoanStatus::Ok;
}

RenewalEligibility Library::renewalEligibility(
    int loanId, const date_util::Date& renewedOn) const {
    RenewalEligibility result;
    if (!date_util::isValid(renewedOn)) {
        result.status = RenewalEligibilityStatus::InvalidDate;
        return result;
    }
    const Loan* loan = findLoan(loanId);
    if (loan == nullptr) {
        result.status = RenewalEligibilityStatus::LoanNotFound;
        return result;
    }
    result.currentDueOn = loan->dueOn;
    result.renewalCount = loan->renewals.size();
    if (findReader(loan->readerId) == nullptr) {
        result.status = RenewalEligibilityStatus::ReaderNotFound;
        return result;
    }
    if (loan->returnedOn.has_value()) {
        result.status = RenewalEligibilityStatus::AlreadyReturned;
        return result;
    }
    if (loan->renewals.size() >= kMaxRenewals) {
        result.status = RenewalEligibilityStatus::RenewalLimitReached;
        return result;
    }
    if (date_util::compare(renewedOn, loan->borrowedOn) < 0) {
        result.status = RenewalEligibilityStatus::InvalidDate;
        return result;
    }
    if (!loan->renewals.empty() &&
        date_util::compare(renewedOn, loan->renewals.back().renewedOn) < 0) {
        result.status = RenewalEligibilityStatus::InvalidDate;
        return result;
    }

    // 续借不能掩盖已经发生的逾期：本条记录或该读者其他未还记录
    // 在续借当天严格晚于各自应还日期时，一律拒绝。
    for (const Loan& other : loans_) {
        if (other.readerId != loan->readerId ||
            other.returnedOn.has_value()) {
            continue;
        }
        if (date_util::compare(renewedOn, other.dueOn) > 0) {
            result.status = RenewalEligibilityStatus::ReaderHasOverdue;
            return result;
        }
    }

    const long long remainingDays = date_util::diffDays(renewedOn, loan->dueOn);
    result.daysUntilDue = remainingDays;
    if (remainingDays > kRenewalWindowDays) {
        result.status = RenewalEligibilityStatus::NotYetOpen;
        result.openOn = date_util::addDays(loan->dueOn, -kRenewalWindowDays);
        return result;
    }

    const date_util::Date newDueOn =
        date_util::addDays(loan->dueOn, kRenewalExtendDays);
    if (!date_util::isValid(newDueOn)) {
        result.status = RenewalEligibilityStatus::DueDateOutOfRange;
        return result;
    }

    result.eligible = true;
    result.status = RenewalEligibilityStatus::Ok;
    result.newDueOn = newDueOn;
    return result;
}

RenewalEligibilityStatus Library::renewLoan(
    int loanId, const date_util::Date& renewedOn) {
    const RenewalEligibility eligibility =
        renewalEligibility(loanId, renewedOn);
    if (!eligibility.eligible) {
        return eligibility.status;
    }

    for (Loan& loan : loans_) {
        if (loan.id != loanId) {
            continue;
        }
        Renewal renewal;
        renewal.renewedOn = renewedOn;
        renewal.previousDueOn = loan.dueOn;
        renewal.newDueOn = eligibility.newDueOn;
        loan.dueOn = eligibility.newDueOn;
        loan.renewals.push_back(renewal);
        return RenewalEligibilityStatus::Ok;
    }
    return RenewalEligibilityStatus::LoanNotFound;
}

bool Library::isCopyOnLoan(int copyId) const noexcept {
    return std::any_of(loans_.begin(), loans_.end(),
                       [copyId](const Loan& loan) {
                           return loan.copyId == copyId &&
                                  !loan.returnedOn.has_value();
                       });
}

std::size_t Library::activeLoanCount(int readerId) const noexcept {
    return static_cast<std::size_t>(
        std::count_if(loans_.begin(), loans_.end(),
                      [readerId](const Loan& loan) {
                          return loan.readerId == readerId &&
                                 !loan.returnedOn.has_value();
                      }));
}

bool Library::isLoanOverdue(const Loan& loan,
                            const date_util::Date& today) const noexcept {
    if (loan.returnedOn.has_value()) {
        return false;
    }
    // 严格晚于应还日期才算逾期：应还当天仍可操作。
    return date_util::compare(today, loan.dueOn) > 0;
}

std::size_t Library::overdueLoanCount(int readerId,
                                      const date_util::Date& today) const noexcept {
    return static_cast<std::size_t>(
        std::count_if(loans_.begin(), loans_.end(),
                      [this, readerId, &today](const Loan& loan) {
                          return loan.readerId == readerId &&
                                 isLoanOverdue(loan, today);
                      }));
}

BorrowEligibility Library::borrowEligibility(int readerId,
                                             const date_util::Date& today) const {
    BorrowEligibility result;
    if (!date_util::isValid(today)) {
        result.status = BorrowEligibilityStatus::InvalidDate;
        return result;
    }
    if (findReader(readerId) == nullptr) {
        result.status = BorrowEligibilityStatus::ReaderNotFound;
        return result;
    }

    for (const Loan& loan : loans_) {
        if (loan.readerId != readerId || loan.returnedOn.has_value()) {
            continue;
        }
        ++result.activeCount;
        if (isLoanOverdue(loan, today)) {
            ++result.overdueCount;
        }
    }

    if (result.overdueCount > 0) {
        result.status = BorrowEligibilityStatus::HasOverdue;
    } else if (result.activeCount >= kMaxActiveLoans) {
        result.status = BorrowEligibilityStatus::LimitReached;
    } else {
        result.status = BorrowEligibilityStatus::Ok;
        result.canBorrow = true;
    }
    return result;
}

LoanDisplayState Library::loanDisplayState(
    const Loan& loan, const date_util::Date& today) const noexcept {
    if (loan.returnedOn.has_value()) {
        return LoanDisplayState::Returned;
    }
    return isLoanOverdue(loan, today) ? LoanDisplayState::Overdue
                                      : LoanDisplayState::Active;
}

std::vector<Loan> Library::loansOfReader(int readerId) const {
    std::vector<Loan> result;
    for (const Loan& loan : loans_) {
        if (loan.readerId == readerId) {
            result.push_back(loan);
        }
    }
    return result;
}

std::size_t Library::unreturnedCountOfReader(int readerId) const {
    return static_cast<std::size_t>(
        std::count_if(loans_.begin(), loans_.end(),
                      [readerId](const Loan& loan) {
                          return loan.readerId == readerId &&
                                 !loan.returnedOn.has_value();
                      }));
}

namespace {

std::string id_text(int id) {
    return std::to_string(id);
}

// 恢复后编号必须接在“该类最大已存在编号”之后；空列表从 1 开始。
// 使用最大值而不是记录条数，才能容忍编号空缺。返回值用 64 位表示，
// 最大编号为 int 上限时返回 kMaxId+1（即该类编号用尽），不会导致加载失败。
long long compute_next_id(const std::vector<int>& ids) {
    int maximum = 0;
    for (const int id : ids) {
        if (id > maximum) {
            maximum = id;
        }
    }
    return static_cast<long long>(maximum) + 1;
}

}  // namespace

bool Library::restoreFromSnapshot(const LibrarySnapshot& snapshot,
                                  std::string& error) {
    error.clear();

    // 分类：旧版 library-data 1 没有分类段，恢复时按规则初始化系统与五个
    // 预设分类，并把全部旧书归入“未分类”。新格式则完全以文件中的分类为准，
    // 系统分类缺失、名称不对、编号或名称重复都按损坏数据拒绝。
    std::vector<Category> categories;
    std::set<int> categoryIds;
    std::set<std::string> categoryNames;
    if (snapshot.legacyV1) {
        categories = {Category{kSystemCategoryId, kSystemCategoryName},
                      Category{2, "文学"},
                      Category{3, "计算机"},
                      Category{4, "历史"},
                      Category{5, "科学"},
                      Category{6, "艺术"}};
        for (const Category& category : categories) {
            categoryIds.insert(category.id);
            categoryNames.insert(category.name);
        }
    } else {
        if (snapshot.categories.empty()) {
            error = "数据文件缺少分类段（新格式必须包含分类）。";
            return false;
        }
        for (const Category& category : snapshot.categories) {
            if (category.id <= 0) {
                error = "分类编号必须为正整数：" + id_text(category.id) + "。";
                return false;
            }
            if (!categoryIds.insert(category.id).second) {
                error = "分类编号重复：" + id_text(category.id) + "。";
                return false;
            }
            const std::string name = text::trim(category.name);
            if (name.empty()) {
                error = "分类编号 " + id_text(category.id) + " 的名称为空。";
                return false;
            }
            if (!categoryNames.insert(name).second) {
                error = "分类名称重复（忽略首尾空白后）：" + name + "。";
                return false;
            }
            Category normalized = category;
            normalized.name = name;
            categories.push_back(std::move(normalized));
        }
        if (categoryIds.count(kSystemCategoryId) == 0) {
            error = "缺少系统分类“未分类”（编号 1）。";
            return false;
        }
        for (const Category& category : categories) {
            if (category.id == kSystemCategoryId &&
                category.name != kSystemCategoryName) {
                error = "系统分类（编号 1）的名称必须是“未分类”，实际为“" +
                        category.name + "”。";
                return false;
            }
        }
    }

    std::set<int> bookIds;
    std::set<std::string> isbns;
    // ISBN 按与新增相同的规则去掉首尾空白后再查重和保存，避免“ I ”与“I”
    // 在加载后仍被当作两种不同的 ISBN。
    std::vector<Book> normalizedBooks;
    normalizedBooks.reserve(snapshot.books.size());
    for (const Book& book : snapshot.books) {
        if (book.id <= 0) {
            error = "书籍编号必须为正整数：" + id_text(book.id) + "。";
            return false;
        }
        if (!bookIds.insert(book.id).second) {
            error = "书籍编号重复：" + id_text(book.id) + "。";
            return false;
        }
        if (text::trim(book.title).empty()) {
            error = "书籍编号 " + id_text(book.id) + " 的书名为空。";
            return false;
        }
        if (text::trim(book.author).empty()) {
            error = "书籍编号 " + id_text(book.id) + " 的作者为空。";
            return false;
        }
        const std::string isbn = text::trim(book.isbn);
        if (isbn.empty()) {
            error = "书籍编号 " + id_text(book.id) + " 的 ISBN 为空。";
            return false;
        }
        if (!isbns.insert(isbn).second) {
            error = "书籍编号 " + id_text(book.id) +
                    " 的 ISBN 与已有书籍重复（忽略首尾空白后）：" + isbn + "。";
            return false;
        }
        Book normalized = book;
        normalized.isbn = isbn;
        if (snapshot.legacyV1) {
            normalized.categoryId = kSystemCategoryId;
        } else if (categoryIds.count(book.categoryId) == 0) {
            error = "书籍编号 " + id_text(book.id) + " 的分类编号 " +
                    id_text(book.categoryId) + " 不存在。";
            return false;
        }
        normalizedBooks.push_back(std::move(normalized));
    }

    std::set<int> copyIds;
    std::vector<BookCopy> normalizedCopies;
    for (const BookCopy& copy : snapshot.copies) {
        if (copy.id <= 0) {
            error = "馆藏编号必须为正整数：" + id_text(copy.id) + "。";
            return false;
        }
        if (!copyIds.insert(copy.id).second) {
            error = "馆藏编号重复：" + id_text(copy.id) + "。";
            return false;
        }
        if (bookIds.count(copy.bookId) == 0) {
            error = "馆藏编号 " + id_text(copy.id) + " 的所属书籍编号 " +
                    id_text(copy.bookId) + " 不存在。";
            return false;
        }
        BookCopy normalized = copy;
        if (copy.receivedOn.has_value() &&
            !date_util::isValid(copy.receivedOn.value())) {
            error = "馆藏编号 " + id_text(copy.id) + " 的入库日期不合法。";
            return false;
        }
        normalized.location = text::trim(copy.location);
        normalizedCopies.push_back(std::move(normalized));
    }

    std::set<int> readerIds;
    for (const Reader& reader : snapshot.readers) {
        if (reader.id <= 0) {
            error = "读者编号必须为正整数：" + id_text(reader.id) + "。";
            return false;
        }
        if (!readerIds.insert(reader.id).second) {
            error = "读者编号重复：" + id_text(reader.id) + "。";
            return false;
        }
        if (text::trim(reader.name).empty()) {
            error = "读者编号 " + id_text(reader.id) + " 的姓名为空。";
            return false;
        }
    }

    std::set<int> loanIds;
    std::map<int, std::vector<const Loan*>> loansByCopy;
    std::map<int, std::size_t> activeByReader;
    for (const Loan& loan : snapshot.loans) {
        const std::string where = "借阅记录编号 " + id_text(loan.id);
        if (loan.id <= 0) {
            error = "借阅编号必须为正整数：" + id_text(loan.id) + "。";
            return false;
        }
        if (!loanIds.insert(loan.id).second) {
            error = "借阅编号重复：" + id_text(loan.id) + "。";
            return false;
        }
        if (readerIds.count(loan.readerId) == 0) {
            error = where + " 的读者编号 " + id_text(loan.readerId) +
                    " 不存在。";
            return false;
        }
        if (copyIds.count(loan.copyId) == 0) {
            error = where + " 的馆藏编号 " + id_text(loan.copyId) +
                    " 不存在。";
            return false;
        }
        if (!date_util::isValid(loan.borrowedOn)) {
            error = where + " 的借出日期不合法。";
            return false;
        }
        if (!date_util::isValid(loan.dueOn)) {
            error = where + " 的应还日期不合法。";
            return false;
        }
        const date_util::Date firstDue =
            date_util::addDays(loan.borrowedOn, 30);
        if (!date_util::isValid(firstDue)) {
            error = where + " 的应还日期不等于借出日期加 30 天。";
            return false;
        }
        if (loan.renewals.size() > kMaxRenewals) {
            error = where + " 的续借次数超过上限 " +
                    std::to_string(kMaxRenewals) + " 次。";
            return false;
        }
        if (!loan.renewals.empty()) {
            date_util::Date expectedPreviousDue = firstDue;
            date_util::Date minRenewedOn = loan.borrowedOn;
            for (std::size_t idx = 0; idx < loan.renewals.size(); ++idx) {
                const Renewal& renewal = loan.renewals[idx];
                if (!date_util::isValid(renewal.renewedOn) ||
                    !date_util::isValid(renewal.previousDueOn) ||
                    !date_util::isValid(renewal.newDueOn)) {
                    error = where + " 的续借事件日期不合法。";
                    return false;
                }
                if (date_util::compare(renewal.previousDueOn,
                                       expectedPreviousDue) != 0) {
                    error = where +
                            " 的续借事件延期前应还日期与前序应还日期不一致。";
                    return false;
                }
                const date_util::Date extendedDue = date_util::addDays(
                    renewal.previousDueOn, kRenewalExtendDays);
                if (!date_util::isValid(extendedDue) ||
                    date_util::compare(extendedDue, renewal.newDueOn) != 0) {
                    error = where +
                            " 的续借事件延期后应还日期不等于延期前应还日期加 30 天。";
                    return false;
                }
                // 历史续借不追溯套用 15 天窗口，只校验日期顺序与未逾期续借。
                if (date_util::compare(renewal.renewedOn, minRenewedOn) < 0 ||
                    date_util::compare(renewal.renewedOn,
                                       renewal.previousDueOn) > 0) {
                    error = where + " 的续借日期不在允许的历史时间顺序范围内。";
                    return false;
                }
                expectedPreviousDue = renewal.newDueOn;
                minRenewedOn = renewal.renewedOn;
            }
            if (date_util::compare(expectedPreviousDue, loan.dueOn) != 0) {
                error = where + " 的当前应还日期与最后一次续借事件不一致。";
                return false;
            }
        } else if (date_util::compare(firstDue, loan.dueOn) != 0) {
            error = where + " 的应还日期不等于借出日期加 30 天。";
            return false;
        }
        if (loan.returnedOn.has_value()) {
            if (!date_util::isValid(loan.returnedOn.value())) {
                error = where + " 的归还日期不合法。";
                return false;
            }
            if (date_util::compare(loan.returnedOn.value(),
                                   loan.borrowedOn) < 0) {
                error = where + " 的归还日期早于借出日期。";
                return false;
            }
            if (!loan.renewals.empty() &&
                date_util::compare(loan.returnedOn.value(),
                                   loan.renewals.back().renewedOn) < 0) {
                error = where + " 的归还日期早于最后一次续借日期。";
                return false;
            }
        } else {
            ++activeByReader[loan.readerId];
        }
        loansByCopy[loan.copyId].push_back(&loan);
    }

    // 加载时按记录重新计算逾期/在借，不信任文件中的重复状态字段；
    // 合法的逾期未还记录必须能恢复，只有超出上限的未归还册数才拒绝。
    for (const auto& entry : activeByReader) {
        if (entry.second > kMaxActiveLoans) {
            error = "读者编号 " + id_text(entry.first) + " 有 " +
                    std::to_string(entry.second) + " 册未归还，超过上限 " +
                    std::to_string(kMaxActiveLoans) + " 册。";
            return false;
        }
    }

    // 同一册的借阅历史按时间排序后不得重叠：上一条未归还时不能再有更晚的记录，
    // 已归还时后一条的借出日期不得早于上一条的归还日期（同一天允许）。
    for (const auto& entry : loansByCopy) {
        std::vector<const Loan*> ordered = entry.second;
        std::sort(ordered.begin(), ordered.end(),
                  [](const Loan* left, const Loan* right) {
                      const int byDate = date_util::compare(
                          left->borrowedOn, right->borrowedOn);
                      if (byDate != 0) {
                          return byDate < 0;
                      }
                      return left->id < right->id;
                  });
        for (std::size_t i = 1; i < ordered.size(); ++i) {
            const Loan& previous = *ordered[i - 1];
            const Loan& current = *ordered[i];
            if (!previous.returnedOn.has_value()) {
                error = "馆藏编号 " + id_text(entry.first) + " 的借阅记录编号 " +
                        id_text(previous.id) +
                        " 尚未归还，却还有更晚的借阅记录。";
                return false;
            }
            if (date_util::compare(current.borrowedOn,
                                   previous.returnedOn.value()) < 0) {
                error = "馆藏编号 " + id_text(entry.first) + " 的借阅记录编号 " +
                        id_text(current.id) + " 与既往记录时间重叠。";
                return false;
            }
        }
    }

    std::vector<int> bookIdList;
    std::vector<int> copyIdList;
    std::vector<int> readerIdList;
    std::vector<int> loanIdList;
    std::vector<int> categoryIdList;
    for (const Book& book : snapshot.books) {
        bookIdList.push_back(book.id);
    }
    for (const BookCopy& copy : snapshot.copies) {
        copyIdList.push_back(copy.id);
    }
    for (const Reader& reader : snapshot.readers) {
        readerIdList.push_back(reader.id);
    }
    for (const Loan& loan : snapshot.loans) {
        loanIdList.push_back(loan.id);
    }
    for (const Category& category : categories) {
        categoryIdList.push_back(category.id);
    }

    nextBookId_ = compute_next_id(bookIdList);
    nextCopyId_ = compute_next_id(copyIdList);
    nextReaderId_ = compute_next_id(readerIdList);
    nextLoanId_ = compute_next_id(loanIdList);
    nextCategoryId_ = compute_next_id(categoryIdList);

    books_ = std::move(normalizedBooks);
    copies_ = std::move(normalizedCopies);
    readers_ = snapshot.readers;
    loans_ = snapshot.loans;
    categories_ = std::move(categories);
    return true;
}
