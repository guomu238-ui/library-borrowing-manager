#pragma once

#include <sstream>
#include <string>

#include "query/reader_query.h"

namespace query::json {

void appendReaderObject(std::ostringstream& out, const ReaderSummaryItem& r);

std::string serializeReaderList(const ReaderListResult& list);
std::string serializeReaderDetail(const ReaderDetailResult& detail);
std::string serializeReaderCreated(const date_util::Date& asOf,
                                   const ReaderSummaryItem& reader);
std::string serializeReaderContactUpdated(const date_util::Date& asOf,
                                          bool changed,
                                          const ReaderSummaryItem& reader);

}  // namespace query::json
