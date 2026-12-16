import type { FastifyReply, FastifyRequest } from 'fastify';

import type { FastifyApp } from '#src/app-init.js';

import {
  ACCESS_TOKEN_COOKIE,
  ACCESS_TOKEN_COOKIE_PATH,
  ACCESS_TOKEN_MAX_AGE_SECONDS,
  LEGACY_ACCESS_TOKEN_COOKIE_PATH,
  REFRESH_TOKEN_COOKIE,
  REFRESH_TOKEN_COOKIE_PATH,
  REFRESH_TOKEN_MAX_AGE_SECONDS
} from '../constants.js';
import { findOrCreateUser } from '../repositories/user.repository.js';

const DEV_USER_ID = BigInt(1);

export async function devLoginHandler(
  this: FastifyApp,
  _req: FastifyRequest,
  reply: FastifyReply
) {
  const user = await findOrCreateUser(this.prisma, DEV_USER_ID);
  const userId = Number(user.id);
  const accessToken = await reply.accessJwtSign({ userId });
  const refreshToken = await reply.refreshJwtSign({
    userId,
    type: 'refresh'
  });

  return reply
    .clearCookie(ACCESS_TOKEN_COOKIE, { path: LEGACY_ACCESS_TOKEN_COOKIE_PATH })
    .setCookie(ACCESS_TOKEN_COOKIE, accessToken, {
      httpOnly: true,
      secure: false,
      sameSite: 'lax',
      path: ACCESS_TOKEN_COOKIE_PATH,
      maxAge: ACCESS_TOKEN_MAX_AGE_SECONDS
    })
    .setCookie(REFRESH_TOKEN_COOKIE, refreshToken, {
      httpOnly: true,
      secure: false,
      sameSite: 'lax',
      path: REFRESH_TOKEN_COOKIE_PATH,
      maxAge: REFRESH_TOKEN_MAX_AGE_SECONDS
    })
    .send({ success: true });
}
