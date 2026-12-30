import { automation, msg, PlainDate, type Id, type Zone } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { Refusal } from '../service/foundation/+service.js';

/** The annual review runs on 1 January in each company’s zone.
 * New hires confirm their details in Self-Service during onboarding.
 * A manual start covers only the companies the member can manage.
 */
export default automation({
	description: 'automations.annual_particulars_notice.description',
	on: [{ cron: '0 9 1 1 *', zone: { model: 'entity', field: 'time_zone' } }],
	policies: ['payroll_execution'],
	starters: ['entity_hr_controller', 'hr_controller', 'hr_manager'],
	run: function* (_, ctx) {
		const year = ctx.today.slice(0, 4);
		const { trigger } = ctx;
		// whose people it goes through: the cron's own zone; for whoever started it by hand, their companies; else everyone's
		let companies:
			| { readonly time_zone: { readonly eq: Zone } }
			| { readonly confidential: { readonly eq: false } }
			| { readonly id: { readonly in: readonly Id<'entity'>[] } }
			| undefined =
			trigger.kind === 'system' && trigger.cause === 'cron' && trigger.zone !== undefined
				? { time_zone: { eq: trigger.zone } }
				: undefined;
		if (trigger.kind === 'person') {
			const { actor } = trigger;
			if (actor.kind !== 'member')
				return yield* Effect.fail(
					new Refusal({ message: 'Only a member starts the particulars review by hand.' })
				);
			if (!actor.admin) {
				const { sys_team, entity_hr_controller } = yield* Effect.all(
					{
						sys_team: ctx.query.sys_team({
							name: 'default',
							where: { id: { in: [...actor.teams] } }
						}),
						entity_hr_controller: ctx.query.entity_hr_controller({
							name: 'row',
							where: { user_id: { eq: actor.id } }
						})
					},
					{ concurrency: 'unbounded' }
				);
				const holds = new Set<string>(sys_team.rows.flatMap((team) => team.policies));
				if (!holds.has('hr_manager'))
					companies = holds.has('hr_controller')
						? { confidential: { eq: false } }
						: { id: { in: entity_hr_controller.rows.map((row) => row.entity_id) } };
			}
		}
		// a stint in force from today on, in one of those companies
		const stint = {
			effective_range: { contains: ctx.today },
			...(companies === undefined ? {} : { entity_id: { is: companies } })
		};
		// Deduplicate per member, even for more than one stint or payroll group.
		// Missing logins and non-deliverable addresses are one follow-up per company.
		const missing = new Set<Id<'entity'>>();
		yield* ctx.query.employee_profile(
			{
				name: 'particulars',
				where: {
					employment: { some: stint },
					or: [
						{ particulars_confirmed_on: { is_null: true } },
						{ particulars_confirmed_on: { lt: PlainDate.unsafe(`${year}-01-01`) } }
					]
				},
				omit: ['name', 'face_photo', 'face_enrollment_status', 'employment'],
				limit: 1000
			},
			function* (rows) {
				const ids = rows.flatMap((row) => (row.user_id == null ? [] : [row.user_id]));
				const { sys_user, employment } = yield* Effect.all(
					{
						sys_user: ctx.query.sys_user({
							name: 'default',
							where: { id: { in: ids }, active: { eq: true }, kind: { eq: 'staff' } },
							limit: 1000
						}),
						// the companies of each one's stints in question
						employment: ctx.query.employment({
							name: 'member',
							where: { ...stint, employee_id: { in: rows.map((row) => row.id) } },
							omit: ['employee_number', 'effective_range', 'employee_id.user_id']
						})
					},
					{ concurrency: 'unbounded' }
				);
				const jobs = Map.groupBy(employment.rows, (job) => job.employee_id?.id);
				const accounts = new Map(sys_user.rows.map((user) => [user.id, user.email]));
				const notices = rows.flatMap((row) => {
					const email = row.user_id == null ? null : accounts.get(row.user_id)?.trim();
					// Reserved addresses get only the inbox reminder.
					const deliverable =
						!!email &&
						!/(?:@|\.)(?:invalid|example|test|localhost|example\.(?:com|net|org))$/i.test(email);
					if (!deliverable)
						for (const { entity_id: company } of jobs.get(row.id) ?? [])
							if (company !== null) missing.add(company.id);
					if (!row.user_id || !accounts.has(row.user_id)) return [];
					return [
						{
							title: msg('notifications.annual_particulars.title', { year }),
							description: 'notifications.annual_particulars.description' as const,
							to: [{ user: row.user_id }],
							link: {
								path: '/app/hr_employee/self_service',
								label: 'notifications.annual_particulars.action' as const
							},
							...(deliverable ? { via: ['email'] as const } : {}),
							once: `annual-particulars:${year}:${deliverable ? 'email' : 'inbox'}`
						}
					];
				});
				if (notices.length) yield* ctx.notify(notices);
			}
		);
		if (missing.size)
			yield* ctx.import.obligation({
				rows: [...missing].map((entity) => ({
					entity_id: entity,
					kind: 'ANNUAL_PARTICULARS' as const,
					title: `${year} · Check missing employee logins and email addresses for the annual profile review`,
					occurrence_key: `annual-particulars:${entity}:${year}`
				})),
				on_conflict: 'keep'
			});
	}
});
