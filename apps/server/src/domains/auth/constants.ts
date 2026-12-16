export const AUTH_DATA_MAX_AGE_SECONDS = 24 * 60 * 60;
export const ACCESS_TOKEN_MAX_AGE_SECONDS = 15 * 60;
export const REFRESH_TOKEN_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;

export const AUTH_ERROR_MESSAGES = {
  INVALID_TELEGRAM_AUTH: 'Неверные данные авторизации Telegram',
  AUTH_DATA_EXPIRED: 'Данные авторизации истекли'
} as const;

export const ACCESS_TOKEN_COOKIE = 'accessToken';
export const REFRESH_TOKEN_COOKIE = 'refreshToken';
export const LEGACY_ACCESS_TOKEN_COOKIE_PATH = '/';
export const ACCESS_TOKEN_COOKIE_PATH = '/api/v1';
export const REFRESH_TOKEN_COOKIE_PATH = '/api/v1/auth';
