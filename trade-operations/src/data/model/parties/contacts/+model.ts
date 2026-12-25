import { model } from '@norbital-ai/fuselage';
export default model('contacts', {
	description: 'models.contacts.description',
	record_label: 'record.name',
	fields: {
		party: { kind: 'ref', to: 'parties', inverse: 'contacts' },
		name: {
			kind: 'text'
		},
		email: {
			kind: 'text',
			format: 'email',
			optional: true
		},
		phone: {
			kind: 'text',
			format: 'phone',
			optional: true
		},
		// the contact on the party's Kingdee master, written only by its sync; it is listed first
		primary: { kind: 'bool', default: false }
	},
	queries: { default: { fields: 'all', party: { fields: ['name'] } }, row: { fields: 'all' } },
	indexes: { search: { text: ['name', 'email', 'phone'] } },
	create: { fields: ['party', 'name', 'email', 'phone', 'primary'] },
	update: { fields: ['name', 'email', 'phone', 'primary'] },
	delete: {}
});
