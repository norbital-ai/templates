import {
	automation,
	id_of,
	type AutomationCtx,
	type BodyError,
	type Id
} from '@norbital-ai/fuselage';
import { Effect, Option, Schema } from 'effect';
import { evaluateRuleFormula } from '../service/cel_rules/io.js';
import {
	codesOf,
	mergeDocumentChecks,
	selectAffectedDocumentTypes
} from '../service/checks/+service.js';
import { loadLookupEntries } from '../service/checks/io.js';
import { corrected } from '../service/values/+service.js';

const decodeTableId = Schema.decodeUnknownOption(id_of('lookup_tables'));
const decodeDocumentTypeId = Schema.decodeUnknownOption(id_of('document_types'));

const resolveChangedTableKeys = Effect.fnUntraced(function* (
	changes: readonly {
		readonly verb: 'create' | 'update' | 'delete';
		readonly id: Id<'lookup_entries'>;
		readonly refs?: Readonly<Record<string, string>>;
	}[],
	ctx: Pick<AutomationCtx, 'query'>
) {
	const liveIds = changes.filter((change) => change.verb !== 'delete').map((change) => change.id);
	const deletedTableIds = changes.flatMap((change) =>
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
	if (tableIds.length === 0) return new Set<string>();
	const lookup_tables = yield* ctx.query.lookup_tables({
		name: 'default',
		where: { id: { in: tableIds } },
		limit: tableIds.length
	});
	return new Set(lookup_tables.rows.map((row) => row.key));
});

export default automation({
	description: 'automations.recheck_documents.description',
	on: [{ model: 'lookup_entries', verbs: ['create', 'update', 'delete'] }],
	batch: '2s',
	retry: { attempts: 3, backoff: '2s' },
	policies: ['reading'],
	agent: 'never',
	run: function* (_, ctx) {
		const trigger = ctx.trigger;
		const tableKeys =
			trigger.kind === 'system' && trigger.cause === 'write' && trigger.overflow !== true
				? yield* resolveChangedTableKeys(trigger.changes, ctx)
				: null;
		if (tableKeys !== null && tableKeys.size === 0) return;

		const document_types = yield* ctx.query.document_types({
			name: 'default',
			omit: ['guidance']
		});
		const affectedTypes = selectAffectedDocumentTypes(document_types.rows, tableKeys);
		const typeIds = [...affectedTypes.keys()].flatMap((id) =>
			Option.toArray(decodeDocumentTypeId(id))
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
				const entries = yield* loadLookupEntries(
					prepared.flatMap((item) => item.codes),
					ctx
				);
				const updates = prepared.flatMap(({ doc, type, values }) => {
					const held = doc.checks ?? [];
					const { checks: next } = mergeDocumentChecks(
						type,
						values,
						entries,
						held,
						evaluateRuleFormula
					);
					if (JSON.stringify(next) === JSON.stringify(held)) return [];
					return [{ target: doc, set: { checks: next } }];
				});
				if (updates.length > 0) yield* ctx.update.documents(updates);
			}
		);
	}
});
