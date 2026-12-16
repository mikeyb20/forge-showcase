#pragma once

#include <string>
#include <vector>

namespace forge {

struct MultipartPart {
    std::string name;         // from Content-Disposition
    std::string filename;     // original filename (empty for text fields)
    std::string contentType;  // MIME type of this part
    std::string data;         // raw bytes of part body
};

class MultipartParser {
public:
    static std::vector<MultipartPart> parse(const std::string& body,
                                             const std::string& boundary);
    static std::string extractBoundary(const std::string& contentType);
    // Fill name, filename and contentType from one part's header block (no trailing CRLF).
    static void parsePartHeaders(const std::string& headers, MultipartPart& part);

private:
    static void parseContentDisposition(const std::string& value,
                                         std::string& name, std::string& filename);
};

} // namespace forge
