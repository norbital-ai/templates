import { model } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { validateDocumentTemplate } from '../../../../lib/order-document/order-document.js';

const POSITIVE_INT_RE = /^[1-9]\d*$/;
const parseVersion = (version: string) =>
	POSITIVE_INT_RE.test(version) ? Number.parseInt(version, 10) : null;
export default model('document_templates', {
	record_label: 'record.title',
	description: 'models.document_templates.description',
	fields: {
		// the case an order prints it for; an order picks the case's newest published version in its language
		kind: { kind: 'enum', values: ['quotation', 'sales_contract', 'purchase_contract'] },
		locale: { kind: 'enum', values: ['en', 'zh'] },
		version: { kind: 'text' },
		title: { kind: 'text' },
		body: { kind: 'text', default: '{agreement}' },
		print_layout: { kind: 'file', accept: ['text/html'], max: '3MiB', optional: true },
		letterhead: { kind: 'file', accept: ['image/png'], max: '512KiB', optional: true },
		contract_stamp: { kind: 'file', accept: ['image/png'], max: '512KiB', optional: true },
		status: {
			kind: 'state',
			initial: 'draft',
			states: { draft: { to: ['published'] }, published: {} }
		}
	},
	queries: {
		default: { fields: 'all' },
		// which version of a case's layout comes next
		versions: { fields: ['kind', 'locale', 'version'] }
	},
	indexes: { search: { text: ['title'] } },
	create: {
		fields: [
			'kind',
			'locale',
			'version',
			'title',
			'body',
			'print_layout',
			'letterhead',
			'contract_stamp'
		],
		// a new layout is the case's next version in its language
		filled: { fields: ['version'] },
		transform: function* (changes, ctx) {
			for (const [i, { after }] of changes.entries()) {
				if (after.body !== undefined) {
					yield* validateDocumentTemplate(after.body).pipe(
						Effect.catchTag('DocumentUnavailable', () =>
							ctx.refuse('errors.document_template_invalid', { row: i, field: 'body' })
						)
					);
				}
				if (after.version && parseVersion(after.version) === null)
					return yield* ctx.refuse('errors.document_template_invalid', {
						row: i,
						field: 'version'
					});
			}
			const existing = yield* ctx.query.document_templates({
				name: 'versions',
				where: { kind: { in: changes.map(({ after }) => after.kind) } }
			});
			const taken = existing.rows.map(({ kind, locale, version }) => ({ kind, locale, version }));
			return changes.map(({ set, after }) => {
				if (after.version) {
					taken.push({ ...after, version: after.version });
					return set;
				}
				const version = String(
					Math.max(
						0,
						...taken
							.filter((row) => row.kind === after.kind && row.locale === after.locale)
							.map((row) => parseVersion(row.version) ?? 0)
					) + 1
				);
				taken.push({ ...after, version });
				return { ...set, version };
			});
		}
	},
	update: {
		fields: ['title', 'body', 'print_layout', 'letterhead', 'contract_stamp', 'status'],
		transform: function* (changes, ctx) {
			for (const [i, { after }] of changes.entries())
				yield* validateDocumentTemplate(after.body).pipe(
					Effect.catchTag('DocumentUnavailable', () =>
						ctx.refuse('errors.document_template_invalid', { row: i, field: 'body' })
					)
				);
			return changes.map(({ set }) => set);
		}
	},
	// a published layout is the evidence a sealed agreement was rendered from
	constraints: { published: { locked: { status: { eq: 'published' } } } }
});
