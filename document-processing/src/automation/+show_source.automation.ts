import { automation } from '@norbital-ai/fuselage';
import { escapeHtml, parseCsvSheet } from '../lib/source-file.js';

export default automation({
	mode: 'call',
	description: 'automations.show_source.description',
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
		const source_files = yield* ctx.query.source_files({
			name: 'default',
			where: { id: { eq: source } },
			limit: 1
		});
		const [held] = source_files.rows;
		if (held === undefined) return yield* ctx.refuse('errors.file_gone');
		if (held.file.mime.startsWith('text/')) {
			const raw = new TextDecoder().decode(yield* ctx.files.get(held.file));
			if (held.file.mime === 'text/csv') return { sheets: parseCsvSheet(raw, held.title) };
			return { html: `<pre>${escapeHtml(raw)}</pre>` };
		}
		const read = yield* ctx.convert.ingest(held.file, { pictures: false });
		return read.kind === 'data' ? { sheets: read.json } : { html: read.html };
	}
});
