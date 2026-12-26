import { automation, id_of, type BodyError } from '@norbital-ai/fuselage';
import { Effect, Option, Schema } from 'effect';
import { calculated, codesOf, type Check } from '../lib/checks.js';
import type { DocumentType } from '../lib/document-type.js';
import { corrected } from '../lib/values.js';

const decodeTableId = Schema.decodeUnknownOption(id_of('lookup_tables'));

export default automation({
	description: 'automations.recheck_documents.description',
	on: [{ model: 'lookup_entries', verbs: ['create', 'update', 'delete'] }],
	batch: '2s',
	retry: { attempts: 3, backoff: '2s' },
	policies: ['reading'],
	agent: 'never',
	run: function* (_, ctx) {
		let tableKeys: ReadonlySet<string> | null = null;
		const trigger = ctx.trigger;
		if (trigger.kind === 'system' && trigger.cause === 'write' && trigger.overflow !== true) {
			const liveIds = trigger.changes
				.filter((change) => change.verb !== 'delete')
				.map((change) => change.id);
			const deletedTableIds = trigger.changes.flatMap((change) =>
				change.verb === 'delete' ? Option.toArray(decodeTableId(change.refs?.['table_id'])) : []
			);
			const liveTableIds =
				liveIds.length === 0
					? []
					: (yield* ctx.query.lookup_entries({
							name: 'row',
							where: { id: { in: liveIds } },
							omit: ['attributes'],
							limit: liveIds.length
						})).rows.map((row) => row.table_id);
			const tableIds = [...new Set([...liveTableIds, ...deletedTableIds])];
			if (tableIds.length === 0) return;
			const lookup_tables = yield* ctx.query.lookup_tables({
				name: 'default',
				where: { id: { in: tableIds } },
				limit: tableIds.length
			});
			tableKeys = new Set(lookup_tables.rows.map((row) => row.key));
			if (tableKeys.size === 0) return;
		}

		const document_types = yield* ctx.query.document_types({
			name: 'default',
			omit: ['guidance']
		});
		const affectedTypes = new Map<string, DocumentType>();
		for (const type of document_types.rows) {
			const lookups = type.lookups ?? [];
			if (lookups.length === 0) continue;
			if (tableKeys === null || lookups.some((lookup) => tableKeys.has(lookup.table))) {
				affectedTypes.set(type.id, type);
			}
		}
		const typeIds = [...affectedTypes.keys()].flatMap((id) =>
			Option.toArray(Schema.decodeUnknownOption(id_of('document_types'))(id))
		);
		if (typeIds.length === 0) return;

		yield* ctx.query.documents(
			{
				name: 'recheck',
				where: {
					status: { eq: 'needs_review' },
					document_type_id: { in: typeIds }
				},
				limit: 250
			},
			function* (batch): Effect.fn.Return<void, BodyError> {
				const prepared = batch.flatMap((doc) => {
					const type = affectedTypes.get(doc.document_type_id);
					if (type === undefined) return [];
					const values = corrected(doc.extracted, doc.corrections);
					return [{ doc, type, values, codes: codesOf(type, values) }];
				});
				const codes = prepared.flatMap((item) => item.codes);
				const lookup_entries =
					codes.length === 0
						? { rows: [] }
						: yield* ctx.query.lookup_entries({
								name: 'default',
								where: {
									code: { in: [...new Set(codes.map(({ code }) => code))] },
									table_id: {
										is: { key: { in: [...new Set(codes.map(({ table }) => table))] } }
									}
								}
							});
				const entries = lookup_entries.rows.map((row) => ({
					table: row.table_id?.key ?? '',
					code: row.code,
					label: row.label,
					attributes: row.attributes
				}));
				const updates = prepared.flatMap(({ doc, type, values }) => {
					const held = doc.checks ?? [];
					const next: readonly Check[] = [
						...calculated(type, values, entries),
						...held.filter((check) => check.kind === 'semantic' || check.kind === 'page')
					];
					if (JSON.stringify(next) === JSON.stringify(held)) return [];
					return [{ target: doc, set: { checks: next } }];
				});
				if (updates.length > 0) yield* ctx.update.documents(updates);
			}
		);
	}
});
