import { msg, sync, type Finding, type PlainDate, type QueryRow } from '@norbital-ai/fuselage';
import { cmpDecimal, parseDecimal } from '@norbital-ai/fuselage/pure';
import { HUNDRED, ZERO } from '../../../../service/decimal/+service.js';
import { parseIsoDate } from '../../../../service/dates/+service.js';
import {
	parseMsProjectXml,
	parsePrimaveraXer,
	type ParsedScheduleTask
} from '../../../../service/schedule_import/+service.js';
import { TRADE_SPECIALTIES, type TradeSpecialty } from '../../../../service/trades/+service.js';

const toSyncRecord = (t: ParsedScheduleTask) => ({
	$at: t.$at,
	task_code: t.task_code,
	wbs_path: t.wbs_path,
	title: t.title,
	is_milestone: t.is_milestone,
	...(t.start_date !== null ? { start_date: t.start_date } : {}),
	...(t.end_date !== null ? { end_date: t.end_date } : {}),
	...(t.progress_pct !== null ? { progress_pct: t.progress_pct } : {}),
	trade_specialty: t.trade_specialty,
	external_id: t.external_id
});

const TRADE_SET = new Set<string>(TRADE_SPECIALTIES);
const asTrade = (raw: string | null | undefined): TradeSpecialty => {
	const v = raw?.trim().toLowerCase() ?? '';
	return TRADE_SET.has(v) ? (TRADE_SPECIALTIES.find((t) => t === v) ?? 'general') : 'general';
};

export default sync('tasks', 'schedule_file', {
	with: 'file',
	parser: [
		'xlsx',
		'csv',
		{
			type: 'text/plain',
			extensions: ['.xer'],
			parse: function* (file, ctx) {
				const bytes = yield* ctx.files.get(file, { max: '4MiB' });
				const text = new TextDecoder('utf-8').decode(bytes);
				return parsePrimaveraXer(text).map(toSyncRecord);
			}
		},
		{
			type: 'application/xml',
			extensions: ['.xml'],
			parse: function* (file, ctx) {
				const bytes = yield* ctx.files.get(file, { max: '4MiB' });
				const text = new TextDecoder('utf-8').decode(bytes);
				return parseMsProjectXml(text).map(toSyncRecord);
			}
		}
	],
	schema: {
		task_code: { kind: 'text' },
		wbs_path: { kind: 'text', optional: true },
		title: { kind: 'text' },
		is_milestone: { kind: 'bool', optional: true },
		start_date: { kind: 'text', optional: true },
		end_date: { kind: 'text', optional: true },
		progress_pct: { kind: 'text', optional: true },
		trade_specialty: { kind: 'text', optional: true },
		external_id: { kind: 'text', optional: true }
	},
	context: {
		project_id: { kind: 'ref', to: 'projects' }
	},
	read: function* ({ records, context }, ctx) {
		const existingBaselines = new Map<
			string,
			{ readonly from: PlainDate; readonly to: PlainDate | null } | null
		>();
		yield* ctx.query.tasks(
			{
				name: 'baselines',
				where: { project_id: { eq: context.project_id } },
				limit: 500
			},
			function* (batch) {
				for (const t of batch) existingBaselines.set(t.task_code, t.baseline_range);
			}
		);

		const findings: Finding[] = [];
		const rows = [];
		for (const r of records) {
			const code = r.task_code.trim();
			const title = r.title.trim();
			if (!code || !title) {
				findings.push({
					at: r.$at,
					field: !code ? 'task_code' : 'title',
					message: 'errors.schedule_code_and_title',
					severity: 'warn'
				});
				continue;
			}
			const from = parseIsoDate(r.start_date);
			const to = parseIsoDate(r.end_date) ?? from;
			const range = from ? { from, to: to && to >= from ? to : from } : null;
			const rawPct = r.progress_pct?.trim();
			let progressPct = '0';
			if (rawPct) {
				const parsedPct = parseDecimal(rawPct);
				if (parsedPct === undefined) {
					findings.push({
						at: r.$at,
						field: 'progress_pct',
						message: msg('errors.schedule_progress_invalid', { value: rawPct }),
						severity: 'warn'
					});
				} else if (cmpDecimal(parsedPct, ZERO) < 0 || cmpDecimal(parsedPct, HUNDRED) > 0) {
					findings.push({
						at: r.$at,
						field: 'progress_pct',
						message: msg('errors.schedule_progress_range', { value: rawPct }),
						severity: 'warn'
					});
				} else {
					progressPct = rawPct;
				}
			}
			const priorBaseline = existingBaselines.get(code) ?? null;
			rows.push({
				project_id: context.project_id,
				task_code: code,
				wbs_path: r.wbs_path?.trim() || null,
				external_id: r.external_id?.trim() || null,
				title,
				is_milestone: r.is_milestone === true,
				trade_specialty: asTrade(r.trade_specialty),
				schedule_range: range,
				baseline_range: priorBaseline ?? range,
				progress_pct: progressPct
			});
		}
		return { rows, findings };
	},
	write: function* ({ context }, ctx) {
		const tasks: QueryRow<'tasks', 'schedule'>[] = [];
		yield* ctx.query.tasks(
			{ name: 'schedule', where: { project_id: { eq: context.project_id } }, limit: 500 },
			function* (batch) {
				tasks.push(...batch);
			}
		);
		tasks.sort((a, b) => a.task_code.localeCompare(b.task_code));
		return tasks.map((t) => ({
			task_code: t.task_code,
			wbs_path: t.wbs_path ?? '',
			title: t.title,
			is_milestone: t.is_milestone,
			start_date: t.schedule_range?.from ?? '',
			end_date: t.schedule_range?.to ?? '',
			progress_pct: t.progress_pct,
			trade_specialty: t.trade_specialty,
			external_id: t.external_id ?? ''
		}));
	}
});
