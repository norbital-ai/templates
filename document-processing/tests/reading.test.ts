import { describe, expect, it } from 'vitest';
import { Schema } from 'effect';
import { id_of } from '@norbital-ai/fuselage';
import type { DocumentType } from '../src/lib/document-type.js';
import {
	answerSchema,
	keptPlaces,
	pagesIn,
	prompt,
	reading,
	sanitizeValues,
	type ReadFile
} from '../src/lib/reading.js';
import { boxOf, placed } from '../src/data/model/documents/pdf.js';

const fileId = Schema.decodeUnknownSync(id_of('source_files'));
const [first, second, third] = [
	fileId('019c0007-0001-7000-8000-000000000001'),
	fileId('019c0007-0001-7000-8000-000000000002'),
	fileId('019c0007-0001-7000-8000-000000000003')
];
const type: DocumentType = {
	named_by: null,
	rules: [],
	lookups: [],
	sections: [
		{
			key: 'head',
			title: 'Head',
			fields: [
				{ key: 'code', title: 'Code', type: 'text', required: true },
				{ key: 'total', title: 'Total', type: 'number' },
				{ key: 'date', title: 'Date', type: 'date' },
				{ key: 'kind', title: 'Kind', type: 'choice', choices: ['A', 'B'] },
				{ key: 'ok', title: 'OK', type: 'yes_no' }
			]
		}
	],
	semantic_checks: [
		{ name: 'Signed', question: 'Signed?', severity: 'error' },
		{ name: 'Dated', question: 'Dated?', severity: 'warning' }
	]
};
const files: readonly ReadFile[] = [
	{ id: first, title: 'typed.docx', pages: 1, text: '<p>Code: H-1</p>', pictured: [] },
	{ id: second, title: 'scan.jpg', pages: 1, text: null, pictured: [1] }
];
const shortPdf: readonly ReadFile[] = [
	{
		id: third,
		title: 'invoice.pdf',
		pages: 2,
		text: '<section data-page="1"><p>Code: H-1</p></section><section data-page="2"><p>Approved by J. Doe</p></section>',
		pictured: [1, 2],
		noTextPages: new Set()
	}
];
const answer = { values: { head: { code: 'H-1' } }, places: [], answers: [] };
const decode = Schema.decodeUnknownSync(
	Schema.Struct({
		answers: Schema.Array(
			Schema.Struct({
				name: Schema.String,
				answer: Schema.Literals(['yes', 'no', 'unsure']),
				finding: Schema.String,
				file: Schema.optionalKey(Schema.Number),
				page: Schema.optionalKey(Schema.Number),
				quote: Schema.optionalKey(Schema.String),
				box: Schema.optionalKey(
					Schema.Struct({
						x: Schema.Number,
						y: Schema.Number,
						w: Schema.Number,
						h: Schema.Number
					})
				)
			})
		)
	})
);
const checked = (answers: readonly object[], sourceFiles: readonly ReadFile[] = files) =>
	reading({ ...answer, ...decode({ answers }) }, type, sourceFiles).checks.map((check) => [
		check.name,
		check.status,
		check.problem
	]);

describe('what the reader is asked', () => {
	it('demands no value, so none is made up', () => {
		expect(JSON.stringify(answerSchema(type))).not.toContain('"required":["code"]');
	});
	it('numbers its files and pictures, and says what a person settled', () => {
		const asked = prompt('Head', { ...type, guidance: null }, files, [
			{ path: 'head.code', value: 'H-2' }
		]);
		expect(asked).toContain('<file number="2" name="scan.jpg">\n[Page 1 is picture 1.]');
		expect(asked).toContain('- head.code: "H-2"');
	});
	it('parses page range strings safely within bounds', () => {
		expect(pagesIn('', 5)).toEqual([]);
		expect(pagesIn('1–3, 9', 10)).toEqual([1, 2, 3, 9]);
		expect(pagesIn('1-3, 2', 5)).toEqual([1, 2, 3]);
		expect(pagesIn('0–99', 4)).toEqual([1, 2, 3, 4]);
		expect(pagesIn('1–2, …', 4)).toEqual([1, 2, 3, 4]);
		expect(pagesIn('bad', 4)).toEqual([]);
		expect(pagesIn('1–3', 0)).toEqual([]);
	});
});

describe('evidence', () => {
	it('settles a question only when the pages show it', () => {
		expect(
			checked([
				{ name: 'Signed', answer: 'yes', finding: 'It is.', file: 2, page: 1, quote: 'J. Doe' },
				{ name: 'Dated', answer: 'yes', finding: 'It is.' }
			])
		).toEqual([
			['Signed', 'pass', undefined],
			['Dated', 'warn', 'no_evidence']
		]);
	});
	it('rejects fabricated quotes, empty quotes, and HTML tags on text files', () => {
		expect(
			checked([
				{ name: 'Signed', answer: 'yes', finding: 'It is.', file: 1, page: 1, quote: 'J. Doe' }
			])[0]
		).toEqual(['Signed', 'warn', 'no_evidence']);
		expect(
			checked([
				{ name: 'Signed', answer: 'yes', finding: 'It is.', file: 1, page: 1, quote: '' }
			])[0]
		).toEqual(['Signed', 'warn', 'no_evidence']);
		expect(
			checked([
				{ name: 'Signed', answer: 'yes', finding: 'It is.', file: 1, page: 1, quote: 'p' }
			])[0]
		).toEqual(['Signed', 'warn', 'no_evidence']);
	});
	it('grounds evidence strictly on short PDFs with both text and pictures', () => {
		expect(
			checked(
				[
					{
						name: 'Signed',
						answer: 'yes',
						finding: 'Hallucinated page.',
						file: 1,
						page: 99,
						quote: 'H-1'
					}
				],
				shortPdf
			)[0]
		).toEqual(['Signed', 'warn', 'no_evidence']);
		expect(
			checked(
				[
					{
						name: 'Signed',
						answer: 'yes',
						finding: 'Hallucinated quote.',
						file: 1,
						page: 1,
						quote: 'Not here'
					}
				],
				shortPdf
			)[0]
		).toEqual(['Signed', 'warn', 'no_evidence']);
		expect(
			checked(
				[
					{
						name: 'Signed',
						answer: 'yes',
						finding: 'Wrong page.',
						file: 1,
						page: 1,
						quote: 'J. Doe'
					}
				],
				shortPdf
			)[0]
		).toEqual(['Signed', 'warn', 'no_evidence']);
		expect(
			checked(
				[
					{
						name: 'Signed',
						answer: 'yes',
						finding: 'Printed on page 2.',
						file: 1,
						page: 2,
						quote: 'J. Doe'
					}
				],
				shortPdf
			)[0]
		).toEqual(['Signed', 'pass', undefined]);
		expect(
			checked(
				[
					{
						name: 'Signed',
						answer: 'yes',
						finding: 'Visual stamp.',
						file: 1,
						page: 2,
						quote: 'rubber stamp',
						box: { x: 0.1, y: 0.6, w: 0.2, h: 0.1 }
					}
				],
				shortPdf
			)[0]
		).toEqual(['Signed', 'pass', undefined]);
	});
	it('fails a "no" as hard as the question says, and only warns of no answer', () => {
		expect(
			checked([
				{ name: 'Signed', answer: 'no', finding: 'Blank.' },
				{ name: 'Dated', answer: 'no', finding: 'Blank.' }
			])
		).toEqual([
			['Signed', 'fail', 'broken'],
			['Dated', 'warn', 'broken']
		]);
		expect(checked([])).toEqual([
			['Signed', 'warn', 'not_answered'],
			['Dated', 'warn', 'not_answered']
		]);
	});
	it('never accepts evidence from an omitted or unreadable page, even across overlapping chunks', () => {
		for (let page = 1; page <= 32; page++) {
			const evidence = {
				name: 'Signed',
				answer: 'yes',
				finding: 'Signature',
				file: 2,
				page,
				quote: 'J. Doe'
			} as const;
			const gap = { file: 2, page, reason: 'Too dark.' };
			const source = files.map((file) =>
				file.id === second ? { ...file, pages: page, pictured: [page] } : file
			);
			const result = reading(
				{ ...answer, answers: [evidence], unreadable: [gap, gap, { ...gap, reason: 'Blurred.' }] },
				type,
				source
			);
			expect(result.checks[0]).toMatchObject({ status: 'warn', problem: 'no_evidence' });
			expect(result.checks.filter((row) => row.kind === 'page')).toHaveLength(1);
			expect(result.checks.at(-1)?.detail).toBe('Too dark. Blurred.');
			expect(
				reading({ ...answer, answers: [{ ...evidence, page: page + 1 }] }, type, source).checks[0]
					?.status
			).toBe('warn');
			expect(reading({ ...answer, answers: [evidence] }, type, source).checks[0]?.status).toBe(
				'pass'
			);
		}
	});
	it('names the pages that could not be read', () => {
		expect(
			reading(
				{ ...answer, unreadable: [{ file: 2, page: 1, reason: 'Too dark.' }] },
				type,
				files
			).checks.at(-1)
		).toMatchObject({ kind: 'page', name: 'scan.jpg, 1', status: 'warn', detail: 'Too dark.' });
	});
});

describe('sanitization and places', () => {
	it('coerces safe values and drops invalid LLM field values', () => {
		expect(
			sanitizeValues(type.sections, {
				head: {
					code: 42,
					total: '125.5',
					date: '2026-02-31',
					kind: 'Z',
					ok: 'yes',
					extra: 'ignored'
				},
				unknown_section: { a: 1 }
			})
		).toEqual({ head: { code: '42', total: 125.5 } });
	});

	it('keeps to valid pages, deduplicates paths, and clamps boxes', () => {
		const { places } = reading(
			{
				...answer,
				places: [
					{ path: 'head.code', file: 2, page: 0, box: { x: 0.1, y: 0.1, w: 0.2, h: 0.1 } },
					{ path: 'head.code', file: 2, page: 1, box: { x: 0.9, y: -1, w: 0.5, h: 0.1 } },
					{ path: 'head.code', file: 2, page: 1, box: { x: 0.1, y: 0.1, w: 0.2, h: 0.1 } },
					{ path: 'head.code', file: 9, page: 1 },
					{ path: 'head.other', file: 2, page: 1 },
					{ path: 'head.code', file: 1, page: 1, quote: 'H-9' }
				]
			},
			type,
			files
		);
		expect(places).toEqual([
			{
				path: 'head.code',
				file: second,
				page: 1,
				by: 'reader',
				box: { x: 0.9, y: 0, w: expect.closeTo(0.1), h: 0.1 }
			}
		]);
	});
	it('a person marked are kept over the reader’s, while the file is there', () => {
		const read = [{ path: 'a.b', file: first, page: 1, by: 'reader' as const }];
		const mine = { path: 'a.b', file: second, page: 2, by: 'person' as const };
		expect(keptPlaces(read, [mine], files)).toEqual([mine]);
		expect(keptPlaces(read, [mine], files.slice(0, 1))).toEqual(read);
	});
	it('are found on a PDF page by the words quoted', () => {
		const word = (text: string, x: number) => ({
			text,
			box: { x, y: 0.5, w: 0.1, h: 0.02 },
			edges: Array.from({ length: text.length + 1 }, (_, index) => index / text.length)
		});
		expect(
			boxOf([word('Total', 0.1), word('SGD', 0.3), word('1,350.00', 0.4)], 'SGD 1350.00')
		).toEqual({ x: 0.3, y: 0.5, w: expect.closeTo(0.2), h: expect.closeTo(0.02) });
		expect(boxOf([word('Total', 0.1)], 'Subtotal')).toBeNull();
		const line = [word('1000', 0.1), word('10 kg', 0.3), word('at 25.00', 0.5)];
		expect(boxOf(line, '10')).toMatchObject({ x: 0.3, w: expect.closeTo(0.04) });
		expect(boxOf(line, '1000 10 kg at 25.00', 25)).toMatchObject({
			x: expect.closeTo(0.5375),
			w: expect.closeTo(0.0625)
		});
	});
	it('are where the page says, before where the reader saw them, and after where a person put them', () => {
		const words = [
			{
				text: 'INV-9120',
				box: { x: 0.1, y: 0.2, w: 0.1, h: 0.02 },
				edges: [0, 1, 2, 3, 4, 5, 6, 7, 8].map((n) => n / 8)
			}
		];
		const seen = { x: 0.1, y: 0.16, w: 0.3, h: 0.02 };
		const read = { by: 'reader', quote: 'INV-9120', box: seen } as const;
		expect(placed(read, words)).toMatchObject({ x: expect.closeTo(0.1), y: expect.closeTo(0.2) });
		expect(placed(read, [])).toEqual(seen);
		expect(placed({ ...read, by: 'person' }, words)).toEqual(seen);
		expect(placed({ by: 'reader', quote: 'nowhere' }, words)).toBeNull();
	});
});
