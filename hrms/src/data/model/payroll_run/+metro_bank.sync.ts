import { sync } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { metroBank } from './service/exports/bank_files.js';
import { exportRows } from './service/exports/export_rows.js';

/** One run's net pay as a Metrobank file. */
export default sync('payroll_run', 'metro_bank', {
	with: 'file',
	parser: metroBank.parser,
	schema: metroBank.schema,
	context: { payroll_run_id: { kind: 'ref', to: 'payroll_run' } },
	write: function* ({ context }, ctx) {
		return metroBank.records(
			yield* exportRows(ctx.query, context.payroll_run_id).pipe(
				Effect.catchTag('Refusal', (error) =>
					ctx.refuse('errors.payroll_refused', { values: { message: error.message } })
				)
			)
		);
	}
});
