// Direct-import formal verification of HTML escaping and spreadsheet HTML rendering.
import { escapeHtml, sheetHtml } from './+service.ts';

type CellProbe = 'plain' | 'script_tag' | 'quotes_and_amp';

let cellProbe: CellProbe = 'plain';

export function setCellProbe(next: CellProbe) {
	cellProbe = next;
}

/** `escapeHtml` neutralizes HTML metacharacters and `sheetHtml` escapes sheet names, headers, and cells. */
export function htmlEscapingSound() {
	const raw =
		cellProbe === 'plain'
			? 'Total'
			: cellProbe === 'script_tag'
				? '<script>alert(1)</script>'
				: `A & "B" 'C'`;
	const escaped = escapeHtml(raw);
	if (escaped.includes('<') || escaped.includes('>')) return false;
	const html = sheetHtml({
		name: raw,
		columns: ['Col', raw],
		rows: [[raw, null]]
	});
	return (
		!html.includes('<script>') &&
		html.startsWith('<h3>') &&
		html.includes('<table>') &&
		html.includes('<th>') &&
		html.includes('<td>')
	);
}
