import { expect, it } from '@effect/vitest';
import { workspace, member, required, nativeId } from './workspace.js';
import { Effect, Schema } from 'effect';
import { committed } from '@norbital-ai/fuselage-cli/test';
import { scriptedDecision } from './model.js';
import { personalAccount } from './personal-fixture.js';
it.live('reconsiders captured job messages after rule edits but preserves manual filing', () =>
	Effect.gen(function* () {
		const t = yield* workspace({ ports: scriptedDecision([]).ports });
		const admin = yield* t.as(t.admin);
		const customer = yield* admin.act({ 'companies.create': [{ name: 'Example' }] });
		const company = committed(customer).of('companies').id;
		const job = yield* admin.act({
			'projects.create': [{ name: 'Delivery', company_id: company }]
		});
		const project = committed(job).of('projects').id;
		yield* admin.act({
			'contacts.create': [
				{
					full_name: 'Example contact',
					phone: '+65 8123 4506',
					company_id: company
				}
			]
		});
		const phone = yield* personalAccount(
			t,
			yield* member(t, ['sales', 'crm']),
			'personal_whatsapp'
		);
		for (const id of ['automatic', 'manual'])
			yield* t.receive(phone, {
				id,
				thread: id,
				sent_at: t.clock.now(),
				from: { handle: '6581234506@s.whatsapp.net', name: 'Example' },
				text: 'Delivery update',
				attachments: []
			});
		// reactive sync_messages captures both messages into activities once the burst settles (2 s)
		t.clock.advance('2s');
		yield* t.run_due();
		const captured = (yield* admin.query({
			activities: {
				where: { source_key: { eq: phone } },
				order_by: { source_seq: 'asc' }
			}
		})).activities.rows;
		expect(captured).toHaveLength(2);
		const firstId = nativeId('activities', required(captured[0]).id);
		const secondId = nativeId('activities', required(captured[1]).id);
		yield* admin.act({
			'activities.update': [
				{
					target: yield* t.target('activities', firstId),
					set: {
						project_id: project,
						classification: 'useful',
						classified_by: 'model',
						reason: 'System 1 classified useful customer activity.'
					}
				}
			]
		});
		yield* admin.run(
			'activities_file',
			{ activities: [secondId], company, project },
			Schema.Unknown
		);
		const before = yield* t.target('activities', firstId);
		yield* admin.act({
			'projects.update': [
				{
					target: yield* t.target('projects', project),
					set: { capture_rules: 'Only capture delivery confirmations.' }
				}
			]
		});
		yield* t.run_due();
		// The rules rearm the activity before its classifier runs again.
		const next = before.revision + 1;
		const revisions = yield* admin.history('activities', firstId, { at: { revision: next } });
		expect(required(revisions.find((entry) => entry.revision === next)).changed).toMatchObject({
			classification: 'pending',
			classified_by: null,
			classified_at: null,
			reason: 'The customer’s jobs changed. Automatic classification will retry.'
		});
		expect(
			(yield* admin.query({ activities: { where: { id: { eq: firstId } }, limit: 1 } })).activities
				.rows[0] ?? null
		).toMatchObject({
			classification: 'useful',
			classified_by: 'hard_filter',
			project_id: project
		});
		expect(
			(yield* admin.query({ activities: { where: { id: { eq: secondId } }, limit: 1 } })).activities
				.rows[0] ?? null
		).toMatchObject({
			classification: 'useful',
			classified_by: 'manual',
			project_id: project,
			reason: 'Customer assignment changed manually.'
		});
	}).pipe(Effect.scoped)
);
