// Pure zero-runtime-dep extraction evidence assembly, retry backoff, and derive scheduling service.
import { Instant, type FileRef } from '@norbital-ai/fuselage/pure';

export const EXTRACTION_ATTEMPTS = 3;
export const EXTRACTION_BACKOFF_MS = 60_000;
export const DERIVE_AFTER_MS = 10 * 60_000;
export const EVIDENCE_ACTIVITIES = 200;
export const EVIDENCE_DOCUMENTS = 50;
/** Single-shot `sys_2.infer({ mode: 'single' })` accepts at most 16 files and 20 MiB; larger evidence switches to `multi`. */
export const MAX_SINGLE_MODE_FILES = 16;
const MAX_SINGLE_MODE_BYTES = 20 * 1024 * 1024;
export const MAX_EVIDENCE_FILES = 32;
export const READABLE_MIME = /^(application\/pdf|image\/|text\/)/;

export const EVIDENCE = {
	or: [{ markdown_body: { is_null: false } }, { attachment: { is_null: false } }]
} as const;

/** What extraction reads of a document: its text and its file. A linked Google Doc alone gives it nothing. */
export const readable = (row: {
	readonly markdown_body: string | null;
	readonly attachment: object | null;
}): boolean => row.markdown_body !== null || row.attachment !== null;

export const deriveScheduleAt = (now: Instant, delayMs = DERIVE_AFTER_MS): Instant =>
	Instant.fromEpochMillis(Date.parse(now) + delayMs);

export function collectDeriveTargets<P extends string, C extends string>(
	rows: readonly {
		readonly project_id?: P | null | undefined;
		readonly company?: C | null | undefined;
	}[]
): { readonly projects: readonly P[]; readonly companies: readonly C[] } {
	const projects = new Set<P>();
	const companies = new Set<C>();
	for (const row of rows) {
		if (row.project_id != null) projects.add(row.project_id);
		if (row.company != null) companies.add(row.company);
	}
	return { projects: [...projects], companies: [...companies] };
}

export type EvidenceFileLike = {
	readonly id: string;
	readonly name: string;
	readonly mime: string;
	readonly size?: number;
};

export type EvidenceActivity<F extends EvidenceFileLike = FileRef> = {
	readonly id: string;
	readonly occurred_at: string;
	readonly subject: string;
	readonly detail: string | null;
	readonly notes: string | null;
	readonly attachments: readonly F[] | null;
};

export type EvidenceRecording = {
	readonly meeting: string;
	readonly segments: readonly { readonly speaker: string; readonly text: string }[] | null;
};

export type EvidenceDocument<F extends EvidenceFileLike = FileRef> = {
	readonly id: string;
	readonly title: string;
	readonly markdown_body: string | null;
	readonly attachment: F | null;
};

export function buildEvidence<F extends EvidenceFileLike = FileRef>(input: {
	readonly activities: readonly EvidenceActivity<F>[];
	readonly recordings: readonly EvidenceRecording[];
	readonly documents: readonly EvidenceDocument<F>[];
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
	const files: F[] = [];
	const pushFile = (file: F | null) => {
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
	baseMs = EXTRACTION_BACKOFF_MS
): Instant | null {
	if (attempt >= maxAttempts) return null;
	return Instant.fromEpochMillis(Date.parse(now) + baseMs * 2 ** (attempt - 1));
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
