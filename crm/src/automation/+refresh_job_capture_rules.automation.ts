import { automation } from '@norbital-ai/fuselage';
import { skipRacedWrite } from '../service/message_import/io.js';

const BATCH = 250;

export default automation({
	description: 'automations.refresh_job_capture_rules.description',
	input: {
		ids: { kind: 'ref', to: 'projects', many: true }
	},
	policies: ['hq_automation'],
	concurrency: { max: 1 },
	run: function* (input, ctx) {
		if (input.ids.length === 0) return;
		const jobs = (yield* ctx.query.projects({ name: 'card', where: { id: { in: input.ids } } }))
			.rows;
		if (jobs.length === 0) return;
		const jobIds = jobs.map((job) => job.id);
		const companyIds = [...new Set(jobs.map((job) => job.company_id))];
		const initial: number = 0;
		const total = yield* ctx.query.activities(
			{
				name: 'filing',
				where: {
					kind: { eq: 'message' },
					source_message: { is_null: false },
					or: [
						{ project_id: { in: jobIds } },
						{ project_id: { is_null: true }, company: { in: companyIds } }
					]
				},
				order_by: { source_seq: 'asc' },
				limit: BATCH
			},
			function* (rows, { acc }) {
				const toReconsider = rows.filter((message) => {
					if (message.classified_by === 'manual') return false;
					const job = jobs.find((row) =>
						message.project_id ? row.id === message.project_id : row.company_id === message.company
					);
					return !(
						job === undefined ||
						(message.project_id !== job.id &&
							(message.project_id != null || message.company !== job.company_id))
					);
				});
				if (toReconsider.length > 0) {
					yield* skipRacedWrite(
						ctx.update.activities(
							toReconsider.map((message) => ({
								target: { id: message.id, revision: message.revision },
								set: {
									classification: 'pending' as const,
									classified_by: null,
									classified_at: null,
									reason: 'The customer’s jobs changed. Automatic classification will retry.'
								}
							}))
						)
					);
				}
				return acc + toReconsider.length;
			},
			{ initial }
		);
		yield* ctx.progress({ text: `${total} messages queued for classification` });
	}
});
