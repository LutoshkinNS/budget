import type { FastifyRequest } from 'fastify';

import type { FastifyApp } from '#src/app-init.js';

import { REFRESH_TOKEN_COOKIE } from '../constants.js';
import { getUserInfo } from '../repositories/user.repository.js';

export async function meHandler(this: FastifyApp, req: FastifyRequest) {
  req.log.info(
    {
      event: 'auth_me_request',
      hasCookieHeader: Boolean(req.headers.cookie),
      hasRefreshTokenCookie: Boolean(req.cookies?.[REFRESH_TOKEN_COOKIE]),
      userAgent: req.headers['user-agent'],
      origin: req.headers.origin,
      referer: req.headers.referer
    },
    'auth_request'
  );

  return getUserInfo(this.prisma, req.user.userId);
}
