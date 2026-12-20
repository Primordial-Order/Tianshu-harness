import { isSafeFileName } from '../utils/safe-path.js'

/** A provider or MCP server ID must be a single portable filename stem. */
export function isValidProviderId(value: unknown): value is string {
  return typeof value === 'string'
    && isSafeFileName(value)
    && /^[A-Za-z0-9._-]+$/.test(value)
}
