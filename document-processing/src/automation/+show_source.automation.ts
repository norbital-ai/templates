import { automation } from '@norbital-ai/fuselage';
import { escapeHtml, parseCsvSheet, sheetHtml } from '../lib/source-file.js';

export default automation({
	mode: 'call',
	description: 'automations.show_source.description',
	input: { source: { kind: 'ref', to: 'source_files' } },
	output: { kind: 'object', fields: { html: { kind: 'text' } } },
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
			if (held.file.mime === 'text/csv') return { html: sheetHtml(parseCsvSheet(raw, held.title)) };
			return { html: `<pre>${escapeHtml(raw)}</pre>` };
		}
		const read = yield* ctx.convert.ingest(held.file, { pictures: false });
		if (read.kind === 'document') return { html: read.html };
		if (read.kind === 'sheets') return { html: read.sheets.map(sheetHtml).join('') };
		return { html: `<pre>${escapeHtml(JSON.stringify(read.json, null, 2))}</pre>` };
	}
});
