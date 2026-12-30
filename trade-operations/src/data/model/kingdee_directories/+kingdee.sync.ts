import { Effect, Schema } from 'effect';
import { sha256_hex, sync } from '@norbital-ai/fuselage';
import { SourceRowInvalid } from '../../../integration/kingdee/polling.js';
import { sourceChoices } from '../../../integration/kingdee/sql.js';

const Rows = Schema.Array(
	Schema.Struct({
		kind: Schema.Literals(['account', 'user', 'employee', 'currency', 'term']),
		id: Schema.String,
		name: Schema.NullOr(Schema.String),
		code: Schema.NullOr(Schema.String)
	})
);

// fuselage-check:allow sync-unchanged -- directory is one row per connection hashed by content; unchanged ticks write zero rows
export default sync('kingdee_directories', 'kingdee', {
	with: 'kingdee',
	policies: ['kingdee_sync'],
	read: function* ({ cursor, instance }, ctx) {
		const raw = yield* sourceChoices(ctx);
		const read = yield* Schema.decodeUnknownEffect(Rows)(raw).pipe(
			Effect.mapError(
				(cause) => new SourceRowInvalid({ column: '$choices', reason: String(cause) })
			)
		);
		const of = (kind: (typeof read)[number]['kind']) =>
			read
				.filter((row) => row.kind === kind)
				.map((row) => ({
					id: row.id,
					name: row.name?.trim() || row.id,
					code: row.code?.trim() ?? ''
				}));
		const [account] = of('account');
		if (!account) {
			return yield* new SourceRowInvalid({
				column: 'account',
				reason: 'Kingdee did not return an account identity'
			});
		}
		const plain = ({ id, name }: { id: string; name: string }) => ({ id, name });
		const payload = {
			account_id: account.id,
			account_name: account.name,
			users: of('user').map(plain),
			employees: of('employee').map(plain),
			terms: of('term').map(plain),
			currencies: of('currency')
		};
		const version = sha256_hex(JSON.stringify(payload));
		if (cursor === version) {
			return { rows: [], cursor: version, more: false };
		}
		return {
			rows: [
				{
					$id: instance,
					$version: version,
					source: instance,
					...payload,
					observed_at: ctx.now
				}
			],
			cursor: version,
			more: false
		};
	}
});
