import { AGENTS_API_URL, AGENTS_PASSWORD } from './environment.js';

export interface ApiResponse {
  status: number;
  body: unknown;
}

/**
 * HTTP client of ONE person (one session cookie). The agent never sees the
 * password: the session is opened in code before the agent starts.
 */
export class CreditFlowApi {
  private constructor(
    readonly email: string,
    private readonly cookie: string,
  ) {}

  static async signIn(email: string): Promise<CreditFlowApi> {
    const res = await fetch(`${AGENTS_API_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ email, password: AGENTS_PASSWORD }),
    });
    if (!res.ok) throw new Error(`Login de ${email} falhou (HTTP ${res.status}).`);
    const cookie = res.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');
    return new CreditFlowApi(email, cookie);
  }

  async request(method: string, path: string, body?: unknown): Promise<ApiResponse> {
    const headers: Record<string, string> = { Cookie: this.cookie, Accept: 'application/json' };
    if (method !== 'GET') headers['X-Requested-With'] = 'XMLHttpRequest';
    let payload: BodyInit | undefined;
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(`${AGENTS_API_URL}${path}`, { method, headers, body: payload });
    const type = res.headers.get('content-type') ?? '';
    const parsed = res.status === 204 ? null : type.includes('json') ? await res.json() : null;
    return { status: res.status, body: parsed };
  }

  get = (path: string) => this.request('GET', path);
  post = (path: string, body: unknown = {}) => this.request('POST', path, body);
  patch = (path: string, body: unknown) => this.request('PATCH', path, body);
  put = (path: string, body: unknown) => this.request('PUT', path, body);

  upload(applicationId: string, type: string, fileName: string, bytes: Buffer) {
    const form = new FormData();
    form.set('type', type);
    form.set('file', new Blob([new Uint8Array(bytes)], { type: 'application/pdf' }), fileName);
    return this.request('POST', `/applications/${applicationId}/documents`, form);
  }
}

/** What the model sees for a tool call: status + JSON (errors included, so it can adapt). */
export function describe(r: ApiResponse): string {
  return `HTTP ${r.status}\n${JSON.stringify(r.body, null, 1)}`;
}
