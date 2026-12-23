export type ChallengeVerifier = (token: string, remoteIp?: string) => Promise<boolean>;

/** Cloudflare Turnstile siteverify. Для разработки подойдут тестовые секреты Cloudflare. */
export function turnstileVerifier(secret: string, fetchFn: typeof fetch = fetch): ChallengeVerifier {
  return async (token, remoteIp) => {
    const body = new URLSearchParams({ secret, response: token });
    if (remoteIp) body.set('remoteip', remoteIp);
    try {
      const r = await fetchFn('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body });
      const j = (await r.json()) as { success?: boolean };
      return j.success === true;
    } catch {
      return false; // при недоступности проверки закрываемся; запасной путь — Q-22
    }
  };
}
