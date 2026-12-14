import { policy } from '@norbital-ai/fuselage';
import { OWN_EMPLOYEE } from './grants.js';
const profileColumns = [
	'name',
	'email',
	'phone',
	'address',
	'location',
	'date_of_birth',
	'identity_number',
	'gender',
	'birth_city',
	'bank',
	'documents',
	'particulars_confirmed_on',
	'face_embedding',
	'face_templates',
	'face_photo',
	'face_enrollment_status',
	'face_enrolled_at'
] as const;
export default policy({
	description: 'Read and maintain only the profile linked to the signed-in member.',
	capabilities: { apps: ['hr_employee'] },
	grants: {
		tax_certificate: { outputs: { personal: { where: { employee_id: { is: OWN_EMPLOYEE } } } } },
		employee_profile: {
			outputs: {
				default: {
					where: OWN_EMPLOYEE,
					employment: { where: { id: { in: [] } } },
					dependants: { where: { id: { in: [] } } }
				}
			},
			update: {
				fields: profileColumns,
				verdict: function* (changes, ctx) {
					const other = changes.findIndex(
						({ before }) => ctx.actor.kind !== 'member' || before.user_id !== ctx.actor.id
					);
					if (other >= 0)
						return yield* ctx.refuse('errors.employee_own_profile_documents', { row: other });
					const suspended = changes.findIndex(
						({ before, after }) =>
							before.face_enrollment_status !== after.face_enrollment_status &&
							(before.face_enrollment_status === 'SUSPENDED' ||
								after.face_enrollment_status === 'SUSPENDED')
					);
					return suspended < 0
						? ctx.allow()
						: yield* ctx.refuse('errors.kiosk_face_enrollment_undo', {
								row: suspended,
								field: 'face_enrollment_status'
							});
				}
			}
		}
	}
});
