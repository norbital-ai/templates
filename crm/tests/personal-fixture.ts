import { committed, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { required, nativeId } from './workspace.js';

/** A sales member's own mailbox or WhatsApp number (owner = self), created under their own grants. */
export const personalAccount = Effect.fnUntraced(function* (
	t: Kit,
	member: ReturnType<Kit['member']>,
	integration: 'personal_email' | 'personal_whatsapp',
	name: string = `My ${integration}`
) {
	const owner = required(
		(yield* (yield* t.as(t.admin)).query({ sys_user: {} })).sys_user.rows.find(
			(row) => row.id === member.id
		)
	);
	const created = yield* (yield* t.as(member)).act({
		'sys_integration.create': [{ integration, name, owner: nativeId('sys_user', owner.id) }]
	});
	return committed(created).of('sys_integration').id;
});
