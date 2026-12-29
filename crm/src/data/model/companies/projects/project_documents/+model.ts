import { model } from '@norbital-ai/fuselage';
import { projectCustomerRows } from '../../../../../service/customer/io.js';
import { readable } from '../../../../../service/evidence/+service.js';
import { deriveFrom } from '../../../../../service/evidence/io.js';
import { wrongLink } from '../../../../../service/google_doc/+service.js';

/**
 * A document of a company or of one of its jobs: a Google Doc by its link, a file, or text. `write_meeting_document`
 * adds each meeting to the Google Docs marked `meeting_notes`: the job's, else the company's own.
 */
export default model('project_documents', {
	description: 'models.project_documents.description',
	icon: 'lucide:file-text',
	record_label: 'record.title',
	fields: {
		title: { kind: 'text' },
		kind: { kind: 'enum', values: ['brief', 'supporting'], optional: true },
		markdown_body: { kind: 'text', format: 'markdown', optional: true },
		google_doc: { kind: 'text', format: 'url', optional: true },
		meeting_notes: { kind: 'bool', default: false },
		attachment: { kind: 'file', accept: ['*/*'], max: '20MiB', optional: true },
		received_on: { kind: 'date', optional: true },
		company: { kind: 'ref', to: 'companies', inverse: 'project_documents', optional: true },
		project_id: { kind: 'ref', to: 'projects', inverse: 'documents', optional: true }
	},
	queries: {
		default: {
			fields: 'all',
			company: { fields: ['name'] },
			project_id: { fields: ['name'] }
		},
		// what a job's scope and a customer's profile are extracted from
		evidence: { fields: ['title', 'markdown_body', 'attachment', 'company', 'project_id'] },
		// a document by its title and link, without its text
		card: { fields: ['title', 'company', 'project_id', 'google_doc', 'meeting_notes'] }
	},
	create: {
		fields: 'all',
		filled: { fields: ['company'] },
		transform: function* (changes, ctx) {
			const row = wrongLink(changes);
			if (row >= 0)
				return yield* ctx.refuse('errors.google_doc_link', { field: 'google_doc', row });
			return yield* projectCustomerRows(changes, ctx);
		},
		// an uploaded document extracts its job's scope and customer's profile
		effect: function* (changes, ctx) {
			yield* deriveFrom(changes.map(({ after }) => after).filter(readable), ctx);
		}
	},
	update: {
		fields: 'all',
		transform: function* (changes, ctx) {
			const row = wrongLink(changes);
			if (row >= 0)
				return yield* ctx.refuse('errors.google_doc_link', { field: 'google_doc', row });
			return yield* projectCustomerRows(changes, ctx);
		},
		// a changed document re-extracts its job's scope and customer's profile; a moved one also the ones it left
		effect: function* (changes, ctx) {
			yield* deriveFrom(
				changes
					.filter(
						({ before, after }) =>
							before.title !== after.title ||
							before.markdown_body !== after.markdown_body ||
							before.attachment?.id !== after.attachment?.id ||
							before.project_id !== after.project_id ||
							before.company !== after.company
					)
					.flatMap(({ before, after }) => [before, after])
					.filter(readable),
				ctx
			);
		}
	},
	// a wrong entry is an administrator's to remove, and no policy grants it; what still links to it holds it back
	delete: {}
});
