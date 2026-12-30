import { Effect } from 'effect';
import { automation } from '@norbital-ai/fuselage';

export default automation({
	mode: 'call',
	description: 'automations.activities_file.description',
	input: {
		activities: { kind: 'rows', of: 'activities' },
		company: { kind: 'ref', to: 'companies' },
		contact: { kind: 'ref', to: 'contacts', optional: true },
		project: { kind: 'ref', to: 'projects' }
	},
	policies: ['crm_system'],
	starters: ['sales'],
	run: function* (input, ctx) {
		if (!ctx.starter?.policies.includes('sales')) return yield* ctx.refuse('errors.sales_only');
		const row = input.activities.findIndex(
			(item) => item.kind !== 'message' && item.source_calendar == null
		);
		if (row >= 0) return yield* ctx.refuse('errors.file_captured_only', { row });
		const read = yield* Effect.all(
			{
				contacts:
					input.contact == null
						? Effect.succeed({ rows: [] })
						: ctx.query.contacts({
								name: 'card',
								where: { id: { eq: input.contact } },
								limit: 1
							}),
				projects: ctx.query.projects({
					name: 'card',
					where: { id: { eq: input.project } },
					limit: 1
				})
			},
			{ concurrency: 'unbounded' }
		);
		const chosenContact = read.contacts.rows[0] ?? null;
		const chosenProject = read.projects.rows[0] ?? null;
		if (
			input.contact != null &&
			(chosenContact === null || chosenContact.company_id !== input.company)
		)
			return yield* ctx.refuse('errors.contact_not_customer');
		if (chosenProject === null || chosenProject.company_id !== input.company)
			return yield* ctx.refuse('errors.project_not_customer');
		yield* ctx.update.activities(
			input.activities.map((target) => ({
				target,
				set: {
					company: input.company,
					contact_id: input.contact ?? null,
					project_id: input.project,
					classification: 'useful',
					classified_by: 'manual',
					reason: 'Customer assignment changed manually.',
					...(target.source_calendar == null ? {} : { calendar_manual: true }),
					classified_at: ctx.now
				}
			}))
		);
	}
});
