/** A schedule workbook's date cells: a spreadsheet program stores each as a serial number styled as a date. */
import { Effect } from 'effect';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from '@effect/vitest';
import { committed } from '@norbital-ai/fuselage-cli/test';
import { workspace as acquireWorkspace } from './test-runtime.js';
import { teams } from './teams.ts';

const root = fileURLToPath(new URL('..', import.meta.url));

it.effect('a programme sheet whose dates are date cells imports each activity with its dates', () =>
	Effect.gen(function* () {
		const t = yield* acquireWorkspace({
			root,
			now: '2026-06-15T06:00:00.000Z',
			seed: { sys_team: teams }
		});
		const delivery = yield* t.as(
			t.member(['construction_read', 'construction_delivery', 'construction_connections'], {
				teams: ['delivery_test']
			})
		);
		const project = committed(
			yield* delivery.act({
				'projects.create': [
					{
						project_name: 'Synthetic Dated Programme',
						project_number: 'SDP-001',
						project_role: 'main_contractor',
						currency: 'SGD'
					}
				]
			})
		).of('projects').id;
		const uploaded = yield* delivery.upload('tasks.$import.schedule_file', {
			name: 'programme.xlsx',
			mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
			// row 2: D1000, start and end as the serials of 2026-03-26 and 2026-04-02 under a date format
			bytes: new Uint8Array(
				readFileSync(new URL('./fixtures/schedule-dates.xlsx', import.meta.url))
			)
		});
		if (uploaded.kind !== 'committed') throw new Error('Programme upload failed');
		const started = yield* delivery.sync_control('tasks', 'schedule_file', {
			mode: 'import',
			file: uploaded.output.id,
			context: { project_id: project }
		});
		expect(started.kind).toBe('committed');
		yield* t.run_due();
		expect(
			(yield* delivery.query({
				tasks: {
					where: { project_id: { eq: project } },
					fields: ['task_code', 'title', 'schedule_range']
				}
			})).tasks.rows
		).toMatchObject([
			{
				task_code: 'D1000',
				title: 'Dated activity',
				schedule_range: { from: '2026-03-26', to: '2026-04-02' }
			}
		]);
	}).pipe(Effect.scoped)
);
