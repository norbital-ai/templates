import { automation } from '@norbital-ai/fuselage';
import type * as Effect from 'effect/Effect';
import {
	buildHandoverFiles,
	jobRow,
	photoRow,
	type HandoverJobRow,
	type HandoverPhotoRow
} from '../service/handover/+service.js';

export default automation({
	description: 'automations.site_handover.description',
	input: { ids: { kind: 'ref', to: 'sites', many: true, min_items: 1 } },
	output: {
		kind: 'object',
		fields: { files: { kind: 'file', accept: ['*/*'], max: '20MiB', many: true } }
	},
	policies: ['field_ops_system'],
	starters: ['field_ops_controller'],
	run: function* ({ ids }, ctx) {
		const put = (text: string, name: string, mime: string) =>
			ctx.files.put(new TextEncoder().encode(text), { name, mime, for: 'site_handover' });
		const ON_SITES = { site_id: { in: ids } } as const;
		const sites = (yield* ctx.query.sites({
			name: 'row',
			where: { id: { in: ids } },
			limit: ids.length
		})).rows;
		const noJobs: readonly HandoverJobRow[] = [];
		const jobs = yield* ctx.query.job_assignments(
			{ name: 'row', where: ON_SITES },
			function* (rows, { acc }) {
				return [...acc, ...rows.map(jobRow)];
			},
			{ initial: noJobs }
		);
		const noPhotos: readonly HandoverPhotoRow[] = [];
		const photos = yield* ctx.query.photo_evidence(
			{
				name: 'default',
				where: { job_assignment_id: { is: ON_SITES } },
				omit: [
					'perceptual_embedding',
					'scene_embedding',
					'job_assignment_id.site_id',
					'sender_user_id'
				]
			},
			function* (rows, { acc }) {
				return [...acc, ...rows.map(photoRow)];
			},
			{ initial: noPhotos }
		);
		const files: Effect.Success<ReturnType<typeof put>>[] = [];
		for (const file of buildHandoverFiles(sites, jobs, photos)) {
			files.push(yield* put(file.content, file.name, file.mime));
		}
		return { files };
	}
});
