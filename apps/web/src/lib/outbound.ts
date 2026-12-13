/**
 * Calls this server makes to another service (Field Companion, Propalance)
 * with something worth protecting in them: a one-time code, a shared secret,
 * a signed body. Two rules hold for every one of them.
 *
 *   · The address is https. Plain http is allowed only for a service on this
 *     machine (localhost, 127.0.0.1, ::1), for local development.
 *   · No redirect is followed. A redirect would re-send the request somewhere
 *     the configuration never named, or turn a POST into a GET without its
 *     body; either way it is no answer, and the caller treats it as one.
 */

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * The configured address of a service, without a trailing slash, or null
 * when it is unset or not a safe address to send a code or secret to.
 */
export function serviceUrl(raw: string | undefined): string | null {
  const text = raw?.trim();
  if (!text) return null;
  try {
    const url = new URL(text);
    const local = LOCAL_HOSTS.has(url.hostname);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return null;
    if (url.username || url.password) return null;
    return text.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

/**
 * A redirect the fetch was told not to follow. Node answers with the 3xx
 * itself; a browser-style fetch answers with an opaque status 0.
 */
export function isRedirect(response: Response): boolean {
  return (
    response.type === 'opaqueredirect' ||
    response.status === 0 ||
    (response.status >= 300 && response.status < 400)
  );
}
