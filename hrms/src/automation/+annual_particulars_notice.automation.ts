import { automation, msg, PlainDate, type Id, type Zone } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { Refusal } from '../lib/foundation.js';

/** The annual review runs on 1 January in each company’s zone.
 * New hires confirm their details in Self-Service during onboarding.
 * A manual start covers only the companies the member can manage.
 */
export default automation({
	description: 'automations.annual_particulars_notice.description',
	on: [{ cron: '0 9 1 1 *', zone: { model: 'entity', field: 'time_zone' } }],
	policies: ['payroll_execution'],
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
				const { sys_team, entity_hr_controller } = yield* ctx.query({
					sys_team: { where: { id: { in: [...actor.teams] } }, fields: ['policies'] },
					entity_hr_controller: {
						where: { user_id: { eq: actor.id } },
						fields: ['entity_id']
					}
				});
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
		yield* ctx.query(
			{
				employee_profile: {
					where: {
						employment: { some: stint },
						or: [
							{ particulars_confirmed_on: { is_null: true } },
							{ particulars_confirmed_on: { lt: PlainDate.unsafe(`${year}-01-01`) } }
						]
					},
					fields: ['user_id'],
					employment: { where: stint, fields: ['entity_id'] },
					limit: 1000
				}
			},
			function* (rows) {
				const ids = rows.flatMap((row) => (row.user_id == null ? [] : [row.user_id]));
				const { sys_user } = yield* ctx.query({
					sys_user: {
						where: { id: { in: ids }, active: { eq: true }, kind: { eq: 'staff' } },
						fields: ['email'],
						limit: 1000
					}
				});
				const accounts = new Map(sys_user.rows.map((user) => [user.id, user.email]));
				const notices = rows.flatMap((row) => {
					const email = row.user_id == null ? null : accounts.get(row.user_id)?.trim();
					// Reserved addresses get only the inbox reminder.
					const deliverable =
						!!email &&
						!/(?:@|\.)(?:invalid|example|test|localhost|example\.(?:com|net|org))$/i.test(email);
					if (!deliverable) for (const job of row.employment) missing.add(job.entity_id);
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
			yield* ctx.act({
				'obligation.import': {
					rows: [...missing].map((entity) => ({
						entity_id: entity,
						kind: 'ANNUAL_PARTICULARS' as const,
						title: `${year} · Check missing employee logins and email addresses for the annual profile review`,
						occurrence_key: `annual-particulars:${entity}:${year}`
					})),
					on_conflict: 'keep'
				}
			});
	}
});
