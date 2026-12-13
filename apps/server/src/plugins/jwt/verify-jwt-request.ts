import { TokenError } from 'fast-jwt';

import UnauthorizedError from '#s/UnauthorizedError.js';

import { readHttpStatus } from '../error-handler/http-error-status.js';

export async function verifyJwtRequest<Result>(
  verify: () => Promise<Result>
): Promise<Result> {
  try {
    return await verify();
  } catch (error) {
    if (error instanceof TokenError) {
      jwtFailureReasons.set(error, classifyTokenError(error));
    } else if (isFastifyJwtError(error)) {
      jwtFailureReasons.set(error, classifyFastifyJwtError(error.code));
    }
    if (!(error instanceof TokenError) || readHttpStatus(error) !== undefined) {
      throw error;
    }

    throw createUnauthorizedError(getJwtFailureReason(error) ?? 'unclassified');
  }
}

const jwtFailureReasons = new WeakMap<Error, JwtFailureReason>();

export type JwtFailureReason = 'expired' | 'invalid' | 'unclassified';

const FASTIFY_JWT_ERROR_CODES = {
  expired: 'FST_JWT_AUTHORIZATION_TOKEN_EXPIRED',
  invalid: 'FST_JWT_AUTHORIZATION_TOKEN_INVALID'
} as const;

type FastifyJwtError = Error & { code: string };

function isFastifyJwtError(error: unknown): error is FastifyJwtError {
  return error instanceof Error && 'code' in error && typeof error.code === 'string';
}

function classifyFastifyJwtError(code: string): JwtFailureReason {
  if (code === FASTIFY_JWT_ERROR_CODES.expired) return 'expired';
  if (code === FASTIFY_JWT_ERROR_CODES.invalid) return 'invalid';
  return 'unclassified';
}

export function getJwtFailureReason(error: Error): JwtFailureReason | undefined {
  return jwtFailureReasons.get(error);
}

function classifyTokenError(error: InstanceType<typeof TokenError>): JwtFailureReason {
  if (error.code === TokenError.codes.expired) return 'expired';
  if (
    error.code === TokenError.codes.invalidSignature ||
    error.code === TokenError.codes.malformed ||
    error.code === TokenError.codes.invalidType ||
    error.code === TokenError.codes.invalidPayload ||
    error.code === TokenError.codes.inactive ||
    error.code === TokenError.codes.missingSignature
  ) {
    return 'invalid';
  }
  return 'unclassified';
}

function createUnauthorizedError(reason: JwtFailureReason): Error {
  const error = new Error('JWT verification failed.');
  const statusCode = UnauthorizedError.properties.statusCode.default;

  Object.defineProperty(error, 'statusCode', {
    configurable: false,
    enumerable: true,
    value: statusCode,
    writable: false
  });
  jwtFailureReasons.set(error, reason);

  return error;
}
