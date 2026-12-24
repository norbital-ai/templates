import ExcelJSBrowser from 'exceljs/dist/exceljs.bare.min.js';
import { downloadWorkbook } from '../../data/model/payroll_run/service/exports/xlsx_sheet.js';
import {
	rosterSheets,
	type RosterDay
} from '../../data/model/roster_entry/service/roster_workbook.js';

/** The month as its two sheets: what the board shows, each ready to fill in and import as its own file. */
export const downloadRosterWorkbook = async (
	month: string,
	rows: readonly RosterDay[],
	zone: string
) => {
	const workbook = new ExcelJSBrowser.Workbook();
	for (const [name, cells] of rosterSheets(rows, zone)) {
		const sheet = workbook.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
		sheet.addRows(cells.map((row) => [...row]));
		sheet.getRow(1).font = { bold: true };
		sheet.columns.forEach((column) => {
			column.width = 18;
			// text, so Excel leaves `08:30` and `2026-06-03` exactly as they are written
			column.numFmt = '@';
		});
	}
	await downloadWorkbook(workbook, `roster-${month}.xlsx`);
};
