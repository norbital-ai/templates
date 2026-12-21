import type { FileRef } from '@norbital-ai/fuselage';

/**
 * The photo a profile shows as its avatar: the frame its face enrolment captured, while that enrolment stands. A
 * profile never enrolled, or whose enrolment HR rejected (`NONE`), shows initials.
 */
export const profilePhoto = (profile: {
	readonly face_photo?: FileRef | null | undefined;
	readonly face_enrollment_status?: string | null | undefined;
}): FileRef | null =>
	profile.face_photo != null &&
	profile.face_enrollment_status != null &&
	profile.face_enrollment_status !== 'NONE'
		? profile.face_photo
		: null;
