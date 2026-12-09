import { Effect, Option, Schema } from 'effect';
import { automation, PlainDate, type Id } from '@norbital-ai/fuselage';
import { siteKey } from '../lib/site-key.js';
import {
	decodeWorkOrders,
	IngestSheets,
	sheetRecords,
	type WorkOrder as Row
} from '../lib/work-order-sheet.js';

const UNIT = /#[0-9]+-[0-9A-Z]+/i;

const unitOf = (row: Row) => row.unit_number?.trim() || UNIT.exec(row.site)?.[0] || null;

/** The address a row names, with a separately supplied postal code folded in. */
const addressOf = (row: Row) => {
	const site = row.site.replace(UNIT, '').replace(/\s+,/g, ',').trim();
	const postal = row.postal_code?.trim() ?? '';
	return postal === '' || site.includes(postal) ? site : `${site}, Singapore ${postal}`;
};

/** A job with no dispatch reference is the same job when it is the same work, day and site. */
const sameWork = (siteId: string, day: string, title: string) =>
	`${siteId}|${day}|${title.trim().replace(/\s+/g, ' ').toLowerCase()}`;
/** Valid WGS84 coordinates supplied on a row, or `null` when missing or out of range. */
const validPoint = (row: Row) => {
	const { latitude, longitude } = row;
	return latitude != null &&
		longitude != null &&
		Number.isFinite(latitude) &&
		Number.isFinite(longitude) &&
		latitude >= -90 &&
		latitude <= 90 &&
		longitude >= -180 &&
		longitude <= 180
		? { lat: latitude, lng: longitude }
		: null;
};

export default automation({
	description:
		'Creates job assignments from a work-order sheet, matching existing sites, skipping already-filed rows, and reporting any rows for unlocated new sites without aborting valid rows.',
	policies: ['field_ops_controller'],
	input: {
		/** Columns by lower-cased header: site, postal_code, unit_number, latitude, longitude, scheduled_for (YYYY-MM-DD
		 * or an xlsx day serial), title, nature, description, assignee_contact (email or phone), external_ref. */
		file: {
			kind: 'file',
			accept: [
				'text/csv',
				'application/vnd.ms-excel',
				'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
			],
			max: '5MiB'
		}
	},
	output: {
		kind: 'object',
		fields: {
			created: { kind: 'int' },
			sites: { kind: 'int' },
			skipped: { kind: 'int' },
			unlocated: {
				kind: 'object',
				many: true,
				fields: {
					row: { kind: 'int' },
					title: { kind: 'text' },
					site: { kind: 'text' },
					scheduled_for: { kind: 'text' }
				}
			}
		}
	},
	run: function* ({ file }, ctx) {
		const read = yield* ctx.convert.ingest(file);
		const sheet =
			read.kind === 'data'
				? Option.getOrUndefined(Schema.decodeUnknownOption(IngestSheets)(read.json))?.sheets[0]
				: undefined;
		if (sheet === undefined) return yield* ctx.refuse('errors.sheet_unreadable');
		const records = sheetRecords(sheet);
		if (records.length === 0 || records.length > 5000)
			return yield* ctx.refuse('errors.sheet_size');
		const rows = yield* decodeWorkOrders(records).pipe(
			Effect.catchTag('SheetInvalid', (invalid) =>
				ctx.refuse('errors.sheet_invalid', { values: { detail: invalid.message } })
			)
		);
		// structural sheet problems refuse the import before writing, naming the first faulty row and column
		const problems: { row: number; refusal: ReturnType<typeof ctx.refuse> }[] = [];
		/** The sheet row as a person finds it: its number, title, site and day. */
		const where = (index: number, row: Row) => ({
			row: index + 1,
			title: row.title?.trim() ?? '',
			site: row.site.trim(),
			date: String(row.scheduled_for)
		});
		const refs = new Set<string>();
		for (const [index, row] of rows.entries()) {
			const values = where(index, row);
			if ((row.title?.trim() ?? '') === '')
				problems.push({
					row: index,
					refusal: ctx.refuse('errors.sheet_title_empty', { row: index, field: 'title', values })
				});
			if (addressOf(row) === '' || siteKey(addressOf(row), unitOf(row)) === '')
				problems.push({
					row: index,
					refusal: ctx.refuse('errors.sheet_site_unaddressed', {
						row: index,
						field: 'site',
						values
					})
				});
			const ref = row.external_ref?.trim() ?? '';
			if (ref !== '') {
				if (refs.has(ref))
					problems.push({
						row: index,
						refusal: ctx.refuse('errors.sheet_ref_repeated', {
							row: index,
							field: 'external_ref',
							values: { ...values, ref }
						})
					});
				refs.add(ref);
			}
		}
		const [firstProblem] = problems.toSorted((a, b) => a.row - b.row);
		if (firstProblem !== undefined) return yield* firstProblem.refusal;
		const keys = [...new Set(rows.map((row) => siteKey(addressOf(row), unitOf(row))))];
		const codes = [...new Set(rows.map((row) => row.site?.trim() ?? ''))];
		const days = [...new Set(rows.map((row) => row.scheduled_for))].map((day) =>
			PlainDate.unsafe(day)
		);
		// the sites the sheet names, the work already filed on them on the sheet's days (a same-work match needs the day),
		// and any job already holding a sheet reference
		const MATCHED = { or: [{ site_key: { in: keys } }, { site_code: { in: codes } }] } as const;
		const { sites, job_assignments: work } = yield* ctx.query({
			sites: { where: MATCHED, fields: ['site_code', 'site_key'] },
			job_assignments: {
				where: {
					or: [
						{ site_id: { is: MATCHED }, scheduled_for: { in: days } },
						{ external_ref: { in: [...refs] } }
					]
				},
				fields: ['site_id', 'scheduled_for', 'title', 'external_ref']
			}
		});
		const byCode = new Map(
			sites.rows.flatMap((s) => (s.site_code == null ? [] : [[s.site_code, s.id] as const]))
		);
		const byKey = new Map(sites.rows.map((s) => [s.site_key, s.id] as const));
		const siteOf = (row: Row) =>
			byCode.get(row.site?.trim() ?? '') ?? byKey.get(siteKey(addressOf(row), unitOf(row)));
		const freshPoints = new Map<string, { lat: number; lng: number }>();
		for (const row of rows) {
			const key = siteKey(addressOf(row), unitOf(row));
			if (!freshPoints.has(key)) {
				const point = validPoint(row);
				if (point !== null) freshPoints.set(key, point);
			}
		}
		const filed = new Set([
			...work.rows.flatMap((job) => (job.external_ref == null ? [] : [job.external_ref])),
			...work.rows.map((job) => sameWork(String(job.site_id), String(job.scheduled_for), job.title))
		]);
		const job = (row: Row) => {
			const contact = row.assignee_contact?.trim() ?? '';
			return {
				title: row.title?.trim() ?? '',
				nature: (row.nature?.trim() ?? '') || null,
				scheduled_for: PlainDate.unsafe(row.scheduled_for),
				description: row.description?.trim() ?? '',
				...(contact === '' ? {} : { assignee_contact: contact }),
				...((row.external_ref?.trim() ?? '') === ''
					? {}
					: { external_ref: row.external_ref?.trim() ?? '' })
			};
		};
		const onSites: (ReturnType<typeof job> & {
			site_id: Id<'sites'>;
		})[] = [];
		const fresh = new Map<
			string,
			{
				address: string;
				unit_number: string | null;
				location: { lat: number; lng: number };
				jobs: ReturnType<typeof job>[];
			}
		>();
		const unlocated: {
			row: number;
			title: string;
			site: string;
			scheduled_for: string;
		}[] = [];
		let skipped = 0;
		for (const [index, row] of rows.entries()) {
			const siteId = siteOf(row);
			const key = siteKey(addressOf(row), unitOf(row));
			const identity =
				(row.external_ref?.trim() ?? '') ||
				sameWork(siteId ?? `new:${key}`, row.scheduled_for, row.title);
			if (filed.has(identity)) {
				skipped += 1;
				continue;
			}
			if (siteId !== undefined) {
				filed.add(identity);
				onSites.push({ ...job(row), site_id: siteId });
				continue;
			}
			const point = fresh.get(key)?.location ?? freshPoints.get(key) ?? null;
			if (point === null) {
				unlocated.push({
					row: index + 1,
					title: row.title?.trim() ?? '',
					site: row.site.trim(),
					scheduled_for: String(row.scheduled_for)
				});
				continue;
			}
			filed.add(identity);
			// one new site per location and unit, labelled as the sheet first did
			const site = fresh.get(key) ?? {
				address: addressOf(row),
				unit_number: unitOf(row),
				location: point,
				jobs: []
			};
			site.jobs.push(job(row));
			fresh.set(key, site);
		}
		const created =
			onSites.length + [...fresh.values()].reduce((count, site) => count + site.jobs.length, 0);
		if (created === 0 && skipped === 0 && unlocated.length > 0) {
			const [only] = unlocated;
			if (only !== undefined && unlocated.length === 1)
				return yield* ctx.refuse('errors.sheet_site_unlocated', {
					row: only.row - 1,
					field: 'latitude',
					values: { row: only.row, title: only.title, site: only.site, date: only.scheduled_for }
				});
			const detail = unlocated
				.map(
					(entry) => `row ${entry.row} (${entry.title} at ${entry.site} on ${entry.scheduled_for})`
				)
				.join('; ');
			return yield* ctx.refuse('errors.sheet_all_sites_unlocated', {
				row: (only?.row ?? 1) - 1,
				field: 'latitude',
				values: { count: unlocated.length, detail }
			});
		}
		const newSites = [...fresh.values()].map((site) => ({
			address: site.address,
			unit_number: site.unit_number,
			location: site.location,
			job_assignments: site.jobs
		}));
		// Fresh sites carry their own jobs; the other jobs name existing sites. Both settle together.
		if (newSites.length > 0 || onSites.length > 0)
			yield* ctx.act({
				...(newSites.length > 0 ? { 'sites.create': newSites } : {}),
				...(onSites.length > 0 ? { 'job_assignments.create': onSites } : {})
			});
		return { created, sites: fresh.size, skipped, unlocated };
	}
});
