import { Effect, Schema, SchemaIssue } from 'effect';
import { input_schema } from '@norbital-ai/fuselage';
import { serialDay, type WorkOrder } from './+service.js';

const text = Schema.optionalKey(Schema.String);
const decimal = Schema.optionalKey(Schema.FiniteFromString);

const day = Schema.String.check(
	Schema.makeFilter(
		(value: string) => Schema.is(input_schema({ kind: 'date' }))(value) || 'Not a calendar day'
	)
);

const WORK_ORDER_ROW = Schema.Struct({
	site: Schema.String,
	postal_code: text,
	unit_number: text,
	latitude: decimal,
	longitude: decimal,
	scheduled_for: day,
	title: Schema.String,
	nature: text,
	description: text,
	assignee_contact: text,
	external_ref: text
});

const REQUIRED = ['site', 'scheduled_for', 'title'];
const issues = SchemaIssue.makeFormatterStandardSchemaV1();

export class SheetInvalid extends Schema.TaggedError<SheetInvalid>()('SheetInvalid', {
	message: Schema.String
}) {}

const formatRowIssues = (index: number, failure: Schema.SchemaError): string[] =>
	issues(failure.issue).issues.map((issue) => {
		const segment = issue.path?.[0] ?? '';
		const column = String(typeof segment === 'object' ? segment.key : segment);
		const detail =
			column === 'scheduled_for'
				? `${issue.message}; expected a calendar day (YYYY-MM-DD or an xlsx date serial).`
				: issue.message;
		return `Row ${index + 1}: ${column}: ${detail}`;
	});

export const decodeWorkOrders = Effect.fnUntraced(function* (
	records: readonly Record<string, string>[]
) {
	const headers = new Set(records.flatMap((row) => Object.keys(row)));
	const missing = REQUIRED.filter((column) => !headers.has(column));
	if (missing.length > 0)
		return yield* new SheetInvalid({
			message: missing.map((column) => `Header: ${column}: Missing column`).join('\n')
		});
	const errors: string[] = [];
	const rows: WorkOrder[] = [];
	records.forEach((record, index) => {
		const serial = record.scheduled_for;
		const decoded = Schema.decodeUnknownResult(WORK_ORDER_ROW)(
			serial !== undefined && /^\d{1,6}$/.test(serial)
				? { ...record, scheduled_for: serialDay(serial) }
				: record,
			{ errors: 'all' }
		);
		if (decoded._tag === 'Success') {
			rows.push(decoded.success);
			return;
		}
		errors.push(...formatRowIssues(index, decoded.failure));
	});
	if (errors.length > 0) return yield* new SheetInvalid({ message: errors.join('\n') });
	return rows;
});
