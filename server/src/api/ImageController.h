#pragma once

#include "../core/Middleware.h"
#include "../core/HttpResponse.h"

namespace forge {

class ImageService;

class ImageController {
public:
    explicit ImageController(ImageService& imageService);

    void getThumbnail(RequestContext& ctx);   // GET /api/v1/files/:id/thumbnail
    void getImageMeta(RequestContext& ctx);    // GET /api/v1/files/:id/image-meta
    void listImages(RequestContext& ctx);      // GET /api/v1/images

private:
    ImageService& imageService_;
};

} // namespace forge
