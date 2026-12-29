import type { AutomationCtx, Id, Row, WriteCtx } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { evaluateRuleFormula } from '../cel_rules/io.js';
import type { DocumentType } from '../document_type/+service.js';
import {
	buildRecheckPatches,
	firstInvalidCorrection,
	needsRecheck,
	prepareRecheckTargets,
	type Entry,
	type RecheckChangeInput
} from './+service.js';

type Change = {
	changed(...fields: readonly ('extracted' | 'corrections' | 'checks' | 'status')[]): boolean;
	readonly before: Pick<Row<'documents'>, 'status'>;
	readonly after: Pick<
		Row<'documents'>,
		'document_type_id' | 'status' | 'extracted' | 'corrections' | 'checks'
	>;
};

type LookupQueryCtx = Pick<WriteCtx<'documents'>, 'query'> | Pick<AutomationCtx, 'query'>;

const toInput = (change: Change): RecheckChangeInput => ({
	changedCorrections: change.changed('corrections'),
	changedRecheckFields: change.changed('extracted', 'corrections', 'checks'),
	beforeStatus: change.before.status,
	afterStatus: change.after.status,
	documentTypeId: change.after.document_type_id,
	extracted: change.after.extracted,
	corrections: change.after.corrections,
	checks: change.after.checks
});

const typesOf = Effect.fnUntraced(function* (
	ids: readonly Id<'document_types'>[],
	ctx: WriteCtx<'documents'>
) {
	const unique = [...new Set(ids)];
	if (unique.length === 0) return new Map<string, DocumentType>();
	const document_types = yield* ctx.query.document_types({
		name: 'default',
		where: { id: { in: unique } },
		limit: unique.length
	});
	return new Map<string, DocumentType>(document_types.rows.map((row) => [row.id, row]));
});

export const loadLookupEntries = Effect.fnUntraced(function* (
	codes: readonly { readonly table: string; readonly code: string }[],
	ctx: LookupQueryCtx
) {
	if (codes.length === 0) return [];
	const lookup_entries = yield* ctx.query.lookup_entries({
		name: 'default',
		where: {
			code: { in: [...new Set(codes.map(({ code }) => code))] },
			table_id: { is: { key: { in: [...new Set(codes.map(({ table }) => table))] } } }
		}
	});
	return lookup_entries.rows.map((row) => ({
		table: row.table_id?.key ?? '',
		code: row.code,
		label: row.label,
		attributes: row.attributes
	}));
});

export const evaluateChanges = Effect.fnUntraced(function* (
	changes: readonly Change[],
	ctx: WriteCtx<'documents'>
) {
	const inputs = changes.map(toInput);
	const neededTypeIds = changes.flatMap((change, index) => {
		const input = inputs[index];
		return input !== undefined && (input.changedCorrections || needsRecheck(input))
			? [change.after.document_type_id]
			: [];
	});
	const types = yield* typesOf(neededTypeIds, ctx);

	const wrong = firstInvalidCorrection(inputs, types);
	if (wrong !== null) return { wrong, checks: [] as const };

	const prepared = prepareRecheckTargets(inputs, types);
	const entries = yield* loadLookupEntries(
		prepared.flatMap((one) => one?.codes ?? []),
		ctx
	);
	return { wrong: null, checks: buildRecheckPatches(prepared, entries, evaluateRuleFormula) };
});
