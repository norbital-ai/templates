// Test complete rule sets, dated patches and references without loading a public catalogue.
// The law holds together on every one of those dates, and every row it names by code exists on that date.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { LAW_ROWS, type Law } from '../../src/data/model/jurisdiction/service/law.ts';
import { lawAt } from '../kit.ts';
import { checkLaw } from '../../src/data/model/jurisdiction/service/configuration.ts';
import { isJsonObject, stableJson } from '../../src/lib/foundation.ts';
import { RULE_CASES } from './rule_cases.ts';

/** What a law says: its settings and rows, without the citations and wording any two dates may differ by anyway. */
const said = (law: Law): string =>
	stableJson({
		settings: law.settings,
		rows: LAW_ROWS.map((family) =>
			law.rows[family].map(({ references: _references, name: _name, ...row }) => row)
		)
	});

describe('synthetic dated rules', () => {
	for (const { code, changes, standing } of RULE_CASES) {
		it(`${code}: changes are ordered and one date cannot carry two conflicting patches`, () => {
			const dates = changes.map((row) => String(row.effective_from));
			assert.deepEqual(dates, dates.toSorted());
			assert.equal(new Set(dates).size, dates.length);
			for (const row of changes) {
				assert.equal(row.jurisdiction_code, code);
				assert.equal(
					'finding_id' in row ? (row.finding_id ?? null) : null,
					null,
					`${code} ${String(row.effective_from)}`
				);
			}
		});

		it(`${code}: every later change changes something on its date`, () => {
			for (const [index, law] of standing.entries()) {
				const before = standing[index - 1];
				if (before === undefined) continue;
				assert.notEqual(said(law), said(before), `${code} ${law.on} repeats ${before.on}`);
			}
		});

		it(`${code}: folded at each change date, the law passes the write checks`, () => {
			const seen = new Set<string>();
			for (const law of standing)
				assert.doesNotThrow(() => checkLaw(law, seen), `${code} ${law.on}`);
		});

		it(`${code}: every row a row names by code exists on that date`, () => {
			for (const law of standing) {
				const codes = (family: (typeof LAW_ROWS)[number]) =>
					new Set(law.rows[family].map((row) => String(row.code)));
				const subtotals = codes('subtotal');
				const schemes = codes('statutory_contribution_catalog');
				const missing = LAW_ROWS.flatMap((family) =>
					law.rows[family].flatMap((row) => [
						...(['subtotal', 'previous', 'employer_cost_subtotal'] as const).flatMap((field) =>
							row[field] == null || subtotals.has(String(row[field]))
								? []
								: [`${family}/${String(row.code)}.${field} ${String(row[field])}`]
						),
						...(Array.isArray(row.depends_on) ? row.depends_on : []).flatMap((scheme) =>
							schemes.has(String(scheme))
								? []
								: [`${family}/${String(row.code)}.depends_on ${String(scheme)}`]
						)
					])
				);
				const { conversions } = law.settings;
				const back_pay = isJsonObject(conversions) ? conversions.back_pay : undefined;
				if (
					back_pay != null &&
					back_pay !== true &&
					(typeof back_pay !== 'string' || !subtotals.has(back_pay))
				)
					missing.push(`conversions.back_pay ${String(back_pay)}`);
				assert.deepEqual(missing, [], `${code} ${law.on}`);
			}
		});
	}
});

it('a rate changes only on its effective day and leaves unrelated rules intact', () => {
	const rate = (day: string, code: string) => {
		const row = lawAt('ZM', day).rows.statutory_contribution_catalog.find(
			(one) => one.code === code
		);
		assert.ok(row && isJsonObject(row.lookup));
		return row.lookup.rate;
	};
	assert.equal(rate('2026-06-30', 'FUND'), 0.05);
	assert.equal(rate('2026-07-01', 'FUND'), 0.081);
	assert.equal(rate('2026-07-02', 'TAX'), rate('2026-06-30', 'TAX'));
});
