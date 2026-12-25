import { Effect } from 'effect';
import { model } from '@norbital-ai/fuselage';
import { correctable, rechecked } from './recheck.js';

export default model('documents', {
	description: 'models.documents.description',
	icon: 'lucide:file-check-2',
	record_label: 'record.title == null ? record.doc_no : record.title',
	fields: {
		doc_no: { kind: 'seq', pattern: 'DOC-{yyyy}-{0000}' },
		title: { kind: 'text', optional: true },
		status: {
			kind: 'state',
			initial: 'reading',
			states: {
				reading: { to: ['needs_review', 'failed'] },
				failed: { to: ['reading', 'needs_review'] },
				needs_review: { to: ['reading', 'approved', 'rejected'] },
				approved: { to: ['needs_review'] },
				rejected: { to: ['needs_review'] }
			}
		},
		document_type_id: { kind: 'ref', to: 'document_types', inverse: 'documents' },
		/** Why the last reading failed, in its own words. */
		read_error: { kind: 'text', optional: true },
		/** The values as read. What a person corrected stays in `corrections`, so a second reading never loses it. */
		extracted: { kind: 'json', optional: true },
		corrections: {
			kind: 'json',
			optional: true,
			shape: {
				kind: 'object',
				many: true,
				fields: { path: { kind: 'text' }, value: { kind: 'json', optional: true } }
			}
		},
		/** Where each value, and the evidence of each `check:<name>`, is in the files. Boxes are fractions of the page. */
		places: {
			kind: 'json',
			optional: true,
			shape: {
				kind: 'object',
				many: true,
				fields: {
					path: { kind: 'text' },
					file: { kind: 'text' },
					page: { kind: 'int', min: 1 },
					quote: { kind: 'text', optional: true },
					box: {
						kind: 'object',
						optional: true,
						fields: {
							x: { kind: 'number' },
							y: { kind: 'number' },
							w: { kind: 'number' },
							h: { kind: 'number' }
						}
					},
					by: { kind: 'enum', values: ['reader', 'person'] }
				}
			}
		},
		checks: {
			kind: 'json',
			optional: true,
			shape: {
				kind: 'object',
				many: true,
				fields: {
					kind: { kind: 'enum', values: ['required', 'rule', 'lookup', 'semantic', 'page'] },
					name: { kind: 'text' },
					status: { kind: 'enum', values: ['pass', 'warn', 'fail'] },
					problem: {
						kind: 'enum',
						optional: true,
						values: [
							'no_value',
							'broken',
							'no_code',
							'not_listed',
							'no_reference',
							'not_a_number',
							'different',
							'too_high',
							'too_low',
							'too_far',
							'not_answered',
							'no_evidence',
							'unreadable'
						]
					},
					path: { kind: 'text', optional: true },
					detail: { kind: 'text', optional: true },
					code: { kind: 'text', optional: true },
					read: { kind: 'text', optional: true },
					reference: { kind: 'text', optional: true }
				}
			}
		},
		/** The checks that did not pass. */
		issues: { kind: 'int', default: 0, min: 0 },
		review_note: { kind: 'text', optional: true },
		reviewed_by: { kind: 'ref', to: 'sys_user', optional: true },
		reviewed_at: { kind: 'instant', optional: true }
	},
	constraints: {
		approved: {
			locked: { status: { eq: 'approved' } },
			except: ['status', 'review_note', 'reviewed_by', 'reviewed_at'],
			message: 'errors.document_approved'
		}
	},
	indexes: {
		find: { text: ['doc_no', 'title'] },
		status: { on: ['status'] },
		document_type_id: { on: ['document_type_id'] }
	},
	queries: {
		default: {
			fields: 'all',
			document_type_id: {
				fields: ['title', 'sections', 'named_by', 'guidance', 'rules', 'lookups', 'semantic_checks']
			},
			reviewed_by: { fields: ['name'] },
			sources: { fields: ['title', 'file'] }
		},
		row: { fields: 'all' },
		/** What a reading works from: it takes minutes, and an edit of anything here meanwhile stops its write. */
		reading: {
			fields: ['doc_no', 'title', 'status', 'corrections', 'places', 'created_by'],
			document_type_id: {
				fields: ['title', 'sections', 'named_by', 'guidance', 'rules', 'lookups', 'semantic_checks']
			},
			sources: { fields: ['title', 'file'] }
		}
	},
	create: {
		fields: ['document_type_id', 'title'],
		sources: { fields: ['title', 'file'] },
		transform: function* (changes, ctx) {
			const { document_types, source_files } = yield* Effect.all(
				{
					document_types: ctx.query.document_types({
						name: 'default',
						where: {
							id: { in: changes.map(({ set }) => set.document_type_id) },
							status: { eq: 'published' }
						},
						limit: changes.length
					}),
					// the files come inside the document, or beside it in the same act
					source_files: ctx.query.source_files({
						name: 'default',
						where: { document_id: { in: changes.map(({ after }) => after.id) } },
						as_of: 'write',
						limit: 10_000
					})
				},
				{ concurrency: 'unbounded' }
			);
			const filed = new Set(source_files.rows.map((row) => row.document_id));
			const bare = changes.findIndex(({ after }) => !filed.has(after.id));
			if (bare >= 0) return yield* ctx.refuse('errors.no_files', { row: bare });
			const published = new Set(document_types.rows.map((row) => row.id));
			const row = changes.findIndex(({ set }) => !published.has(set.document_type_id));
			if (row >= 0)
				return yield* ctx.refuse('errors.type_unpublished', { row, field: 'document_type_id' });
			return changes.map(({ set }) => set);
		}
	},
	update: {
		fields: { exclude: ['document_type_id', 'issues', 'reviewed_by', 'reviewed_at'] },
		sources: { fields: ['title', 'file'] },
		transform: function* (changes, ctx) {
			const wrong = yield* correctable(changes, ctx);
			if (wrong !== null)
				return yield* ctx.refuse('errors.value_refused', {
					row: wrong.row,
					field: 'corrections',
					values: { name: wrong.name }
				});
			const checks = yield* rechecked(changes, ctx);
			const sets = [];
			for (const [row, { before, set, after }] of changes.entries()) {
				const decided =
					set.status !== undefined && set.status !== before.status && ctx.actor.kind === 'member';
				const approved = decided && after.status === 'approved';
				if (
					approved &&
					!after.review_note?.trim() &&
					(checks[row]?.checks ?? after.checks ?? []).some((check) => check.status === 'fail')
				)
					return yield* ctx.refuse('errors.note_needed', { row, field: 'review_note' });
				sets.push({
					...set,
					...checks[row],
					...(decided && (approved || after.status === 'rejected')
						? { reviewed_by: ctx.actor.id, reviewed_at: ctx.now }
						: decided
							? { reviewed_by: null, reviewed_at: null, review_note: null }
							: {})
				});
			}
			return sets;
		}
	},
	delete: {}
});
