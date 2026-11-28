export const PROJECT_TYPES = [
	{ value: 'Web development', label: 'Website & Web Application Development' },
	{ value: 'Mobile app', label: 'Mobile App Development' },
	{ value: 'Full product build', label: 'End-to-End Product Development' },
	{ value: 'Design system', label: 'UI/UX Design & Design Systems' },
	{ value: 'Something else', label: 'Other Project Enquiry' },
] as const;

export const LIMITS = { name: 100, email: 254, message: 5000 } as const;

const EMAIL_PATTERN =
	/^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

export function readField(value: unknown): string {
	return typeof value === 'string' ? value.trim() : '';
}

export function isEmailAddress(value: string): boolean {
	return value.length <= LIMITS.email && !/[\u0000-\u001F\u007F]/.test(value) && EMAIL_PATTERN.test(value);
}

export function honeypotTripped(value: unknown): boolean {
	if (value == null) return false;
	if (typeof value !== 'string') return true;
	return value.length > 0;
}

export function validateEnquiry(enquiry: { name: string; email: string; projectType: string; message: string }): string | undefined {
	if (/[\r\n\0]/.test(enquiry.name)) return 'Enter a name without line breaks.';
	if (!enquiry.name || enquiry.name.length > LIMITS.name) return `Enter a name of up to ${LIMITS.name} characters.`;
	if (!isEmailAddress(enquiry.email)) return 'Enter a valid email address.';
	if (!enquiry.projectType) return 'Select a project type from the list.';
	const message = enquiry.message.trim();
	if (!message || message.length > LIMITS.message || message.includes('\0')) {
		return `Enter a message of up to ${LIMITS.message} characters.`;
	}
}

export function senderAddress(value: string): string {
	const displayName = value.match(/<([^<>]+)>\s*$/);
	return (displayName ? displayName[1] : value).trim();
}
