#include "web/fine_service.h"

#include <limits>
#include <string>

#include "model/fine.h"
#include "model/library.h"
#include "query/book_catalog_json.h"
#include "query/fine_query_json.h"
#include "query/fine_summary.h"
#include "query/reader_query.h"

namespace web {

bool parseStrictNonNegativeInt64(const std::string& raw, std::int64_t& out) {
    if (raw.empty()) {
        return false;
    }
    constexpr std::int64_t kMax = std::numeric_limits<std::int64_t>::max();
    std::int64_t acc = 0;
    for (char ch : raw) {
        if (ch < '0' || ch > '9') {
            return false;
        }
        const int digit = ch - '0';
        if (acc > (kMax - digit) / 10) {
            return false;
        }
        acc = acc * 10 + digit;
    }
    out = acc;
    return true;
}

FineService::FineService(LibraryRepository& repository)
    : repository_(repository) {}

HttpQueryResult FineService::getReaderFines(int readerId) const {
    if (readerId <= 0) {
        return HttpQueryResult{
            400, query::json::serializeError("InvalidArguments",
                                             "读者编号必须是严格正整数。")};
    }

    return repository_.read([readerId](const Library& lib,
                                       const date_util::Date& today) {
        const Reader* reader = lib.findReader(readerId);
        if (reader == nullptr) {
            return HttpQueryResult{
                404, query::json::serializeError("ReaderNotFound",
                                                 "指定的读者编号不存在。")};
        }
        const query::ReaderFineSummary summary =
            query::build_reader_fine_summary(lib, readerId, today);
        return HttpQueryResult{
            200, query::json::serializeReaderFineSummary(lib, today, summary,
                                                         reader)};
    });
}

HttpQueryResult FineService::getUnpaidOverview() const {
    return repository_.read([](const Library& lib,
                               const date_util::Date& today) {
        const query::UnpaidFinesOverview overview =
            query::build_unpaid_fines_overview(lib, today);
        return HttpQueryResult{
            200, query::json::serializeUnpaidFinesOverview(overview, today)};
    });
}

HttpQueryResult FineService::settleReaderFines(const SettleFinesInput& input) {
    if (input.readerId <= 0 || !date_util::isValid(input.expectedAsOf) ||
        input.expectedTotalUnpaidCents < 0) {
        return HttpQueryResult{
            400, query::json::serializeError("InvalidArguments",
                                             "全额缴费确认参数无效。")};
    }

    PaymentRecord createdPayment;
    return repository_.write(
        false,
        [&input, &createdPayment](Library& lib, const date_util::Date& today,
                                  bool, HttpQueryResult& errOut) {
            const Reader* reader = lib.findReader(input.readerId);
            if (reader == nullptr) {
                errOut = HttpQueryResult{
                    404, query::json::serializeError("ReaderNotFound",
                                                     "指定的读者编号不存在。")};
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
                            "），请刷新核对最新应收后再登记缴费。")};
                return WriteDecision::Abort;
            }

            const query::ReaderFineSummary liveSummary =
                query::build_reader_fine_summary(lib, input.readerId, today);
            if (liveSummary.status == query::FineQueryStatus::InvalidDate) {
                errOut = HttpQueryResult{
                    409,
                    query::json::serializeError(
                        "InvalidDate",
                        "当前存在晚于后台日期的借还或缴费记录，暂无法结算，未写入任何付款记录。")};
                return WriteDecision::Abort;
            }
            if (liveSummary.status == query::FineQueryStatus::Overflow) {
                errOut = HttpQueryResult{
                    409,
                    query::json::serializeError(
                        "Overflow",
                        "当前费用累计超出整数分上限，暂无法结算，未写入任何付款记录。")};
                return WriteDecision::Abort;
            }
            if (liveSummary.totalUnpaidCents == 0) {
                errOut = HttpQueryResult{
                    409,
                    query::json::serializeError(
                        "NoUnpaidFine",
                        "该读者当前未结清费用为 ¥0.00（无待缴款项或已被另一笔结算结清），不生成 0 元缴费记录。")};
                return WriteDecision::Abort;
            }
            if (liveSummary.totalUnpaidCents !=
                input.expectedTotalUnpaidCents) {
                errOut = HttpQueryResult{
                    409,
                    query::json::serializeError(
                        "StaleConfirmation",
                        "当前未结清总额（¥" +
                            fine::formatYuan(liveSummary.totalUnpaidCents) +
                            "）与确认单金额（¥" +
                            fine::formatYuan(input.expectedTotalUnpaidCents) +
                            "）不一致，请刷新核对后再登记。")};
                return WriteDecision::Abort;
            }

            const SettleFinesStatus settleStatus = lib.settleAllReaderFines(
                input.readerId, today, &createdPayment);
            switch (settleStatus) {
                case SettleFinesStatus::Ok:
                    return WriteDecision::Commit;
                case SettleFinesStatus::ReaderNotFound:
                    errOut = HttpQueryResult{
                        404, query::json::serializeError(
                                 "ReaderNotFound", "指定的读者编号不存在。")};
                    return WriteDecision::Abort;
                case SettleFinesStatus::NoUnpaidFine:
                    errOut = HttpQueryResult{
                        409, query::json::serializeError(
                                 "NoUnpaidFine",
                                 "该读者当前无未结清逾期费用。")};
                    return WriteDecision::Abort;
                case SettleFinesStatus::InvalidDate:
                    errOut = HttpQueryResult{
                        409, query::json::serializeError(
                                 "InvalidDate",
                                 "当前日期非法或早于历史缴费／归还记录。")};
                    return WriteDecision::Abort;
                case SettleFinesStatus::Overflow:
                    errOut = HttpQueryResult{
                        409, query::json::serializeError(
                                 "Overflow", "费用计算或分配溢出。")};
                    return WriteDecision::Abort;
                case SettleFinesStatus::PaymentIdExhausted:
                    errOut = HttpQueryResult{
                        409, query::json::serializeError(
                                 "PaymentIdExhausted",
                                 "缴费记录编号已达上限，无法继续分配。")};
                    return WriteDecision::Abort;
            }
            return WriteDecision::Abort;
        },
        [&input, &createdPayment](const Library& savedLib,
                                  const date_util::Date& today, bool) {
            const Reader* reader = savedLib.findReader(input.readerId);
            if (reader == nullptr) {
                return HttpQueryResult{
                    500, query::json::serializeError(
                             "InternalError", "缴费已保存但未能重新读取读者信息。")};
            }
            const query::ReaderFineSummary summaryAfter =
                query::build_reader_fine_summary(savedLib, input.readerId, today);
            const query::ReaderSummaryItem readerAfter =
                query::build_reader_summary(savedLib, *reader, today);
            return HttpQueryResult{
                201, query::json::serializePaymentSettled(
                         savedLib, today, createdPayment, summaryAfter,
                         readerAfter)};
        },
        input.expectedGeneration);
}

}  // namespace web
