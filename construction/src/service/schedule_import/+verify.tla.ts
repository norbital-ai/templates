// Direct-import formal verification of Primavera P6 `.xer` and MS Project `.xml` schedule parsers.
import { parseMsProjectXml, parsePrimaveraXer } from './+service.ts';

type XerKind = 'task' | 'milestone' | 'cyclic_wbs' | 'missing_title';
type XmlKind = 'normal' | 'summary' | 'milestone_no_wbs';
type PctKind = 'valid' | 'overflow' | 'invalid';

let xerKind: XerKind = 'task';
let xmlKind: XmlKind = 'normal';
let pctKind: PctKind = 'valid';

export function setScheduleCase(x: XerKind, m: XmlKind, p: PctKind) {
	xerKind = x;
	xmlKind = m;
	pctKind = p;
}

/** XER and MS Project XML parsers preserve WBS paths, cycle bounds, milestone/summary rules, date fallbacks, and clamped percentages. */
export function scheduleParsersSound() {
	const pctRaw = pctKind === 'valid' ? '45.67' : pctKind === 'overflow' ? '150' : 'abc';
	const expectedPct = pctKind === 'valid' ? '45.7' : pctKind === 'overflow' ? '100' : null;

	const wbsLines =
		xerKind === 'cyclic_wbs'
			? ['%R\t1\tA\tA\t2', '%R\t2\tB\tB\t1']
			: ['%R\t1\tROOT\tRoot\t', '%R\t2\tSUB\tSub\t1'];
	const taskType = xerKind === 'milestone' ? 'TT_Mile' : 'TT_Task';
	const taskName = xerKind === 'missing_title' ? '' : 'Pour Slab';
	const xerText = [
		'%T\tPROJWBS',
		'%F\twbs_id\twbs_short_name\twbs_name\tparent_wbs_id',
		...wbsLines,
		'%T\tTASK',
		'%F\ttask_id\ttask_code\ttask_name\twbs_id\ttask_type\ttarget_start_date\ttarget_end_date\tphys_complete_pct',
		`%R\t10\tA100\t${taskName}\t2\t${taskType}\t2026-06-01 08:00\t\t${pctRaw}`
	].join('\n');

	const xerTasks = parsePrimaveraXer(xerText);
	if (xerKind === 'missing_title') {
		if (xerTasks.length !== 0) return false;
	} else {
		const t = xerTasks[0];
		if (t === undefined || xerTasks.length !== 1) return false;
		if (t.task_code !== 'A100' || t.external_id !== 'xer:10') return false;
		if (t.is_milestone !== (xerKind === 'milestone')) return false;
		if (t.start_date !== '2026-06-01' || t.end_date !== '2026-06-01') return false;
		if (t.progress_pct !== expectedPct) return false;
		if (xerKind !== 'cyclic_wbs' && t.wbs_path !== 'ROOT.SUB') return false;
		if (xerKind === 'cyclic_wbs' && t.wbs_path.split('.').length !== 12) return false;
	}

	const xmlText =
		xmlKind === 'summary'
			? `<Project><Task><UID>1</UID><Name>Summary &amp; Group</Name><Summary>1</Summary><OutlineNumber>1</OutlineNumber></Task></Project>`
			: xmlKind === 'milestone_no_wbs'
				? `<Project><Task><UID>7</UID><Name>Handover &amp; Signoff</Name><Summary>0</Summary><Milestone>1</Milestone><Start>2026-07-01T09:00:00</Start><PercentComplete>${pctRaw}</PercentComplete></Task></Project>`
				: `<Project><Task><UID>5</UID><OutlineNumber>1.2</OutlineNumber><Name>Install &lt;MEP&gt;</Name><Summary>0</Summary><Milestone>0</Milestone><Start>2026-07-01T09:00:00</Start><Finish>2026-07-05T17:00:00</Finish><PercentComplete>${pctRaw}</PercentComplete></Task></Project>`;

	const xmlTasks = parseMsProjectXml(xmlText);
	if (xmlKind === 'summary') {
		if (xmlTasks.length !== 0) return false;
	} else {
		const t = xmlTasks[0];
		if (t === undefined || xmlTasks.length !== 1) return false;
		if (t.progress_pct !== expectedPct) return false;
		if (xmlKind === 'milestone_no_wbs') {
			if (
				t.task_code !== 'MSP-7' ||
				!t.is_milestone ||
				t.title !== 'Handover & Signoff' ||
				t.end_date !== '2026-07-01'
			) {
				return false;
			}
		} else if (
			t.task_code !== 'WBS-1.2' ||
			t.wbs_path !== '1.2' ||
			t.is_milestone ||
			t.title !== 'Install <MEP>' ||
			t.end_date !== '2026-07-05'
		) {
			return false;
		}
	}

	return true;
}
