/** Strip C0/C1 terminal controls and bound provider text before displaying it. */
export function sanitizeProviderText(raw: string, maxLength = 200): string {
  return raw.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').slice(0, maxLength)
}

function escapeHtml(s: string): string {
  const map: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
  return s.replace(/[&<>"']/g, c => map[c] ?? c)
}

/** Both callback servers display the same provider error in the browser and terminal. */
export function oauthCallbackFailure(raw: string | null): { html: string; error: Error } {
  const message = sanitizeProviderText(raw ?? 'unknown')
  return {
    html: `<h1>Authorization failed: ${escapeHtml(message)}</h1>`,
    error: new Error(`OAuth error: ${message}`),
  }
}
