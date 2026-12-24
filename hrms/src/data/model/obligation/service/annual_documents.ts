import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import {
	included,
	phFigures,
	amount,
	employerId,
	facts,
	pay,
	tin,
	withheld,
	type Extras,
	type Review
} from './annual.js';

import { at, text, type TaxPerson } from './tax_people.js';
import { IR8A_BOXES, IR8A_INCOME } from './ir8a.js';
import { digits } from './lhdn.js';
import { MONTHS } from './tax_return.js';

export type Source = (file: string) => Promise<Uint8Array>;
export type Line = [x: number, y: number, width: number, value: string | number, right?: boolean];
const money = (value: number) =>
	(value || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** A form's blank page (an empty one with no name) with these lines on it: on a grid 740 wide, or in the page's own points. */
export const pdf = async (source: Source, name: string, lines: readonly Line[], points = false) => {
	const document = name
		? await PDFDocument.load(await source('tax-forms/' + name + '.pdf'))
		: await PDFDocument.create();
	if (!name) document.addPage([595, 842]);
	const page = document.getPage(0),
		scale = points ? 1 : page.getWidth() / 740;
	const font = await document.embedFont(StandardFonts.Helvetica);
	for (const [x, y, w, raw, right] of lines) {
		const s = String(raw)
			.replaceAll(/[\r\n]/g, ' ')
			.trim();
		if (!s) continue;
		// Native browser shaping preserves names and addresses in Thai, Vietnamese and CJK scripts.
		if (/[^\x20-\x7e]/.test(s)) {
			const canvas = globalThis.document.createElement('canvas');
			const ctx = canvas.getContext('2d');
			if (!ctx) throw new Error('Unable to render the certificate.');
			ctx.font = '40px sans-serif';
			canvas.width = Math.ceil(ctx.measureText(s).width) + 4;
			canvas.height = 58;
			ctx.font = '40px sans-serif';
			ctx.fillText(s, 2, 44);
			const image = await document.embedPng(canvas.toDataURL('image/png'));
			const m = Math.min(w / image.width, 0.23) * scale;
			page.drawImage(image, {
				x: x * scale,
				y: page.getHeight() - y * scale - 14 * m,
				width: image.width * m,
				height: image.height * m
			});
			continue;
		}
		const size = Math.min(points ? 8 : name ? 9 : 13, w / font.widthOfTextAtSize(s, 1)) * scale;
		page.drawText(s, {
			font,
			size,
			x: x * scale + (right ? w * scale - font.widthOfTextAtSize(s, size) : 0),
			y: page.getHeight() - y * scale,
			color: rgb(0.06, 0.16, 0.24)
		});
	}
	return document;
};
const boxes = (
	s: string,
	y: number,
	start: number,
	step: number,
	groups: number[] = [],
	space = 0
): Line[] =>
	Array.from(s, (ch, i) => [
		start + i * step + space * groups.filter((n) => i >= n).length,
		y,
		step - 1,
		ch
	]);
const birId = (id: string, y: number): Line[] =>
	boxes(digits(id).slice(0, 12), y, 109, 15.25, [3, 6, 9], 14.5);
const day = (s: string) => s.slice(5, 7) + s.slice(8, 10);
export const employeePdf = async (r: Review, x: Extras, p: TaxPerson, source: Source) => {
	const {
			country: c,
			tax: { year, company }
		} = r,
		v = facts(x, p);
	const reference = employerId(r, x),
		id = tin(c, p),
		job = text(at(p.employment, 'terms', 'job_title')),
		address = text(p.profile.address),
		birth = text(p.profile.date_of_birth);
	const box = (k: string) => amount(p, k);
	const value = (x: number, y: number, w: number, n: number): Line => [x, y, w, money(n), true];
	if (c === 'SG' && year === '2026') {
		const a = (y: number, k: string): Line => [614, y, 78, Math.floor(box(k)), true];
		const doc = await pdf(source, 'form-ir8a-for-ya2027', [
			[52, 153, 284, reference],
			[353, 154, 324, id],
			[52, 188, 284, p.name],
			[353, 188, 136, birth],
			[509, 188, 178, text(p.profile.gender)],
			[52, 219, 285, address],
			[353, 219, 136, job],
			[353, 244, 136, p.joined ?? ''],
			[509, 244, 172, p.left ?? ''],
			...IR8A_BOXES.flatMap(([name, , , down], at): Line[] =>
				down === null
					? []
					: at < IR8A_INCOME
						? [a(down, name)]
						: [[617, down, 72, Math.ceil(-box(name)), true]]
			),
			[345, 323, 44, v['Fee approval date']?.split('-').reverse().join('/') ?? ''],
			[236, 419, 101, box('loss_of_office')],
			a(554, 'shares'),
			a(630, 'benefits'),
			[
				614,
				678,
				78,
				['benefits', 'shares', 'allowances', 'commission', 'lump_sum'].reduce(
					(s, b) => s + Math.floor(box(b)),
					0
				),
				true
			],
			[
				140,
				774,
				26,
				at(p.employment, 'terms', 'employer_bears_income_tax') === true ? 'YES' : 'NO'
			],
			[159, 967, 490, company.name],
			[159, 986, 490, company.address]
		]);
		// The DOCX conversion can spill the revision line onto a second sheet.
		if (doc.getPageCount() === 2) {
			doc.removePage(1);
			doc
				.getPage(0)
				.drawText('IR8A (1/2027)    * Delete where applicable', { x: 35, y: 5, size: 6 });
		}
		const add = async (file: string, lines: Line[]) => {
			const appendix = await pdf(source, file, lines);
			for (const page of await doc.copyPages(appendix, [0])) doc.addPage(page);
		};
		if (box('benefits'))
			await add('appendix-8a-for-ya2027', [
				[269, 98, 173, p.name],
				[560, 98, 130, id],
				[657, 666, 56, v.Insurance ?? ''],
				[657, 780, 56, v['Car benefit'] ?? ''],
				[657, 800, 56, v['Other benefit'] ?? ''],
				value(645, 822, 67, box('benefits')),
				[122, 859, 434, company.name],
				[122, 883, 434, company.address]
			]);
		if (box('shares'))
			await add('appendix-8b-for-ya2027', [
				[112, 71, 95, id],
				[454, 71, 136, p.name],
				[20, 160, 48, v['Issuer UEN'] ?? ''],
				[74, 160, 69, v['Issuer name'] ?? ''],
				[149, 160, 68, v['Share plan'] ?? ''],
				[224, 160, 68, v['Grant date'] ?? ''],
				[301, 160, 115, v['Exercise date'] ?? ''],
				[424, 160, 68, v['Exercise price'] ?? ''],
				[498, 160, 68, v['Market price'] ?? ''],
				[574, 160, 68, v.Shares ?? ''],
				value(649, 160, 66, box('shares')),
				value(649, 431, 66, box('shares')),
				[111, 457, 65, reference],
				[245, 457, 188, company.name]
			]);
		return doc.save();
	}
	if (c === 'PH') {
		const z = phFigures(r, p, v),
			right = (y: number, n: number) => value(589, y, 115, n),
			left = (y: number, n: number) => value(253, y, 116, n);
		const from = p.joined ?? year + '-01-01',
			to = p.left ?? year + '-12-31';
		const doc = await pdf(source, 'ph', [
			...boxes(year, 130, 159, 21.5),
			...boxes(day(from), 130, 475, 21),
			...boxes(day(to), 130, 622, 21),
			...birId(id, 161),
			[54, 193, 245, p.name],
			...boxes(v.RDO ?? '', 193, 325, 15),
			[54, 227, 247, address],
			...boxes(v.ZIP ?? '', 227, 320, 12),
			...boxes(birth ? day(birth) + birth.slice(0, 4) : '', 321, 61, 15.25),
			...birId(reference, 419),
			[55, 450, 307, company.name],
			[55, 481, 247, company.address],
			...boxes(x.company?.zip ?? '', 481, 318, 14),
			[v['Secondary employer Y/N'] === 'Y' ? 246 : 145, 502, 10, 'X'],
			...birId(v['Previous TIN'] ?? '', 535),
			[55, 566, 306, v['Previous employer'] ?? ''],
			[55, 597, 246, v['Previous address'] ?? ''],
			...boxes(v['Previous ZIP'] ?? '', 597, 318, 14),
			right(184, z.exemptBasic),
			right(303, z.exempt),
			right(325, z.other),
			right(350, z.social),
			right(396, z.free),
			right(441, z.basic - z.social - z.exemptBasic),
			[419, 568, 149, 'Allowances'],
			right(568, box('allowances') + box('benefits') - z.other),
			right(620, box('commission')),
			right(692, z.bonus - z.exempt),
			right(742, box('overtime')),
			right(820, z.taxable),
			left(634, z.gross),
			left(658, z.free),
			left(681, z.taxable),
			left(705, z.prior),
			left(728, z.taxable + z.prior),
			[254, 752, 113, money(z.due), true],
			left(775, z.tax),
			left(798, z.priorTax),
			left(820, z.tax + z.priorTax),
			left(869, z.tax + z.priorTax)
		]);
		return doc.save();
	}
	if (c === 'TH') {
		const lines: Line[] = [
			[126, 113, 238, company.name],
			...boxes(reference, 100, 424, 12, [1, 5, 10, 12], 10),
			[136, 133, 457, company.address],
			[133, 173, 216, p.name],
			...boxes(v['Thai tax ID'] || id, 154, 424, 12, [1, 5, 10, 12], 10),
			[266, 214, 9, 'X'],
			[138, 194, 484, address],
			[441, 267, 50, Number(year) + 543],
			value(502, 267, 69, pay(c, p)),
			value(581, 267, 77, withheld(c, p)),
			value(502, 815, 69, pay(c, p)),
			value(581, 815, 77, withheld(c, p)),
			value(271, 878, 58, -box('social')),
			value(428, 878, 59, -box('provident'))
		];
		return (await pdf(source, 'th', lines)).save();
	}
	if (c === 'JP' && year === '2026')
		return (
			await pdf(source, 'jp-recipient', [
				[243, 28, 16, '8'],
				[114, 95, 320, address],
				[473, 150, 249, p.name],
				[538, 57, 180, p.number],
				[485, 108, 210, job],
				[191, 210, 128, Math.round(pay(c, p)), true],
				[330, 210, 130, v['Adjusted salary'] ?? '', true],
				[473, 210, 120, v['Total deductions'] ?? '', true],
				[609, 210, 117, Math.round(withheld(c, p)), true],
				[193, 360, 130, -box('social'), true],
				[160, 989, 563, company.address],
				[160, 1026, 340, company.name],
				[550, 1026, 166, text(company.parameters.telephone)]
			])
		).save();
	const lines: Line[] = [
		[55, 173, 310, p.name],
		[412, 173, 265, p.number, true],
		[55, 212, 620, company.name],
		[55, 254, 277, p.joined ?? year + '-01-01'],
		[411, 254, 266, p.left ?? year + '-12-31', true]
	];
	for (const [i, month] of MONTHS.entries()) {
		const monthly = {
			...p,
			items: p.items.map((item) => ({ ...item, months: [item.months[i] ?? 0] }))
		};
		lines.push(
			[55, 356 + i * 40, 110, month],
			value(209, 356 + i * 40, 200, pay(c, monthly)),
			value(475, 356 + i * 40, 202, withheld(c, monthly))
		);
	}
	lines.push(value(209, 850, 200, pay(c, p)), value(475, 850, 202, withheld(c, p)));
	const summary = await pdf(source, '', lines);
	const page = summary.getPage(0),
		font = await summary.embedFont(StandardFonts.HelveticaBold);
	const title = (x: number, y: number, s: string, size: number) =>
		page.drawText(s, { x, y: 842 - y, font, size, color: rgb(0.05, 0.23, 0.31) });
	title(44, 56, year + '    /    ' + c + '     PAYROLL', 11);
	title(44, 93, 'Annual income summary', 24);
	title(44, 247, 'Month', 10);
	title(217, 247, 'Pay and benefits', 10);
	title(467, 247, 'Tax withheld', 10);
	for (let i = 0; i < 13; i++)
		page.drawLine({
			start: { x: 44, y: 584 - i * 32.18 },
			end: { x: 548, y: 584 - i * 32.18 },
			color: rgb(0.8, 0.85, 0.87),
			thickness: 0.5
		});
	title(44, 684, 'Total', 11);
	title(44, 744, 'For review only. Obtain the official certificate from the tax authority.', 10);
	title(
		44,
		771,
		'Payroll currency     ' + ({ CN: 'CNY', TW: 'TWD', VN: 'VND', ID: 'IDR' }[c] ?? c),
		9
	);
	return summary.save();
};
export const phReturn = async (r: Review, x: Extras, source: Source, amended: boolean) => {
	const { tax } = r;
	const lines: Line[] = [
		...boxes(tax.year.slice(-2), 157, 216, 22),
		[amended ? 376 : 436, 158, 12, 'X'],
		...boxes(digits(employerId(r, x)).slice(0, 14), 202, 295, 17, [3, 6, 9], 17),
		...boxes(x.company?.rdo ?? '', 202, 668, 18),
		...boxes(x.company?.zip ?? '', 307, 649, 18),
		...boxes(tax.company.name.toUpperCase().slice(0, 40), 240, 32, 17),
		...boxes(tax.company.address.toUpperCase().slice(0, 40), 282, 32, 17),
		...boxes(tax.company.address.toUpperCase().slice(40, 71), 307, 32, 17)
	];
	for (let i = 0; i < 12; i++) {
		const taxMonth = tax.people
			.filter((p) => included('PH', p))
			.reduce(
				(sum, p) =>
					sum -
					p.items
						.filter((item) => item.box === 'withholding')
						.reduce((s, l) => s + (l.months[i] ?? 0), 0),
				0
			);
		lines.push([578, 481 + 16.22 * i, 130, money(taxMonth), true]);
	}
	lines.push([
		578,
		677,
		130,
		money(tax.people.filter((p) => included('PH', p)).reduce((s, p) => s + withheld('PH', p), 0)),
		true
	]);
	return (await pdf(source, '1604c', lines)).save();
};
