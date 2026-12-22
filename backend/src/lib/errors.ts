/**
 * Typed application errors. Every error a client can see has a stable code, an HTTP
 * status and a safe message. Internal details never leave the server.
 */
export const ERROR_STATUS = {
  VALIDATION_ERROR: 400,
  UNAUTHENTICATED: 401,
  TOKEN_EXPIRED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  /** Admin tried an order status change the lifecycle doesn't allow. */
  INVALID_TRANSITION: 409,
  EMAIL_TAKEN: 409,
  RATE_LIMITED: 429,
  // Commerce / guardrail errors are 422: the request is well-formed but violates a rule.
  RESTAURANT_CLOSED: 422,
  DISH_UNAVAILABLE: 422,
  RESTAURANT_NOT_DELIVERABLE: 422,
  CART_EMPTY: 422,
  CART_RESTAURANT_CONFLICT: 409,
  QUANTITY_LIMIT: 422,
  ALLERGEN_VIOLATION: 422,
  ALLERGEN_INFO_MISSING: 422,
  DIET_VIOLATION: 422,
  BUDGET_EXCEEDED: 422,
  DIET_RELAXATION_REJECTED: 422,
  CONFIRMATION_REQUIRED: 422,
  CONFIRMATION_INVALID: 422,
  CONFIRMATION_EXPIRED: 422,
  CONFIRMATION_USED: 409,
  CART_CHANGED: 409,
  HIGH_VALUE_CONFIRMATION_REQUIRED: 422,
  ILLEGAL_TRANSITION: 409,
  NOT_CANCELLABLE: 409,
  ORDER_ACTIVE: 409,
  /** Web checkout: the total the customer saw differs from the confirmed total. */
  PRICE_MISMATCH: 409,
  /** Demo payment simulated as failed; nothing was stored. */
  PAYMENT_SIMULATED_FAILED: 402,
  INTERNAL: 500,
  SERVICE_UNAVAILABLE: 503,
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details?: unknown;

  constructor(code: ErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = ERROR_STATUS[code];
    this.details = details;
  }
}

export const isAppError = (e: unknown): e is AppError => e instanceof AppError;
