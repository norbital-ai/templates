import { id_of, type Id } from '@norbital-ai/fuselage';
import * as Schema from 'effect/Schema';
import { partitionMemberKeys } from './+service.js';

const isMemberId = Schema.is(id_of('sys_user'));

export const memberKeys = (values: readonly (string | null | undefined)[]) => {
	const parts = partitionMemberKeys(values);
	if (parts === null) return null;
	const ids: Id<'sys_user'>[] = parts.ids.filter(isMemberId);
	if (ids.length + parts.emails.length + parts.phones.length === 0) return null;
	return {
		ids,
		where: {
			or: [
				{ id: { in: ids } },
				{ email: { in: [...parts.emails] } },
				{ phone_key: { in: [...parts.phones] } }
			]
		}
	};
};
