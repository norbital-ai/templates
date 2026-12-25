import { model } from '@norbital-ai/fuselage';

export default model('drivers', {
	description: 'models.drivers.description',
	icon: 'lucide:user-round',
	record_label: "record.employee_code + ' · ' + record.full_name",
	fields: {
		employee_code: { kind: 'text' },
		full_name: { kind: 'text' },
		license_number: { kind: 'text', optional: true },
		license_class: {
			kind: 'enum',
			values: ['class_3', 'class_4', 'class_5', 'hazmat', 'crane'],
			default: 'class_4'
		},
		license_expiry: { kind: 'date', optional: true },
		phone: { kind: 'text', format: 'phone', optional: true },
		email: { kind: 'text', format: 'email', optional: true },
		/** The phone number's digits, as a WhatsApp sender handle compares it. */
		phone_key: { kind: 'text', computed: "regex_replace(phone, r'\\D', '')" },
		status: {
			kind: 'enum',
			values: ['active', 'on_leave', 'suspended', 'inactive'],
			default: 'active'
		},
		notes: { kind: 'text', format: 'markdown', optional: true }
	},
	constraints: {
		employee_code: { unique: ['employee_code'], import_key: true }
	},
	indexes: {
		by_status: { on: ['status'] },
		by_phone_key: { on: ['phone_key'] },
		find: { text: ['employee_code', 'full_name', 'license_number', 'phone', 'email'] }
	},
	queries: {
		default: 'all',
		/** Who a driver is, how a message names them and what they may drive. */
		roster: {
			fields: [
				'employee_code',
				'full_name',
				'phone_key',
				'email',
				'status',
				'license_class',
				'license_expiry'
			]
		}
	},
	create: { fields: 'all' },
	update: { fields: 'all' },
	delete: {}
});
