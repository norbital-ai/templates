import { automation, msg, type PlainMessageKey } from '@norbital-ai/fuselage';
import { Schema } from 'effect';
/** A connected ledger whose read asks for a person. */
const Attention = Schema.Struct({
	state: Schema.Literal('connected'),
	health: Schema.Struct({
		state: Schema.Literal('attention'),
		code: Schema.optionalKey(Schema.NullOr(Schema.String)),
		message: Schema.optionalKey(Schema.NullOr(Schema.String))
	}),
	failing: Schema.optionalKey(Schema.Record(Schema.String, Schema.String))
});
const reasons: Readonly<Record<string, PlainMessageKey>> = {
	windowLag: 'notifications.source_health.window_lag'
};
/**
 * Tells administrators what a ledger's reads report while they succeed: a read that fell behind, or records Kingdee
 * holds back. Fuselage tells them of a read or a connection that fails.
 */
export default automation({
	description: 'automations.source_health.description',
	// a health change commits a `sys_integration` update; nothing sweeps, and `once` dedupes per change
	on: [{ model: 'sys_integration', verbs: ['update'] }],
	policies: ['source_health'],
	run: function* (_input, ctx) {
		if (ctx.trigger.kind !== 'system' || ctx.trigger.cause !== 'write') return;
		const { sys_integration, sys_user } = yield* ctx.query({
			sys_integration: {
				where: { id: { in: [...ctx.trigger.records] }, integration: { eq: 'kingdee' } },
				fields: ['name', 'status']
			},
			sys_user: { where: { admin: { eq: true }, active: { eq: true } }, fields: ['id'] }
		});
		const to = sys_user.rows.map(({ id }) => ({ user: id }));
		const notices = sys_integration.rows.flatMap((row) => {
			if (!Schema.is(Attention)(row.status) || Object.keys(row.status.failing ?? {}).length > 0)
				return [];
			const { code, message } = row.status.health;
			const description =
				message != null
					? msg('notifications.source_health.detail', { message })
					: ((code == null ? undefined : reasons[code]) ??
						'notifications.source_health.check_status');
			return [
				{
					to,
					title: msg('notifications.source_health.attention_title', { name: row.name }),
					description,
					// the status moves with every read: one notice a day of one thing
					once: `${row.id}:attention:${ctx.today}:${message ?? code ?? ''}`
				}
			];
		});
		if (notices.length > 0) yield* ctx.notify(notices);
	}
});
