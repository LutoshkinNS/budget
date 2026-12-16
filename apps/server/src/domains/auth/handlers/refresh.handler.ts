import type { FastifyReply, FastifyRequest } from 'fastify';

import { verifyJwtRequest } from '#src/plugins/jwt/verify-jwt-request.js';

import {
  ACCESS_TOKEN_COOKIE,
  ACCESS_TOKEN_COOKIE_PATH,
  ACCESS_TOKEN_MAX_AGE_SECONDS,
  LEGACY_ACCESS_TOKEN_COOKIE_PATH,
  REFRESH_TOKEN_COOKIE,
  REFRESH_TOKEN_COOKIE_PATH
} from '../constants.js';

export async function refreshHandler(req: FastifyRequest, reply: FastifyReply) {
  req.log.info(
    {
      event: 'auth_refresh_request',
      hasCookieHeader: Boolean(req.headers.cookie),
      hasRefreshTokenCookie: Boolean(req.cookies?.[REFRESH_TOKEN_COOKIE]),
      userAgent: req.headers['user-agent'],
      origin: req.headers.origin,
      referer: req.headers.referer
    },
    'auth_request'
  );

  await verifyJwtRequest(() => req.refreshJwtVerify());

  const { userId } = req.user;

  const accessToken = await reply.accessJwtSign({ userId });
  const secureCookies = process.env.NODE_ENV === 'production';

  req.log.info({
    event: 'auth_refresh_success',
    secureCookies,
    accessTokenCookiePath: ACCESS_TOKEN_COOKIE_PATH,
    refreshTokenCookiePath: REFRESH_TOKEN_COOKIE_PATH,
    accessTokenMaxAgeSeconds: ACCESS_TOKEN_MAX_AGE_SECONDS
  });

  const response = reply
    .clearCookie(ACCESS_TOKEN_COOKIE, { path: LEGACY_ACCESS_TOKEN_COOKIE_PATH })
    .setCookie(ACCESS_TOKEN_COOKIE, accessToken, {
      httpOnly: true,
      secure: secureCookies,
      sameSite: 'lax',
      path: ACCESS_TOKEN_COOKIE_PATH,
      maxAge: ACCESS_TOKEN_MAX_AGE_SECONDS
    });

  req.log.info(
    {
      event: 'auth_refresh_response',
      willSetCookieNames: [ACCESS_TOKEN_COOKIE],
      accessTokenCookiePath: ACCESS_TOKEN_COOKIE_PATH,
      refreshTokenCookiePath: REFRESH_TOKEN_COOKIE_PATH
    },
    'auth_request'
  );

  return response.send({ success: true });
}
