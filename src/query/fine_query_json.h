#pragma once

#include <string>

#include "model/library.h"
#include "model/payment.h"
#include "query/fine_summary.h"
#include "query/reader_query.h"
#include "util/date.h"

namespace query::json {

// 将读者个人费用汇总、逐笔借阅计费、只读缴费历史与借阅资格序列化为 UTF-8 JSON。
// 为保证超过 2^53 的整数分仍可无损传输与展示，所有金额 *Cents 字段统一输出十进制整数字符串（异常时输出 null）。
std::string serializeReaderFineSummary(const Library& library,
                                       const date_util::Date& asOf,
                                       const ReaderFineSummary& summary,
                                       const Reader* readerPtr);

// 将全库欠费名单序列化为 UTF-8 JSON；若存在异常日期或溢出，不输出伪装的空名单。
std::string serializeUnpaidFinesOverview(const UnpaidFinesOverview& overview,
                                         const date_util::Date& asOf);

// 将全额缴费落盘结果（含不可修改缴费事件、最新费用摘要与更新后借阅资格）序列化为 UTF-8 JSON。
std::string serializePaymentSettled(const Library& library,
                                    const date_util::Date& asOf,
                                    const PaymentRecord& payment,
                                    const ReaderFineSummary& summaryAfter,
                                    const ReaderSummaryItem& readerAfter);

}  // namespace query::json
