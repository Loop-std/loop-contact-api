import { renderContactEmail } from './email';
import { decideRateLimit } from './rate-limit';
import { honeypotTripped, isEmailAddress, PROJECT_TYPES, readField, senderAddress, validateEnquiry } from './validate';

const MAX_BODY_BYTES = 32 * 1024;
const SUBJECT = 'New Project Enquiry | LOOP';

export interface Env {
	RESEND_API_KEY: string;
	EMAIL_FROM: string;
	EMAIL_TO: string;
	ALLOWED_ORIGINS: string;
	CONTACT_LIMITER: DurableObjectNamespace;
}

export class ContactRateLimiter {
	constructor(
		private readonly state: DurableObjectState,
		_env: Env,
	) {}

	async fetch(request: Request): Promise<Response> {
		const body = (await request.json()) as { key?: string };
		const key = body.key || 'unknown';
		const stored = (await this.state.storage.get<number[]>(key)) ?? [];
		const decision = decideRateLimit(stored, Date.now());
		await this.state.storage.put(key, decision.next);
		return Response.json({ allowed: decision.allowed, retryAfter: decision.retryAfter });
	}
}

export default {
	async fetch(request, env): Promise<Response> {
		const url = new URL(request.url);
		if (url.pathname !== '/api/contact') return json({ error: 'Not found.' }, 404);

		const origin = request.headers.get('Origin');
		const allowed = allowedOrigin(origin, env.ALLOWED_ORIGINS);
		if (request.method === 'OPTIONS') return preflight(origin, allowed);
		if (request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405, corsHeaders(origin, allowed));
		if (!allowed || !origin) return json({ error: 'This origin cannot submit enquiries.' }, 403);

		const limited = await consumeRateLimit(request, env);
		if (limited.failed) return json({ error: 'Something went wrong. Please try again.' }, 500, corsHeaders(origin, true));
		if (!limited.allowed) {
			return json({ error: 'Too many submissions. Please wait and try again.' }, 429, {
				...corsHeaders(origin, true),
				'Retry-After': String(limited.retryAfter),
			});
		}

		const parsed = await readJson(request);
		if (!parsed.ok) return json({ error: parsed.error }, parsed.status, corsHeaders(origin, true));

		const body = parsed.body;
		if (honeypotTripped(body.fax)) return json({ error: 'The enquiry could not be accepted.' }, 400, corsHeaders(origin, true));

		const projectType = PROJECT_TYPES.find(({ value }) => value === readField(body.projectType));
		const enquiry = {
			name: readField(body.name),
			email: readField(body.email),
			projectType: projectType?.label ?? '',
			message: typeof body.message === 'string' ? body.message : '',
		};
		const validationError = validateEnquiry(enquiry);
		if (validationError) return json({ error: validationError }, 400, corsHeaders(origin, true));

		const configError = mailConfigError(env);
		if (configError) {
			console.error(configError);
			return json({ error: 'Something went wrong. Please try again.' }, 500, corsHeaders(origin, true));
		}

		const delivered = await sendEnquiry(env, { ...enquiry, submittedAt: new Date().toISOString() });
		if (!delivered) {
			console.error('Contact email delivery failed.');
			return json(
				{ error: "We couldn't send your enquiry. Please try again or email us directly." },
				502,
				corsHeaders(origin, true),
			);
		}
		return json({ success: true }, 200, corsHeaders(origin, true));
	},
} satisfies ExportedHandler<Env>;

function allowedOrigin(origin: string | null, configured: string | undefined): boolean {
	if (!origin) return false;
	const allowed = new Set(
		(configured ?? '')
			.split(',')
			.map((value) => value.trim())
			.filter(Boolean),
	);
	return allowed.has(origin);
}

function mailConfigError(env: Env): string | null {
	if (!env.RESEND_API_KEY?.trim()) return 'Set the RESEND_API_KEY Worker secret.';
	if (!isEmailAddress(senderAddress(env.EMAIL_FROM ?? ''))) {
		return 'Set EMAIL_FROM to a sender address that is verified in Resend.';
	}
	if (!isEmailAddress(env.EMAIL_TO ?? '')) return 'Set EMAIL_TO to the inbox that should receive enquiries.';
	return null;
}

async function consumeRateLimit(request: Request, env: Env): Promise<{ allowed: boolean; retryAfter: number; failed?: boolean }> {
	const key = request.headers.get('CF-Connecting-IP')?.trim() || 'unknown';
	try {
		const id = env.CONTACT_LIMITER.idFromName(key);
		const response = await env.CONTACT_LIMITER.get(id).fetch('https://limiter.internal/', {
			method: 'POST',
			body: JSON.stringify({ key: 'contact' }),
		});
		if (!response.ok) return { allowed: false, retryAfter: 60, failed: true };
		const result = (await response.json()) as { allowed?: boolean; retryAfter?: number };
		return { allowed: result.allowed === true, retryAfter: result.retryAfter || 60 };
	} catch (error) {
		console.error('Contact rate limiter failed.', error instanceof Error ? error.name : 'Error');
		return { allowed: false, retryAfter: 60, failed: true };
	}
}

async function readJson(
	request: Request,
): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; error: string; status: number }> {
	const encoding = request.headers.get('Content-Encoding');
	if (encoding && encoding.toLowerCase() !== 'identity') {
		return { ok: false, error: 'Send the enquiry as uncompressed UTF-8 JSON.', status: 415 };
	}
	const contentType = request.headers.get('Content-Type') ?? '';
	if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(contentType)) {
		return { ok: false, error: 'Send the enquiry as JSON.', status: 415 };
	}
	const declared = Number(request.headers.get('Content-Length'));
	if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return { ok: false, error: 'The enquiry is too large.', status: 413 };

	const bytes = await readLimited(request, MAX_BODY_BYTES);
	if (bytes.tooLarge) return { ok: false, error: 'The enquiry is too large.', status: 413 };
	try {
		const parsed = JSON.parse(bytes.text) as unknown;
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			return { ok: false, error: 'The enquiry request contains invalid JSON.', status: 400 };
		}
		return { ok: true, body: parsed as Record<string, unknown> };
	} catch {
		return { ok: false, error: 'The enquiry request contains invalid JSON.', status: 400 };
	}
}

async function readLimited(request: Request, limit: number): Promise<{ text: string; tooLarge: boolean }> {
	if (!request.body) return { text: '', tooLarge: false };
	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	while (true) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.byteLength;
		if (total > limit) {
			await reader.cancel();
			return { text: '', tooLarge: true };
		}
		chunks.push(value);
	}
	const combined = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		combined.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return { text: new TextDecoder().decode(combined), tooLarge: false };
}

async function sendEnquiry(env: Env, enquiry: { name: string; email: string; projectType: string; message: string; submittedAt: string }): Promise<boolean> {
	const { html, text } = renderContactEmail(enquiry);
	try {
		const response = await fetch('https://api.resend.com/emails', {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${env.RESEND_API_KEY}`,
				'Content-Type': 'application/json',
			},
			body: JSON.stringify({
				from: env.EMAIL_FROM,
				to: env.EMAIL_TO,
				reply_to: enquiry.email,
				subject: SUBJECT,
				html,
				text,
			}),
			signal: AbortSignal.timeout(30_000),
		});
		if (!response.ok) return false;
		const result = (await response.json()) as { id?: string };
		return typeof result.id === 'string' && result.id.length > 0;
	} catch {
		return false;
	}
}

function preflight(origin: string | null, allowed: boolean): Response {
	if (!allowed || !origin) return json({ error: 'This origin cannot submit enquiries.' }, 403);
	return new Response(null, {
		status: 204,
		headers: {
			...securityHeaders(),
			...corsHeaders(origin, true),
			'Access-Control-Allow-Methods': 'POST',
			'Access-Control-Allow-Headers': 'Content-Type',
		},
	});
}

function corsHeaders(origin: string | null, allowed: boolean): Record<string, string> {
	return allowed && origin ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : { Vary: 'Origin' };
}

function securityHeaders(): Record<string, string> {
	return {
		'X-Content-Type-Options': 'nosniff',
		'Referrer-Policy': 'strict-origin-when-cross-origin',
		'X-Frame-Options': 'DENY',
		'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
	};
}

function json(body: Record<string, unknown>, status: number, extra: Record<string, string> = {}): Response {
	return Response.json(body, { status, headers: { ...securityHeaders(), ...extra } });
}
