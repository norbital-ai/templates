import { policy } from '@norbital-ai/fuselage';

const active = { order: { is: { active: { eq: true } } } } as const;

// Whether people see one another's orders is the workspace's to decide, and may change: a team holding this reads
// every order in full, on the board, in the day sheets and in the Orders lists; take it off the team and its members
// see others' orders only as sums (`order_lines` `flow`).
export default policy({
	description:
		"Every order in full, read-only, whoever owns it: one another's orders are open to the team.",
	grants: {
		orders: { read: { history: true } },
		order_groups: { outputs: { default: { history: true }, schedule: { where: active } } },
		order_lines: { outputs: { default: { history: true }, schedule: { where: active } } }
	}
});
