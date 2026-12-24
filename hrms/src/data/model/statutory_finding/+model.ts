import { refusing } from '../payroll_run/service/refusals.js';
import { model } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { lawWrite } from '../jurisdiction/service/configuration.js';
import { isJsonObject } from '../../../lib/foundation.js';
import { queryRows } from '../../../lib/reads.js';
import { hostOf, instrumentKey, officialSource } from './service/research.js';

/** Whether a write moves a finding into or out of force: its changes of law move with it. */
const decided = (change: {
	readonly before: { readonly status: string };
	readonly after: { readonly status: string };
}) => (change.before.status === 'CONFIRMED') !== (change.after.status === 'CONFIRMED');

export default model('statutory_finding', {
	description: 'models.statutory_finding.description',
	record_label: 'record.title',
	fields: {
		jurisdiction_code: { kind: 'text' },
		instrument_key: { kind: 'text' },
		title: { kind: 'text' },
		fit: { kind: 'enum', values: ['VALUE', 'ROW', 'STRUCTURAL'] },
		families: { kind: 'text', many: true },
		summary: { kind: 'text', optional: true },
		announced_on: { kind: 'date', optional: true },
		status: {
			kind: 'state',
			initial: 'PROPOSED',
			states: {
				PROPOSED: { to: ['CONFIRMED', 'REJECTED'] },
				CONFIRMED: { to: ['REJECTED'] },
				REJECTED: { to: [] }
			}
		},
		source_urls: { kind: 'text', many: true },
		source_quote: { kind: 'text', optional: true },
		/**
		 * What is not published yet: a date, a figure, a text. A proposed finding that names it is a memo: a law known of
		 * that cannot be drafted, which the weekly research asks about until it is out.
		 */
		missing: { kind: 'text', optional: true },
		/** The day by which a person looks for it again. */
		check_by: { kind: 'date', optional: true },
		verified_on: { kind: 'date', optional: true },
		verified_by: { kind: 'ref', to: 'sys_user', optional: true, on_delete: 'restrict' },
		research_run_id: { kind: 'text', optional: true },
		notes: { kind: 'text', optional: true }
	},
	constraints: {
		// one row per instrument, whichever isolated run found it first
		one_instrument: { unique: ['jurisdiction_code', 'instrument_key'] },
		confirmed_lacks_nothing: {
			check: { or: [{ status: { ne: 'CONFIRMED' } }, { missing: { is_null: true } }] },
			message: 'errors.statutory_finding_missing'
		},
		// a confirmed finding keeps its content: only its notes and its move on stay editable
		confirmed_finding: { locked: { status: { eq: 'CONFIRMED' } }, except: ['status', 'notes'] },
		decided_finding: { locked: { status: { eq: 'REJECTED' } } }
	},
	outputs: {
		default: {
			fields: 'all',
			law_changes: { fields: 'all' },
			verified_by: { fields: ['name'] }
		}
	},
	create: {
		fields: [
			'jurisdiction_code',
			'instrument_key',
			'title',
			'fit',
			'families',
			'summary',
			'announced_on',
			'status',
			'source_urls',
			'source_quote',
			'missing',
			'check_by',
			'research_run_id',
			'notes'
		],
		filled: { fields: ['instrument_key'] },
		transform: function* (changes, ctx) {
			const row = changes.findIndex(({ set }) => set.status != null && set.status !== 'PROPOSED');
			if (row >= 0) return yield* ctx.refuse('errors.statutory_finding_starts_proposed', { row });
			// a memo may know of no instrument yet: it is keyed by its title
			return changes.map(({ set }) => ({
				...set,
				instrument_key: instrumentKey(set.instrument_key ?? set.title)
			}));
		}
	},
	update: {
		fields: [
			'instrument_key',
			'title',
			'fit',
			'families',
			'summary',
			'announced_on',
			'status',
			'source_urls',
			'source_quote',
			'missing',
			'check_by',
			'research_run_id',
			'notes'
		],
		transform: function* (changes, ctx) {
			const unexplained = changes.findIndex(
				(change) =>
					change.after.missing != null &&
					change.set.status === 'REJECTED' &&
					!(change.changed('notes') && change.after.notes?.trim())
			);
			if (unexplained >= 0)
				return yield* ctx.refuse('errors.statutory_finding_close_reason', { row: unexplained });
			// a finding moved into or out of force moves its changes of law: each is checked as if written
			const moved = changes.filter(decided);
			const status = new Map(moved.map(({ before, after }) => [String(before.id), after.status]));
			const held =
				moved.length === 0
					? Effect.void
					: lawWrite(
							ctx.query,
							moved.map(({ before }) => before.jurisdiction_code),
							(stored) =>
								stored.map((row) => {
									const next = isJsonObject(row.finding_id)
										? status.get(String(row.finding_id.id))
										: undefined;
									return next === undefined || !isJsonObject(row.finding_id)
										? row
										: { ...row, finding_id: { ...row.finding_id, status: next } };
								})
						).pipe(refusing(ctx));
			const confirming = changes.filter(({ set }) => set.status === 'CONFIRMED');
			if (confirming.length === 0) {
				yield* held;
				return changes.map(({ set }) => set);
			}
			if (ctx.actor.kind !== 'member')
				return yield* ctx.refuse('errors.statutory_finding_person_verifies');
			const { id: verifier } = ctx.actor;
			const got = yield* ctx.query({
				jurisdiction_change: {
					where: { finding_id: { in: confirming.map(({ before }) => before.id) } },
					fields: ['finding_id'],
					limit: 10000
				},
				statutory_source: {
					where: {
						status: { eq: 'ACTIVE' },
						jurisdiction_code: {
							in: [...new Set(confirming.map(({ after }) => after.jurisdiction_code))]
						}
					},
					fields: ['jurisdiction_code', 'url'],
					limit: 10000
				}
			});
			const sets = yield* Effect.forEach(changes, ({ before, set, after: row }, index) =>
				Effect.gen(function* () {
					if (set.status !== 'CONFIRMED') return set;
					if (row.fit === 'STRUCTURAL')
						return yield* ctx.refuse('errors.statutory_finding_structural', { row: index });
					const hosts = new Set(
						got.statutory_source.rows
							.filter((source) => source.jurisdiction_code === row.jurisdiction_code)
							.map((source) => hostOf(source.url))
					);
					if (!row.source_urls.some((url) => officialSource(url, row.jurisdiction_code, hosts)))
						return yield* ctx.refuse('errors.statutory_finding_official_source', { row: index });
					if (!row.source_quote?.trim())
						return yield* ctx.refuse('errors.statutory_finding_quote', { row: index });
					if (!got.jurisdiction_change.rows.some((change) => change.finding_id === before.id))
						return yield* ctx.refuse('errors.statutory_finding_changes_drafted', { row: index });
					return { ...set, verified_on: ctx.today, verified_by: verifier };
				})
			);
			yield* held;
			return sets;
		},
		effect: function* (changes, ctx) {
			const moved = changes.filter(decided);
			if (moved.length === 0) return;
			const { jurisdiction_change: rows = [] } = yield* queryRows(ctx.query, {
				jurisdiction_change: {
					where: { finding_id: { in: moved.map(({ before }) => before.id) } },
					fields: ['effective_from'],
					limit: 10000
				}
			});
			if (rows.some((row) => row.effective_from <= ctx.today)) {
				yield* ctx.schedule('ledger', {}, { key: 'ledger' });
			}
		}
	}
});
