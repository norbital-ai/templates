import { expect, it } from '@effect/vitest';
import { workspace, wireAct, recordAt } from './workspace.js';
import { Effect } from 'effect';
import { committed } from '@norbital-ai/fuselage-cli/test';

it.live('a signatory must be a contact of the customer or job it signs for, one per customer', () =>
	Effect.gen(function* () {
		const t = yield* workspace();
		const admin = yield* t.as(t.admin);
		const customers = yield* admin.act({
			'companies.create': [{ name: 'Mine' }, { name: 'Other' }]
		});
		if (customers.kind !== 'committed') throw new Error(JSON.stringify(customers));
		const mine = recordAt(
			customers.records.filter((record) => record.model === 'companies'),
			0
		).id;
		const other = recordAt(
			customers.records.filter((record) => record.model === 'companies'),
			1
		).id;
		const outsider = yield* admin.act({
			'contacts.create': [
				{
					full_name: 'Outsider',
					company_id: other
				}
			]
		});
		const contact = committed(outsider).of('contacts').id;
		expect(
			yield* Effect.flip(
				wireAct(t, t.admin, 'contacts.create', [{ full_name: 'Nobody', company_signatory: true }])
			)
		).toMatchObject({ _tag: 'ActRefused' });
		expect(
			(yield* admin.act({
				'contacts.update': [
					{ target: yield* t.target('contacts', contact), set: { company_signatory: true } }
				]
			})).kind
		).toBe('committed');
		expect(
			yield* Effect.flip(
				wireAct(t, t.admin, 'contacts.create', [
					{
						full_name: 'Second',
						company_id: other,
						company_signatory: true
					}
				])
			)
		).toMatchObject({ _tag: 'ActRefused' });
		expect(
			yield* Effect.flip(
				wireAct(t, t.admin, 'projects.create', [
					{
						name: 'Job',
						company_id: mine,
						signatory: contact
					}
				])
			)
		).toMatchObject({ _tag: 'ActRefused' });
	}).pipe(Effect.scoped)
);
