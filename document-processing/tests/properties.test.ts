import { describe, expect, it } from '@effect/vitest';
import { id_of, type Json } from '@norbital-ai/fuselage';
import { Schema } from 'effect';
import { calculated, issuesIn, type Check, type Entry } from '../src/lib/checks.js';
import {
	KEY,
	problemOf,
	withKeys,
	type DocumentType,
	type Lookup
} from '../src/lib/document-type.js';
import { keptPlaces, pagesIn, reading, type Place, type ReadFile } from '../src/lib/reading.js';
import { report } from '../src/lib/report.js';
import { parseCsvSheet } from '../src/lib/source-file.js';
import { corrected, fits, isValidIsoDate, written } from '../src/lib/values.js';
import { boxBetween } from '../src/data/model/documents/places.js';
import { attributesIn } from '../src/data/model/lookup_tables/lookup_entries/+entries.sync.js';

const OPTS = { arbitrary: { seed: 20260419, runs: 80 } } as const;
const fileId = Schema.decodeUnknownSync(id_of('source_files'));
const F1 = fileId('019c0007-0001-7000-8000-000000000101');
const F2 = fileId('019c0007-0001-7000-8000-000000000102');

const finiteNum = Schema.Finite.check(Schema.isBetween({ minimum: -1e5, maximum: 1e5 }));
const nonNegPercent = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 200 }));
const smallInt = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 50 }));

const baseType: DocumentType = {
	named_by: null,
	sections: [
		{
			key: 'doc',
			title: 'Doc',
			fields: [
				{ key: 'code', title: 'Code', type: 'text', required: true },
				{ key: 'val', title: 'Val', type: 'number' }
			]
		}
	],
	rules: [],
	lookups: [],
	semantic_checks: [{ name: 'Signed', question: 'Signed?', severity: 'error' }]
};

const makeLookup = (compare: Lookup['compare'], percent?: number): Lookup => ({
	name: 'Check',
	value: 'doc.val',
	table: 'tbl',
	code: 'doc.code',
	compare,
	attribute: 'ref',
	...(percent === undefined ? {} : { percent }),
	severity: 'error'
});

describe('checks kernel properties', () => {
	it.prop(
		'within_percent always passes at exact upper and lower bounds',
		{ ref: finiteNum, pct: nonNegPercent },
		({ ref, pct }) => {
			const type: DocumentType = {
				...baseType,
				lookups: [makeLookup('within_percent', pct)],
				semantic_checks: []
			};
			const entries: readonly Entry[] = [
				{ table: 'tbl', code: 'C', label: 'C', attributes: { ref } }
			];
			const delta = Math.abs(ref) * (pct / 100);
			for (const boundary of [ref - delta, ref, ref + delta]) {
				const checks = calculated(type, { doc: { code: 'C', val: boundary } }, entries);
				const lookupCheck = checks.find((c) => c.kind === 'lookup');
				expect(lookupCheck?.status).toBe('pass');
			}
		},
		OPTS
	);

	it.prop(
		'at_most, at_least, equal_to obey order laws and issuesIn conserves total checks',
		{ read: finiteNum, ref: finiteNum },
		({ read, ref }) => {
			const entries: readonly Entry[] = [
				{ table: 'tbl', code: 'C', label: 'C', attributes: { ref } }
			];
			const type: DocumentType = {
				...baseType,
				lookups: [
					{ ...makeLookup('at_most'), name: 'Max' },
					{ ...makeLookup('at_least'), name: 'Min' },
					{ ...makeLookup('equal_to'), name: 'Eq' }
				],
				semantic_checks: []
			};
			const held: Json = { doc: { code: 'C', val: read } };
			const first = calculated(type, held, entries);
			const second = calculated(type, held, entries);
			expect(first).toEqual(second);

			const byName = new Map(first.map((c) => [c.name, c]));
			expect(byName.get('Max')?.status === 'pass').toBe(read <= ref);
			expect(byName.get('Min')?.status === 'pass').toBe(read >= ref);
			expect(byName.get('Eq')?.status === 'pass').toBe(read === ref);

			const passed = first.filter((c) => c.status === 'pass').length;
			expect(issuesIn(first)).toBe(first.length - passed);
		},
		OPTS
	);
});

describe('values kernel properties', () => {
	it.prop(
		'corrected is immutable, idempotent, and order-independent on distinct paths',
		{ a: finiteNum, b: Schema.String, c: finiteNum },
		({ a, b, c }) => {
			const original: Json = { doc: { code: 'INIT', val: 0 }, extra: { keep: true } };
			const snapshot = structuredClone(original);
			const c1 = [
				{ path: 'doc.val', value: a },
				{ path: 'doc.code', value: b }
			] as const;
			const c2 = [
				{ path: 'doc.code', value: b },
				{ path: 'doc.val', value: a }
			] as const;
			const once = corrected(original, c1);
			const twice = corrected(once, c1);
			const reversed = corrected(original, c2);
			expect(original).toEqual(snapshot);
			expect(twice).toEqual(once);
			expect(reversed).toEqual(once);

			const cached = written(
				{ value: c, field: { title: 'Val', key: 'val', type: 'number', unit: 'SGD' } },
				'en-SG',
				{ yes: 'Yes', no: 'No' }
			);
			expect(cached.endsWith(' SGD')).toBe(true);
		},
		OPTS
	);

	it.prop(
		'isValidIsoDate and fits accept only real calendar dates',
		{
			year: Schema.Int.check(Schema.isBetween({ minimum: 1900, maximum: 2100 })),
			month: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 14 })),
			day: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 35 }))
		},
		({ year, month, day }) => {
			const text = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
			const valid = isValidIsoDate(text);
			expect(fits({ key: 'd', title: 'D', type: 'date' }, text)).toBe(valid);
			if (valid) {
				const d = new Date(`${text}T00:00:00Z`);
				expect(d.getUTCFullYear()).toBe(year);
				expect(d.getUTCMonth() + 1).toBe(month);
				expect(d.getUTCDate()).toBe(day);
			}
		},
		OPTS
	);
});

describe('reading, places, and geometry properties', () => {
	it.prop(
		'no semantic check passes with an out-of-bounds page or ungrounded quote on a short PDF',
		{
			pages: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 6 })),
			claimedPage: Schema.Int.check(Schema.isBetween({ minimum: -2, maximum: 12 })),
			quote: Schema.String
		},
		({ pages, claimedPage, quote }) => {
			const html = Array.from(
				{ length: pages },
				(_, i) => `<section data-page="${i + 1}"><p>alpha${i + 1}</p></section>`
			).join('');
			const pdf: readonly ReadFile[] = [
				{
					id: F1,
					title: 'short.pdf',
					pages,
					text: html,
					pictured: Array.from({ length: pages }, (_, i) => i + 1),
					noTextPages: new Set()
				}
			];
			const res = reading(
				{
					values: { doc: { code: 'A' } },
					places: [],
					answers: [
						{ name: 'Signed', answer: 'yes', finding: 'Yes.', file: 1, page: claimedPage, quote }
					]
				},
				baseType,
				pdf
			);
			const check = res.checks.find((c) => c.kind === 'semantic');
			const inBounds = claimedPage >= 1 && claimedPage <= pages;
			const bareQuote = quote
				.replace(/<\/?[a-zA-Z][\w:-]*(?:\s[^<>]*)?\/?>/g, ' ')
				.toLowerCase()
				.replace(/[^\p{L}\p{N}]+/gu, '');
			const expectedPass =
				inBounds && bareQuote !== '' && `alpha${claimedPage}`.includes(bareQuote);
			expect(check?.status === 'pass').toBe(expectedPass);
		},
		OPTS
	);

	it.prop(
		'pagesIn always returns sorted unique in-bounds page numbers',
		{
			a: smallInt,
			b: smallInt,
			c: smallInt,
			last: smallInt
		},
		({ a, b, c, last }) => {
			const result = pagesIn(`${a}–${b}, ${c}`, last);
			for (const [i, page] of result.entries()) {
				expect(Number.isInteger(page)).toBe(true);
				expect(page).toBeGreaterThanOrEqual(1);
				expect(page).toBeLessThanOrEqual(last);
				const prev = result[i - 1];
				if (prev !== undefined) expect(page).toBeGreaterThan(prev);
			}
		},
		OPTS
	);

	it.prop(
		'keptPlaces preserves person marks on live files and deduplicates paths',
		{
			keepSecond: Schema.Boolean,
			readerPage: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 5 }))
		},
		({ keepSecond, readerPage }) => {
			const read: readonly Place[] = [
				{ path: 'doc.code', file: F1, page: readerPage, by: 'reader' },
				{ path: 'doc.val', file: F1, page: 1, by: 'reader' }
			];
			const held: readonly Place[] = [
				{ path: 'doc.code', file: F2, page: 2, by: 'person' },
				{ path: 'doc.val', file: F1, page: 3, by: 'person' }
			];
			const liveFiles = keepSecond ? [{ id: F1 }, { id: F2 }] : [{ id: F1 }];
			const kept = keptPlaces(read, held, liveFiles);
			const paths = kept.map((p) => p.path);
			expect(new Set(paths).size).toBe(paths.length);
			expect(kept.find((p) => p.path === 'doc.val')).toEqual(held[1]);
			expect(kept.find((p) => p.path === 'doc.code')?.by).toBe(keepSecond ? 'person' : 'reader');
		},
		OPTS
	);

	it.prop(
		'boxBetween stays inside [0, 1] and is symmetric in corner order',
		{
			x1: Schema.Finite.check(Schema.isBetween({ minimum: -50, maximum: 250 })),
			y1: Schema.Finite.check(Schema.isBetween({ minimum: -50, maximum: 250 })),
			x2: Schema.Finite.check(Schema.isBetween({ minimum: -50, maximum: 250 })),
			y2: Schema.Finite.check(Schema.isBetween({ minimum: -50, maximum: 250 }))
		},
		({ x1, y1, x2, y2 }) => {
			const page = { left: 10, top: 20, width: 200, height: 300 };
			const ab = boxBetween(page, { x: x1, y: y1 }, { x: x2, y: y2 });
			const ba = boxBetween(page, { x: x2, y: y2 }, { x: x1, y: y1 });
			expect(ab).toEqual(ba);
			if (ab !== null) {
				expect(ab.x).toBeGreaterThanOrEqual(0);
				expect(ab.y).toBeGreaterThanOrEqual(0);
				expect(ab.w).toBeGreaterThanOrEqual(0.005);
				expect(ab.h).toBeGreaterThanOrEqual(0.005);
				expect(ab.x + ab.w).toBeLessThanOrEqual(1 + 1e-12);
				expect(ab.y + ab.h).toBeLessThanOrEqual(1 + 1e-12);
			}
		},
		OPTS
	);
});

describe('document-type, report, and codec properties', () => {
	it.prop(
		'withKeys always yields unique valid KEY identifiers and is idempotent',
		{
			titles: Schema.Array(Schema.String).check(Schema.isMinLength(1), Schema.isMaxLength(8))
		},
		({ titles }) => {
			const sections = withKeys(
				titles.map((title) => ({
					title,
					fields: titles.map((fieldTitle) => ({ title: fieldTitle, type: 'text' as const }))
				}))
			);
			const sectionKeys = sections.map((s) => s.key);
			expect(new Set(sectionKeys).size).toBe(sectionKeys.length);
			for (const s of sections) {
				expect(KEY.test(s.key)).toBe(true);
				const fieldKeys = s.fields.map((f) => f.key);
				expect(new Set(fieldKeys).size).toBe(fieldKeys.length);
				for (const fk of fieldKeys) expect(KEY.test(fk)).toBe(true);
			}
			expect(withKeys(sections)).toEqual(sections);
		},
		OPTS
	);

	it.prop(
		'problemOf rejects duplicate semantic check names',
		{
			name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(30)).check(
				Schema.isPattern(/\S/)
			)
		},
		({ name }) => {
			const dup = problemOf(
				{
					...baseType,
					semantic_checks: [
						{ name, question: 'Q1?', severity: 'error' },
						{ name, question: 'Q2?', severity: 'warning' }
					]
				},
				new Set()
			);
			expect(dup?.key).toBe('errors.type_duplicate_name');
		},
		OPTS
	);

	const ProblemKind = Schema.Literals([
		'no_value',
		'broken',
		'no_code',
		'not_listed',
		'no_reference',
		'not_a_number',
		'different',
		'too_high',
		'too_low',
		'too_far',
		'not_answered',
		'no_evidence',
		'unreadable'
	]);
	const Lang = Schema.Literals(['en', 'zh']);

	it.prop(
		'report escapes HTML payloads and always prints a non-empty reason for every check problem',
		{
			title: Schema.String,
			problem: ProblemKind,
			language: Lang
		},
		({ title, problem, language }) => {
			const check: Check = {
				kind:
					problem === 'unreadable'
						? 'page'
						: problem === 'no_evidence' || problem === 'not_answered'
							? 'semantic'
							: 'lookup',
				name: '<script>alert(1)</script>',
				status: 'fail',
				problem,
				code: 'X',
				read: '10',
				reference: '5'
			};
			const html = report(
				{
					doc_no: 'DOC-2026-0099',
					title: `<script>${title}</script>`,
					status: 'needs_review',
					extracted: { doc: { code: 'A', val: 10 } },
					corrections: null,
					checks: [check],
					review_note: null,
					type: { title: 'Test v1', sections: baseType.sections },
					reviewer: null
				},
				language
			);
			expect(html).not.toContain('<script>');
			expect(html).toContain('DOC-2026-0099');
			expect(html).not.toContain('<td width="40%"></td>');
		},
		OPTS
	);

	const safeToken = Schema.String.check(
		Schema.isMinLength(1),
		Schema.isMaxLength(16),
		Schema.isPattern(/^[a-zA-Z0-9_., -]+$/)
	);

	it.prop(
		'parseCsvSheet round-trips RFC-4180 quoted rows',
		{
			rows: Schema.Array(Schema.Tuple([safeToken, safeToken])).check(
				Schema.isMinLength(1),
				Schema.isMaxLength(6)
			)
		},
		({ rows }) => {
			const quote = (cell: string) => `"${cell.replaceAll('"', '""')}"`;
			const csv = ['col_a,col_b', ...rows.map(([a, b]) => `${quote(a)},${quote(b)}`)].join('\r\n');
			const parsed = parseCsvSheet(csv, 'test.csv');
			expect(parsed.sheets[0]?.columns).toEqual(['col_a', 'col_b']);
			expect(parsed.sheets[0]?.rows).toEqual(rows.map(([a, b]) => [a, b]));
		},
		OPTS
	);

	it.prop(
		'attributesIn round-trips formatted numeric and text attributes',
		{
			max: finiteNum,
			currency: Schema.Literals(['SGD', 'USD', 'EUR'])
		},
		({ max, currency }) => {
			const encoded = `max=${max}; currency=${currency}`;
			expect(attributesIn(encoded)).toEqual({ max, currency });
		},
		OPTS
	);
});
