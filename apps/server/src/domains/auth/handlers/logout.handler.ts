import type { FastifyReply, FastifyRequest } from 'fastify';

import {
  ACCESS_TOKEN_COOKIE,
  ACCESS_TOKEN_COOKIE_PATH,
  LEGACY_ACCESS_TOKEN_COOKIE_PATH,
  REFRESH_TOKEN_COOKIE,
  REFRESH_TOKEN_COOKIE_PATH
} from '../constants.js';

export async function logoutHandler(_req: FastifyRequest, reply: FastifyReply) {
  return reply
    .clearCookie(ACCESS_TOKEN_COOKIE, { path: LEGACY_ACCESS_TOKEN_COOKIE_PATH })
    .clearCookie(ACCESS_TOKEN_COOKIE, { path: ACCESS_TOKEN_COOKIE_PATH })
    .clearCookie(REFRESH_TOKEN_COOKIE, { path: REFRESH_TOKEN_COOKIE_PATH })
    .send({ success: true });
}
