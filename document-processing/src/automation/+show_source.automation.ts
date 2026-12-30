import { automation } from '@norbital-ai/fuselage';
import { escapeHtml, sheetHtml } from '../service/source_file/+service.js';

export default automation({
	mode: 'call',
	description: 'automations.show_source.description',
	input: { source: { kind: 'ref', to: 'source_files' } },
	output: { kind: 'object', fields: { html: { kind: 'text' } } },
	policies: ['reading'],
	starters: ['document_processing', 'document_review'],
	agent: 'never',
	run: function* ({ source }, ctx) {
		const source_files = yield* ctx.query.source_files({
			name: 'default',
			where: { id: { eq: source } },
			limit: 1
		});
		const [held] = source_files.rows;
		if (held === undefined) return yield* ctx.refuse('errors.file_gone');
		if (held.file.mime === 'text/plain') {
			const raw = new TextDecoder().decode(yield* ctx.files.get(held.file));
			return { html: `<pre>${escapeHtml(raw)}</pre>` };
		}
		const read = yield* ctx.convert.ingest(held.file, { pictures: false });
		if (read.kind === 'document') return { html: read.html };
		if (read.kind === 'sheets') return { html: read.sheets.map(sheetHtml).join('') };
		return { html: `<pre>${escapeHtml(JSON.stringify(read.json, null, 2))}</pre>` };
	}
});
