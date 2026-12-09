// @vitest-environment happy-dom
// The data-request import writes the whole file as one act map (`planDataRequestActs`): a row made by the import is
// named by an id minted for it, so a company, its pay group and dated change, a person and their stint land together or
// not at all. Before, each model was its own act, batch by batch, and a refusal left a half-written import.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { Effect } from 'effect';
import { isJsonObject, type Json, type JsonObject } from '../../src/lib/foundation.ts';
import type { DataRequestPlan } from '../../src/lib/ui/workbook/data_request.ts';
import { planDataRequestActs } from '../../src/lib/ui/workbook/data_request_import.ts';
import { WorkbookImportError } from '../../src/lib/ui/workbook/workbook_import.ts';

const COMPANY = 'entity-held';
const PERSON = 'profile-held';
const STINT = 'employment-held';

/** What the import plans against: a synthetic law and whatever the workspace already holds. */
const held = (over: {
	readonly entities?: readonly { readonly id: string; readonly name: string }[];
	readonly payGroups?: readonly {
		readonly id: string;
		readonly entity_id: string;
		readonly revision: number;
	}[];
	readonly profiles?: readonly { readonly id: string; readonly revision: number }[];
}) => ({
	known: {
		settings: {
			code: 'XX',
			timezone: 'UTC',
			lookup: null,
			employee_statutory_parameters: null,
			entity_statutory_parameters: null
		},
		ruleLookup: null,
		allowances: [],
		entities: (over.entities ?? []).map((row) => ({ ...row, code: null })),
		entityChanges: [],
		profiles: (over.profiles ?? []).map((row) => ({
			id: row.id,
			name: 'Held Person',
			email: null,
			phone: null,
			address: null,
			source_reference: 'H1',
			date_of_birth: null,
			identity_number: null,
			gender: null,
			bank: null
		})),
		stints: [],
		patterns: []
	},
	payGroups: over.payGroups ?? [],
	profileRevisions: new Map((over.profiles ?? []).map((row) => [row.id, row.revision]))
});

const plan = (over: Partial<DataRequestPlan>): DataRequestPlan => ({
	entities: [],
	entitySchedules: [],
	changes: [],
	profiles: [],
	profileUpdates: [],
	employments: [],
	terms: [],
	parameters: [],
	count: 0,
	warnings: [],
	...over
});

const rowsOf = (acts: Readonly<Record<string, readonly Json[]>>, callable: string): JsonObject[] =>
	(acts[callable] ?? []).filter(isJsonObject);

describe('data request import', () => {
	it.effect(
		'writes a new company, its pay group and change, a person and their stint as one linked act map',
		() =>
			Effect.gen(function* () {
				const acts = yield* planDataRequestActs(
					held({}),
					plan({
						entities: [{ name: 'Acme', settings_code: 'XX' }],
						entitySchedules: [
							{ name: 'Acme', payment_schedule: { frequency: 'MONTHLY' }, pay_cutoff_day: 1 }
						],
						changes: [{ company: 'acme', row: { effective_from: '2026-01-01' } }],
						profiles: [{ name: 'Aisha', source_reference: 'A1' }],
						employments: [
							{
								company: 'acme',
								number: 'A1',
								row: { effective_range: { from: '2026-03-01', to: null } }
							}
						],
						count: 4
					})
				);
				// planned in dependency order: what a later write names is written before it
				assert.deepEqual(Object.keys(acts), [
					'entity.create',
					'pay_group.create',
					'entity_change.create',
					'employee_profile.create',
					'employment.create'
				]);
				const company = rowsOf(acts, 'entity.create')[0]?.id;
				const person = rowsOf(acts, 'employee_profile.create')[0]?.id;
				assert.equal(typeof company, 'string');
				assert.equal(typeof person, 'string');
				assert.equal(rowsOf(acts, 'pay_group.create')[0]?.entity_id, company);
				assert.equal(rowsOf(acts, 'entity_change.create')[0]?.entity_id, company);
				const stint = rowsOf(acts, 'employment.create')[0];
				assert.equal(stint?.entity_id, company);
				assert.equal(stint?.employee_id, person);
			})
	);

	it.effect(
		'targets what is held by its revision and adds rows to a held stint in the same map',
		() =>
			Effect.gen(function* () {
				const acts = yield* planDataRequestActs(
					held({
						entities: [{ id: COMPANY, name: 'Acme' }],
						payGroups: [{ id: 'pay-group-held', entity_id: COMPANY, revision: 3 }],
						profiles: [{ id: PERSON, revision: 7 }]
					}),
					plan({
						entitySchedules: [
							{ name: 'Acme', payment_schedule: { frequency: 'MONTHLY' }, pay_cutoff_day: 5 }
						],
						profileUpdates: [{ target: PERSON, set: { phone: '+10000000000' } }],
						terms: [{ employment: STINT, row: { effective_from: '2026-04-01' } }],
						count: 2
					})
				);
				assert.deepEqual(Object.keys(acts), [
					'pay_group.update',
					'employee_profile.update',
					'contract_terms.create'
				]);
				assert.deepEqual(rowsOf(acts, 'pay_group.update')[0]?.target, {
					id: 'pay-group-held',
					revision: 3
				});
				assert.deepEqual(rowsOf(acts, 'employee_profile.update')[0]?.target, {
					id: PERSON,
					revision: 7
				});
				assert.equal(rowsOf(acts, 'contract_terms.create')[0]?.employment_id, STINT);
			})
	);

	it.effect('refuses the whole file when a row names a company it cannot resolve', () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(
				planDataRequestActs(
					held({}),
					plan({ changes: [{ company: 'nowhere', row: { effective_from: '2026-01-01' } }] })
				)
			);
			assert.ok(error instanceof WorkbookImportError);
			assert.match(error.message, /nowhere/);
		})
	);
});
