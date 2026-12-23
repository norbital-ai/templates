import { automation } from '@norbital-ai/fuselage';

export default automation({
	description: 'automations.refresh_job_capture_rules.description',
	input: {
		ids: { kind: 'ref', to: 'projects', many: true },
		after_seq: { kind: 'int', optional: true }
	},
	// queued by the projects effects when a job is added or its capture rules change, then by itself page by page
	policies: ['hq_automation'],
	concurrency: { max: 1 },
	run: function* (input, ctx) {
		const jobs = (yield* ctx.query({
			projects: { where: { id: { in: input.ids } }, fields: ['company_id'] }
		})).projects;
		const messages = (yield* ctx.query({
			activities: {
				where: {
					kind: { eq: 'message' },
					source_message: { is_null: false },
					source_seq: { gt: input.after_seq ?? 0 },
					or: [
						{ project_id: { in: jobs.rows.map((job) => job.id) } },
						{
							project_id: { is_null: true },
							company: { in: jobs.rows.map((job) => job.company_id) }
						}
					]
				},
				fields: ['project_id', 'company', 'source_seq', 'classified_by', 'revision'],
				order_by: { source_seq: 'asc' },
				limit: 50
			}
		})).activities;
		const toReconsider = messages.rows.filter((message) => {
			if (message.classified_by === 'manual') return false;
			const job = jobs.rows.find((row) =>
				message.project_id ? row.id === message.project_id : row.company_id === message.company
			);
			return !(
				job === undefined ||
				(message.project_id !== job.id &&
					(message.project_id != null || message.company !== job.company_id))
			);
		});
		if (toReconsider.length > 0) {
			yield* ctx.act({
				'activities.update': toReconsider.map((message) => ({
					target: { id: message.id, revision: message.revision },
					set: {
						classification: 'pending' as const,
						classified_by: null,
						classified_at: null,
						reason: 'The customer’s jobs changed. Automatic classification will retry.'
					}
				}))
			});
		}
		const last = messages.rows.at(-1);
		if (messages.rows.length === 50 && last?.source_seq != null)
			yield* ctx.schedule('refresh_job_capture_rules', {
				ids: jobs.rows.map((job) => job.id),
				after_seq: last.source_seq
			});
	}
});
