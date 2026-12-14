/**
 * The address people open this server at, for links agents put in chat. `PUBLIC_URL` when it is one; when it is a
 * loopback address (a native install's default) and the server is also opened at another address
 * (`EXTRA_TRUSTED_ORIGINS`, e.g. its tailnet name), that one: a 127.0.0.1 link opens for nobody but this machine.
 */
export const isLoopbackUrl = (url: string) => {
  try {
    const host = new URL(url).hostname;
    return host === "localhost" || host === "::1" || host === "[::1]" || /^127\./.test(host);
  } catch {
    return false;
  }
};

export function peopleUrl(config: { PUBLIC_URL: string; EXTRA_TRUSTED_ORIGINS?: string[] }) {
  if (!isLoopbackUrl(config.PUBLIC_URL)) return config.PUBLIC_URL;
  const other = (config.EXTRA_TRUSTED_ORIGINS ?? []).find((o) => /^https?:\/\//.test(o) && !isLoopbackUrl(o));
  return other ?? config.PUBLIC_URL;
}
