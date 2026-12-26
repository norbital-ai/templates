import { Effect, Schema } from 'effect';
import { PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace, expect, it } from '@norbital-ai/fuselage-cli/test';

it.layer(
	TestWorkspace.layer({
		root: new URL('..', import.meta.url).pathname,
		now: '2026-11-14T23:00:00Z'
	})
)('daily alerts', (it) => {
	it.effect(
		'daily_alerts notifies Treasury when items need attention and deduplicates same-day reruns',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const treasury = yield* t.as(t.member(['treasury'], { teams: ['treasury'] }));
				const countNotices = () =>
					t.db.value(Schema.Number, {
						text: "SELECT count(*)::int FROM sys_notification WHERE once LIKE 'alerts:%'",
						params: []
					});
				const countAlertRuns = () =>
					t.db.value(Schema.Number, {
						text: "SELECT count(*)::int FROM sys_run WHERE automation = 'daily_alerts' AND state = 'succeeded'",
						params: []
					});
				const beforeNotices = yield* countNotices();
				const beforeRuns = yield* countAlertRuns();
				yield* treasury.create.drawdown([
					{
						bank_reference: 'ALERT-DUE',
						status: 'active',
						amount: '50000',
						start_date: PlainDate.make('2026-10-01'),
						due_date: PlainDate.make('2026-11-10')
					}
				]);
				t.clock.set('2026-11-15T00:00:00Z');
				yield* t.run_due();
				const afterFirstRuns = yield* countAlertRuns();
				const afterFirstNotices = yield* countNotices();
				expect(afterFirstRuns).toBe(beforeRuns + 1);
				expect(afterFirstNotices).toBe(beforeNotices + 1);

				t.clock.set('2026-11-15T00:05:00Z');
				yield* t.run_due();
				expect(yield* countAlertRuns()).toBe(afterFirstRuns);
				expect(yield* countNotices()).toBe(afterFirstNotices);
			})
	);
});
