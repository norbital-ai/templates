import { automation, msg } from '@norbital-ai/fuselage';

type Address = { readonly email: string | null; readonly phone: string | null };
const matches = (a: Address, b: Address) =>
	(a.email != null && a.email === b.email) || (a.phone != null && a.phone === b.phone);

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/**
 * A staff member who accepted an invitation owns exactly one employee profile. Accepting creates or links the
 * `sys_user`, so this listens to that write: for each user written that has no profile yet and holds an accepted staff
 * invitation, it links the profile an import left waiting under their address, or creates one. A user already linked
 * (a later name, team or role edit) is left alone. It never writes `sys_user`.
 */
export default automation({
	description: 'automations.invitation_profile.description',
	on: [{ model: 'sys_user', verbs: ['create', 'update'] }],
	policies: ['invitation_profile_automation'],
	concurrency: { max: 1 },
	run: function* (_, ctx) {
		const trigger = ctx.trigger;
		if (trigger.kind !== 'system' || trigger.cause !== 'write' || trigger.changes.length === 0)
			return undefined;

		const { sys_user: written } = yield* ctx.query({
			sys_user: {
				where: {
					id: { in: trigger.changes.map(({ id }) => id) },
					active: { eq: true },
					kind: { eq: 'staff' }
				},
				fields: ['name', 'email', 'phone'],
				limit: 1000
			}
		});
		const users = written.rows;
		const emails = [
			...new Set(users.map((row) => row.email).filter((value): value is string => value != null))
		];
		const phones = [
			...new Set(users.map((row) => row.phone).filter((value): value is string => value != null))
		];
		if (emails.length === 0 && phones.length === 0) return undefined;
		const addressed = [
			...(emails.length === 0 ? [] : [{ email: { in: emails } }]),
			...(phones.length === 0 ? [] : [{ phone: { in: phones } }])
		];
		const { sys_invitation: invitations } = yield* ctx.query({
			sys_invitation: {
				where: { accepted_at: { is_null: false }, external: { eq: false }, or: addressed },
				fields: ['email', 'phone', 'accepted_at'],
				limit: 1000
			}
		});
		const accepted = invitations.rows;
		if (!accepted.length) return;
		const { employee_profile: held } = yield* ctx.query({
			employee_profile: {
				where: {
					or: [
						{ user_id: { in: users.map((row) => row.id) } },
						{ invitation_id: { in: accepted.map((row) => row.id) } },
						...addressed,
						{ email: { in: accepted.flatMap((row) => (row.email == null ? [] : [row.email])) } },
						{ phone: { in: accepted.flatMap((row) => (row.phone == null ? [] : [row.phone])) } }
					]
				},
				fields: ['invitation_id', 'user_id', 'email', 'phone', 'revision'],
				limit: 1000
			}
		});
		// Never pick the first profile when a contact address is shared or the result is incomplete.
		if (written.next !== null || invitations.next !== null || held.next !== null)
			return yield* ctx.refuse('errors.invitation_incomplete');
		const linked = new Set(held.rows.flatMap((row) => (row.user_id == null ? [] : [row.user_id])));
		const creates = [];
		const updates = [];
		const reviews = [];
		for (const user of users) {
			if (linked.has(user.id)) continue;
			const invites = accepted.filter((row) => matches(row, user));
			const [invitation] = invites;
			if (invitation === undefined) continue;
			const candidates = held.rows.filter(
				(row) => row.invitation_id === invitation.id || matches(row, invitation)
			);
			const [pending] = candidates;
			if (
				invites.length !== 1 ||
				candidates.length > 1 ||
				pending?.user_id != null ||
				(pending?.invitation_id != null && pending.invitation_id !== invitation.id) ||
				(pending !== undefined &&
					!matches(pending, user) &&
					pending.invitation_id !== invitation.id)
			) {
				reviews.push({
					title: msg('notifications.invitation_review.title', { name: user.name }),
					description: 'notifications.invitation_review.description' as const,
					to: [{ policy: 'hr_manager' as const }],
					link: { path: '/app/hr_controller/people', label: 'app.people.title' as const },
					once: `invitation-review:${user.id}:${invitation.id}`
				});
				continue;
			}
			if (pending !== undefined) {
				updates.push({
					target: { id: pending.id, revision: pending.revision },
					set: { user_id: user.id, invitation_id: invitation.id }
				});
				continue;
			}
			creates.push({
				invitation_id: invitation.id,
				user_id: user.id,
				name: text(user.name) || text(invitation.email).split('@')[0] || 'Employee',
				email: invitation.email,
				phone: invitation.phone
			});
		}
		if (reviews.length) yield* ctx.notify(reviews);
		if (creates.length + updates.length > 0)
			yield* ctx.act({
				...(creates.length > 0 ? { 'employee_profile.create': creates } : {}),
				...(updates.length > 0 ? { 'employee_profile.update': updates } : {})
			});
		return undefined;
	}
});
