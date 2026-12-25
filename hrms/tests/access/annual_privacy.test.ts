import assert from 'node:assert/strict';
import { it } from '@effect/vitest';
import { TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { PlainDate } from '@norbital-ai/fuselage';
import { figuresOf } from '../../src/data/model/obligation/service/annual.ts';
import { idOf } from '../../src/lib/reads.ts';
import { pay } from '../pay_kit.ts';
import {
	lawWith,
	pack,
	packTerms,
	ENTITY,
	workspace,
	uuid,
	storedQuery,
	refusal,
	query,
	WORK
} from '../kit.ts';
const duty = (form: string, due: string) => ({
	name: form,
	description: 'A year-end task.',
	source_collection: 'payroll_run',
	events: ['update'],
	target_collection: 'obligation',
	target_action: 'create',
	lookup: { form },
	reads: {},
	condition:
		"return ctx.entry.state === 'CLOSED' && ctx.entry.salary_coverage.to.endsWith('-12-31');",
	effects:
		"return [{entity_id:ctx.entry.entity_id,title:ctx.lookup.form,due_on:'" +
		due +
		"',occurrence_key:ctx.lookup.form+':'+ctx.entry.id}];"
});
const seed = lawWith(
	pack(
		'ZZ',
		'Asia/Kuala_Lumpur',
		packTerms(8000),
		{},
		[{ date: '2026-12-03', shift: WORK, hours: 8 }],
		[]
	),
	{
		registered_effect: {
			TEST: duty('Employee copy', '2027-01-31'),
			FILING: duty('Employer filing', '2027-02-28')
		}
	}
);
it.live('separates a filing and its receipt from an issued personal copy', () =>
	Effect.gen(function* () {
		const t = yield* TestWorkspace;
		const run = yield* pay(t, '2026-12');
		const hr = yield* t.as(t.member(['hr_manager'], { id: uuid(99) }));
		const me = yield* t.as(t.member(['employee'], { id: uuid(3) }));
		const them = yield* t.as(t.member(['employee'], { id: uuid(88) }));
		const l1 = yield* t.as(t.member(['manager'], { id: uuid(89) }));
		// reads every company and controls none
		const outsider = yield* t.as(t.member(['manager', 'entity_hr_controller'], { id: uuid(90) }));
		const tasks = (yield* storedQuery(t, { obligation: { limit: 1000 } })).obligation.rows.filter(
			(o) => o.occurrence_key.startsWith('ANNUAL:')
		);
		assert.equal(tasks.length, 1);
		const task = tasks[0];
		assert.ok(task);
		assert.equal(task.due_on, '2027-01-31');
		assert.equal(
			task.occurrence_key,
			'ANNUAL:2026:TEST:2027-01-31:FILING:2027-02-28:RUN:' + run.id
		);
		const close = () =>
			hr.act({ 'obligation.update': [{ target: task, set: { state: 'FULFILLED' } }] });
		assert.equal((yield* refusal(close())).key, 'errors.tax_receipt');
		const archive = yield* hr.upload('tax_filing.archive', {
			name: 'sample.zip',
			mime: 'application/zip',
			bytes: new Uint8Array([80, 75, 3, 4])
		});
		assert.ok(archive.kind === 'committed');
		const data = {
			entity_id: ENTITY,
			obligation_id: task.id,
			year: '2026',
			version: 1,
			fingerprint: figuresOf(task.tax_figures)?.fingerprint ?? '',
			archive: archive.output
		};
		yield* hr.act({ 'tax_filing.create': [data] });
		const read = {
			tax_filing: { fields: ['revision', 'year', 'version', 'archive', 'filed_on'], limit: 1 }
		} as const;
		const filing = (yield* query(t, l1, read)).tax_filing.rows[0];
		assert.ok(filing);
		yield* refusal(l1.act({ 'tax_filing.create': [{ ...data, version: 2 }] }));
		yield* Effect.flip(me.query(read));
		const pdf = {
			name: 'copy.pdf',
			mime: 'application/pdf',
			bytes: new TextEncoder().encode('%PDF-1.7')
		};
		const file = yield* hr.upload('tax_certificate.certificate', pdf);
		assert.ok(file.kind === 'committed');
		const personal = {
			tax_certificate: {
				output: 'personal',
				fields: ['certificate'],
				filing_id: { fields: ['year', 'version'] },
				limit: 10
			}
		} as const;
		assert.equal((yield* query(t, me, personal)).tax_certificate.rows.length, 0);
		const copy = {
			entity_id: ENTITY,
			employee_id: idOf('employee_profile', uuid(4)),
			filing_id: filing.id
		};
		const theirs = yield* outsider.upload('tax_certificate.certificate', pdf);
		assert.ok(theirs.kind === 'committed');
		const refiled = yield* refusal(
			outsider.act({ 'tax_filing.update': [{ target: filing, set: { reference: 'TEST' } }] })
		);
		const issued = yield* refusal(
			outsider.act({ 'tax_certificate.create': [{ ...copy, certificate: theirs.output }] })
		);
		assert.deepEqual([refiled.key, issued.key], Array(2).fill('errors.entity_not_assigned'));
		yield* hr.act({ 'tax_certificate.create': [{ ...copy, certificate: file.output }] });
		const [mine] = (yield* query(t, me, personal)).tax_certificate.rows;
		assert.deepEqual(
			[mine?.filing_id?.year, mine?.filing_id?.version],
			['2026', 1],
			'a certificate says its filing without the filing being readable'
		);
		assert.equal((yield* query(t, them, personal)).tax_certificate.rows.length, 0);
		yield* Effect.flip(me.query({ tax_certificate: { fields: ['filing_id'], limit: 10 } }));
		assert.equal((yield* refusal(close())).key, 'errors.tax_receipt');
		const proof = yield* hr.upload('tax_filing.receipt', pdf);
		assert.ok(proof.kind === 'committed');
		const set = {
			receipt: proof.output,
			reference: 'TEST',
			filed_on: PlainDate.unsafe('2027-01-11')
		};
		yield* hr.act({ 'tax_filing.update': [{ target: filing, set }] });
		yield* close();
		const locked = (yield* query(t, l1, read)).tax_filing.rows[0];
		assert.ok(locked);
		yield* refusal(
			hr.act({ 'tax_filing.update': [{ target: locked, set: { ...set, reference: 'altered' } }] })
		);
	}).pipe(Effect.provide(workspace({ seed, now: '2027-01-13T01:00:00.000Z' })))
);
