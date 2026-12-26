import type { Id, Row } from '@norbital-ai/fuselage';
import { expect, it } from '@effect/vitest';
import { reviewCandidatesFrom, reviewPairsFrom } from '../src/lib/suspicion-evidence.ts';
import { fixtureId } from './test-runtime.js';

it('retains the newest decoded review evidence and comparison pairs in first-seen order', () => {
	const photo = (n: number) =>
		fixtureId('photo_evidence', `019f6f10-0003-7000-8000-00000000000${n}`);
	const first = photo(1);
	const second = photo(2);
	const photoA = photo(3);
	const photoB = photo(4);
	const duplicate = photo(5);
	const stale = photo(6);
	const basis = (
		candidates: Row<'suspicion_reviews'>['basis']['candidates']
	): Row<'suspicion_reviews'>['basis'] => ({
		kind: 'review',
		assignment: {
			id: 'job',
			site_id: 'site',
			title: 'Survey',
			nature: null,
			scheduled_for: '2026-10-12',
			description: '',
			status: 'pending',
			summary: null,
			location: null
		},
		site: null,
		photos: [
			{
				id: photoA,
				file_id: 'file-a',
				file_name: 'a.jpg',
				sha256: 'ha',
				flags: [],
				matched_evidence_ids: [],
				created_at: null
			},
			{
				id: photoB,
				file_id: 'file-b',
				file_name: 'b.jpg',
				sha256: 'hb',
				flags: [],
				matched_evidence_ids: [],
				created_at: null
			}
		],
		communications: [],
		candidates
	});
	const candidate = (
		id: Id<'photo_evidence'>,
		distance: number,
		matched_photo_ids: Id<'photo_evidence'>[],
		title: string
	) => ({
		id,
		distance,
		matched_photo_ids,
		file_id: `file-${id}`,
		file_name: `${id}.jpg`,
		assignment_title: title,
		sha256: 'hash',
		flags: []
	});
	const newest = basis([
		candidate(first, 0.1, [photoA], 'Other Job 1'),
		candidate(first, 0.9, [duplicate], 'Other Job 1'),
		candidate(second, 0.2, [photoB], 'Other Job 2')
	]);
	const older = basis([candidate(first, 0.5, [stale], 'Old Job')]);
	expect(reviewCandidatesFrom([newest, older])).toEqual([
		{ id: first, distance: 0.1, matchedPhotoIds: [photoA] },
		{ id: second, distance: 0.2, matchedPhotoIds: [photoB] }
	]);
	expect(reviewPairsFrom([newest, older])).toEqual([
		{
			id: `${photoA}:${first}`,
			distance: 0.1,
			own: { id: photoA, fileId: 'file-a', fileName: 'a.jpg' },
			candidate: {
				id: first,
				fileId: `file-${first}`,
				fileName: `${first}.jpg`,
				assignmentTitle: 'Other Job 1'
			}
		},
		{
			id: `${photoB}:${second}`,
			distance: 0.2,
			own: { id: photoB, fileId: 'file-b', fileName: 'b.jpg' },
			candidate: {
				id: second,
				fileId: `file-${second}`,
				fileName: `${second}.jpg`,
				assignmentTitle: 'Other Job 2'
			}
		}
	]);
});
