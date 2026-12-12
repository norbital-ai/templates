import { automation, msg, PlainDate } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { Refusal } from '../lib/foundation.js';
import { idOf, idsOf, queryRows } from '../lib/reads.js';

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
		const targetZone =
			trigger.kind === 'system' && trigger.cause === 'cron' ? trigger.zone : undefined;
		// who started it by hand: their companies, or every one. The run's own policies see them all
		let scope: readonly string[] | undefined;
		if (trigger.kind === 'person') {
			const { actor } = trigger;
			if (actor.kind !== 'member')
				return yield* Effect.fail(
					new Refusal({ message: 'Only a member starts the particulars review by hand.' })
				);
			if (!actor.admin) {
				const held = yield* queryRows(ctx.query, {
					sys_team: {
						where: { id: { in: [...actor.teams] } },
						fields: ['policies'],
						limit: 1000
					},
					entity_hr_controller: {
						where: { user_id: { eq: actor.id } },
						fields: ['entity_id'],
						limit: 10000
					}
				});
				const policies = new Set(
					held.sys_team.flatMap((row) =>
						Array.isArray(row.policies) ? row.policies.map(String) : []
					)
				);
				if (!policies.has('hr_manager')) {
					const { entity } = yield* queryRows(ctx.query, {
						entity: {
							where: {
								...(policies.has('hr_controller')
									? { confidential: { eq: false } }
									: {
											id: {
												in: idsOf(
													'entity',
													held.entity_hr_controller.map((row) => row.entity_id)
												)
											}
										})
							},
							fields: ['id'],
							limit: 10000
						}
					});
					scope = entity.map((row) => String(row.id));
				}
			}
		}
		// a stint in force from today on, in a company of the cron's zone (its own, else the workspace's) and the scope
		const zoned =
			targetZone === undefined
				? {}
				: {
						entity_id: {
							is: {
								or: [
									{ time_zone: { eq: targetZone } },
									...(targetZone === ctx.tz ? [{ time_zone: { is_null: true } }] : [])
								]
							}
						}
					};
		const stint = {
			effective_range: { contains: ctx.today },
			...zoned,
			...(scope === undefined ? {} : { entity_id: { in: idsOf('entity', scope) } })
		};
		// Deduplicate per member, even for more than one stint or payroll group.
		// Missing logins and non-deliverable addresses are one follow-up per company.
		const missing = new Set<string>();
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
						entity_id: idOf('entity', entity),
						title: `${year} · Check missing employee logins and email addresses for the annual profile review`,
						occurrence_key: `annual-particulars:${entity}:${year}`
					})),
					on_conflict: 'keep'
				}
			});
	}
});
