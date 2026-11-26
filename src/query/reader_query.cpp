#include "query/reader_query.h"

#include <algorithm>
#include <limits>
#include <vector>

#include "model/fine.h"
#include "util/text.h"

namespace query {

namespace {

bool tryParsePositiveReaderId(const std::string& trimmed, bool& isAllDigitsOut, int& idOut) {
    isAllDigitsOut = false;
    idOut = 0;
    if (trimmed.empty()) {
        return false;
    }
    for (char ch : trimmed) {
        if (ch < '0' || ch > '9') {
            return false;
        }
    }
    isAllDigitsOut = true;
    long long acc = 0;
    for (char ch : trimmed) {
        acc = acc * 10 + (ch - '0');
        if (acc > std::numeric_limits<int>::max()) {
            return false;
        }
    }
    if (acc <= 0) {
        return false;
    }
    idOut = static_cast<int>(acc);
    return true;
}

ReaderContactDto buildContactDto(const Reader& reader) {
    ReaderContactDto dto;
    dto.phone = reader.phone;
    dto.hasPhone = !reader.phone.empty();
    if (reader.phone.size() >= 4) {
        dto.phoneLast4 = reader.phone.substr(reader.phone.size() - 4);
    } else {
        dto.phoneLast4 = reader.phone;
    }
    dto.email = reader.email;
    dto.hasEmail = !reader.email.empty();
    dto.legacyContact = reader.legacyContact;
    dto.hasLegacy = !reader.legacyContact.empty();
    return dto;
}

ReaderEligibilityDto buildEligibilityDto(const Library& library,
                                         int readerId,
                                         const date_util::Date& asOf) {
    ReaderEligibilityDto dto;
    dto.maxActiveLoans = kMaxActiveLoans;
    const BorrowEligibility raw = library.borrowEligibility(readerId, asOf);
    dto.status = raw.status;
    if (raw.status == BorrowEligibilityStatus::InvalidDate ||
        raw.status == BorrowEligibilityStatus::ReaderNotFound) {
        dto.evaluationValid = false;
        dto.activeCount = library.activeLoanCount(readerId);
        dto.overdueCount = 0;
        dto.unpaidFineCents = 0;
        dto.canBorrow = false;
        dto.errorMessage =
            "历史借还或缴费日期晚于当前查询日期，暂无法判定借阅资格。";
        return dto;
    }

    dto.evaluationValid = true;
    dto.activeCount = raw.activeCount;
    dto.overdueCount = raw.overdueCount;
    dto.unpaidFineCents = raw.unpaidFineCents;
    dto.canBorrow = raw.canBorrow;
    if (raw.status == BorrowEligibilityStatus::ReaderDisabled) {
        dto.errorMessage = "该读者当前已停用，暂停借书与续借";
        if (raw.overdueCount > 0 || raw.unpaidFineCents > 0) {
            dto.errorMessage += "（同时存在 " + std::to_string(raw.overdueCount) +
                                " 册逾期、待缴 ¥" +
                                fine::formatYuan(raw.unpaidFineCents) + "）";
        }
        dto.errorMessage += "。";
    }
    return dto;
}

ReaderActiveLoanState computeActiveLoanState(const Library& library,
                                             const Loan& loan,
                                             const date_util::Date& asOf) {
    if (!date_util::isValid(asOf) ||
        date_util::compare(asOf, loan.borrowedOn) < 0) {
        return ReaderActiveLoanState::InvalidDate;
    }
    if (!loan.renewals.empty() &&
        date_util::compare(asOf, loan.renewals.back().renewedOn) < 0) {
        return ReaderActiveLoanState::InvalidDate;
    }
    return library.loanDisplayState(loan, asOf) == LoanDisplayState::Overdue
               ? ReaderActiveLoanState::Overdue
               : ReaderActiveLoanState::Active;
}

}  // namespace

ReaderSummaryItem build_reader_summary(const Library& library,
                                       const Reader& reader,
                                       const date_util::Date& asOf) {
    ReaderSummaryItem item;
    item.id = reader.id;
    item.name = reader.name;
    item.enabled = reader.enabled;
    item.contact = buildContactDto(reader);
    item.eligibility = buildEligibilityDto(library, reader.id, asOf);
    return item;
}

ReaderListResult list_readers(const Library& library,
                              const std::string& keyword,
                              ReaderFilter filter,
                              const date_util::Date& asOf) {
    ReaderListResult result;
    result.status = ReaderQueryStatus::Ok;
    result.asOf = asOf;
    result.keyword = text::trim(keyword);
    result.filter = filter;
    result.totalReaders = library.readers().size();

    std::vector<Reader> candidates;
    if (result.keyword.empty()) {
        candidates = library.readers();
        std::sort(candidates.begin(), candidates.end(),
                  [](const Reader& left, const Reader& right) {
                      return left.id < right.id;
                  });
    } else {
        bool allDigits = false;
        int parsedId = 0;
        if (tryParsePositiveReaderId(result.keyword, allDigits, parsedId)) {
            if (const Reader* hit = library.findReader(parsedId)) {
                candidates.push_back(*hit);
            }
        } else if (!allDigits) {
            candidates = library.searchReadersByName(result.keyword);
        }
    }

    for (const Reader& reader : candidates) {
        if (filter == ReaderFilter::MissingPhone && !reader.phone.empty()) {
            continue;
        }
        ReaderSummaryItem item = build_reader_summary(library, reader, asOf);
        if (filter == ReaderFilter::Restricted &&
            item.eligibility.evaluationValid && item.eligibility.canBorrow) {
            continue;
        }
        result.items.push_back(std::move(item));
    }
    result.matchedCount = result.items.size();
    return result;
}

ReaderDetailResult get_reader_detail(const Library& library,
                                     int readerId,
                                     const date_util::Date& asOf) {
    ReaderDetailResult result;
    result.asOf = asOf;
    const Reader* reader = library.findReader(readerId);
    if (reader == nullptr) {
        result.status = ReaderQueryStatus::ReaderNotFound;
        return result;
    }

    result.status = ReaderQueryStatus::Ok;
    result.reader = build_reader_summary(library, *reader, asOf);

    std::vector<Loan> loans = library.loansOfReader(readerId);
    std::sort(loans.begin(), loans.end(),
              [](const Loan& left, const Loan& right) {
                  return left.id < right.id;
              });
    for (const Loan& loan : loans) {
        if (loan.returnedOn.has_value()) {
            continue;
        }
        ReaderActiveLoanItem item;
        item.loanId = loan.id;
        item.copyId = loan.copyId;
        if (const BookCopy* copy = library.findCopy(loan.copyId)) {
            item.bookId = copy->bookId;
            if (const Book* book = library.findBook(copy->bookId)) {
                item.bookTitle = book->title;
            }
        }
        item.borrowedOn = loan.borrowedOn;
        item.dueOn = loan.dueOn;
        item.renewalCount = loan.renewals.size();
        item.displayState = computeActiveLoanState(library, loan, asOf);
        result.activeLoans.push_back(std::move(item));
    }
    return result;
}

}  // namespace query
