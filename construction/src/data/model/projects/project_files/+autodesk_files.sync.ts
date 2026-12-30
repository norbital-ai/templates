import { sync, type Id } from '@norbital-ai/fuselage';
import { Effect, Option, Result, Schema } from 'effect';
import {
	ACC_PAGE,
	accListing,
	accMore,
	accPage,
	later
} from '../../../../integration/autodesk_acc/paging.js';

const AccSheetSchema = Schema.Struct({
	urn: Schema.optional(Schema.NullOr(Schema.String)),
	id: Schema.optional(Schema.NullOr(Schema.String)),
	number: Schema.optional(Schema.NullOr(Schema.String)),
	title: Schema.optional(Schema.NullOr(Schema.String)),
	name: Schema.optional(Schema.NullOr(Schema.String)),
	kind: Schema.optional(Schema.NullOr(Schema.String)),
	versionSet: Schema.optional(
		Schema.NullOr(Schema.Struct({ name: Schema.optional(Schema.NullOr(Schema.String)) }))
	),
	revision: Schema.optional(Schema.NullOr(Schema.String)),
	updatedAt: Schema.optional(Schema.NullOr(Schema.String))
});

const AccUpdateResponseSchema = Schema.Struct({
	title: Schema.optional(Schema.NullOr(Schema.String)),
	name: Schema.optional(Schema.NullOr(Schema.String)),
	updatedAt: Schema.optional(Schema.NullOr(Schema.String))
});

const decodeSheets = Schema.decodeUnknownEffect(accListing(AccSheetSchema));
const decodeUpdate = Schema.decodeUnknownOption(AccUpdateResponseSchema);

const trimmed = (v: string | null | undefined): string | null => {
	const s = v?.trim();
	return s ? s : null;
};

export default sync('project_files', 'autodesk_files', {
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
					path: `/construction/sheets/v1/projects/${encodeURIComponent(accProjectId)}/sheets`,
					query: {
						limit: String(ACC_PAGE),
						offset: String(offset),
						...(since === null ? {} : { updatedSince: since })
					},
					output: { kind: 'json' }
				});
				const { results: items, pagination } = yield* decodeSheets(response);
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
					const currentVersion = trimmed(rec.versionSet?.name) ?? trimmed(rec.revision) ?? 'ACC-1';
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
				const count = items.length;
				return { rows, count, more: accMore(offset, count, pagination?.totalResults), newest };
			})
		);
	},
	write: function* (changes, ctx) {
		const acks = [];
		for (const { op, row, $id, $version, reconcile } of changes) {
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
			const sheetPath = `/construction/sheets/v1/projects/${encodeURIComponent(accProjectId)}/sheets/${encodeURIComponent(sheetId)}`;

			if (reconcile) {
				const remote = yield* ctx
					.request({ method: 'GET', path: sheetPath, output: { kind: 'json' } })
					.pipe(Effect.result);
				if (Result.isFailure(remote)) {
					acks.push({
						id: row.id,
						failed: { kind: 'upstream' as const, message: 'Unable to confirm remote sheet state.' }
					});
					continue;
				}
				const decoded = decodeUpdate(remote.success);
				const remoteTitle = Option.isSome(decoded)
					? (trimmed(decoded.value.title) ?? trimmed(decoded.value.name))
					: null;
				const nextVersion = Option.isSome(decoded) ? trimmed(decoded.value.updatedAt) : null;
				if (remoteTitle === row.title.trim()) {
					acks.push({ id: row.id, $id, ...(nextVersion ? { $version: nextVersion } : {}) });
				} else {
					acks.push({
						id: row.id,
						failed: {
							kind: 'upstream' as const,
							message: 'Remote sheet does not reflect local update; leaving unresolved.'
						}
					});
				}
				continue;
			}

			const response = yield* ctx.request({
				method: 'PATCH',
				path: sheetPath,
				headers: $version ? { 'If-Match': $version } : {},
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
