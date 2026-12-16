import AuthClientEventRequest from '#s/AuthClientEventRequest.js';
import LoginRequest from '#s/LoginRequest.js';
import SuccessResponse from '#s/SuccessResponse.js';
import UnauthorizedError from '#s/UnauthorizedError.js';
import UserInfo from '#s/UserInfo.js';
import type { FastifyApp } from '#src/app-init.js';

import { createClientEventHandler } from './handlers/client-event.handler.js';
import { devLoginHandler } from './handlers/dev-login.handler.js';
import { loginHandler } from './handlers/login.handler.js';
import { logoutHandler } from './handlers/logout.handler.js';
import { meHandler } from './handlers/me.handler.js';
import { refreshHandler } from './handlers/refresh.handler.js';
import { installAuthDiagnosticsHooks } from './auth-diagnostics-plugin.js';
import { isAuthDiagnosticsEnabled } from './auth-diagnostics-settings.js';

export default async function authRoutes(app: FastifyApp) {
  const enabled = isAuthDiagnosticsEnabled();
  installAuthDiagnosticsHooks(app, enabled);

  if (process.env.NODE_ENV !== 'production') {
    app.get('/dev-login', devLoginHandler);
  }

  app.post(
    '/client-event',
    {
      schema: {
        body: AuthClientEventRequest,
        response: { 200: SuccessResponse }
      },
      bodyLimit: 32 * 1024
    },
    createClientEventHandler(enabled)
  );

  app.post(
    '/login',
    {
      schema: {
        body: LoginRequest,
        response: {
          200: SuccessResponse,
          401: UnauthorizedError
        }
      }
    },
    loginHandler
  );

  app.post(
    '/refresh',
    {
      schema: {
        response: { 200: SuccessResponse, 401: UnauthorizedError }
      }
    },
    refreshHandler
  );

  app.get(
    '/me',
    {
      preHandler: [app.authenticate],
      schema: {
        response: { 200: UserInfo, 401: UnauthorizedError }
      }
    },
    meHandler
  );

  app.post(
    '/logout',
    {
      preHandler: [app.authenticate]
    },
    logoutHandler
  );
}
