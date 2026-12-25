import { Effect } from 'effect';
import { model } from '@norbital-ai/fuselage';

/**
 * A lead (a PIC and their company) in a cohort: when Apollo enrolled them, the step they reached, whether they replied,
 * booked a meeting, bounced or unsubscribed, and the `{{potential_projects}}` bullets they were sent. A lead may join
 * many cohorts over time but only one active cohort at a time: an active membership is unique per contact and per
 * company (natively), and it stops being active when its cohort is done.
 */
export default model('cohort_members', {
	description: 'models.cohort_members.description',
	icon: 'lucide:user-round-check',
	record_label: "record.cohort.name + ' · ' + record.contact.full_name",
	fields: {
		cohort: { kind: 'ref', to: 'cohorts', inverse: 'members', on_delete: 'cascade' },
		contact: { kind: 'ref', to: 'contacts', inverse: 'cohort_memberships' },
		company: { kind: 'ref', to: 'companies', inverse: 'cohort_memberships' },
		active: { kind: 'bool', default: true, hidden: true },
		enrolled_on: { kind: 'date', optional: true },
		step: { kind: 'int', min: 0, optional: true },
		replied: { kind: 'bool', default: false },
		meeting_booked: { kind: 'bool', default: false },
		stopped: { kind: 'enum', values: ['bounced', 'unsubscribed'], optional: true },
		projects_sent: { kind: 'text', format: 'markdown', optional: true },
		apollo_contact_id: { kind: 'text', optional: true, hidden: true }
	},
	constraints: {
		one_active_cohort_per_contact: {
			unique: ['contact'],
			where: { active: { eq: true } },
			message: 'errors.lead_in_active_cohort'
		},
		one_active_cohort_per_company: {
			unique: ['company'],
			where: { active: { eq: true } },
			message: 'errors.lead_in_active_cohort'
		}
	},
	queries: {
		default: {
			fields: 'all',
			cohort: { fields: ['name', 'status'] },
			contact: { fields: ['full_name', 'email'] },
			company: { fields: ['name'] }
		},
		row: { fields: 'all' },
		// the cohort a company is in
		membership: { fields: ['company', 'active'], cohort: { fields: ['name'] } }
	},
	create: {
		fields: ['cohort', 'contact', 'company'],
		filled: { fields: ['company'] },
		transform: function* (changes, ctx) {
			// the lead's company is its PIC's, and a finished cohort accepts no new members
			const { cohorts, contacts } = yield* Effect.all(
				{
					cohorts: ctx.query.cohorts({
						name: 'row',
						where: { id: { in: [...new Set(changes.map(({ set }) => set.cohort))] } }
					}),
					contacts: ctx.query.contacts({
						name: 'card',
						where: { id: { in: [...new Set(changes.map(({ set }) => set.contact))] } }
					})
				},
				{ concurrency: 'unbounded' }
			);
			const sets = [];
			for (const [row, { set }] of changes.entries()) {
				const cohort = cohorts.rows.find((one) => one.id === set.cohort);
				if (cohort?.status === 'done')
					return yield* ctx.refuse('errors.cohort_done', { row, field: 'cohort' });
				const company = contacts.rows.find((contact) => contact.id === set.contact)?.company_id;
				if (company == null)
					return yield* ctx.refuse('errors.member_needs_company', { row, field: 'contact' });
				if (set.company != null && set.company !== company)
					return yield* ctx.refuse('errors.cohort_company', { row, field: 'contact' });
				sets.push({ ...set, company });
			}
			return sets;
		}
	},
	update: { fields: { exclude: ['cohort', 'contact', 'company', 'active'] } },
	delete: {}
});
