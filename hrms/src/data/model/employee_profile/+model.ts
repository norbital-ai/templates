import { model } from '@norbital-ai/fuselage';
import { applyRegisteredEffects } from '../jurisdiction/service/registrations.js';
import { syncSoon } from './employee_balance/service/ledger_store.js';
import { PROFILE_FIELDS, STINT_FIELDS } from './service/person.js';

/** The s.113 register particulars the template owns on the profile: name and address. */
export const registerChanged = <
	T extends {
		readonly before: { readonly name?: unknown; readonly address?: unknown };
		readonly after: { readonly name?: unknown; readonly address?: unknown };
	}
>(
	changes: readonly T[]
): readonly T[] =>
	changes.filter(
		({ before, after }) =>
			before.name !== after.name || (before.address ?? null) !== (after.address ?? null)
	);

/** The plain fields an entitlement rule or the ledger reads. */
const ENTITLEMENT_PRICED = ['date_of_birth', 'gender'] as const;

/** The profile's fields a writer sets. */
const columns = [
	'name',
	'true_as_of',
	'date_of_birth',
	'identity_number',
	'gender',
	'birth_city',
	'bank',
	'email',
	'phone',
	'address',
	'documents',
	'face_templates',
	'face_photo',
	'face_enrollment_status',
	'invitation_id',
	'user_id'
] as const;

export default model('employee_profile', {
	description: 'models.employee_profile.description',
	icon: 'lucide:user',
	record_label: 'record.name',
	fields: {
		/** Counted by the database, never reused: the employee number a first stint takes unless one is given. */
		number: { kind: 'seq', pattern: 'HR-{0000}' },
		/**
		 * The day the person's facts are true as of. They do not change, so a different value can only mean the old one was
		 * wrong, and every month from this day is worked out again. The first day of their first employment, which the
		 * stint's own write keeps; HR may set an earlier one. Empty until they are hired.
		 */
		true_as_of: { kind: 'date', optional: true },
		date_of_birth: { kind: 'date', optional: true },
		identity_number: { kind: 'text', optional: true },
		gender: { kind: 'enum', values: ['MALE', 'FEMALE'], optional: true },
		birth_city: { kind: 'text', optional: true },
		bank: { kind: 'custom', of: 'bank', optional: true },
		/** The last day the person confirmed these details; only they set it, on that day. */
		particulars_confirmed_on: { kind: 'date', optional: true },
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
		address: {
			kind: 'text',
			optional: true
		},
		documents: {
			kind: 'file',
			accept: ['application/pdf', 'image/*'],
			max: '20MiB',
			many: true,
			optional: true
		},
		face_templates: {
			kind: 'json',
			optional: true,
			shape: {
				kind: 'object',
				fields: {
					model: { kind: 'text' },
					vectors: {
						kind: 'object',
						many: true,
						fields: {
							tag: { kind: 'text' },
							embedding: { kind: 'number', many: true },
							quality: { kind: 'number' }
						}
					}
				}
			}
		},
		face_photo: {
			kind: 'file',
			accept: ['image/jpeg', 'image/png'],
			max: '5MiB',
			optional: true
		},
		face_enrollment_status: {
			kind: 'enum',
			values: ['NONE', 'PENDING', 'APPROVED', 'SUSPENDED'],
			default: 'NONE'
		},
		invitation_id: {
			kind: 'ref',
			to: 'sys_invitation',
			optional: true,
			on_delete: 'set_null'
		},
		// empty until the person is invited: payroll needs a person, not a login
		user_id: { kind: 'ref', to: 'sys_user', optional: true, on_delete: 'restrict' }
	},
	constraints: {
		invitation_id: { unique: ['invitation_id'] },
		user_id: { unique: ['user_id'] }
	},
	indexes: { search: { text: ['name', 'email', 'phone'] } },
	queries: {
		default: {
			fields: 'all',
			employment: {
				fields: 'all',
				entity_id: { fields: 'all' },
				terms: { fields: 'all' },
				parameters: { fields: 'all' }
			},
			dependants: { fields: 'all' }
		},
		row: { fields: 'all' },
		// Manual lookup and approved face matching have separate read permissions.
		kiosk: {
			fields: ['name'],
			employment: { fields: ['entity_id', 'employee_number'] }
		},
		faces: {
			fields: ['name', 'face_templates'],
			employment: { fields: ['entity_id'] }
		},
		// what a payroll run reads, here and in every model of `payroll_run/service/inputs.ts`
		payroll: {
			fields: PROFILE_FIELDS,
			employment: { fields: STINT_FIELDS, entity_id: { fields: ['settings_code'] } }
		},
		// what a tax return prints of a person
		tax: { fields: ['name', 'identity_number', 'address', 'date_of_birth', 'gender'] },
		// what a law's rules and a payment file read, found by any stint of theirs
		facts: {
			fields: [...PROFILE_FIELDS, 'name', 'email', 'phone', 'user_id'],
			employment: { fields: ['employee_id', 'entity_id'] }
		},
		// who a person is to the workspace: their number, name and sign-in
		named: { fields: ['number', 'name', 'user_id'] },
		// the day a person's facts hold from, with the family dated on it
		household: {
			fields: ['true_as_of'],
			dependants: { fields: ['effective_range', 'relation', 'born_on', 'expected_on'] }
		},
		// a person's own yearly review: what Self-Service shows of it, and whose is still due
		particulars: {
			fields: [
				'user_id',
				'name',
				'face_photo',
				'face_enrollment_status',
				'particulars_confirmed_on'
			],
			employment: {
				fields: ['effective_range'],
				entity_id: { fields: ['confidential', 'time_zone'] }
			}
		}
	},
	create: {
		fields: columns,
		transform: function* (changes, ctx) {
			// identity is the invitation automation's to link; an imported person has no login yet
			const linked = changes.findIndex(
				({ set }) => set.user_id != null || set.invitation_id != null
			);
			if (!ctx.policies.includes('invitation_profile_automation') && linked >= 0)
				return yield* ctx.refuse('errors.employee_profile_invitation_links', { row: linked });
			return changes.map(({ set }) => set);
		}
	},
	update: {
		fields: [...columns, 'particulars_confirmed_on'],
		transform: function* (changes, ctx) {
			const linked = changes.findIndex((change) => change.changed('user_id', 'invitation_id'));
			if (!ctx.policies.includes('invitation_profile_automation') && linked >= 0)
				return yield* ctx.refuse('errors.employee_profile_invitation_links', { row: linked });
			const another = changes.findIndex(
				(change) =>
					change.changed('particulars_confirmed_on') &&
					(ctx.actor.kind !== 'member' || change.before.user_id !== ctx.actor.id)
			);
			if (another >= 0)
				return yield* ctx.refuse('errors.particulars_confirmed_by_another', {
					row: another,
					field: 'particulars_confirmed_on'
				});
			const otherDay = changes.findIndex(
				(change) =>
					change.changed('particulars_confirmed_on') &&
					change.after.particulars_confirmed_on !== ctx.today
			);
			if (otherDay >= 0)
				return yield* ctx.refuse('errors.particulars_confirmed_other_day', {
					row: otherDay,
					field: 'particulars_confirmed_on'
				});
			return changes.map(({ set }) => set);
		},
		effect: function* (changes, ctx) {
			// a particular may move an entitlement: the person's entitlements sync again
			yield* syncSoon(
				ctx,
				changes
					.filter((change) => change.changed(...ENTITLEMENT_PRICED))
					.map(({ after }) => after.id)
			);
			// s.113 register particulars only: email, phone, user_id, face and documents are not
			// register changes, so they do not raise EMPLOYEE_REGISTER_UPDATE.
			const register = registerChanged(changes);
			if (register.length > 0)
				yield* applyRegisteredEffects(ctx, 'update', 'employee_profile', register);
		}
	}
});
