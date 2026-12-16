#pragma once

#include "../core/Middleware.h"
#include "../db/Database.h"

namespace forge {

class DeviceController {
public:
    explicit DeviceController(Database& db);

    void registerDevice(RequestContext& ctx);  // POST   /api/v1/devices
    void unregister(RequestContext& ctx);      // DELETE /api/v1/devices

private:
    Database& db_;
};

} // namespace forge
