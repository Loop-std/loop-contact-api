export const RATE_LIMIT = 5;
export const RATE_WINDOW_MS = 15 * 60 * 1000;

export function decideRateLimit(timestamps: number[], now: number): { allowed: boolean; next: number[]; retryAfter: number } {
	const recent = timestamps.filter((timestamp) => now - timestamp < RATE_WINDOW_MS).slice(-RATE_LIMIT);
	if (recent.length >= RATE_LIMIT) {
		const retryAfter = Math.max(1, Math.ceil((recent[0] + RATE_WINDOW_MS - now) / 1000));
		return { allowed: false, next: recent, retryAfter };
	}
	return { allowed: true, next: [...recent, now], retryAfter: 0 };
}
