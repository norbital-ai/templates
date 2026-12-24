import { Effect } from 'effect';
import { expect, it } from '@effect/vitest';
import { sha256_hex, Instant } from '@norbital-ai/fuselage';
import { committed } from '@norbital-ai/fuselage-cli/test';
import { CONTROLLER, rows, siteWithJob, workspace, scriptedAi } from './kit.ts';
import { present } from './test-runtime.js';
it.live('a failed batched facts read writes no review or finding and schedules retry', () =>
	Effect.gen(function* () {
		let calls = 0;
		const ports = scriptedAi(() => {
			calls += 1;
			return { suspicious: false, reason: 'The message matches the job.', evidence_asset_name: '' };
		});
		const t = yield* workspace({ ports, now: '2026-09-25T10:07:00.000Z' });
		const { job } = yield* siteWithJob(t);
		// a job with evidence: a bare work order is never read for review
		committed(
			yield* (yield* t.as(t.member(CONTROLLER))).act({
				'communication_logs.create': [
					{
						job_assignment_id: job,
						message: 'Installed both bars',
						sent_at: Instant.make('2026-09-25T09:00:00.000Z'),
						sender: 'contractor',
						source_message_id: 'read-failure-1'
					}
				]
			})
		);
		yield* t.fail_next_read(['sites', 'communication_logs'], 'Fixture batched facts read failure');
		yield* t.run_due();
		expect(yield* rows(t, 'SELECT count(*)::int AS n FROM suspicion_reviews')).toEqual([{ n: 0 }]);
		expect(yield* rows(t, 'SELECT count(*)::int AS n FROM suspicious_activity_logs')).toEqual([
			{ n: 0 }
		]);
		expect(
			yield* rows(t, 'SELECT suspicion_checked_at FROM job_assignments WHERE id = $1', [job])
		).toEqual([{ suspicion_checked_at: null }]);
		expect(
			yield* rows(
				t,
				"SELECT due_at::text AS due, state FROM sys_run WHERE automation = 'review_job_assignment_suspicion' AND key = $1",
				[`fuselage.schedule:review_job_assignment_suspicion:${sha256_hex('suspicion_retry')}`]
			)
		).toEqual([{ due: expect.stringMatching(/^2026-09-25 12:00:00/), state: 'queued' }]);
		// filing the job ran its effect, which scheduled the review
		expect(
			yield* rows(
				t,
				"SELECT cause, state FROM sys_run WHERE automation = 'job_assignments.effect.create'"
			)
		).toEqual([{ cause: 'effect', state: 'succeeded' }]);
		const completed = yield* rows(
			t,
			"SELECT state, output::text AS output FROM sys_run WHERE automation = 'review_job_assignment_suspicion' AND cause = 'schedule' AND state = 'succeeded'"
		);
		expect(completed).toEqual([
			{
				state: 'succeeded',
				output: expect.stringContaining('Fixture batched facts read failure')
			}
		]);
		expect(present(completed[0]).output).not.toContain('unawaited');
		expect(calls).toBe(0);
		t.clock.set('2026-09-25T12:01:00.000Z');
		yield* t.run_due();
		yield* t.run_due();
		expect(calls).toBe(1);
		expect(yield* rows(t, 'SELECT count(*)::int AS n FROM suspicion_reviews')).toEqual([{ n: 1 }]);
		expect(yield* rows(t, 'SELECT count(*)::int AS n FROM suspicious_activity_logs')).toEqual([
			{ n: 0 }
		]);
	})
);
