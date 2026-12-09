import { model } from '@norbital-ai/fuselage';

/**
 * How far `sync_messages` has filed captured history, one row: every message the import boundary admits up to
 * `filed_through` (a `sys_message.seq`) is filed, so a backlog run reads on from there, never from the start. A
 * widened boundary (a connection's earlier import start, its classifier turned on) starts it over from zero.
 */
export default model('message_filing', {
	description: 'How far captured messages have been filed; the backlog scan resumes past it.',
	icon: 'lucide:inbox',
	record_label: "'Message filing'",
	fields: {
		scope: { kind: 'enum', values: ['workspace'], default: 'workspace', hidden: true },
		filed_through: { kind: 'int', min: 0, default: 0 }
	},
	constraints: { one_message_filing: { unique: ['scope'], import_key: true } },
	outputs: { default: 'all' },
	create: { fields: 'all' },
	update: { fields: 'all' }
});
