#include "MultipartParser.h"
#include "StringUtil.h"

#include <stdexcept>

namespace forge {

std::string MultipartParser::extractBoundary(const std::string& contentType) {
    // Look for "boundary=" in the Content-Type header
    std::string lower = StringUtil::toLower(contentType);

    auto pos = lower.find("boundary=");
    if (pos == std::string::npos) {
        return "";
    }

    size_t start = pos + 9; // length of "boundary="
    if (start >= contentType.size()) {
        return "";
    }

    // Handle quoted boundary
    if (contentType[start] == '"') {
        size_t end = contentType.find('"', start + 1);
        if (end == std::string::npos) {
            return "";
        }
        return contentType.substr(start + 1, end - start - 1);
    }

    // Unquoted: take until whitespace, semicolon, or end
    size_t end = start;
    while (end < contentType.size() && contentType[end] != ' ' &&
           contentType[end] != ';' && contentType[end] != '\t') {
        ++end;
    }
    return contentType.substr(start, end - start);
}

void MultipartParser::parseContentDisposition(const std::string& value,
                                               std::string& name, std::string& filename) {
    // Extract name="value" and filename="value"
    auto extractParam = [&](const std::string& param) -> std::string {
        std::string search = param + "=\"";
        auto pos = value.find(search);
        if (pos == std::string::npos) {
            return "";
        }
        size_t start = pos + search.size();
        size_t end = value.find('"', start);
        if (end == std::string::npos) {
            return "";
        }
        return value.substr(start, end - start);
    };

    name = extractParam("name");
    filename = extractParam("filename");
}

void MultipartParser::parsePartHeaders(const std::string& headers, MultipartPart& part) {
    size_t lineStart = 0;
    while (lineStart < headers.size()) {
        auto lineEnd = headers.find("\r\n", lineStart);
        bool hasDelimiter = (lineEnd != std::string::npos);
        if (!hasDelimiter) {
            lineEnd = headers.size();
        }

        std::string line = headers.substr(lineStart, lineEnd - lineStart);

        auto colonPos = line.find(':');
        if (colonPos != std::string::npos) {
            std::string headerName = line.substr(0, colonPos);
            std::string headerValue = line.substr(colonPos + 1);

            // Trim leading whitespace from value
            size_t valStart = headerValue.find_first_not_of(" \t");
            if (valStart != std::string::npos) {
                headerValue = headerValue.substr(valStart);
            }

            std::string lowerName = StringUtil::toLower(headerName);

            if (lowerName == "content-disposition") {
                parseContentDisposition(headerValue, part.name, part.filename);
            } else if (lowerName == "content-type") {
                part.contentType = headerValue;
            }
        }

        lineStart = hasDelimiter ? lineEnd + 2 : lineEnd;
    }
}

std::vector<MultipartPart> MultipartParser::parse(const std::string& body,
                                                   const std::string& boundary) {
    std::vector<MultipartPart> parts;

    if (boundary.empty()) {
        return parts;
    }

    std::string delimiter = "--" + boundary;
    std::string closeDelimiter = delimiter + "--";

    // Find first boundary
    auto pos = body.find(delimiter);
    if (pos == std::string::npos) {
        return parts;
    }

    // Move past the first boundary line
    pos += delimiter.size();
    if (pos < body.size() && body[pos] == '\r') ++pos;
    if (pos < body.size() && body[pos] == '\n') ++pos;

    while (pos < body.size()) {
        // Find the end of this part (next boundary)
        auto nextBoundary = body.find("\r\n" + delimiter, pos);
        if (nextBoundary == std::string::npos) {
            // No more boundaries — remaining data is malformed or incomplete
            break;
        }

        // Extract this part's content (headers + body)
        std::string partContent = body.substr(pos, nextBoundary - pos);

        // Split headers from body at \r\n\r\n
        auto headerEnd = partContent.find("\r\n\r\n");
        if (headerEnd == std::string::npos) {
            // Malformed part, skip
            pos = nextBoundary + 2 + delimiter.size();
            if (pos < body.size() && body[pos] == '\r') ++pos;
            if (pos < body.size() && body[pos] == '\n') ++pos;
            continue;
        }

        std::string headers = partContent.substr(0, headerEnd);
        std::string data = partContent.substr(headerEnd + 4);

        MultipartPart part;
        parsePartHeaders(headers, part);

        part.data = std::move(data);
        parts.push_back(std::move(part));

        // Move past the boundary
        pos = nextBoundary + 2 + delimiter.size();
        // Check for close delimiter
        if (pos + 2 <= body.size() && body[pos] == '-' && body[pos + 1] == '-') {
            break;  // closing boundary
        }
        // Skip \r\n after boundary
        if (pos < body.size() && body[pos] == '\r') ++pos;
        if (pos < body.size() && body[pos] == '\n') ++pos;
    }

    return parts;
}

} // namespace forge
