// A sheet through a model's file sync, as a table's toolbar does it: uploaded, imported in one run, and the run's end
// read back; and what the sync's Export writes.
import ExcelJSBrowser from 'exceljs/dist/exceljs.bare.min.js';
import type { Id } from '@norbital-ai/fuselage';
import type { ActFailure } from '@norbital-ai/fuselage/errors';
import {
	runAutomation,
	type Caller,
	type JobResult,
	type Kit
} from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';

/** A sheet's cells, header first. */
export type Sheet = readonly (readonly (string | number | boolean | null)[])[];
const csv = (sheet: Sheet) =>
	sheet
		.map((row) =>
			row
				.map((cell) => {
					const text = cell === null ? '' : String(cell);
					return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
				})
				.join(',')
		)
		.join('\n');

const Ended = Schema.NullOr(
	Schema.Struct({
		applied: Schema.optionalKey(Schema.Boolean),
		pending_approval: Schema.optionalKey(Schema.Boolean),
		created: Schema.optionalKey(Schema.Number),
		updated: Schema.optionalKey(Schema.Number),
		findings: Schema.optionalKey(
			Schema.Array(
				Schema.Struct({
					at: Schema.Number,
					field: Schema.optionalKey(Schema.String),
					message: Schema.String
				})
			)
		)
	})
);
type Started = Effect.Effect<JobResult, ActFailure>;

/** Cells as an Excel workbook's bytes: a `Date` is a real date cell, or a date-time one, as a time clock's export holds. */
export const workbookOf = (rows: readonly (readonly (string | number | Date | null)[])[]) =>
	Effect.promise(async () => {
		const workbook = new ExcelJSBrowser.Workbook();
		const sheet = workbook.addWorksheet('Sheet1');
		sheet.addRows(rows.map((row) => [...row]));
		sheet.eachRow((row) =>
			row.eachCell((cell) => {
				if (cell.value instanceof Date)
					cell.numFmt = cell.value.getTime() % 86_400_000 === 0 ? 'yyyy-mm-dd' : 'yyyy-mm-dd hh:mm';
			})
		);
		return new Uint8Array(await workbook.xlsx.writeBuffer());
	});

/**
 * A sheet imported as `who` (the administrator unless named): the refusal its sync's `read` gave, else whether it was
 * applied or held for approval, its counts, and each finding as `<row> <column>: <message>`.
 */
export const imported = (
	t: Kit,
	field: `${string}.$import.${string}`,
	sheet: Sheet | Uint8Array,
	who: Caller | undefined,
	start: (caller: Caller, file: Id<'sys_file'>) => Started
) =>
	Effect.gen(function* () {
		const caller = who ?? (yield* t.as(t.admin));
		const upload = yield* caller.upload(
			field,
			sheet instanceof Uint8Array
				? {
						name: 'sheet.xlsx',
						mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
						bytes: sheet
					}
				: { name: 'sheet.csv', mime: 'text/csv', bytes: new TextEncoder().encode(csv(sheet)) }
		);
		if (upload.kind !== 'committed') throw new Error('The sheet was not stored.');
		const run = yield* runAutomation(t, start(caller, upload.output.id));
		const output = Schema.decodeUnknownSync(Ended)(run.output);
		const [stopped] = output?.applied === false ? (output.findings ?? []) : [];
		return {
			refused: stopped === undefined ? null : `Row ${stopped.at}: ${stopped.message}`,
			applied: output?.applied ?? null,
			pending: output?.pending_approval === true,
			created: output?.created ?? 0,
			updated: output?.updated ?? 0,
			findings: (output?.findings ?? []).map(({ at, field: column, message }) =>
				column === undefined ? `${at}: ${message}` : `${at} ${column}: ${message}`
			)
		};
	});

/** What a sync's Export writes for the administrator, as CSV text. */
export const exported = (t: Kit, start: (caller: Caller) => Started) =>
	Effect.gen(function* () {
		const run = yield* runAutomation(t, start(yield* t.as(t.admin)));
		const { file } = Schema.decodeUnknownSync(
			Schema.Struct({ file: Schema.Struct({ id: Schema.String }) })
		)(run.output);
		const key = yield* t.db.value(Schema.String, {
			text: 'SELECT key FROM sys_file WHERE id = $1',
			params: [file.id]
		});
		const bytes = t.fakes.files.blobs.get(key);
		if (bytes === undefined) throw new Error('The export wrote no file.');
		return new TextDecoder().decode(bytes).replaceAll('\r\n', '\n').trim();
	});
