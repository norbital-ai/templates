import { Effect } from 'effect';
import { model } from '@norbital-ai/fuselage';
import { resolveDocumentReview } from '../../../service/checks/+service.js';
import { evaluateChanges } from '../../../service/checks/io.js';
import { dedupeCorrections } from '../../../service/values/+service.js';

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
		read_error: { kind: 'text', optional: true },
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
		issues: { kind: 'int', default: 0, min: 0 },
		review_note: { kind: 'text', optional: true },
		reviewed_by: { kind: 'ref', to: 'sys_user', optional: true },
		reviewed_at: { kind: 'instant', optional: true }
	},
	constraints: {
		closed: {
			locked: { status: { in: ['approved', 'rejected'] } },
			except: ['status', 'review_note', 'reviewed_by', 'reviewed_at'],
			message: 'errors.document_closed'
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
		},
		review: {
			fields: ['doc_no'],
			document_type_id: { fields: ['title', 'sections', 'rules'] },
			reviewed_by: { fields: ['name'] },
			sources: { fields: ['title', 'file'] }
		},
		recheck: {
			fields: ['status', 'document_type_id', 'extracted', 'corrections', 'checks']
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
					source_files: ctx.query.source_files({
						name: 'default',
						where: { document_id: { in: changes.map(({ after }) => after.id) } },
						as_of: 'write'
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
			const evaluated = yield* evaluateChanges(changes, ctx);
			if (evaluated.wrong !== null)
				return yield* ctx.refuse('errors.value_refused', {
					row: evaluated.wrong.row,
					field: 'corrections',
					values: { name: evaluated.wrong.name }
				});
			const sets = [];
			for (const [row, { before, set, after }] of changes.entries()) {
				const review = resolveDocumentReview({
					statusChanged: set.status !== undefined && set.status !== before.status,
					actorIsMember: ctx.actor.kind === 'member',
					afterStatus: after.status,
					reviewNote: after.review_note,
					nextChecks: evaluated.checks[row]?.checks ?? after.checks ?? []
				});
				if (!review.ok)
					return yield* ctx.refuse('errors.note_needed', { row, field: 'review_note' });
				const reviewPatch =
					review.reviewStamp === 'stamp' && ctx.actor.kind === 'member'
						? { reviewed_by: ctx.actor.id, reviewed_at: ctx.now }
						: review.reviewStamp === 'clear'
							? { reviewed_by: null, reviewed_at: null, review_note: null }
							: {};
				sets.push({
					...set,
					...(set.corrections !== undefined
						? { corrections: dedupeCorrections(set.corrections) }
						: {}),
					...evaluated.checks[row],
					...reviewPatch
				});
			}
			return sets;
		}
	},
	delete: {}
});
