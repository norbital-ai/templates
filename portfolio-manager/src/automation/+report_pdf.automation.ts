import { Effect } from 'effect';
import { automation } from '@norbital-ai/fuselage';

/** A report as its subscribers receive it: the same record view, printed, for a reader to keep. */
export default automation({
	description: 'automations.report_pdf.description',
	input: { report: { kind: 'rows', of: 'report' } },
	output: {
		kind: 'object',
		fields: { files: { kind: 'file', many: true, accept: ['application/pdf'], max: '4MiB' } }
	},
	// the sent copy's authority, so both print the same
	policies: ['portfolio_automation'],
	starters: ['portfolio_manage', 'portfolio_read'],
	run: function* ({ report }, ctx) {
		const files = yield* Effect.forEach(report, (one) =>
			ctx.convert
				.record('report', one.id, { to: 'pdf', name: `portfolio-report-${one.for_date}.pdf` })
				.pipe(
					Effect.flatMap(({ bytes, name, mime }) =>
						ctx.files.put(bytes, { name, mime, for: 'report_pdf' })
					)
				)
		);
		return { files };
	}
});
