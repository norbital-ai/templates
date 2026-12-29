import { sync } from '@norbital-ai/fuselage';
import en from '../../../i18n/+messages.js';
import zh from '../../../i18n/+zh.messages.js';
import { fileName, report } from '../../../service/report/+service.js';

/** One document as a PDF or Word file. */
export default sync('documents', 'report', {
	with: 'file',
	parser: [],
	context: {
		document: { kind: 'ref', to: 'documents' },
		language: { kind: 'enum', values: ['en', 'zh'] }
	},
	write: function* ({ context }, ctx) {
		const documents = yield* ctx.query.documents({
			name: 'default',
			where: { id: { eq: context.document } },
			limit: 1
		});
		const [document] = documents.rows;
		if (document?.document_type_id == null) return yield* ctx.refuse('errors.document_gone');
		return {
			name: fileName(document),
			document: {
				html: report(
					{
						...document,
						type: document.document_type_id,
						reviewer: document.reviewed_by?.name ?? null
					},
					context.language,
					context.language === 'zh' ? zh : en
				)
			}
		};
	}
});
