import { automation, type Row } from '@norbital-ai/fuselage';
import type * as Effect from 'effect/Effect';
import * as Predicate from 'effect/Predicate';
const SCHEMA = 'norbital.field_operations.interoperability.v2';
type Point = {
	readonly lat: number;
	readonly lng: number;
} | null;
const geolocation = (point: Point, address: string | null) =>
	point == null
		? null
		: {
				geometry: { lat: point.lat, lon: point.lng },
				formatted_address: address,
				type: 'Point',
				srid: 4326
			};
/** RFC 4180; an object cell is its JSON. */
const csv = (
	rows: readonly {
		readonly [k: string]: unknown;
	}[]
) => {
	const head = Object.keys(rows[0] ?? {});
	const cell = (v: unknown) => {
		const s = v == null ? '' : Predicate.isObjectOrArray(v) ? JSON.stringify(v) : String(v);
		return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
	};
	return [head, ...rows.map((row) => head.map((k) => row[k]))]
		.map((r) => r.map(cell).join(','))
		.join('\r\n');
};
/** A job as the bundle carries it. */
const jobRow = (
	job: Pick<
		Row<'job_assignments'>,
		| 'id'
		| 'site_id'
		| 'external_ref'
		| 'title'
		| 'nature'
		| 'scheduled_for'
		| 'description'
		| 'assignee_user_id'
		| 'dispatched_at'
		| 'status'
		| 'completed_at'
		| 'amount_charged'
		| 'summary'
		| 'location'
		| 'location_address'
	>
) => ({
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
type JobRow = ReturnType<typeof jobRow>;
/** A photo as the bundle carries it. */
const photoRow = (
	photo: Pick<
		Row<'photo_evidence'>,
		'id' | 'job_assignment_id' | 'photo' | 'sha256' | 'flags' | 'matched_evidence_ids'
	>
) => ({
	record_id: photo.id,
	job_assignment_id: photo.job_assignment_id,
	photo: photo.photo,
	sha256: photo.sha256,
	flags: photo.flags,
	matched_evidence_ids: photo.matched_evidence_ids
});
type PhotoRow = ReturnType<typeof photoRow>;
/**
 * The handover bundle for the selected sites: per site, one JSON file with the site, its dispatched jobs and photo
 * evidence, and a CSV per table, left on its run. It
 * reads with dispatch's authority (`field_ops_controller`). `location` keeps the downstream contract's `{ geometry, formatted_address }`
 * shape.
 */
export default automation({
	description:
		'Bundles each selected site with its dispatched jobs and photo evidence into one JSON file plus a CSV per table, for handover to another system.',
	input: { ids: { kind: 'ref', to: 'sites', many: true, min_items: 1 } },
	output: {
		kind: 'object',
		fields: { files: { kind: 'file', accept: ['*/*'], max: '20MiB', many: true } }
	},
	policies: ['field_ops_controller'],
	run: function* ({ ids }, ctx) {
		const put = (text: string, name: string, mime: string) =>
			ctx.files.put(new TextEncoder().encode(text), { name, mime, for: 'site_handover' });
		const ON_SITES = { site_id: { in: ids } } as const;
		const sites = (yield* ctx.query({ sites: { where: { id: { in: ids } }, limit: ids.length } }))
			.sites.rows;
		// every job and photo of those sites, however many: each scan reads a batch at a time and keeps its place
		const noJobs: readonly JobRow[] = [];
		const jobs = yield* ctx.query(
			{ job_assignments: { where: ON_SITES } },
			function* (rows, { acc }) {
				return [...acc, ...rows.map(jobRow)];
			},
			{ initial: noJobs }
		);
		const noPhotos: readonly PhotoRow[] = [];
		const photos = yield* ctx.query(
			{
				photo_evidence: {
					where: { job_assignment_id: { is: ON_SITES } },
					// a read returns a file field only when named: the bundle carries each photo
					fields: ['job_assignment_id', 'photo', 'sha256', 'flags', 'matched_evidence_ids']
				}
			},
			function* (rows, { acc }) {
				return [...acc, ...rows.map(photoRow)];
			},
			{ initial: noPhotos }
		);
		const files: Effect.Success<ReturnType<typeof put>>[] = [];
		for (const site of sites) {
			const jobRows = jobs.filter((job) => job.site_id === site.id);
			const onSite = new Set<string>(jobRows.map((job) => job.record_id));
			const photoRows = photos.filter((photo) => onSite.has(photo.job_assignment_id ?? ''));
			const code = (site.name || site.id).replace(/[^a-z0-9_-]/gi, '_');
			const bundle = {
				schema: SCHEMA,
				site: { ...site, location: geolocation(site.location, site.address) },
				job_assignments: jobRows,
				photo_evidence: photoRows
			};
			files.push(
				yield* put(JSON.stringify(bundle), `field_ops_${code}.json`, 'application/json'),
				yield* put(csv(jobRows), `field_ops_${code}_job_assignments.csv`, 'text/csv'),
				yield* put(
					csv(
						photoRows.map((p) => ({
							...p,
							flags: p.flags.join('|'),
							matched_evidence_ids: p.matched_evidence_ids.join('|')
						}))
					),
					`field_ops_${code}_photo_evidence.csv`,
					'text/csv'
				)
			);
		}
		return { files };
	}
});
