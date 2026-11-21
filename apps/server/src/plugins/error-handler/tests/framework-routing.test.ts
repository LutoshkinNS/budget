import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, expect, it, vi } from 'vitest';

import ValidationError from '#s/ValidationError.js';
import appInit from '#src/app-init.js';

import { ERROR_HANDLER } from '../constants.js';

const ROUTE = '/api/v1/framework-routing/:value';
const SENTINEL = 'private-framework-routing-path';
const MALFORMED_COMPONENTS = ['%zz', '%C3%28'] as const;
const TEST_ENVIRONMENT = {
  DATABASE_URL: 'file:framework-routing-unused.db',
  PORT: '3000',
  JWT_SECRET: 'framework-routing-isolated-secret',
  FRONTEND_URL: 'http://127.0.0.1:3001',
  NODE_ENV: 'test',
  TELEGRAM_BOT_TOKEN: 'framework-routing-test-token'
} as const;

afterEach(() => {
  vi.unstubAllEnvs();
});

it.each(MALFORMED_COMPONENTS)(
  'returns the generated safe400 through production appInit for malformed URL %s',
  async (component) => {
    for (const [key, value] of Object.entries(TEST_ENVIRONMENT)) {
      vi.stubEnv(key, value);
    }
    const app = await appInit();
    try {
      app.get(ROUTE, async () => ({ success: true }));
      const response = await app.inject(
        `/api/v1/framework-routing/${SENTINEL}-${component}`
      );
      expect(response.statusCode).toBe(
        ValidationError.properties.statusCode.default
      );
      expect(response.json()).toEqual({
        statusCode: ValidationError.properties.statusCode.default,
        message: ValidationError.properties.message.default
      });
      expect(response.body).not.toContain(SENTINEL);
    } finally {
      await app.close();
      await app.prisma.$disconnect();
    }
  }
);

it('keeps the malformed routing path out of all production logs', () => {
  const serverRoot = resolve(
    dirname(fileURLToPath(import.meta.url)),
    '../../../..'
  );
  const script = `
    import appInit from './src/app-init.ts';
    const app = await appInit();
    try {
      app.get(${JSON.stringify(ROUTE)}, async () => ({ success: true }));
      for (const component of ${JSON.stringify(MALFORMED_COMPONENTS)}) {
        await app.inject('/api/v1/framework-routing/' + ${JSON.stringify(SENTINEL)} + '-' + component);
      }
    } finally {
      await app.close();
      await app.prisma.$disconnect();
    }
  `;
  const output = execFileSync(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '-e', script],
    {
      cwd: serverRoot,
      encoding: 'utf8',
      timeout: 15_000,
      windowsHide: true,
      env: { ...process.env, ...TEST_ENVIRONMENT }
    }
  );
  expect(output).toContain(ERROR_HANDLER.logMessage.requestError);
  expect(output).not.toContain(SENTINEL);
});
