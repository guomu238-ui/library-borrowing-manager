#pragma once

#include <string>

#include "query/history_query.h"

namespace query::json {

std::string serializeReaderHistory(const ReaderHistoryResult& result);
std::string serializeBookHistory(const BookHistoryResult& result);
std::string serializeCopyHistory(const CopyHistoryResult& result);

}  // namespace query::json
