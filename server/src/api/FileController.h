#pragma once

#include "../core/Middleware.h"

namespace forge {

class FileService;

class FileController {
public:
    explicit FileController(FileService& fileService);

    void upload(RequestContext& ctx);
    void getMeta(RequestContext& ctx);
    void download(RequestContext& ctx);
    void remove(RequestContext& ctx);
    void list(RequestContext& ctx);
    void createShare(RequestContext& ctx);
    void revokeShares(RequestContext& ctx);
    void downloadShared(RequestContext& ctx);

    // Guest sharing of media, admins only (lane L4). Body {"guest_shareable": bool}.
    void setGuestShareable(RequestContext& ctx);
    void setFolderGuestShareable(RequestContext& ctx);

    // Folder management
    void createFolder(RequestContext& ctx);
    void getFolder(RequestContext& ctx);
    void listRootFolders(RequestContext& ctx);
    void updateFolder(RequestContext& ctx);
    void deleteFolder(RequestContext& ctx);
    void moveFile(RequestContext& ctx);

    // Folder sharing
    void shareFolder(RequestContext& ctx);
    void updateFolderPermission(RequestContext& ctx);
    void removeFolderShare(RequestContext& ctx);
    void getFolderShares(RequestContext& ctx);

    // File versioning
    void getVersionHistory(RequestContext& ctx);
    void restoreVersion(RequestContext& ctx);

    // Chunked upload handlers
    void initChunkedUpload(RequestContext& ctx);
    void uploadChunk(RequestContext& ctx);
    void getUploadStatus(RequestContext& ctx);
    void completeChunkedUpload(RequestContext& ctx);

private:
    FileService& fileService_;
};

} // namespace forge
