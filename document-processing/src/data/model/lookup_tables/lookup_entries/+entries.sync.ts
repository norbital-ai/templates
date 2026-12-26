import { sync, type Finding, type Json } from '@norbital-ai/fuselage';

export function attributesIn(cell: string): { [name: string]: Json } | null {
	const held: { [name: string]: Json } = {};
	for (const part of cell.split(/[;\n]/).map((one) => one.trim())) {
		if (part === '') continue;
		const [, rawName, rawValue = ''] = /^([^=]+)=(.*)$/.exec(part) ?? [];
		const name = rawName?.trim() ?? '';
		if (name === '') return null;
		const value = rawValue.trim();
		const number = Number(value);
		held[name] = value !== '' && Number.isFinite(number) ? number : value;
	}
	return held;
}

export default sync('lookup_entries', 'entries', {
	with: 'file',
	parser: ['xlsx', 'csv'],
	context: { table_id: { kind: 'ref', to: 'lookup_tables' } },
	schema: {
		code: { kind: 'text' },
		label: { kind: 'text' },
		attributes: { kind: 'text', optional: true }
	},
	read: function* ({ records, context }) {
		const findings: Finding[] = [];
		const rows = records.flatMap(({ $at, code, label, attributes }) => {
			const trimmedCode = code.trim();
			const trimmedLabel = label.trim();
			if (trimmedCode === '' || trimmedLabel === '') {
				findings.push({
					at: $at,
					field: trimmedCode === '' ? 'code' : 'label',
					severity: 'refuse',
					message: 'errors.entries_blank'
				});
				return [];
			}
			const held = attributesIn(attributes ?? '');
			if (held === null) {
				findings.push({
					at: $at,
					field: 'attributes',
					severity: 'refuse',
					message: 'errors.entries_figures'
				});
				return [];
			}
			return [
				{
					table_id: context.table_id,
					code: trimmedCode,
					label: trimmedLabel,
					attributes: held,
					$at
				}
			];
		});
		return { rows, findings };
	},
	write: function* ({ context, emit }, ctx) {
		yield* ctx.query.lookup_entries(
			{
				name: 'default',
				where: { table_id: { eq: context.table_id } },
				limit: 1000,
				omit: ['table_id']
			},
			function* (batch) {
				yield* emit(
					batch.map(({ code, label, attributes }) => ({
						code,
						label,
						attributes: Object.entries(attributes ?? {})
							.map(([name, value]) => `${name}=${String(value)}`)
							.join('; ')
					}))
				);
			}
		);
	}
});
