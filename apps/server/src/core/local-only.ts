import type { FastifyInstance } from 'fastify';
import { HttpError } from './errors.ts';

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

function hostnameOf(value: string): string | null {
  try {
    return new URL(value).hostname;
  } catch {
    return null;
  }
}

/**
 * 비밀번호가 없는 대신 이 PC의 화면에서 온 요청만 받는다.
 * Host 검사는 DNS 리바인딩을, Origin 검사는 다른 웹사이트가 API를 호출하는 것을 막는다.
 */
export function registerLocalOnly(app: FastifyInstance): void {
  app.addHook('onRequest', async (request) => {
    const host = hostnameOf(`http://${request.headers.host ?? ''}`);
    if (!host || !LOCAL_HOSTS.has(host)) throw new HttpError(403, '허용되지 않은 호스트입니다.');

    const { origin } = request.headers;
    if (origin !== undefined) {
      const originHost = hostnameOf(origin);
      if (!originHost || !LOCAL_HOSTS.has(originHost)) throw new HttpError(403, '허용되지 않은 출처입니다.');
    }
    const site = request.headers['sec-fetch-site'];
    if (site === 'cross-site' && request.url.startsWith('/api/')) throw new HttpError(403, '허용되지 않은 출처입니다.');
  });
}
