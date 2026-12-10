import { automation } from '@norbital-ai/fuselage';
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
const reasons: Readonly<Record<string, string>> = {
	windowLag: 'An accounting source window is taking longer than the configured limit.'
};
/**
 * Tells administrators what a ledger's reads report while they succeed: a read that fell behind, or records Kingdee
 * holds back. Fuselage tells them of a read or a connection that fails.
 */
export default automation({
	description:
		'Notifies administrators when an accounting ledger’s reads succeed but need attention.',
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
			return [
				{
					to,
					title: `${row.name} needs attention`,
					description: message ?? (code == null ? undefined : reasons[code]) ?? 'Check its status.',
					// the status moves with every read: one notice a day of one thing
					once: `${row.id}:attention:${ctx.today}:${message ?? code ?? ''}`
				}
			];
		});
		if (notices.length > 0) yield* ctx.notify(notices);
	}
});
