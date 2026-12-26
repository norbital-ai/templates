import { DateTime, Duration } from 'effect';
import { Instant, type FileRef } from '@norbital-ai/fuselage';

export const EXTRACTION_ATTEMPTS = 3;
export const EXTRACTION_BACKOFF = Duration.minutes(1);
export const EVIDENCE_ACTIVITIES = 200;
export const EVIDENCE_DOCUMENTS = 50;
/** Single-shot `sys_2.infer({ mode: 'single' })` accepts at most 16 files and 20 MiB; larger evidence switches to `multi`. */
export const MAX_SINGLE_MODE_FILES = 16;
const MAX_SINGLE_MODE_BYTES = 20 * 1024 * 1024;
export const MAX_EVIDENCE_FILES = 32;
export const READABLE_MIME = /^(application\/pdf|image\/|text\/)/;

export type EvidenceActivity = {
	readonly id: string;
	readonly occurred_at: string;
	readonly subject: string;
	readonly detail: string | null;
	readonly notes: string | null;
	readonly attachments: readonly FileRef[] | null;
};

export type EvidenceRecording = {
	readonly meeting: string;
	readonly segments: readonly { readonly speaker: string; readonly text: string }[] | null;
};

export type EvidenceDocument = {
	readonly id: string;
	readonly title: string;
	readonly markdown_body: string | null;
	readonly attachment: FileRef | null;
};

export function buildEvidence(input: {
	readonly activities: readonly EvidenceActivity[];
	readonly recordings: readonly EvidenceRecording[];
	readonly documents: readonly EvidenceDocument[];
	readonly maxFiles?: number;
}) {
	const limit = input.maxFiles ?? MAX_EVIDENCE_FILES;
	const byMeeting = new Map<
		string,
		readonly { readonly speaker: string; readonly text: string }[]
	>();
	for (const rec of input.recordings) {
		if ((rec.segments?.length ?? 0) === 0) continue;
		const prev = byMeeting.get(rec.meeting) ?? [];
		byMeeting.set(rec.meeting, [...prev, ...(rec.segments ?? [])]);
	}

	const seenFiles = new Set<string>();
	const files: FileRef[] = [];
	const pushFile = (file: FileRef | null) => {
		if (file === null || files.length >= limit) return;
		if (!READABLE_MIME.test(file.mime) || seenFiles.has(file.id)) return;
		seenFiles.add(file.id);
		files.push(file);
	};
	for (const doc of input.documents) pushFile(doc.attachment);
	for (const activity of input.activities) {
		for (const file of activity.attachments ?? []) pushFile(file);
	}

	const activities = input.activities.map((row) => {
		const segments = byMeeting.get(row.id) ?? [];
		return {
			source: row.id,
			at: row.occurred_at,
			subject: row.subject,
			text: row.detail,
			notes: row.notes,
			transcript:
				segments.length > 0 ? segments.map((s) => `${s.speaker}: ${s.text}`).join('\n') : null,
			files: row.attachments?.map((file) => file.name) ?? []
		};
	});

	const documents = input.documents.map((row) => ({
		source: row.id,
		title: row.title,
		text: row.markdown_body,
		file: row.attachment?.name ?? null
	}));

	const cited = new Set([
		...input.activities.map((row) => row.id),
		...input.documents.map((row) => row.id)
	]);

	const bytes = files.reduce((sum, file) => sum + (file.size ?? 0), 0);
	const inferMode: 'single' | 'multi' =
		files.length > MAX_SINGLE_MODE_FILES || bytes > MAX_SINGLE_MODE_BYTES ? 'multi' : 'single';
	return {
		activities,
		documents,
		files,
		cited,
		inferMode
	};
}

export function retryAt(
	now: Instant,
	attempt: number,
	maxAttempts = EXTRACTION_ATTEMPTS,
	base = EXTRACTION_BACKOFF
): Instant | null {
	if (attempt >= maxAttempts) return null;
	return Instant.unsafe(
		DateTime.formatIso(
			DateTime.addDuration(DateTime.makeUnsafe(now), Duration.times(base, 2 ** (attempt - 1)))
		)
	);
}

export function retryFailureText(
	message: string,
	attempt: number,
	maxAttempts = EXTRACTION_ATTEMPTS,
	actionHint = 'Re-extract'
): string {
	return attempt < maxAttempts
		? `${message} Retrying automatically (attempt ${attempt} of ${maxAttempts}).`
		: `${message} Extraction failed after ${maxAttempts} attempts — use ${actionHint} to retry.`;
}
