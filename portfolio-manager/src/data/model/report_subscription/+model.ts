import { model } from '@norbital-ai/fuselage';

export default model('report_subscription', {
	description: 'models.report_subscription.description',
	icon: 'lucide:bell',
	record_label: 'record.user.name',
	fields: {
		user: { kind: 'ref', to: 'sys_user' }
	},
	constraints: { one_per_user: { unique: ['user'], message: 'errors.already_subscribed' } },
	queries: {
		default: {
			fields: 'all',
			user: { fields: ['name', 'phone', 'telegram', 'slack', 'discord'] }
		},
		row: { fields: 'all' }
	},
	create: { fields: 'all' },
	delete: {}
});
