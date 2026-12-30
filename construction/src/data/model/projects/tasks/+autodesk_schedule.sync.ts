import { sync, type Id } from '@norbital-ai/fuselage';
import { Effect, Option, Result, Schema } from 'effect';
import { parseScheduleDate } from '../../../../service/dates/+service.js';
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
	actualStart: Schema.optional(Schema.NullOr(Schema.String)),
	actualFinish: Schema.optional(Schema.NullOr(Schema.String)),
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
	percentComplete: Schema.optional(Schema.NullOr(Schema.Number)),
	actualStart: Schema.optional(Schema.NullOr(Schema.String)),
	actualFinish: Schema.optional(Schema.NullOr(Schema.String)),
	updatedAt: Schema.optional(Schema.NullOr(Schema.String))
});

const decodeSchedule = Schema.decodeUnknownEffect(AccScheduleResponseSchema);
const decodeUpdate = Schema.decodeUnknownOption(AccUpdateResponseSchema);

const trimmed = (v: string | null | undefined): string | null => {
	const s = v?.trim();
	return s ? s : null;
};

export default sync('tasks', 'autodesk_schedule', {
	with: 'autodesk_acc',
	policies: ['construction_automation'],
	starters: ['construction_delivery', 'construction_admin'],
	read: function* (input, ctx) {
		return yield* accPage(
			input,
			Effect.gen(function* () {
				const linked: Array<{ readonly id: Id<'projects'>; readonly acc: string }> = [];
				yield* ctx.query.projects(
					{
						name: 'autodesk',
						where: { autodesk_project_id: { is_null: false } },
						limit: 250
					},
					function* (batch) {
						for (const p of batch) {
							if (p.autodesk_project_id !== null) {
								linked.push({ id: p.id, acc: p.autodesk_project_id });
							}
						}
					}
				);
				return linked;
			}),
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
		for (const { op, row, $id, $version, reconcile } of changes) {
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
			const activityPath = `/construction/schedule/v1/projects/${encodeURIComponent(accProjectId)}/activities/${encodeURIComponent(activityId)}`;
			const pct = Number(row.progress_pct);

			if (reconcile) {
				const remote = yield* ctx
					.request({ method: 'GET', path: activityPath, output: { kind: 'json' } })
					.pipe(Effect.result);
				if (Result.isFailure(remote)) {
					acks.push({
						id: row.id,
						failed: {
							kind: 'upstream' as const,
							message: 'Unable to confirm remote schedule activity state.'
						}
					});
					continue;
				}
				const decoded = decodeUpdate(remote.success);
				const remotePct = Option.isSome(decoded) ? decoded.value.percentComplete : null;
				const nextVersion = Option.isSome(decoded) ? trimmed(decoded.value.updatedAt) : null;
				const pctMatches =
					!Number.isFinite(pct) ||
					(typeof remotePct === 'number' && Math.abs(remotePct - pct) <= 0.1);
				if (pctMatches) {
					acks.push({ id: row.id, $id, ...(nextVersion ? { $version: nextVersion } : {}) });
				} else {
					acks.push({
						id: row.id,
						failed: {
							kind: 'upstream' as const,
							message:
								'Remote schedule activity does not reflect local progress; leaving unresolved.'
						}
					});
				}
				continue;
			}

			const response = yield* ctx.request({
				method: 'PATCH',
				path: activityPath,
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
