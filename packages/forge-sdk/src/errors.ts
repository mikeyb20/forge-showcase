export class SdkError extends Error {
  readonly status: number;
  readonly errorCode?: string;

  constructor(status: number, message: string, errorCode?: string) {
    super(message);
    this.name = 'SdkError';
    this.status = status;
    if (errorCode !== undefined) this.errorCode = errorCode;
  }
}

export class NetworkError extends SdkError {
  constructor(message: string, errorCode?: string) {
    super(0, message, errorCode);
    this.name = 'NetworkError';
  }
}

export class AuthError extends SdkError {
  constructor(message: string, errorCode?: string) {
    super(401, message, errorCode);
    this.name = 'AuthError';
  }
}

export class ForbiddenError extends SdkError {
  constructor(message: string, errorCode?: string) {
    super(403, message, errorCode);
    this.name = 'ForbiddenError';
  }
}

export class NotFoundError extends SdkError {
  constructor(message: string, errorCode?: string) {
    super(404, message, errorCode);
    this.name = 'NotFoundError';
  }
}

export class BadRequestError extends SdkError {
  constructor(status: number, message: string, errorCode?: string) {
    super(status, message, errorCode);
    this.name = 'BadRequestError';
  }
}

export class ConflictError extends SdkError {
  constructor(message: string, errorCode?: string) {
    super(409, message, errorCode);
    this.name = 'ConflictError';
  }
}

export class RateLimitError extends SdkError {
  constructor(message: string, errorCode?: string) {
    super(429, message, errorCode);
    this.name = 'RateLimitError';
  }
}

export class BadGatewayError extends SdkError {
  constructor(message: string, errorCode?: string) {
    super(502, message, errorCode);
    this.name = 'BadGatewayError';
  }
}

export class ServiceUnavailableError extends SdkError {
  constructor(message: string, errorCode?: string) {
    super(503, message, errorCode);
    this.name = 'ServiceUnavailableError';
  }
}

export class ServerError extends SdkError {
  constructor(status: number, message: string, errorCode?: string) {
    super(status, message, errorCode);
    this.name = 'ServerError';
  }
}

export function errorFromStatus(status: number, message: string, errorCode?: string): SdkError {
  if (status === 0) return new NetworkError(message, errorCode);
  if (status === 400 || status === 405) return new BadRequestError(status, message, errorCode);
  if (status === 401) return new AuthError(message, errorCode);
  if (status === 403) return new ForbiddenError(message, errorCode);
  if (status === 404) return new NotFoundError(message, errorCode);
  if (status === 409) return new ConflictError(message, errorCode);
  if (status === 429) return new RateLimitError(message, errorCode);
  if (status === 502) return new BadGatewayError(message, errorCode);
  if (status === 503) return new ServiceUnavailableError(message, errorCode);
  if (status >= 500) return new ServerError(status, message, errorCode);
  return new SdkError(status, message, errorCode);
}

/** Message for a caught value: any Error's (SdkError included) message, else `fallback`. */
export function errorMessage(e: unknown, fallback: string): string {
  return e instanceof Error ? e.message : fallback;
}

/**
 * True when a failure says nothing about the session itself: the server could
 * not be reached (offline, timeout, fetch's TypeError) or had a transient
 * problem (429, 5xx). Callers should retry later rather than sign the user out.
 */
export function isTransientError(e: unknown): boolean {
  if (e instanceof SdkError) {
    return e.status === 0 || e.status === 429 || e.status >= 500;
  }
  if (e instanceof TypeError) return true; // fetch: "Network request failed" / "Failed to fetch"
  if (e instanceof Error) return e.name === 'AbortError' || e.name === 'TimeoutError';
  return false;
}
