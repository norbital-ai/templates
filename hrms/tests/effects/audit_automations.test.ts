// What an automation reaches, as its starter or its company has it: a company with no zone of its own is alerted in
// its law's zone, and a yearly confirmation asked for by an HR controller of one company reaches that company's people
// alone. The ZZ and MY packs are fixtures, never the subject.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { JobResult, TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { ENTITY, WORK, pack, packTerms, uuid, withSecond, withSister, workspace } from '../kit.ts';

/** Every notification as stored: whom it went to and what it said. */
const told = (t: Kit, like: string) =>
	t.db
		.read([
			{
				text: 'SELECT member, title FROM sys_notification WHERE title LIKE $1 ORDER BY member',
				params: [like]
			}
		])
		.pipe(
			Effect.map(([got]) =>
				(got?.rows ?? []).map((row) => ({
					member: String(row['member']),
					title: String(row['title'])
				}))
			)
		);

describe('a missing clock-in', () => {
	const DAY = '2026-02-10';
	// a company that keeps no zone of its own: its law's (UTC+8) places the 08:00 shift
	const base = pack(
		'MY',
		'Asia/Kuala_Lumpur',
		packTerms(3120, 'MANUAL_LABOUR'),
		{},
		[{ date: DAY, shift: WORK, hours: 0 }],
		[]
	);
	const seed = {
		...base,
		sys_user: [
			...(base.sys_user ?? []),
			{ id: uuid(77), name: 'HR', email: 'hr@example.test', kind: 'staff', team: 'hr_controller' }
		],
		entity: (base.entity ?? []).map((row) => ({
			...row,
			time_zone: null,
			late_notice_minutes: 10,
			late_notice_policies: ['hr_controller']
		}))
	};

	it.live('is flagged in the law’s zone when the company keeps none', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const hr = yield* t.as(t.member(['hr_controller'], { id: uuid(77) }));
			yield* hr.run('late_notice', {}, JobResult);
			assert.deepEqual((yield* t.run_due()).failed, []);
			const flagged = (yield* told(t, '%has not clocked in%')).filter(
				(notice) => notice.member === uuid(77)
			);
			assert.equal(flagged.length, 1);
			assert.match(flagged[0]?.title ?? '', /has not clocked in \(12 minutes late\)/);
		}).pipe(
			// 08:12 in the law's zone: twelve minutes past the shift's start, two past the company's threshold
			Effect.provide(workspace({ seed, now: `${DAY}T00:12:00.000Z` }))
		)
	);
});

describe('the yearly confirmation of details asked for by hand', () => {
	const SISTER = uuid(900);
	const EHR = uuid(70);
	const base = withSister(withSecond(pack('ZZ', 'Asia/Kuala_Lumpur', packTerms(8000), {}, [], [])));
	// the second person works for the sister company, on its own payroll
	const seed = {
		...base,
		employment: (base.employment ?? []).map((row) =>
			row.id === uuid(906) ? { ...row, entity_id: SISTER } : row
		),
		contract_terms: (base.contract_terms ?? []).map((row) =>
			row.id === uuid(914) ? { ...row, pay_group_id: uuid(908) } : row
		),
		// an HR controller of the pack's company alone
		sys_user: [
			...(base.sys_user ?? []),
			{
				id: EHR,
				name: 'Entity HR',
				email: 'ehr@example.test',
				kind: 'staff',
				team: 'entity_hr_controller'
			}
		],
		entity_hr_controller: [{ id: uuid(71), entity_id: ENTITY, user_id: EHR }]
	};
	const reminded = (t: Kit) =>
		told(t, 'Confirm your personal details%').pipe(
			Effect.map((rows) => rows.map((row) => row.member).toSorted())
		);

	it.live('reaches only the companies its starter holds; an administrator reaches everyone', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const ehr = yield* t.as(
				t.member(['entity_hr_controller'], { id: EHR, teams: ['entity_hr_controller'] })
			);
			yield* ehr.run('annual_particulars_notice', {}, JobResult);
			assert.deepEqual((yield* t.run_due()).failed, []);
			// the sister company's person is not the starter's to notify
			assert.deepEqual(yield* reminded(t), [uuid(3)]);
			yield* (yield* t.as(t.admin)).run('annual_particulars_notice', {}, JobResult);
			assert.deepEqual((yield* t.run_due()).failed, []);
			assert.deepEqual(yield* reminded(t), [uuid(3), uuid(903)].toSorted());
		}).pipe(Effect.provide(workspace({ seed, now: '2026-03-10T02:00:00.000Z' })))
	);
});
