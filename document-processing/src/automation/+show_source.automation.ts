import { automation } from '@norbital-ai/fuselage';

/** A Word, Excel or text file as the page shows it beside the values: its words, or its sheets. */
export default automation({
	mode: 'call',
	description: 'Opens a Word, Excel or text file to show beside the values read from it.',
	input: { source: { kind: 'ref', to: 'source_files' } },
	output: {
		kind: 'object',
		fields: {
			html: { kind: 'text', optional: true },
			sheets: { kind: 'json', optional: true }
		}
	},
	policies: ['reading'],
	agent: 'never',
	run: function* ({ source }, ctx) {
		const { source_files } = yield* ctx.query({
			source_files: { where: { id: { eq: source } }, fields: ['file'], limit: 1 }
		});
		const [held] = source_files.rows;
		if (held === undefined) return yield* ctx.refuse('errors.file_gone');
		const read = yield* ctx.convert.ingest(held.file, { pictures: false });
		return read.kind === 'data' ? { sheets: read.json } : { html: read.html };
	}
});
