import { Option, Schema } from 'effect';
import { isArray } from 'effect/Array';
import * as Predicate from 'effect/Predicate';
import { id_of, type FileRef } from '@norbital-ai/fuselage';

export const READABLE_MIME = /^(application\/pdf|image\/|text\/)/;
export const POD_PHOTO_MIME = /^(image\/|application\/pdf$)/;
export const MAX_SINGLE_MODE_FILES = 16;
const MAX_SNIPPET_LEN = 140;

const TRIVIAL_CHATTER =
	/^(?:ok|okay|k|kk|thanks|thank you|thx|ty|roger|copy|copy that|noted|yes|no|yep|nope|sure|got it|will do|received|👍+|👌+|🙏+)[.!?\s]*$/i;

export function isTrivialChatter(text: string, readableFileCount: number): boolean {
	if (readableFileCount > 0) return false;
	const cleaned = text.replace(/\s+/g, ' ').trim();
	if (cleaned === '') return true;
	return TRIVIAL_CHATTER.test(cleaned);
}

export function filterPodPhotoFiles(files: readonly FileRef[]): readonly FileRef[] {
	return files.filter((f) => POD_PHOTO_MIME.test(f.mime));
}

export function appendPodPhotos(
	existing: readonly FileRef[] | null | undefined,
	added: readonly FileRef[]
): readonly FileRef[] {
	const seen = new Set<string>();
	const merged: FileRef[] = [];
	for (const file of [...(existing ?? []), ...added]) {
		if (seen.has(file.id)) continue;
		seen.add(file.id);
		merged.push(file);
	}
	return merged;
}

export function messageSnippet(text: string, attachmentCount: number): string {
	const cleaned = text.replace(/\s+/g, ' ').trim();
	if (cleaned !== '') {
		return cleaned.length > MAX_SNIPPET_LEN ? `${cleaned.slice(0, MAX_SNIPPET_LEN - 1)}…` : cleaned;
	}
	if (attachmentCount === 1) return '[1 attachment]';
	return attachmentCount > 1 ? `[${attachmentCount} attachments]` : '[empty message]';
}

export function senderLabelOf(
	msg: { readonly sender_name: string | null; readonly sender: string | null },
	senderDriver: { readonly full_name: string } | undefined
): string {
	if (senderDriver) return senderDriver.full_name;
	if (msg.sender_name && msg.sender_name.trim() !== '') return msg.sender_name.trim();
	if (msg.sender && msg.sender.trim() !== '') return msg.sender.trim();
	return 'unknown sender';
}

const FileInputSchema = Schema.Struct({
	id: id_of('sys_file'),
	name: Schema.optional(Schema.String),
	mime: Schema.optional(Schema.String),
	size: Schema.optional(Schema.Number),
	message: Schema.optional(Schema.String)
});

const FileRefSchema = Schema.declare(
	(u: unknown): u is FileRef =>
		Predicate.isObject(u) &&
		!isArray(u) &&
		Predicate.isString(u['id']) &&
		Predicate.isString(u['name']) &&
		Predicate.isString(u['mime']),
	{ identifier: 'FileRef', expected: 'a stored FileRef handle' }
);

export function extractMessageFiles(inputs: unknown, messageId: string): readonly FileRef[] {
	if (!isArray(inputs)) return [];
	const out: FileRef[] = [];
	for (const raw of inputs) {
		const decoded = Option.getOrNull(Schema.decodeUnknownOption(FileInputSchema)(raw));
		if (!decoded || decoded.message !== messageId) continue;
		const ref = Option.getOrNull(
			Schema.decodeUnknownOption(FileRefSchema)({
				id: decoded.id,
				name: decoded.name ?? 'attachment',
				mime: decoded.mime ?? 'application/octet-stream'
			})
		);
		if (ref !== null) out.push(ref);
	}
	return out;
}

export function readEmailSubject(email: unknown): string | null {
	if (!Predicate.isObject(email) || isArray(email)) return null;
	const subj = email['subject'];
	return Predicate.isString(subj) && subj.trim() !== '' ? subj.trim() : null;
}

export const caseVariants = (keys: readonly (string | null | undefined)[]): readonly string[] => [
	...new Set(
		keys.flatMap((k) => {
			const trimmed = k?.trim() ?? '';
			return trimmed === '' ? [] : [trimmed, trimmed.toUpperCase(), trimmed.toLowerCase()];
		})
	)
];

export const phoneKeys = (sender: string | null): readonly string[] => {
	const digits = (sender ?? '').replace(/\D/g, '');
	return digits.length >= 6 ? [digits, digits.slice(-8)] : [];
};
