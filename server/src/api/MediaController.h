#pragma once

#include "../core/Middleware.h"
#include "../core/HttpResponse.h"

#include <optional>
#include <string>

namespace forge {

class MediaService;
class VisualTrackService;

class MediaController {
public:
    explicit MediaController(MediaService& mediaService,
                             VisualTrackService* visualService = nullptr);

    // Media streaming
    void stream(RequestContext& ctx);       // GET /api/v1/media/:id/stream
    void getMetadata(RequestContext& ctx);   // GET /api/v1/media/:id/metadata
    void getCoverArt(RequestContext& ctx);   // GET /api/v1/media/:id/cover
    void listTracks(RequestContext& ctx);    // GET /api/v1/media/tracks
    void getVisual(RequestContext& ctx);     // GET /api/v1/media/:id/visual

    // Playlist endpoints
    void listPlaylists(RequestContext& ctx);    // GET /api/v1/playlists
    void createPlaylist(RequestContext& ctx);   // POST /api/v1/playlists
    void getPlaylist(RequestContext& ctx);      // GET /api/v1/playlists/:id
    void updatePlaylist(RequestContext& ctx);   // PUT /api/v1/playlists/:id
    void deletePlaylist(RequestContext& ctx);   // DELETE /api/v1/playlists/:id
    void addTrack(RequestContext& ctx);         // POST /api/v1/playlists/:id/tracks
    void removeTrack(RequestContext& ctx);      // DELETE /api/v1/playlists/:id/tracks/:file_id

private:
    MediaService& mediaService_;
    VisualTrackService* visualService_;
};

} // namespace forge
