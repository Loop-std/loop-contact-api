import { describe, expect, it, vi } from 'vitest';
import worker, { type Env } from '../src/index';
import { decideRateLimit, RATE_LIMIT, RATE_WINDOW_MS } from '../src/rate-limit';
import { escapeHtml } from '../src/email';

const origin = 'http://localhost:3000';
const enquiry = {
	name: 'Alex Founder',
	email: 'alex@example.com',
	projectType: 'Web development',
	message: 'Please help us build a website.',
};

function limiter(results: Array<{ allowed: boolean; retryAfter?: number } | 'fail'>) {
	const keys: string[] = [];
	const binding = {
		idFromName(name: string) {
			keys.push(name);
			return name;
		},
		get() {
			return {
				fetch: async () => {
					const next = results.shift() ?? { allowed: true, retryAfter: 0 };
					if (next === 'fail') throw new Error('limiter down');
					return Response.json(next);
				},
			};
		},
	};
	return { binding, keys };
}

function testEnv(binding: ReturnType<typeof limiter>['binding'], overrides: Partial<Env> = {}): Env {
	return {
		RESEND_API_KEY: 're_test_key_not_a_real_secret',
		EMAIL_FROM: 'LOOP <hello@example.com>',
		EMAIL_TO: 'inbox@example.com',
		ALLOWED_ORIGINS: 'http://localhost:3000,https://kvmverse.dev',
		CONTACT_LIMITER: binding as unknown as Env['CONTACT_LIMITER'],
		...overrides,
	};
}

function post(body: unknown, requestOrigin: string | null = origin, headers: HeadersInit = {}) {
	return new Request('https://contact.example/api/contact', {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			...(requestOrigin ? { Origin: requestOrigin } : {}),
			'CF-Connecting-IP': '203.0.113.8',
			...headers,
		},
		body: typeof body === 'string' ? body : JSON.stringify(body),
	});
}

describe('contact rate limit decisions', () => {
	it('allows five calls in the window and blocks the sixth', () => {
		let stamps: number[] = [];
		for (let attempt = 0; attempt < RATE_LIMIT; attempt += 1) {
			const decision = decideRateLimit(stamps, 1_000 + attempt);
			expect(decision.allowed).toBe(true);
			stamps = decision.next;
		}
		const blocked = decideRateLimit(stamps, 2_000);
		expect(blocked.allowed).toBe(false);
		expect(blocked.retryAfter).toBeGreaterThan(0);
		const later = decideRateLimit(stamps, 1_000 + RATE_WINDOW_MS);
		expect(later.allowed).toBe(true);
	});
});

describe('POST /api/contact', () => {
	it('sends escaped HTML to the server-side recipient', async () => {
		const seen: Array<{ url: string; body: Record<string, unknown>; authorization: string | null }> = [];
		vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
			seen.push({
				url,
				body: JSON.parse(String(options.body)),
				authorization: new Headers(options.headers).get('Authorization'),
			});
			return Response.json({ id: 'email_123' });
		});
		const { binding } = limiter([{ allowed: true }]);
		const name = 'Alex <Founder> & "Team\'s"';
		const response = await worker.fetch(
			post({ ...enquiry, name, to: 'untrusted@example.com', fax: '' }),
			testEnv(binding),
			{} as ExecutionContext,
		);
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ success: true });
		expect(seen[0].url).toBe('https://api.resend.com/emails');
		expect(seen[0].authorization).toBe('Bearer re_test_key_not_a_real_secret');
		expect(seen[0].body.from).toBe('LOOP <hello@example.com>');
		expect(seen[0].body.to).toBe('inbox@example.com');
		expect(seen[0].body.reply_to).toBe(enquiry.email);
		expect(seen[0].body.subject).toBe('New Project Enquiry | LOOP');
		expect(String(seen[0].body.html)).toContain('Alex &lt;Founder&gt; &amp; &quot;Team&#39;s&quot;');
		expect(String(seen[0].body.html)).not.toMatch(/<Founder>|<img\b/i);
		expect(escapeHtml('<img src=x>')).toBe('&lt;img src=x&gt;');
		vi.unstubAllGlobals();
	});

	it('rejects invalid fields, control characters, and a populated honeypot before calling Resend', async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);
		const cases: Array<[unknown, RegExp]> = [
			[{}, /name/],
			[{ ...enquiry, email: 'invalid-email' }, /email address/],
			[{ ...enquiry, projectType: 'Other' }, /project type/],
			[{ ...enquiry, message: ' \n ' }, /message/],
			[{ ...enquiry, message: 'a'.repeat(5001) }, /message/],
			[{ ...enquiry, name: 'Ann\nLee' }, /line breaks/],
			[{ ...enquiry, name: 'Ann\rLee' }, /line breaks/],
			[{ ...enquiry, name: 'Ann\0Lee' }, /line breaks/],
			[{ ...enquiry, fax: 'spam' }, /could not be accepted/],
			[{ ...enquiry, fax: '   ' }, /could not be accepted/],
		];
		for (const [body, expected] of cases) {
			const { binding } = limiter([{ allowed: true }]);
			const response = await worker.fetch(post(body), testEnv(binding), {} as ExecutionContext);
			expect(response.status).toBe(400);
			expect(String((await response.json()).error)).toMatch(expected);
		}
		expect(fetchMock).not.toHaveBeenCalled();
		vi.unstubAllGlobals();
	});

	it('allows the configured production origin and blocks every other origin', async () => {
		vi.stubGlobal('fetch', async () => Response.json({ id: 'email_123' }));
		const { binding } = limiter([{ allowed: true }]);
		const allowed = await worker.fetch(post(enquiry, 'https://kvmverse.dev'), testEnv(binding), {} as ExecutionContext);
		expect(allowed.status).toBe(200);
		expect(allowed.headers.get('access-control-allow-origin')).toBe('https://kvmverse.dev');

		const { binding: blockedBinding } = limiter([{ allowed: true }]);
		const blocked = await worker.fetch(post(enquiry, 'https://evil.example'), testEnv(blockedBinding), {} as ExecutionContext);
		expect(blocked.status).toBe(403);
		expect(blocked.headers.get('access-control-allow-origin')).toBeNull();

		const preflight = await worker.fetch(
			new Request('https://contact.example/api/contact', {
				method: 'OPTIONS',
				headers: { Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'Content-Type' },
			}),
			testEnv(limiter([]).binding),
			{} as ExecutionContext,
		);
		expect(preflight.status).toBe(204);
		expect(preflight.headers.get('access-control-allow-methods')).toBe('POST');
		expect(preflight.headers.get('access-control-allow-headers')).toBe('Content-Type');
		vi.unstubAllGlobals();
	});

	it('limits repeated submissions for one Cloudflare client IP', async () => {
		const { binding, keys } = limiter([{ allowed: false, retryAfter: 90 }]);
		const response = await worker.fetch(post(enquiry), testEnv(binding), {} as ExecutionContext);
		expect(response.status).toBe(429);
		expect(response.headers.get('retry-after')).toBe('90');
		expect(keys).toEqual(['203.0.113.8']);
		expect(String((await response.json()).error)).toMatch(/Too many submissions/);
	});

	it('returns a safe error when Resend or the Worker configuration fails', async () => {
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.stubGlobal('fetch', async () => Response.json({ message: 'private resend details' }, { status: 403 }));
		const denied = await worker.fetch(post(enquiry), testEnv(limiter([{ allowed: true }]).binding), {} as ExecutionContext);
		expect(denied.status).toBe(502);
		expect(await denied.json()).toEqual({
			error: "We couldn't send your enquiry. Please try again or email us directly.",
		});

		const missing = await worker.fetch(
			post(enquiry),
			testEnv(limiter([{ allowed: true }]).binding, { RESEND_API_KEY: '' }),
			{} as ExecutionContext,
		);
		expect(missing.status).toBe(500);
		expect(JSON.stringify(await missing.json())).not.toContain('re_');
		error.mockRestore();
		vi.unstubAllGlobals();
	});

	it('rejects malformed, non-JSON, and oversized bodies', async () => {
		const { binding } = limiter([{ allowed: true }, { allowed: true }, { allowed: true }]);
		const env = testEnv(binding);
		const broken = await worker.fetch(post('{"name":'), env, {} as ExecutionContext);
		expect(broken.status).toBe(400);
		const plain = await worker.fetch(
			post('A message', origin, { 'Content-Type': 'text/plain' }),
			env,
			{} as ExecutionContext,
		);
		expect(plain.status).toBe(415);
		const huge = await worker.fetch(post({ message: 'a'.repeat(32 * 1024) }), env, {} as ExecutionContext);
		expect(huge.status).toBe(413);
	});
});
