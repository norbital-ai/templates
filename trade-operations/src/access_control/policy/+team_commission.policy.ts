import { policy } from '@norbital-ai/fuselage';

// Held beside `manager` by a team that leads salespeople. It is its own policy because automations run under
// `manager` as the system, where nobody's team exists.
export default policy({
	description: 'the commission of a team and of every team under it.',
	grants: {
		source_payments: {
			outputs: {
				commission: {
					where: {
						order: { is: { owner: { is: { team: { in: { var: 'actor.team_tree' } } } } } }
					}
				}
			}
		}
	}
});
