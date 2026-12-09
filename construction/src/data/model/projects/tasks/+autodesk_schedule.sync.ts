import { sync, type Id } from '@norbital-ai/fuselage';
import { Effect, Option, Schema } from 'effect';
import { parseScheduleDate } from '../../../../lib/dates.js';
import {
	ACC_PAGE,
	accListing,
	accMore,
	accPage,
	later
} from '../../../../integration/autodesk_acc/paging.js';

const AccActivitySchema = Schema.Struct({
	id: Schema.optional(Schema.NullOr(Schema.String)),
	externalId: Schema.optional(Schema.NullOr(Schema.String)),
	code: Schema.optional(Schema.NullOr(Schema.String)),
	activityId: Schema.optional(Schema.NullOr(Schema.String)),
	name: Schema.optional(Schema.NullOr(Schema.String)),
	title: Schema.optional(Schema.NullOr(Schema.String)),
	wbsPath: Schema.optional(Schema.NullOr(Schema.String)),
	wbsCode: Schema.optional(Schema.NullOr(Schema.String)),
	plannedStart: Schema.optional(Schema.NullOr(Schema.String)),
	startDate: Schema.optional(Schema.NullOr(Schema.String)),
	plannedFinish: Schema.optional(Schema.NullOr(Schema.String)),
	finishDate: Schema.optional(Schema.NullOr(Schema.String)),
	percentComplete: Schema.optional(Schema.NullOr(Schema.Number)),
	isMilestone: Schema.optional(Schema.NullOr(Schema.Boolean)),
	type: Schema.optional(Schema.NullOr(Schema.String)),
	updatedAt: Schema.optional(Schema.NullOr(Schema.String))
});

const AccScheduleResponseSchema = Schema.Union([
	Schema.Array(AccActivitySchema),
	accListing(AccActivitySchema)
]);

const AccUpdateResponseSchema = Schema.Struct({
	updatedAt: Schema.optional(Schema.NullOr(Schema.String))
});

const decodeSchedule = Schema.decodeUnknownEffect(AccScheduleResponseSchema);
const decodeUpdate = Schema.decodeUnknownOption(AccUpdateResponseSchema);

const trimmed = (v: string | null | undefined): string | null => {
	const s = v?.trim();
	return s ? s : null;
};

/**
 * Pulls large-scale programme activities and milestones from Autodesk Construction Cloud (ACC)
 * Schedule API into workspace `tasks`, matched by each project's `autodesk_project_id`: page by page, each project
 * from its own upstream watermark (`accPage`).
 */
export default sync('tasks', 'autodesk_schedule', {
	with: 'autodesk_acc',
	policies: ['construction_automation'],
	every: '30min',
	read: function* (input, ctx) {
		return yield* accPage(
			input,
			ctx
				.query({
					projects: {
						where: { autodesk_project_id: { is_null: false } },
						fields: ['autodesk_project_id']
					}
				})
				.pipe(
					Effect.map(({ projects }) =>
						projects.rows.flatMap((p) =>
							p.autodesk_project_id === null ? [] : [{ id: p.id, acc: p.autodesk_project_id }]
						)
					)
				),
			Effect.fnUntraced(function* (
				project: Id<'projects'>,
				accProjectId: string,
				since: string | null,
				offset: number
			) {
				const response = yield* ctx.request({
					method: 'GET',
					path: `/construction/schedule/v1/projects/${encodeURIComponent(accProjectId)}/activities`,
					query: {
						limit: String(ACC_PAGE),
						offset: String(offset),
						...(since === null ? {} : { updatedSince: since })
					},
					output: { kind: 'json' }
				});
				const decoded = yield* decodeSchedule(response);
				const { results: items, pagination } =
					'results' in decoded ? decoded : { results: decoded, pagination: undefined };
				const rows = items.flatMap((rec) => {
					const extId = trimmed(rec.id) ?? trimmed(rec.externalId);
					const code = trimmed(rec.code) ?? trimmed(rec.activityId) ?? extId;
					const title = trimmed(rec.name) ?? trimmed(rec.title);
					if (!code || !title) return [];
					const start = parseScheduleDate(trimmed(rec.plannedStart) ?? trimmed(rec.startDate));
					const finish =
						parseScheduleDate(trimmed(rec.plannedFinish) ?? trimmed(rec.finishDate)) ?? start;
					const rawPct = rec.percentComplete;
					const pct =
						typeof rawPct === 'number' && Number.isFinite(rawPct)
							? String(Math.max(0, Math.min(100, Math.round(rawPct * 10) / 10)))
							: '0';
					const version = trimmed(rec.updatedAt);
					const range = start
						? { from: start, to: finish && finish >= start ? finish : start }
						: null;
					return [
						{
							$id: `${accProjectId}:${extId ?? code}`,
							...(version ? { $version: version } : {}),
							project_id: project,
							task_code: code,
							wbs_path: trimmed(rec.wbsPath) ?? trimmed(rec.wbsCode),
							external_id: extId ?? code,
							title,
							is_milestone: rec.isMilestone === true || trimmed(rec.type) === 'milestone',
							schedule_range: range,
							progress_pct: pct
						}
					];
				});
				const newest = items.reduce<string | null>(
					(max, rec) => later(max, trimmed(rec.updatedAt)),
					null
				);
				const count = items.length;
				return { rows, count, more: accMore(offset, count, pagination?.totalResults), newest };
			})
		);
	},
	write: function* (changes, ctx) {
		const acks = [];
		for (const { op, row, $id, $version } of changes) {
			if (op !== 'update' || $id === null) {
				acks.push(null);
				continue;
			}
			const sep = $id.indexOf(':');
			if (sep <= 0) {
				acks.push(null);
				continue;
			}
			const accProjectId = $id.slice(0, sep);
			const activityId = $id.slice(sep + 1);
			if (!accProjectId || !activityId) {
				acks.push(null);
				continue;
			}

			const pct = Number(row.progress_pct);
			const response = yield* ctx.request({
				method: 'PATCH',
				path: `/construction/schedule/v1/projects/${encodeURIComponent(accProjectId)}/activities/${encodeURIComponent(activityId)}`,
				headers: $version ? { 'If-Match': $version } : {},
				body: {
					...(Number.isFinite(pct) ? { percentComplete: pct } : {}),
					...(row.actual_range?.from ? { actualStart: row.actual_range.from } : {}),
					...(row.actual_range?.to ? { actualFinish: row.actual_range.to } : {})
				},
				output: { kind: 'json' }
			});
			const decoded = decodeUpdate(response);
			const nextVersion = Option.isSome(decoded) ? trimmed(decoded.value.updatedAt) : null;
			acks.push({ id: row.id, $id, ...(nextVersion ? { $version: nextVersion } : {}) });
		}
		return acks;
	}
});
