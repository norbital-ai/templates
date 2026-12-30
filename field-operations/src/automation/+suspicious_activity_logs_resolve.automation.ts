import { automation } from '@norbital-ai/fuselage';

export default automation({
	description: 'automations.suspicious_activity_logs_resolve.description',
	policies: ['suspicion_resolution_automation'],
	starters: ['field_ops_controller'],
	input: {
		finding: { kind: 'rows', of: 'suspicious_activity_logs' },
		resolution: { kind: 'text' }
	},
	run: function* ({ finding, resolution }, ctx) {
		if (ctx.trigger.kind !== 'person' || ctx.trigger.actor.kind !== 'member') {
			return yield* ctx.refuse('errors.finding_resolution_incomplete');
		}
		const resolved_by = ctx.trigger.actor.id;
		yield* ctx.update.suspicious_activity_logs(
			finding.map((target) => ({
				target,
				set: { status: 'resolved', resolution, resolved_by }
			}))
		);
	}
});
