import { sync, type Id } from '@norbital-ai/fuselage';
import { Effect, Option, Schema } from 'effect';
import { ACC_PAGE, accPage, later } from '../../../../integration/autodesk_acc/paging.js';

const AccSheetSchema = Schema.Struct({
	urn: Schema.optional(Schema.NullOr(Schema.String)),
	id: Schema.optional(Schema.NullOr(Schema.String)),
	number: Schema.optional(Schema.NullOr(Schema.String)),
	title: Schema.optional(Schema.NullOr(Schema.String)),
	name: Schema.optional(Schema.NullOr(Schema.String)),
	kind: Schema.optional(Schema.NullOr(Schema.String)),
	versionSetName: Schema.optional(Schema.NullOr(Schema.String)),
	revision: Schema.optional(Schema.NullOr(Schema.String)),
	updatedAt: Schema.optional(Schema.NullOr(Schema.String))
});

const AccSheetsResponseSchema = Schema.Union([
	Schema.Array(AccSheetSchema),
	Schema.Struct({ results: Schema.Array(AccSheetSchema) })
]);

const AccUpdateResponseSchema = Schema.Struct({
	updatedAt: Schema.optional(Schema.NullOr(Schema.String))
});

const decodeSheets = Schema.decodeUnknownEffect(AccSheetsResponseSchema);
const decodeUpdate = Schema.decodeUnknownOption(AccUpdateResponseSchema);

const trimmed = (v: string | null | undefined): string | null => {
	const s = v?.trim();
	return s ? s : null;
};

/**
 * Syncs Autodesk Construction Cloud (ACC) project sheets and BIM model metadata into `project_files`: page by page,
 * each project from its own upstream watermark (`accPage`).
 */
export default sync('project_files', 'autodesk_files', {
	with: 'autodesk_acc',
	policies: ['construction_automation'],
	every: '1h',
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
					path: `/construction/sheets/v1/projects/${encodeURIComponent(accProjectId)}/sheets`,
					query: {
						limit: String(ACC_PAGE),
						offset: String(offset),
						...(since === null ? {} : { updatedSince: since })
					},
					output: { kind: 'json' }
				});
				const decoded = yield* decodeSheets(response);
				const items = 'results' in decoded ? decoded.results : decoded;
				const rows = items.flatMap((rec) => {
					const urn = trimmed(rec.urn) ?? trimmed(rec.id);
					const number = trimmed(rec.number) ?? urn;
					const title = trimmed(rec.title) ?? trimmed(rec.name) ?? number;
					if (!number || !title) return [];
					const isModel =
						title.toLowerCase().endsWith('.rvt') ||
						title.toLowerCase().endsWith('.ifc') ||
						trimmed(rec.kind) === 'model';
					const version = trimmed(rec.updatedAt);
					const currentVersion = trimmed(rec.versionSetName) ?? trimmed(rec.revision) ?? 'ACC-1';
					return [
						{
							$id: `${accProjectId}:${urn ?? number}`,
							...(version ? { $version: version } : {}),
							project_id: project,
							document_number: number,
							title,
							kind: isModel ? ('autodesk_model' as const) : ('drawing' as const),
							current_version: currentVersion,
							autodesk_urn: urn
						}
					];
				});
				const newest = items.reduce<string | null>(
					(max, rec) => later(max, trimmed(rec.updatedAt)),
					null
				);
				return { rows, count: items.length, newest };
			})
		);
	},
	write: function* (changes, ctx) {
		const acks = [];
		for (const { op, row, $id } of changes) {
			if (op !== 'update' || $id === null || !row.autodesk_urn) {
				acks.push(null);
				continue;
			}
			const sep = $id.indexOf(':');
			if (sep <= 0) {
				acks.push(null);
				continue;
			}
			const accProjectId = $id.slice(0, sep);
			const sheetId = $id.slice(sep + 1);
			if (!accProjectId || !sheetId) {
				acks.push(null);
				continue;
			}

			const response = yield* ctx.request({
				method: 'PATCH',
				path: `/construction/sheets/v1/projects/${encodeURIComponent(accProjectId)}/sheets/${encodeURIComponent(sheetId)}`,
				body: { title: row.title },
				output: { kind: 'json' }
			});
			const decoded = decodeUpdate(response);
			const nextVersion = Option.isSome(decoded) ? trimmed(decoded.value.updatedAt) : null;
			acks.push({ id: row.id, $id, ...(nextVersion ? { $version: nextVersion } : {}) });
		}
		return acks;
	}
});
