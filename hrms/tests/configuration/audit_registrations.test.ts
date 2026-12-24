// A law's registered rules and effects fail out loud: an expression that breaks at run time refuses naming its rule, and
// an effect that names no verb it can write, or answers no list of records, fails its run rather than write nothing in
// silence. A law that holds such an effect is refused when it is saved. The ZZ test law is the fixture, never the subject.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import type { JsonObject } from '../../src/lib/contracts.ts';
import { idOf } from '../../src/lib/reads.ts';
import { checkLaw } from '../../src/data/model/jurisdiction/service/configuration.ts';
import { validateRegistered } from '../../src/data/model/jurisdiction/service/registrations.ts';
import {
	ENTITY,
	lawAt,
	lawWith,
	leaveCreate,
	pack,
	packTerms,
	storedReader,
	syncAll,
	uuid,
	wholeDays,
	workspace
} from '../kit.ts';

const NOW = '2026-03-10T02:00:00.000Z';
const DAY = '2026-03-02';
const base = pack('ZZ', 'Asia/Kuala_Lumpur', packTerms(5000), {}, [], []);
const EMPLOYMENT = idOf('employment', uuid(6));

describe('a registered rule whose expression breaks at run time', () => {
	const seed = lawWith(base, {
		registered_rule: {
			BROKEN_RULE: {
				description: 'Reads a field no claim has.',
				target_collection: 'claim_catalog_entry',
				events: ['create'],
				validate: 'return ctx.entry.nothing.deeper === 1;'
			}
		}
	});
	it.live('refuses naming the rule, never as a defect', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const claim: JsonObject = {
				entity_id: ENTITY,
				employment_id: EMPLOYMENT,
				catalog_code: 'MEDICAL_CLAIM',
				incurred_on: DAY,
				quantity: 10
			};
			const refused = yield* Effect.flip(
				validateRegistered(storedReader(t), 'claim_catalog_entry', 'create', [claim])
			);
			assert.ok(refused._tag === 'Refusal');
			assert.match(refused.message, /BROKEN_RULE\.validate/);
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);
});

describe('a registered effect', () => {
	/** A leave entry keyed by HR with this effect in the law: the queue's failed runs after it. */
	const failures = (effect: JsonObject) =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* syncAll(t);
			const written = yield* (yield* t.as(t.admin)).act({
				'leave_catalog_entry.create': [
					leaveCreate({
						entity_id: ENTITY,
						employment_id: EMPLOYMENT,
						catalog_code: 'ANNUAL_LEAVE',
						days: wholeDays(DAY)
					})
				]
			});
			assert.equal(written.kind, 'committed');
			return (yield* t.run_due()).failed.map((run) => String(run.error));
		}).pipe(
			Effect.provide(
				workspace({
					seed: lawWith(base, { registered_effect: { ON_LEAVE: effect } }),
					now: NOW
				})
			)
		);
	const onLeave = {
		description: 'Raises nothing of note.',
		source_collection: 'leave_catalog_entry',
		events: ['create'],
		target_collection: 'obligation'
	};

	it.live('naming no verb it can write fails its run', () =>
		Effect.gen(function* () {
			const failed = yield* failures({
				...onLeave,
				target_action: 'upsert',
				effects: 'return [];'
			});
			assert.ok(failed.some((error) => /ON_LEAVE: target_action must be/.test(error)));
		})
	);

	it.live('answering no list of records fails its run', () =>
		Effect.gen(function* () {
			const failed = yield* failures({
				...onLeave,
				target_action: 'create',
				effects: "return { title: 'Not a list' };"
			});
			assert.ok(
				failed.some((error) => /ON_LEAVE\.effects: must return a list of records/.test(error))
			);
		})
	);

	it('naming no verb it can write is refused when its law is saved', () => {
		const law = lawAt('ZZ', DAY);
		assert.ok(law.rows.registered_effect.length > 0);
		assert.throws(
			() =>
				checkLaw({
					...law,
					rows: {
						...law.rows,
						registered_effect: law.rows.registered_effect.map((row) => ({
							...row,
							target_action: 'upsert'
						}))
					}
				}),
			/target_action must be "create" \| "update" \| "delete"/
		);
	});
});
