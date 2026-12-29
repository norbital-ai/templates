// Direct-import formal verification of HRMS bank payroll export safety (`fixed`)
// and biometric avatar privacy gating (`profile_photo.ts`).
import type { FileRef } from '@norbital-ai/fuselage/pure';
import { fixed } from './+service.ts';
import { profilePhoto } from '../../data/model/employee_profile/profile_photo.ts';

type Width = 4 | 6 | 8;
type Align = 'left' | 'right';
type Payload = '' | '42' | '1234' | '123456' | '123456789';
type EnrollmentStatus = 'NONE' | 'PENDING' | 'APPROVED' | 'MISSING';
type PhotoPresence = 'present' | 'absent';

const isTestFileRef = (u: {
	readonly id: string;
	readonly name: string;
	readonly mime: string;
	readonly size?: number;
}): u is FileRef => u.id.length > 0;
const testFileRef = (id: string, name: string, mime: string, size?: number): FileRef => {
	const raw = size === undefined ? { id, name, mime } : { id, name, mime, size };
	if (!isTestFileRef(raw)) throw new RangeError('Empty file id');
	return raw;
};

let width: Width = 6;
let align: Align = 'right';
let payload: Payload = '42';
let lastFixedLen = 6;
let lastFixedThrew = false;
let lastFixedText = '000042';

let enrollment: EnrollmentStatus = 'NONE';
let photo: PhotoPresence = 'absent';
let avatarExposed = false;

/** Exercise fixed-width bank export field formatting across exact, under-width, and overflow values. */
export function formatBankField(nextPayload: Payload, nextWidth: Width, nextAlign: Align) {
	payload = nextPayload;
	width = nextWidth;
	align = nextAlign;
	try {
		const out = fixed(nextPayload, nextWidth, nextAlign);
		lastFixedThrew = false;
		lastFixedLen = out.length;
		lastFixedText = out;
	} catch {
		lastFixedThrew = true;
		lastFixedLen = -1;
		lastFixedText = '';
	}
}

/** Exercise avatar visibility transitions across enrollment statuses and uploaded photo presence. */
export function updateEnrollmentAvatar(nextStatus: EnrollmentStatus, nextPhoto: PhotoPresence) {
	enrollment = nextStatus;
	photo = nextPhoto;
	const ref =
		nextPhoto === 'present' ? testFileRef('file_face_1', 'face.jpg', 'image/jpeg', 12000) : null;
	const shown = profilePhoto({
		face_photo: ref,
		face_enrollment_status: nextStatus === 'MISSING' ? null : nextStatus
	});
	avatarExposed = shown !== null;
}

/**
 * Bank export fields NEVER silently truncate overflowing values: `fixed` throws iff `payload.length > width`,
 * otherwise returns exact `width` characters preserving the full payload and padding on the declared side.
 */
export function bankExportNeverTruncates() {
	if (payload.length > width) return lastFixedThrew;
	if (lastFixedThrew) return false;
	if (lastFixedLen !== width) return false;
	if (align === 'left') {
		return lastFixedText.startsWith(payload) && lastFixedText.slice(payload.length).trim() === '';
	}
	const padLen = width - payload.length;
	return lastFixedText.endsWith(payload) && lastFixedText.slice(0, padLen) === '0'.repeat(padLen);
}

/**
 * Face photo avatar is exposed iff a photo exists AND enrollment status is neither missing nor rejected (`NONE`).
 */
export function enrollmentPrivacyGatingExact() {
	const shouldExpose =
		photo === 'present' && (enrollment === 'PENDING' || enrollment === 'APPROVED');
	return avatarExposed === shouldExpose;
}
