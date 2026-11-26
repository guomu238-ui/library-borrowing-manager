#pragma once

#include <string>

#include "query/loan_query.h"

namespace query::json {

std::string serializeReaderLoans(const ReaderLoansResult& result);
std::string serializeCopyActiveLoans(const CopyActiveLoansResult& result);
std::string serializeLoanDetail(const LoanDetailResult& result);
std::string serializeBorrowPreview(const BorrowPreviewResult& result);

std::string serializeLoanBorrowed(const date_util::Date& asOf,
                                  const LoanRecordItem& loan,
                                  const ReaderSummaryItem& reader,
                                  const BookSummaryItem& book);
std::string serializeLoanReturned(const date_util::Date& asOf,
                                  const LoanRecordItem& loan,
                                  const ReaderSummaryItem& reader,
                                  const BookSummaryItem& book);
std::string serializeLoanRenewed(const date_util::Date& asOf,
                                 const date_util::Date& previousDueOn,
                                 const LoanRecordItem& loan,
                                 const ReaderSummaryItem& reader);

}  // namespace query::json
