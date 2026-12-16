#pragma once

#include <cstddef>
#include <vector>

namespace forge {

struct StreamSource;

enum class FileSendStep { Sent, WouldBlock, Error };

// Sends the next part of a file-descriptor stream (StreamSource::fileFd) to `sock` (fix-list
// item 21, PR 1f).
//
// - Normally with sendfile(2): bytes go from the page cache to the socket without a copy
//   through user space, and writeBuffer stays empty. Forge's socket is plain HTTP (TLS is
//   done by tailscale serve in front of it), so this is always possible on Linux.
// - If the kernel refuses sendfile for this pair (EINVAL/ENOSYS) the source switches to
//   pread() for the rest of the response: one chunk (FILE_CHUNK_SIZE) is read into
//   writeBuffer and the caller sends it like any other bytes.
// - The file ending early (truncated while sending) is an Error: Content-Length was promised,
//   so the connection must close rather than leave the client waiting.
// - EAGAIN is WouldBlock; any other socket error (EPIPE after the client left) is Error.
// On Sent the caller loops while src.active().
FileSendStep sendFileChunk(int sock, StreamSource& src, std::vector<char>& writeBuffer);

}  // namespace forge
