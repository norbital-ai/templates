import { sync, type Finding, type Json } from '@norbital-ai/fuselage';

/** `max_price=120; currency=SGD` as an entry's figures; `null` when a part is not `name=value`. */
function attributesIn(cell: string): { [name: string]: Json } | null {
	const held: { [name: string]: Json } = {};
	for (const part of cell.split(/[;\n]/).map((one) => one.trim())) {
		if (part === '') continue;
		const [, name, value = ''] = /^([^=]+)=(.*)$/.exec(part) ?? [];
		if (name === undefined) return null;
		const number = Number(value);
		held[name.trim()] = value.trim() === '' || Number.isNaN(number) ? value.trim() : number;
	}
	return held;
}

/** A lookup table's entries as a sheet: code, name, and the figures as `name=value; name=value`. */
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
			const held = attributesIn(attributes ?? '');
			if (held === null) {
				findings.push({
					at: $at,
					field: 'attributes',
					severity: 'refuse',
					message: 'Write the figures as name=value; name=value.'
				});
				return [];
			}
			return [
				{
					table_id: context.table_id,
					code: code.trim(),
					label: label.trim(),
					attributes: held,
					$at
				}
			];
		});
		return { rows, findings };
	},
	write: function* ({ context, emit }, ctx) {
		yield* ctx.query(
			{
				lookup_entries: {
					where: { table_id: { eq: context.table_id } },
					fields: ['code', 'label', 'attributes'],
					limit: 1000
				}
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
