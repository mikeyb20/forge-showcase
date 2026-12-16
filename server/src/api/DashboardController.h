#pragma once

namespace forge {

class AutomationStateService;
class DashboardService;
class ExchangeRateService;
class RSSService;
class SystemStatsService;
class WeatherService;
struct RequestContext;

class DashboardController {
public:
    DashboardController(DashboardService& dashboardService,
                        WeatherService* weatherService = nullptr,
                        RSSService* rssService = nullptr,
                        SystemStatsService* statsService = nullptr,
                        ExchangeRateService* fxService = nullptr,
                        AutomationStateService* automationState = nullptr);

    // Widget layout
    void getWidgets(RequestContext& ctx);
    void saveWidgets(RequestContext& ctx);

    // Weather
    void getWeather(RequestContext& ctx);

    // Exchange rate (Bank of Canada)
    void getFxRate(RequestContext& ctx);
    void getFxRates(RequestContext& ctx);  // batch, ?series=FXUSDCAD,FXEURCAD

    // Automation state (owner only)
    void getFocusProjects(RequestContext& ctx);

    // RSS
    void addRSSFeed(RequestContext& ctx);
    void getRSSFeeds(RequestContext& ctx);
    void removeRSSFeed(RequestContext& ctx);

    // Stats
    void getStats(RequestContext& ctx);

    // Admin config
    void getConfig(RequestContext& ctx);
    void updateConfig(RequestContext& ctx);

private:
    DashboardService& dashboardService_;
    WeatherService* weatherService_ = nullptr;
    RSSService* rssService_ = nullptr;
    SystemStatsService* statsService_ = nullptr;
    ExchangeRateService* fxService_ = nullptr;
    AutomationStateService* automationState_ = nullptr;
};

} // namespace forge
