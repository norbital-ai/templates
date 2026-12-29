// Pure zero-runtime-dep structured bilingual note encoding, deduplication, and decoding service.
import type { MessageKey } from '@norbital-ai/fuselage';

export const NOTE_KEYS = {
	'notes.advice_rate_differs': true,
	'notes.advice_interest_differs': true,
	'notes.form_filled': true,
	'notes.form_po_differs': true,
	'notes.form_currency_differs': true,
	'notes.form_facility_differs': true,
	'notes.form_proforma_total': true,
	'notes.form_proforma_currency': true,
	'notes.proposal_no_pair': true,
	'notes.fx_scheduled_date': true
} as const satisfies Partial<Record<MessageKey, true>>;

export type NoteKey = keyof typeof NOTE_KEYS;

export function encodeNote(key: NoteKey, values?: Readonly<Record<string, string>>): string {
	return values === undefined || Object.keys(values).length === 0
		? key
		: `${key}|${JSON.stringify(values)}`;
}

export function appendNote(existing: string | null | undefined, next: string): string {
	const lines = (existing ?? '')
		.split('\n')
		.map((line) => line.trim())
		.filter((line) => line.length > 0);
	if (!lines.includes(next)) lines.push(next);
	return lines.join('\n');
}

const isNoteKey = (value: string): value is NoteKey => Object.hasOwn(NOTE_KEYS, value);

function parseStringRecord(raw: string): Record<string, string> | null {
	try {
		const parsed: unknown = JSON.parse(raw);
		if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
		const out: Record<string, string> = {};
		for (const [k, v] of Object.entries(parsed)) {
			if (typeof v !== 'string') return null;
			out[k] = v;
		}
		return out;
	} catch {
		return null;
	}
}

export function decodeNotes(
	raw: string | null | undefined,
	t: (key: MessageKey, values?: Readonly<Record<string, string | number>>) => string
): string[] {
	if (raw == null || raw.trim() === '') return [];
	return raw
		.split('\n')
		.map((line) => line.trim())
		.filter((line) => line.length > 0)
		.map((line) => {
			const sep = line.indexOf('|');
			const key = sep < 0 ? line : line.slice(0, sep);
			if (!isNoteKey(key)) return line;
			if (sep < 0) return t(key);
			const parsed = parseStringRecord(line.slice(sep + 1));
			return parsed !== null ? t(key, parsed) : line;
		});
}
