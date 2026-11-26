#include "web/circulation_service.h"

#include <string>

#include "model/library.h"
#include "query/book_catalog_json.h"
#include "query/loan_query_json.h"

namespace web {

namespace {

HttpQueryResult mapRenewalError(const Library& lib,
                                int loanId,
                                const date_util::Date& today,
                                RenewalEligibilityStatus status) {
    switch (status) {
        case RenewalEligibilityStatus::LoanNotFound:
            return HttpQueryResult{
                404, query::json::serializeError("LoanNotFound",
                                                 "指定的借阅编号不存在。")};
        case RenewalEligibilityStatus::ReaderNotFound:
            return HttpQueryResult{
                404, query::json::serializeError("ReaderNotFound",
                                                 "该借阅对应的读者不存在。")};
        case RenewalEligibilityStatus::ReaderDisabled:
            return HttpQueryResult{
                409, query::json::serializeError(
                         "ReaderDisabled",
                         "该读者当前已停用，暂停续借（仍可正常归还并结清费用）。")};
        case RenewalEligibilityStatus::AlreadyReturned:
            return HttpQueryResult{
                409, query::json::serializeError("AlreadyReturned",
                                                 "该借阅记录已归还，无法续借。")};
        case RenewalEligibilityStatus::RenewalLimitReached:
            return HttpQueryResult{
                409, query::json::serializeError(
                         "RenewalLimitReached",
                         "已达到单次借阅最多续借 " +
                             std::to_string(kMaxRenewals) + " 次的上限。")};
        case RenewalEligibilityStatus::NotYetOpen: {
            const RenewalEligibility detail =
                lib.renewalEligibility(loanId, today);
            return HttpQueryResult{
                409,
                query::json::serializeError(
                    "NotYetOpen",
                    "距离当前应还日期还剩 " +
                        std::to_string(detail.daysUntilDue) +
                        " 天，尚未到达续借开放窗口（" +
                        date_util::format(detail.openOn) + " 起开放）。")};
        }
        case RenewalEligibilityStatus::ReaderHasOverdue:
            return HttpQueryResult{
                409, query::json::serializeError(
                         "ReaderHasOverdue",
                         "该读者有逾期未还记录（费用已结清），归还前不能续借。")};
        case RenewalEligibilityStatus::ReaderHasUnpaidFine:
            return HttpQueryResult{
                409, query::json::serializeError(
                         "ReaderHasUnpaidFine",
                         "该读者仍有未结清逾期费用，缴清前不能续借。")};
        case RenewalEligibilityStatus::ReaderHasOverdueAndUnpaidFine:
            return HttpQueryResult{
                409,
                query::json::serializeError(
                    "ReaderHasOverdueAndUnpaidFine",
                    "该读者同时存在逾期未还记录与未结清费用，暂不能续借。")};
        case RenewalEligibilityStatus::InvalidDate:
            return HttpQueryResult{
                409, query::json::serializeError(
                         "InvalidDate",
                         "当前日期早于已有借阅、续借或付款日期，不能续借。")};
        case RenewalEligibilityStatus::DueDateOutOfRange:
            return HttpQueryResult{
                409,
                query::json::serializeError(
                    "DueDateOutOfRange",
                    "延长 30 天后的新应还日期超出公历有效范围。")};
        case RenewalEligibilityStatus::Ok:
            break;
    }
    return HttpQueryResult{
        500, query::json::serializeError("InternalError", "续借状态异常。")};
}

}  // namespace

CirculationService::CirculationService(LibraryRepository& repository)
    : repository_(repository) {}

HttpQueryResult CirculationService::listLoansByReader(
    int readerId, query::LoanListStateFilter filter) const {
    return repository_.read([readerId, filter](const Library& lib,
                                               const date_util::Date& today) {
        const query::ReaderLoansResult result =
            query::list_loans_by_reader(lib, readerId, filter, today);
        const int statusCode =
            (result.status == query::LoanQueryStatus::ReaderNotFound) ? 404
                                                                      : 200;
        return HttpQueryResult{statusCode,
                               query::json::serializeReaderLoans(result)};
    });
}

HttpQueryResult CirculationService::findActiveLoanByCopy(int copyId) const {
    return repository_.read(
        [copyId](const Library& lib, const date_util::Date& today) {
            const query::CopyActiveLoansResult result =
                query::find_active_loan_by_copy(lib, copyId, today);
            const int statusCode =
                (result.status == query::LoanQueryStatus::CopyNotFound) ? 404
                                                                        : 200;
            return HttpQueryResult{
                statusCode, query::json::serializeCopyActiveLoans(result)};
        });
}

HttpQueryResult CirculationService::getLoanDetail(int loanId) const {
    return repository_.read(
        [loanId](const Library& lib, const date_util::Date& today) {
            const query::LoanDetailResult result =
                query::get_loan_detail(lib, loanId, today);
            const int statusCode =
                (result.status == query::LoanQueryStatus::LoanNotFound) ? 404
                                                                        : 200;
            return HttpQueryResult{statusCode,
                                   query::json::serializeLoanDetail(result)};
        });
}

HttpQueryResult CirculationService::previewBorrow(int readerId,
                                                  int copyId) const {
    return repository_.read(
        [readerId, copyId](const Library& lib, const date_util::Date& today) {
            const query::BorrowPreviewResult result =
                query::preview_borrow(lib, readerId, copyId, today);
            int statusCode = 200;
            if (result.status == query::LoanQueryStatus::ReaderNotFound ||
                result.status == query::LoanQueryStatus::CopyNotFound) {
                statusCode = 404;
            }
            return HttpQueryResult{statusCode,
                                   query::json::serializeBorrowPreview(result)};
        });
}

HttpQueryResult CirculationService::borrowBook(const BorrowBookInput& input) {
    if (input.readerId <= 0 || input.copyId <= 0 ||
        !date_util::isValid(input.expectedAsOf)) {
        return HttpQueryResult{
            400, query::json::serializeError("InvalidArguments",
                                             "借书请求参数无效。")};
    }

    int newLoanId = 0;
    return repository_.write(
        false,
        [&input, &newLoanId](Library& lib, const date_util::Date& today, bool,
                             HttpQueryResult& errOut) {
            if (date_util::compare(input.expectedAsOf, today) != 0) {
                errOut = HttpQueryResult{
                    409,
                    query::json::serializeError(
                        "StaleConfirmation",
                        "后台日期已变更为 " + date_util::format(today) +
                            "（确认单日期为 " +
                            date_util::format(input.expectedAsOf) +
                            "），请刷新确认后再借出。")};
                return WriteDecision::Abort;
            }

            const BorrowLoanStatus status = lib.borrowBook(
                input.readerId, input.copyId, today, &newLoanId);
            switch (status) {
                case BorrowLoanStatus::Ok:
                    return WriteDecision::Commit;
                case BorrowLoanStatus::ReaderNotFound:
                    errOut = HttpQueryResult{
                        404, query::json::serializeError("ReaderNotFound",
                                                         "指定的读者不存在。")};
                    return WriteDecision::Abort;
                case BorrowLoanStatus::ReaderDisabled:
                    errOut = HttpQueryResult{
                        409, query::json::serializeError(
                                 "ReaderDisabled",
                                 "该读者当前已停用，禁止新借图书（仍可归还与结清费用）。")};
                    return WriteDecision::Abort;
                case BorrowLoanStatus::CopyNotFound:
                    errOut = HttpQueryResult{
                        404, query::json::serializeError("CopyNotFound",
                                                         "指定的馆藏副本不存在。")};
                    return WriteDecision::Abort;
                case BorrowLoanStatus::CopyWithdrawn:
                    errOut = HttpQueryResult{
                        409, query::json::serializeError(
                                 "CopyWithdrawn",
                                 "该册馆藏当前已下架，暂停借出。")};
                    return WriteDecision::Abort;
                case BorrowLoanStatus::AlreadyBorrowed:
                    errOut = HttpQueryResult{
                        409, query::json::serializeError(
                                 "AlreadyBorrowed",
                                 "该册馆藏已被其他借阅占用，不能重复借出。")};
                    return WriteDecision::Abort;
                case BorrowLoanStatus::HasOverdue:
                    errOut = HttpQueryResult{
                        409,
                        query::json::serializeError(
                            "HasOverdue",
                            "读者当前存在逾期未还记录（费用已结清），归还前禁止借书。")};
                    return WriteDecision::Abort;
                case BorrowLoanStatus::HasUnpaidFine:
                    errOut = HttpQueryResult{
                        409, query::json::serializeError(
                                 "HasUnpaidFine",
                                 "读者仍有未结清逾期费用，缴清前禁止借书。")};
                    return WriteDecision::Abort;
                case BorrowLoanStatus::HasOverdueAndUnpaidFine:
                    errOut = HttpQueryResult{
                        409,
                        query::json::serializeError(
                            "HasOverdueAndUnpaidFine",
                            "读者同时存在逾期未还与未结清逾期费用，禁止借书。")};
                    return WriteDecision::Abort;
                case BorrowLoanStatus::LimitReached:
                    errOut = HttpQueryResult{
                        409,
                        query::json::serializeError(
                            "LimitReached",
                            "读者在借册数已达上限（" +
                                std::to_string(kMaxActiveLoans) +
                                " 册），请先归还后再借。")};
                    return WriteDecision::Abort;
                case BorrowLoanStatus::DueDateOutOfRange:
                    errOut = HttpQueryResult{
                        409,
                        query::json::serializeError(
                            "DueDateOutOfRange",
                            "借出后应还日期超出公历有效范围。")};
                    return WriteDecision::Abort;
                case BorrowLoanStatus::BorrowedBeforePreviousReturn:
                    errOut = HttpQueryResult{
                        409,
                        query::json::serializeError(
                            "BorrowedBeforePreviousReturn",
                            "借出日期早于该册最近一次归还日期。")};
                    return WriteDecision::Abort;
                case BorrowLoanStatus::InvalidDate:
                    errOut = HttpQueryResult{
                        409,
                        query::json::serializeError(
                            "InvalidDate",
                            "当前日期不合法或早于该读者已有还款历史日期。")};
                    return WriteDecision::Abort;
                case BorrowLoanStatus::LoanIdExhausted:
                    errOut = HttpQueryResult{
                        409, query::json::serializeError(
                                 "LoanIdExhausted",
                                 "借阅编号已达到上限，无法继续分配。")};
                    return WriteDecision::Abort;
            }
            return WriteDecision::Abort;
        },
        [&newLoanId](const Library& savedLib, const date_util::Date& today,
                     bool) {
            const query::LoanDetailResult saved =
                query::get_loan_detail(savedLib, newLoanId, today);
            if (saved.status != query::LoanQueryStatus::Ok) {
                return HttpQueryResult{
                    500, query::json::serializeError(
                             "InternalError", "借书已保存但未能构造返回详情。")};
            }
            return HttpQueryResult{
                201, query::json::serializeLoanBorrowed(today, saved.loan,
                                                        saved.reader, saved.book)};
        },
        input.expectedGeneration);
}

HttpQueryResult CirculationService::returnLoan(const ReturnLoanInput& input) {
    if (input.loanId <= 0 || !date_util::isValid(input.expectedAsOf) ||
        !date_util::isValid(input.expectedDueOn)) {
        return HttpQueryResult{
            400, query::json::serializeError("InvalidArguments",
                                             "还书请求参数无效。")};
    }

    return repository_.write(
        false,
        [&input](Library& lib, const date_util::Date& today, bool,
                 HttpQueryResult& errOut) {
            const Loan* target = lib.findLoan(input.loanId);
            if (target == nullptr) {
                errOut = HttpQueryResult{
                    404, query::json::serializeError("LoanNotFound",
                                                     "指定的借阅编号不存在。")};
                return WriteDecision::Abort;
            }
            if (target->returnedOn.has_value()) {
                errOut = HttpQueryResult{
                    409,
                    query::json::serializeError(
                        "AlreadyReturned",
                        "该借阅记录已于 " +
                            date_util::format(target->returnedOn.value()) +
                            " 归还，不能重复归还。")};
                return WriteDecision::Abort;
            }

            if (date_util::compare(input.expectedAsOf, today) != 0) {
                errOut = HttpQueryResult{
                    409,
                    query::json::serializeError(
                        "StaleConfirmation",
                        "后台日期已变更为 " + date_util::format(today) +
                            "（确认单日期为 " +
                            date_util::format(input.expectedAsOf) +
                            "），请刷新确认后再归还。")};
                return WriteDecision::Abort;
            }
            if (date_util::compare(input.expectedDueOn, target->dueOn) != 0 ||
                input.expectedRenewalCount != target->renewals.size()) {
                errOut = HttpQueryResult{
                    409,
                    query::json::serializeError(
                        "StaleConfirmation",
                        "该借阅的应还日期或续借次数在确认后已变化，请刷新还书确认单后再提交。")};
                return WriteDecision::Abort;
            }

            const ReturnLoanStatus status = lib.returnBook(input.loanId, today);
            switch (status) {
                case ReturnLoanStatus::Ok:
                    return WriteDecision::Commit;
                case ReturnLoanStatus::LoanNotFound:
                    errOut = HttpQueryResult{
                        404, query::json::serializeError(
                                 "LoanNotFound", "指定的借阅编号不存在。")};
                    return WriteDecision::Abort;
                case ReturnLoanStatus::AlreadyReturned:
                    errOut = HttpQueryResult{
                        409, query::json::serializeError(
                                 "AlreadyReturned", "该借阅记录已归还。")};
                    return WriteDecision::Abort;
                case ReturnLoanStatus::ReturnBeforeBorrow:
                    errOut = HttpQueryResult{
                        409, query::json::serializeError(
                                 "ReturnBeforeBorrow",
                                 "归还日期不得早于借出日期。")};
                    return WriteDecision::Abort;
                case ReturnLoanStatus::ReturnBeforeRenewal:
                    errOut = HttpQueryResult{
                        409, query::json::serializeError(
                                 "ReturnBeforeRenewal",
                                 "归还日期不得早于最近一次续借日期。")};
                    return WriteDecision::Abort;
                case ReturnLoanStatus::ReturnBeforePayment:
                    errOut = HttpQueryResult{
                        409, query::json::serializeError(
                                 "ReturnBeforePayment",
                                 "归还日期不得早于该笔借阅已登记的付款日期。")};
                    return WriteDecision::Abort;
                case ReturnLoanStatus::InvalidDate:
                    errOut = HttpQueryResult{
                        409, query::json::serializeError("InvalidDate",
                                                         "当前归还日期非法。")};
                    return WriteDecision::Abort;
            }
            return WriteDecision::Abort;
        },
        [&input](const Library& savedLib, const date_util::Date& today, bool) {
            const query::LoanDetailResult saved =
                query::get_loan_detail(savedLib, input.loanId, today);
            if (saved.status != query::LoanQueryStatus::Ok) {
                return HttpQueryResult{
                    500, query::json::serializeError(
                             "InternalError", "还书已保存但未能构造返回详情。")};
            }
            return HttpQueryResult{
                200, query::json::serializeLoanReturned(today, saved.loan,
                                                        saved.reader, saved.book)};
        },
        input.expectedGeneration);
}

HttpQueryResult CirculationService::renewLoan(const RenewLoanInput& input) {
    if (input.loanId <= 0 || !date_util::isValid(input.expectedAsOf) ||
        !date_util::isValid(input.expectedDueOn)) {
        return HttpQueryResult{
            400, query::json::serializeError("InvalidArguments",
                                             "续借请求参数无效。")};
    }

    date_util::Date previousDueOn{};
    return repository_.write(
        false,
        [&input, &previousDueOn](Library& lib, const date_util::Date& today,
                                 bool, HttpQueryResult& errOut) {
            const Loan* target = lib.findLoan(input.loanId);
            if (target == nullptr) {
                errOut = HttpQueryResult{
                    404, query::json::serializeError("LoanNotFound",
                                                     "指定的借阅编号不存在。")};
                return WriteDecision::Abort;
            }
            if (target->returnedOn.has_value()) {
                errOut = HttpQueryResult{
                    409, query::json::serializeError("AlreadyReturned",
                                                     "该借阅记录已归还，无法续借。")};
                return WriteDecision::Abort;
            }

            if (date_util::compare(input.expectedAsOf, today) != 0) {
                errOut = HttpQueryResult{
                    409,
                    query::json::serializeError(
                        "StaleConfirmation",
                        "后台日期已变更为 " + date_util::format(today) +
                            "（确认单日期为 " +
                            date_util::format(input.expectedAsOf) +
                            "），请刷新续借资格后再确认。")};
                return WriteDecision::Abort;
            }
            if (date_util::compare(input.expectedDueOn, target->dueOn) != 0 ||
                input.expectedRenewalCount != target->renewals.size()) {
                errOut = HttpQueryResult{
                    409,
                    query::json::serializeError(
                        "StaleConfirmation",
                        "该借阅的原应还日期或续借次数已变化，请刷新后再确认续借。")};
                return WriteDecision::Abort;
            }

            previousDueOn = target->dueOn;
            const RenewalEligibilityStatus status =
                lib.renewLoan(input.loanId, today);
            if (status == RenewalEligibilityStatus::Ok) {
                return WriteDecision::Commit;
            }
            errOut = mapRenewalError(lib, input.loanId, today, status);
            return WriteDecision::Abort;
        },
        [&input, &previousDueOn](const Library& savedLib,
                                 const date_util::Date& today, bool) {
            const query::LoanDetailResult saved =
                query::get_loan_detail(savedLib, input.loanId, today);
            if (saved.status != query::LoanQueryStatus::Ok) {
                return HttpQueryResult{
                    500, query::json::serializeError(
                             "InternalError", "续借已保存但未能构造返回详情。")};
            }
            return HttpQueryResult{
                200, query::json::serializeLoanRenewed(today, previousDueOn,
                                                       saved.loan, saved.reader)};
        },
        input.expectedGeneration);
}

}  // namespace web
