import type { ApiErrorBody, ApiErrorCode } from '../domain/api.ts'

/** An error answer: only codes from the contract (domain/api.ts). */
export const fail = (error: ApiErrorCode, more?: Omit<ApiErrorBody, 'error'>): ApiErrorBody => ({ error, ...more })
