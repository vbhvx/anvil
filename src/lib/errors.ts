export type ErrorCode =
  | 'UNAUTHENTICATED' | 'FORBIDDEN' | 'NOT_FOUND' | 'VALIDATION' | 'CONFLICT' | 'RATE_LIMITED' | 'LIMIT_EXCEEDED'
  | 'TOKEN_INVALID' | 'TOKEN_EXPIRED' | 'ACCOUNT_LOCKED' | 'EMAIL_NOT_VERIFIED' | 'OTP_REQUIRED'
  | 'ACCOUNT_DEACTIVATED' | 'PASSWORD_REQUIRED' | 'LEASE_LOST' | 'PAYLOAD_TOO_LARGE' | 'VERSION_CONFLICT'
  | 'INVALID_STATE' | 'INTERNAL'

const STATUS: Record<ErrorCode, number> = {
  UNAUTHENTICATED: 401, FORBIDDEN: 403, NOT_FOUND: 404, VALIDATION: 422, CONFLICT: 409, RATE_LIMITED: 429,
  LIMIT_EXCEEDED: 402, TOKEN_INVALID: 400, TOKEN_EXPIRED: 410, ACCOUNT_LOCKED: 423, EMAIL_NOT_VERIFIED: 403,
  OTP_REQUIRED: 401, ACCOUNT_DEACTIVATED: 403, PASSWORD_REQUIRED: 403, LEASE_LOST: 410, PAYLOAD_TOO_LARGE: 413,
  VERSION_CONFLICT: 409, INVALID_STATE: 409, INTERNAL: 500,
}

export class DomainError extends Error {
  readonly status: number
  constructor(readonly code: ErrorCode, message: string, readonly extra: Record<string, unknown> = {}) {
    super(message)
    this.name = 'DomainError'
    this.status = STATUS[code]
  }
}

export const isDomainError = (e: unknown): e is DomainError => e instanceof DomainError

/** RFC 9457 problem+json body. Unexpected errors expose only the request id. */
export function toProblem(e: unknown, requestId: string) {
  if (isDomainError(e)) {
    return {
      status: e.status,
      body: { type: `https://anvil.example/problems/${e.code.toLowerCase()}`, title: e.message, status: e.status, detail: e.message, code: e.code, request_id: requestId, ...e.extra },
    }
  }
  return { status: 500, body: { type: 'https://anvil.example/problems/internal', title: 'Internal error', status: 500, code: 'INTERNAL', request_id: requestId } }
}
