import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FromSchema } from 'json-schema-to-ts';

import type LoginRequest from '#s/LoginRequest.js';
import UnauthorizedError from '#s/UnauthorizedError.js';
import type { FastifyApp } from '#src/app-init.js';
import { createErrorResponse } from '#src/plugins/error-handler/error-responses.js';

import {
  ACCESS_TOKEN_COOKIE,
  ACCESS_TOKEN_COOKIE_PATH,
  ACCESS_TOKEN_MAX_AGE_SECONDS,
  AUTH_DATA_MAX_AGE_SECONDS,
  AUTH_ERROR_MESSAGES,
  LEGACY_ACCESS_TOKEN_COOKIE_PATH,
  REFRESH_TOKEN_COOKIE,
  REFRESH_TOKEN_COOKIE_PATH,
  REFRESH_TOKEN_MAX_AGE_SECONDS
} from '../constants.js';
import { upsertUserFromTelegram } from '../repositories/user.repository.js';
import { validateTelegramAuth } from '../validate-telegram-auth.js';

type LoginRequestBody = FromSchema<typeof LoginRequest>;

export async function loginHandler(
  this: FastifyApp,
  req: FastifyRequest<{ Body: LoginRequestBody }>,
  reply: FastifyReply
) {
  req.log.info(
    {
      event: 'auth_login_request',
      hasCookieHeader: Boolean(req.headers.cookie),
      hasRefreshTokenCookie: Boolean(req.cookies?.[REFRESH_TOKEN_COOKIE]),
      userAgent: req.headers['user-agent'],
      origin: req.headers.origin,
      referer: req.headers.referer
    },
    'auth_request'
  );

  const isValid = validateTelegramAuth(req.body, this.envs.TELEGRAM_BOT_TOKEN);

  if (!isValid) {
    req.log.warn({ event: 'auth_login_failed', reason: 'invalid_telegram_auth' });
    return reply
      .code(UnauthorizedError.properties.statusCode.default)
      .send(
        createErrorResponse(
          UnauthorizedError,
          UnauthorizedError.properties.statusCode.default,
          AUTH_ERROR_MESSAGES.INVALID_TELEGRAM_AUTH
        )
      );
  }

  const authDate = req.body.auth_date;
  const currentTimestamp = Math.floor(Date.now() / 1000);
  if (currentTimestamp - authDate > AUTH_DATA_MAX_AGE_SECONDS) {
    req.log.warn({ event: 'auth_login_failed', reason: 'auth_data_expired' });
    return reply
      .code(UnauthorizedError.properties.statusCode.default)
      .send(
        createErrorResponse(
          UnauthorizedError,
          UnauthorizedError.properties.statusCode.default,
          AUTH_ERROR_MESSAGES.AUTH_DATA_EXPIRED
        )
      );
  }

  const telegramId = BigInt(req.body.id);

  const user = await upsertUserFromTelegram(this.prisma, {
    id: telegramId,
    first_name: req.body.first_name,
    photo_url: req.body.photo_url
  });

  const userId = Number(user.id);

  const accessToken = await reply.accessJwtSign({ userId });
  const refreshToken = await reply.refreshJwtSign({
    userId,
    type: 'refresh'
  });
  const secureCookies = process.env.NODE_ENV === 'production';

  req.log.info({
    event: 'auth_login_success',
    secureCookies,
    accessTokenCookiePath: ACCESS_TOKEN_COOKIE_PATH,
    refreshTokenCookiePath: REFRESH_TOKEN_COOKIE_PATH,
    accessTokenMaxAgeSeconds: ACCESS_TOKEN_MAX_AGE_SECONDS,
    refreshTokenMaxAgeSeconds: REFRESH_TOKEN_MAX_AGE_SECONDS
  });

  const response = reply
    .clearCookie(ACCESS_TOKEN_COOKIE, { path: LEGACY_ACCESS_TOKEN_COOKIE_PATH })
    .setCookie(ACCESS_TOKEN_COOKIE, accessToken, {
      httpOnly: true,
      secure: secureCookies,
      sameSite: 'lax',
      path: ACCESS_TOKEN_COOKIE_PATH,
      maxAge: ACCESS_TOKEN_MAX_AGE_SECONDS
    })
    .setCookie(REFRESH_TOKEN_COOKIE, refreshToken, {
      httpOnly: true,
      secure: secureCookies,
      sameSite: 'lax',
      path: REFRESH_TOKEN_COOKIE_PATH,
      maxAge: REFRESH_TOKEN_MAX_AGE_SECONDS
    });

  req.log.info(
    {
      event: 'auth_login_response',
      willSetCookieNames: [ACCESS_TOKEN_COOKIE, REFRESH_TOKEN_COOKIE],
      accessTokenCookiePath: ACCESS_TOKEN_COOKIE_PATH,
      refreshTokenCookiePath: REFRESH_TOKEN_COOKIE_PATH
    },
    'auth_request'
  );

  return response.send({ success: true });
}
