declare global {
  interface Window {
    turnstile?: {
      render(el: HTMLElement, o: Record<string, unknown>): string;
      reset(id?: string): void;
      remove(id?: string): void;
    };
  }
}

const SITE_KEY = import.meta.env.VITE_TURNSTILE_SITE_KEY ?? '1x00000000000000000000AA'; // тестовый ключ Cloudflare: всегда проходит
let scriptP: Promise<void> | null = null;

function loadScript(): Promise<void> {
  scriptP ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => { scriptP = null; reject(new Error('turnstile script')); };
    document.head.appendChild(s);
  });
  return scriptP;
}

/** Невидимая проверка: возвращает свежий одноразовый токен. При сбое — пустая строка (сервер откажет, клиент покажет повтор; Q-22). */
export async function getToken(): Promise<string> {
  try {
    await loadScript();
    const host = document.createElement('div');
    document.body.appendChild(host);
    return await new Promise<string>((resolve) => {
      const done = (t: string) => { window.turnstile?.remove(id); host.remove(); resolve(t); };
      const id = window.turnstile!.render(host, {
        sitekey: SITE_KEY,
        appearance: 'interaction-only',
        callback: (t: string) => done(t),
        'error-callback': () => done(''),
        'timeout-callback': () => done(''),
      });
      setTimeout(() => done(''), 15_000);
    });
  } catch {
    return '';
  }
}
