import type { ApiClient, ApiClientOptions } from './api/client.ts';
import { ApiClient as ApiClientClass } from './api/client.ts';

let _apiClient: ApiClient | null = null;

export function configureSdk(opts: ApiClientOptions): ApiClient {
  _apiClient = new ApiClientClass(opts);
  return _apiClient;
}

export function getApiClient(): ApiClient {
  if (!_apiClient) {
    throw new Error('SDK not configured; call configureSdk(...) before any api call');
  }
  return _apiClient;
}

export function __resetSdkForTests(): void {
  _apiClient = null;
}
