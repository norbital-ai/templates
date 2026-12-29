// Direct-import formal verification of CRM `src/service/evidence/+service.ts`.
// Proves MIME/cap/dedupe file filtering, single vs multi inference mode switching, exponential
// retry backoff and terminal cutoff, failure copy, readable-document detection, and derive target dedupe.
import { Instant } from '@norbital-ai/fuselage/pure';
import {
	DERIVE_AFTER_MS,
	EXTRACTION_ATTEMPTS,
	EXTRACTION_BACKOFF_MS,
	buildEvidence,
	collectDeriveTargets,
	deriveScheduleAt,
	readable,
	retryAt,
	retryFailureText
} from './+service.js';

type FileMode = 'small' | 'large_bytes' | 'bad_mime';
type Attempt = 1 | 2 | 3;

let fileMode: FileMode = 'small';
let attempt: Attempt = 1;

export function setEvidenceCase(f: FileMode, a: Attempt) {
	fileMode = f;
	attempt = a;
}

const NOW = Instant.make('2026-06-15T09:00:00.000Z');

/** Evidence bounds, MIME hygiene, mode switch, backoff monotonicity, and derive targets hold. */
export function evidenceServiceContractsHold() {
	if (readable({ markdown_body: null, attachment: null })) return false;
	if (!readable({ markdown_body: 'Notes', attachment: null })) return false;
	if (!readable({ markdown_body: null, attachment: { id: 'f1' } })) return false;

	const sched = deriveScheduleAt(NOW);
	if (Date.parse(sched) - Date.parse(NOW) !== DERIVE_AFTER_MS) return false;

	const targets = collectDeriveTargets([
		{ project_id: 'p1', company: 'c1' },
		{ project_id: 'p1', company: null },
		{ project_id: null, company: 'c1' },
		{ project_id: 'p2', company: 'c2' }
	]);
	if (targets.projects.length !== 2 || targets.companies.length !== 2) return false;

	const f1 = {
		id: 'f1',
		name: 'spec.pdf',
		mime: fileMode === 'bad_mime' ? 'application/zip' : 'application/pdf',
		size: fileMode === 'large_bytes' ? 21 * 1024 * 1024 : 1024
	};
	const ev = buildEvidence({
		activities: [
			{
				id: 'a1',
				occurred_at: NOW,
				subject: 'Kickoff',
				detail: 'Details',
				notes: null,
				attachments: [f1, f1]
			}
		],
		recordings: [{ meeting: 'a1', segments: [{ speaker: 'S1', text: 'Hello' }] }],
		documents: [{ id: 'd1', title: 'Brief', markdown_body: 'Body', attachment: f1 }],
		maxFiles: 2
	});

	if (fileMode === 'bad_mime' && ev.files.length !== 0) return false;
	// Duplicate f1 across document and activity must only appear once
	if (fileMode !== 'bad_mime' && ev.files.length !== 1) return false;
	if (fileMode === 'large_bytes' && ev.inferMode !== 'multi') return false;
	if (fileMode !== 'large_bytes' && ev.inferMode !== 'single') return false;
	if (!ev.cited.has('a1') || !ev.cited.has('d1')) return false;
	if (ev.activities[0]?.transcript !== 'S1: Hello') return false;

	const next = retryAt(NOW, attempt, EXTRACTION_ATTEMPTS, EXTRACTION_BACKOFF_MS);
	if (attempt >= EXTRACTION_ATTEMPTS) {
		if (next !== null) return false;
		if (!retryFailureText('Boom.', attempt).includes('failed after 3 attempts')) return false;
	} else {
		if (next === null) return false;
		const delta = Date.parse(next) - Date.parse(NOW);
		if (delta !== EXTRACTION_BACKOFF_MS * 2 ** (attempt - 1)) return false;
		if (!retryFailureText('Boom.', attempt).includes('Retrying automatically')) return false;
	}
	return true;
}
