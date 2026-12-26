import type { Id, Json, Row, WriteCtx } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { calculated, codesOf, issuesIn, type Check } from '../../../lib/checks.js';
import type { DocumentType } from '../../../lib/document-type.js';
import { corrected, dedupeCorrections, invalidCorrection } from '../../../lib/values.js';

type Change = {
	changed(...fields: readonly ('extracted' | 'corrections' | 'checks' | 'status')[]): boolean;
	readonly before: Pick<Row<'documents'>, 'status'>;
	readonly after: Pick<
		Row<'documents'>,
		'document_type_id' | 'status' | 'extracted' | 'corrections' | 'checks'
	>;
};
type Ctx = WriteCtx<'documents'>;

const needsRecheck = (change: Change) =>
	change.changed('extracted', 'corrections', 'checks') ||
	(change.after.status === 'approved' && change.before.status !== 'approved') ||
	(change.after.status === 'needs_review' &&
		(change.before.status === 'approved' || change.before.status === 'rejected'));

const typesOf = Effect.fnUntraced(function* (ids: readonly Id<'document_types'>[], ctx: Ctx) {
	const unique = [...new Set(ids)];
	if (unique.length === 0) return new Map<string, DocumentType>();
	const document_types = yield* ctx.query.document_types({
		name: 'default',
		where: { id: { in: unique } },
		limit: unique.length
	});
	return new Map<string, DocumentType>(document_types.rows.map((row) => [row.id, row]));
});

export const evaluateChanges = Effect.fnUntraced(function* (changes: readonly Change[], ctx: Ctx) {
	const neededTypeIds = changes.flatMap((change) =>
		change.changed('corrections') || needsRecheck(change) ? [change.after.document_type_id] : []
	);
	const types = yield* typesOf(neededTypeIds, ctx);

	for (const [row, change] of changes.entries()) {
		if (!change.changed('corrections')) continue;
		const type = types.get(change.after.document_type_id);
		const invalid = invalidCorrection(
			type?.sections,
			change.after.extracted,
			change.after.corrections
		);
		if (invalid !== null) return { wrong: { row, name: invalid }, checks: [] as const };
	}

	const asked = changes.map((change) => {
		if (!needsRecheck(change)) return null;
		const type = types.get(change.after.document_type_id);
		if (type === undefined) return null;
		const values: Json = corrected(
			change.after.extracted,
			dedupeCorrections(change.after.corrections)
		);
		return { type, values, codes: codesOf(type, values), checks: change.after.checks ?? [] };
	});

	const codes = asked.flatMap((one) => one?.codes ?? []);
	const lookup_entries =
		codes.length === 0
			? { rows: [] }
			: yield* ctx.query.lookup_entries({
					name: 'default',
					where: {
						code: { in: [...new Set(codes.map(({ code }) => code))] },
						table_id: { is: { key: { in: [...new Set(codes.map(({ table }) => table))] } } }
					}
				});
	const entries = lookup_entries.rows.map((row) => ({
		table: row.table_id?.key ?? '',
		code: row.code,
		label: row.label,
		attributes: row.attributes
	}));
	const checks = asked.map((one) => {
		if (one === null) return {};
		const next: readonly Check[] = [
			...calculated(one.type, one.values, entries),
			...one.checks.filter((check) => check.kind === 'semantic' || check.kind === 'page')
		];
		return { checks: next, issues: issuesIn(next) };
	});
	return { wrong: null, checks };
});
