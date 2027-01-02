import type { Instant, PlainDate } from '@norbital-ai/fuselage';

export const HANDOVER_SCHEMA = 'norbital.field_operations.interoperability.v2';

type Point = { readonly lat: number; readonly lng: number } | null;

export const geolocation = (point: Point, address: string | null) =>
	point == null
		? null
		: {
				geometry: { lat: point.lat, lon: point.lng },
				formatted_address: address,
				type: 'Point',
				srid: 4326
			};

/** Text a spreadsheet would run as a formula; a negative amount is a number and stays one. */
const FORMULA_LEAD = /^[\t\r ]*(?:[=+@]|-(?!\d+(?:\.\d+)?$))/;

export function csv<K extends string>(
	columns: readonly K[],
	rows: readonly Readonly<Record<K, unknown>>[]
): string {
	const cell = (v: unknown) => {
		const raw = v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
		const s = typeof v === 'string' && FORMULA_LEAD.test(raw) ? `'${raw}` : raw;
		return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
	};
	return [columns, ...rows.map((row) => columns.map((k) => row[k]))]
		.map((r) => r.map(cell).join(','))
		.join('\r\n');
}

export const JOB_CSV_COLUMNS = [
	'record_id',
	'site_id',
	'external_ref',
	'title',
	'nature',
	'scheduled_for',
	'description',
	'assignee_user_id',
	'dispatched_at',
	'status',
	'completed_at',
	'amount_charged',
	'summary',
	'location'
] as const;

export const PHOTO_CSV_COLUMNS = [
	'record_id',
	'job_assignment_id',
	'photo',
	'sha256',
	'flags',
	'matched_evidence_ids'
] as const;

export type HandoverSiteInput = {
	readonly id: string;
	readonly site_code: string | null;
	readonly name: string;
	readonly site_key: string;
	readonly location: Point;
	readonly address: string | null;
	readonly unit_number: string | null;
	readonly client_name: string | null;
	readonly house_type: string | null;
	readonly floor_area_sqm: string | null;
};

export type HandoverJobInput = {
	readonly id: string;
	readonly site_id: string;
	readonly external_ref: string | null;
	readonly title: string;
	readonly nature: string | null;
	readonly scheduled_for: string | PlainDate;
	readonly description: string;
	readonly assignee_user_id: string | null;
	readonly dispatched_at: string | Instant | null;
	readonly status: string;
	readonly completed_at: string | Instant | null;
	readonly amount_charged: string | null;
	readonly summary: string | null;
	readonly location: Point;
	readonly location_address: string | null;
};

export type HandoverPhotoInput = {
	readonly id: string;
	readonly job_assignment_id: { readonly id: string } | null;
	readonly photo: { readonly id: string; readonly name: string; readonly mime: string };
	readonly sha256: string | null;
	readonly flags: readonly string[];
	readonly matched_evidence_ids: readonly string[] | null;
};

export const jobRow = (job: HandoverJobInput) => ({
	record_id: job.id,
	site_id: job.site_id,
	external_ref: job.external_ref,
	title: job.title,
	nature: job.nature,
	scheduled_for: job.scheduled_for,
	description: job.description,
	assignee_user_id: job.assignee_user_id,
	dispatched_at: job.dispatched_at,
	status: job.status,
	completed_at: job.completed_at,
	amount_charged: job.amount_charged,
	summary: job.summary,
	location: geolocation(job.location, job.location_address)
});

export type HandoverJobRow = ReturnType<typeof jobRow>;

export const photoRow = (photo: HandoverPhotoInput) => ({
	record_id: photo.id,
	job_assignment_id: photo.job_assignment_id?.id ?? null,
	photo: photo.photo,
	sha256: photo.sha256,
	flags: photo.flags,
	matched_evidence_ids: photo.matched_evidence_ids ?? []
});

export type HandoverPhotoRow = ReturnType<typeof photoRow>;

export type HandoverFile = {
	readonly name: string;
	readonly mime: 'application/json' | 'text/csv';
	readonly content: string;
};

export function handoverSiteCode(site: {
	readonly id: string;
	readonly name: string;
	readonly unit_number?: string | null;
}): string {
	const raw = [site.name, site.unit_number].filter((part) => part && part.trim() !== '').join('_');
	const slug = (raw || site.id)
		.replace(/[^a-z0-9_-]/gi, '_')
		.replace(/_+/g, '_')
		.replace(/^_|_$/g, '');
	const suffix = site.id.replace(/[^a-z0-9]/gi, '').slice(-8);
	return slug === '' ? suffix : `${slug}_${suffix}`;
}

export function buildHandoverFiles(
	sites: readonly HandoverSiteInput[],
	jobs: readonly HandoverJobRow[],
	photos: readonly HandoverPhotoRow[]
): HandoverFile[] {
	const files: HandoverFile[] = [];
	for (const site of sites) {
		const jobRows = jobs.filter((job) => job.site_id === site.id);
		const onSite = new Set<string>(jobRows.map((job) => job.record_id));
		const photoRows = photos.filter((photo) => onSite.has(photo.job_assignment_id ?? ''));
		const code = handoverSiteCode(site);
		const bundle = {
			schema: HANDOVER_SCHEMA,
			site: { ...site, location: geolocation(site.location, site.address) },
			job_assignments: jobRows,
			photo_evidence: photoRows
		};
		files.push(
			{
				name: `field_ops_${code}.json`,
				mime: 'application/json',
				content: JSON.stringify(bundle)
			},
			{
				name: `field_ops_${code}_job_assignments.csv`,
				mime: 'text/csv',
				content: csv(JOB_CSV_COLUMNS, jobRows)
			},
			{
				name: `field_ops_${code}_photo_evidence.csv`,
				mime: 'text/csv',
				content: csv(
					PHOTO_CSV_COLUMNS,
					photoRows.map((p) => ({
						...p,
						flags: p.flags.join('|'),
						matched_evidence_ids: p.matched_evidence_ids.join('|')
					}))
				)
			}
		);
	}
	return files;
}
