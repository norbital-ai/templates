import type { Id, Json, Row, WriteCtx } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { calculated, codesOf, issuesIn, type Check } from '../../../lib/checks.js';
import type { DocumentType } from '../../../lib/document-type.js';
import { corrected, fits, valuesOf, type Correction } from '../../../lib/values.js';

type Change = {
	changed(...fields: readonly ('extracted' | 'corrections' | 'checks')[]): boolean;
	readonly after: Pick<
		Row<'documents'>,
		'document_type_id' | 'extracted' | 'corrections' | 'checks'
	>;
};
type Ctx = WriteCtx<'documents'>;

const typesOf = Effect.fnUntraced(function* (ids: readonly Id<'document_types'>[], ctx: Ctx) {
	if (ids.length === 0) return new Map<string, DocumentType>();
	const { document_types } = yield* ctx.query({
		document_types: {
			where: { id: { in: [...new Set(ids)] } },
			fields: ['sections', 'named_by', 'rules', 'lookups', 'semantic_checks'],
			limit: ids.length
		}
	});
	return new Map<string, DocumentType>(document_types.rows.map((row) => [row.id, row]));
});

/** The first correction its document type has no such value for, or that is the wrong kind of value. */
export const correctable = Effect.fnUntraced(function* (changes: readonly Change[], ctx: Ctx) {
	const touched = changes.filter((change) => change.changed('corrections'));
	const types = yield* typesOf(
		touched.map(({ after }) => after.document_type_id),
		ctx
	);
	for (const change of touched) {
		const { after } = change;
		const values = new Map(
			valuesOf(types.get(after.document_type_id)?.sections ?? null, after.extracted).map((one) => [
				one.path,
				one
			])
		);
		const wrong = (after.corrections ?? []).find((one: Correction) => {
			const held = values.get(one.path);
			return held !== undefined && !fits(held.field, one.value ?? null);
		});
		if (wrong !== undefined)
			return {
				row: changes.indexOf(change),
				name: values.get(wrong.path)?.field.title ?? wrong.path
			};
	}
	return null;
});

/**
 * Each change's checks, calculated again whenever what was read or corrected moves. The reader's own answers
 * (`semantic`, `page`) are kept: only a reading replaces them.
 */
export const rechecked = Effect.fnUntraced(function* (changes: readonly Change[], ctx: Ctx) {
	const moved = (change: Change) => change.changed('extracted', 'corrections', 'checks');
	const types = yield* typesOf(
		changes.filter(moved).map(({ after }) => after.document_type_id),
		ctx
	);
	const asked = changes.map((change) => {
		const type = moved(change) ? types.get(change.after.document_type_id) : undefined;
		if (type === undefined) return null;
		const values: Json = corrected(change.after.extracted, change.after.corrections);
		return { type, values, codes: codesOf(type, values), checks: change.after.checks ?? [] };
	});
	const codes = asked.flatMap((one) => one?.codes ?? []);
	const { lookup_entries } =
		codes.length === 0
			? { lookup_entries: { rows: [] } }
			: yield* ctx.query({
					lookup_entries: {
						where: {
							code: { in: [...new Set(codes.map(({ code }) => code))] },
							table_id: { is: { key: { in: [...new Set(codes.map(({ table }) => table))] } } }
						},
						fields: ['code', 'label', 'attributes'],
						table_id: { fields: ['key'] },
						limit: 10_000
					}
				});
	const entries = lookup_entries.rows.map((row) => ({
		table: row.table_id?.key ?? '',
		code: row.code,
		label: row.label,
		attributes: row.attributes
	}));
	return asked.map((one) => {
		if (one === null) return {};
		const checks: readonly Check[] = [
			...calculated(one.type, one.values, entries),
			...one.checks.filter((check) => check.kind === 'semantic' || check.kind === 'page')
		];
		return { checks, issues: issuesIn(checks) };
	});
});
