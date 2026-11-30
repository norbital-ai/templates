import { sync } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { ocbcFast } from './service/exports/bank_files.js';
import { exportRows } from './service/exports/export_rows.js';

/** One run's net pay as an OCBC FAST file. */
export default sync('payroll_run', 'ocbc_fast', {
	with: 'file',
	parser: ocbcFast.parser,
	schema: ocbcFast.schema,
	context: { payroll_run_id: { kind: 'ref', to: 'payroll_run' } },
	write: function* ({ context }, ctx) {
		return ocbcFast.records(
			yield* exportRows(ctx.query, context.payroll_run_id).pipe(
				Effect.catchTag('Refusal', (error) =>
					ctx.refuse('errors.payroll_refused', { values: { message: error.message } })
				)
			)
		);
	}
});
