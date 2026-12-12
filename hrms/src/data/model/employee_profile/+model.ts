import { model } from '@norbital-ai/fuselage';
import { RUN_STINT } from '../../../lib/run_output.js';
import { amendmentsFor, refusing } from '../payroll_run/service/amendments.js';
import { tap } from '../jurisdiction/service/registrations.js';
import { ledgerKey } from './employee_balance/service/core.js';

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
const ENTITLEMENT_PRICED = ['cumulative_service', 'date_of_birth', 'gender'] as const;
/** Every plain field payroll reads: changing any amends paid periods. */
const PRICED = [...ENTITLEMENT_PRICED, 'dock_undertime'] as const;

/** The profile's fields a writer sets. */
const columns = [
	'name',
	'source_reference',
	'cumulative_service',
	'dock_undertime',
	'date_of_birth',
	'identity_number',
	'gender',
	'birth_city',
	'bank',
	'email',
	'phone',
	'address',
	'location',
	'documents',
	'face_embedding',
	'face_templates',
	'face_photo',
	'face_enrollment_status',
	'face_consent_at',
	'face_enrolled_at',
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
		source_reference: { kind: 'text', optional: true },
		cumulative_service: { kind: 'bool', default: false },
		dock_undertime: { kind: 'bool', default: false },
		// the person's fixed particulars: a different value can only mean the old one was wrong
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
		location: {
			kind: 'point',
			optional: true
		},
		documents: {
			kind: 'file',
			accept: ['application/pdf', 'image/*'],
			max: '20MiB',
			many: true,
			optional: true
		},
		face_embedding: {
			kind: 'vector',
			dim: 512,
			metric: 'cosine',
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
		face_consent_at: {
			kind: 'instant',
			optional: true
		},
		face_enrolled_at: {
			kind: 'instant',
			optional: true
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
	indexes: {
		search: { text: ['name', 'email', 'phone'] },
		semantic: { semantic: { fields: ['address'], model: 'default', dim: 1536 } }
	},
	outputs: {
		// the payroll run's named read: this model through the stint a run finds it by
		run: {
			fields: 'all',
			employment: { ...RUN_STINT, entity_id: { fields: ['settings_code'] } }
		},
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
		// Manual lookup and approved face matching have separate read permissions.
		kiosk: {
			fields: ['name'],
			employment: { fields: ['entity_id', 'employee_number'] }
		},
		faces: {
			fields: ['name', 'face_embedding', 'face_templates'],
			employment: { fields: ['entity_id'] }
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
			// a particular a formula reads, and how service counts, were always so: every paid period of the person was
			// worked out on them
			const counted = changes.filter((change) => change.changed(...PRICED));
			return {
				sets: changes.map(({ set }) => set),
				on_approved: yield* amendmentsFor(
					ctx.query,
					counted.map(({ before }) => ({
						employee: before.id,
						from: '1900-01-01',
						to: null
					}))
				).pipe(refusing(ctx))
			};
		},
		effect: function* (changes, ctx) {
			// how service counts moves every service window and band, and a particular may move an entitlement: the
			// person's entitlements sync again
			const counted = changes.filter((change) => change.changed(...ENTITLEMENT_PRICED));
			const employees = counted.map(({ after }) => after.id);
			if (employees.length > 0)
				yield* ctx.schedule('ledger', { employees }, { key: ledgerKey(employees) });
			// s.113 register particulars only: email, phone, user_id, face, documents and location are not
			// register changes, so they do not raise EMPLOYEE_REGISTER_UPDATE.
			const register = registerChanged(changes);
			if (register.length > 0) yield* tap(ctx, 'update', 'employee_profile', register);
		}
	}
});
