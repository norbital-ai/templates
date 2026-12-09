import { Effect, Schema } from 'effect';
import { sync } from '@norbital-ai/fuselage';
import { ApolloPage, apolloContactRows } from '../../../lib/leads.js';

/** Contacts per Apollo page, its maximum. */
const PER_PAGE = 100;
/**
 * Where the reads stand: `since` is the newest change the last finished pass read, where the next pass stops; a pass
 * under way also holds its next `page` and the `newest` change it has read so far.
 */
const Cursor = Schema.Struct({
	since: Schema.NullOr(Schema.String),
	page: Schema.Number,
	newest: Schema.NullOr(Schema.String)
});
const START: typeof Cursor.Type = { since: null, page: 1, newest: null };
/** The later of two Apollo timestamps. */
const later = (a: string | null, b: string | null) =>
	a === null ? b : b === null || Date.parse(a) >= Date.parse(b) ? a : b;

/**
 * The Apollo account's saved contacts (only those under its `label_ids`, when set), newest change first. A pass reads
 * pages until it meets a contact no newer than where the last pass stopped, so a quiet account costs one request and
 * writes nothing, and a contact changed in Apollo is read again with its new version. `import_leads` plans what
 * arrives into the company table.
 */
export default sync('apollo_contacts', 'apollo', {
	with: 'apollo',
	policies: ['hq_automation'],
	every: '1h',
	read: function* ({ cursor }, ctx) {
		const unreadable = (error: Schema.SchemaError) =>
			ctx.refuse('errors.apollo_unreadable', { values: { error: error.message } });
		const at =
			cursor === null
				? START
				: yield* Schema.decodeUnknownEffect(Cursor)(cursor).pipe(Effect.catch(unreadable));
		const labels = ctx.configuration.label_ids ?? [];
		const answer = yield* ctx
			.request({
				method: 'POST',
				path: '/api/v1/contacts/search',
				body: {
					page: at.page,
					per_page: PER_PAGE,
					sort_by_field: 'contact_updated_at',
					sort_ascending: false,
					...(labels.length > 0 ? { label_ids: [...labels] } : {})
				},
				output: { kind: 'json' }
			})
			.pipe(
				Effect.flatMap((body) =>
					Schema.decodeUnknownEffect(ApolloPage)(body).pipe(Effect.catch(unreadable))
				)
			);
		const rows = apolloContactRows(answer.contacts);
		const fresh = rows.filter(
			(row) =>
				at.since === null ||
				(row.$version !== undefined && Date.parse(row.$version) > Date.parse(at.since))
		);
		const newest = rows.reduce<string | null>(
			(top, row) => later(top, row.$version ?? null),
			at.newest
		);
		const passDone =
			fresh.length < rows.length ||
			answer.contacts.length < PER_PAGE ||
			at.page >= (answer.pagination?.total_pages ?? at.page);
		return passDone
			? { rows: fresh, cursor: { since: later(at.since, newest), page: 1, newest: null } }
			: { rows: fresh, cursor: { since: at.since, page: at.page + 1, newest }, more: true };
	}
});
