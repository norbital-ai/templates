import { Effect } from 'effect';
import { automation, PlainDate } from '@norbital-ai/fuselage';
import { decodeWorkOrders } from '../service/work_orders/io.js';
import {
	planWorkOrderImport,
	sheetRecords,
	validateWorkOrders
} from '../service/work_orders/+service.js';

export default automation({
	description: 'automations.job_assignments_import_work_orders.description',
	policies: ['field_ops_system'],
	starters: ['field_ops_controller'],
	input: {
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
		const sheet = read.kind === 'sheets' ? read.sheets[0] : undefined;
		if (sheet === undefined) return yield* ctx.refuse('errors.sheet_unreadable');
		const records = sheetRecords(sheet);
		if (records.length === 0 || records.length > 5000)
			return yield* ctx.refuse('errors.sheet_size');
		const rows = yield* decodeWorkOrders(records).pipe(
			Effect.catchTag('SheetInvalid', (invalid) =>
				ctx.refuse('errors.sheet_invalid', { values: { detail: invalid.message } })
			)
		);
		const validated = validateWorkOrders(rows);
		if (validated.firstProblem !== null) {
			const problem = validated.firstProblem;
			if (problem.kind === 'title_empty')
				return yield* ctx.refuse('errors.sheet_title_empty', {
					row: problem.row,
					field: 'title',
					values: problem.values
				});
			if (problem.kind === 'site_unaddressed')
				return yield* ctx.refuse('errors.sheet_site_unaddressed', {
					row: problem.row,
					field: 'site',
					values: problem.values
				});
			return yield* ctx.refuse('errors.sheet_ref_repeated', {
				row: problem.row,
				field: 'external_ref',
				values: problem.values
			});
		}
		const MATCHED = {
			or: [{ site_key: { in: [...validated.keys] } }, { site_code: { in: [...validated.codes] } }]
		} as const;
		const { sites, job_assignments: work } = yield* Effect.all(
			{
				sites: ctx.query.sites({ name: 'row', where: MATCHED }),
				job_assignments: ctx.query.job_assignments({
					name: 'default',
					omit: ['photo_evidence'],
					where: {
						or: [
							{
								site_id: { is: MATCHED },
								scheduled_for: { in: validated.days.map((d) => PlainDate.unsafe(d)) }
							},
							{ external_ref: { in: [...validated.refs] } }
						]
					}
				})
			},
			{ concurrency: 'unbounded' }
		);
		const plan = planWorkOrderImport(
			rows,
			sites.rows,
			work.rows.flatMap((job) =>
				job.site_id === null ? [] : [{ ...job, site_id: job.site_id.id }]
			)
		);
		if (plan.created === 0 && plan.skipped === 0 && plan.unlocated.length > 0) {
			const [only] = plan.unlocated;
			if (only !== undefined && plan.unlocated.length === 1)
				return yield* ctx.refuse('errors.sheet_site_unlocated', {
					row: only.row - 1,
					field: 'latitude',
					values: {
						row: only.row,
						title: only.title,
						site: only.site,
						date: only.scheduled_for
					}
				});
			const detail = plan.unlocated
				.map(
					(entry) => `row ${entry.row} (${entry.title} at ${entry.site} on ${entry.scheduled_for})`
				)
				.join('; ');
			return yield* ctx.refuse('errors.sheet_all_sites_unlocated', {
				row: (only?.row ?? 1) - 1,
				field: 'latitude',
				values: { count: plan.unlocated.length, detail }
			});
		}
		const newSites = plan.newSites.map((site) => ({
			address: site.address,
			unit_number: site.unit_number,
			location: site.location,
			job_assignments: site.job_assignments.map((job) => ({
				...job,
				scheduled_for: PlainDate.unsafe(job.scheduled_for)
			}))
		}));
		const onSites = plan.onSites.map((job) => ({
			...job,
			scheduled_for: PlainDate.unsafe(job.scheduled_for)
		}));
		if (newSites.length > 0 || onSites.length > 0)
			yield* ctx.transaction([
				...(newSites.length > 0 ? [ctx.create.sites(newSites)] : []),
				...(onSites.length > 0 ? [ctx.create.job_assignments(onSites)] : [])
			]);
		return {
			created: plan.created,
			sites: plan.sites,
			skipped: plan.skipped,
			unlocated: [...plan.unlocated]
		};
	}
});
