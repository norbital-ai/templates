import { automation, instance_id } from '@norbital-ai/fuselage';
import { Effect, Schema } from 'effect';
import { sourceChoices } from '../integration/kingdee/sql.js';

const named = {
	kind: 'object',
	many: true,
	fields: { id: { kind: 'text' }, name: { kind: 'text' } }
} as const;
const Rows = Schema.Array(
	Schema.Struct({
		kind: Schema.Literals(['account', 'user', 'employee', 'currency', 'term']),
		id: Schema.String,
		name: Schema.NullOr(Schema.String),
		code: Schema.NullOr(Schema.String)
	})
);

/** The names a Kingdee connection's settings are picked from, read from Kingdee itself: nobody types an internal ID. */
export default automation({
	description: 'automations.kingdee_choices.description',
	mode: 'call',
	input: { connection: { kind: 'ref', to: 'sys_integration' } },
	output: {
		kind: 'object',
		fields: {
			/** The account set this login opens: its identity, and its database's name. */
			account: { kind: 'object', fields: { id: { kind: 'text' }, name: { kind: 'text' } } },
			users: named,
			employees: named,
			terms: named,
			currencies: {
				kind: 'object',
				many: true,
				fields: { id: { kind: 'text' }, name: { kind: 'text' }, code: { kind: 'text' } }
			}
		}
	},
	policies: ['kingdee_sync'],
	run: function* (input, ctx) {
		const { sys_integration } = yield* ctx.query({
			sys_integration: {
				where: { id: { eq: input.connection }, integration: { eq: 'kingdee' } },
				fields: ['integration'],
				limit: 1
			}
		});
		const [instance] = sys_integration.rows;
		if (!instance) return yield* ctx.refuse('errors.kingdee_choices_unread');
		const connection = instance_id('kingdee', instance);
		const read = yield* sourceChoices({ request: (op) => ctx.request(connection, op) }).pipe(
			Effect.flatMap(Schema.decodeUnknownEffect(Rows)),
			Effect.catch(() => ctx.refuse('errors.kingdee_choices_unread'))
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
		if (!account) return yield* ctx.refuse('errors.kingdee_choices_unread');
		const plain = ({ id, name }: { id: string; name: string }) => ({ id, name });
		return {
			account: plain(account),
			users: of('user').map(plain),
			employees: of('employee').map(plain),
			terms: of('term').map(plain),
			currencies: of('currency')
		};
	}
});
