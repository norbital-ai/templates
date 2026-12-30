import { policy } from '@norbital-ai/fuselage';

/** For an assistant that answers customers on a channel: it knows its instructions and the conversation, no record. */
export default policy({
	audience: 'system',
	description: 'Answers people outside the team. Reads no records.',
	grants: {}
});
