import { msg, sync, type Finding, type Json } from '@norbital-ai/fuselage';
import { Result, Schema } from 'effect';
import { commissionRuleWorkbook } from '../../../../service/order_trade/+service.js';

const decodeParameters = Schema.decodeUnknownResult(
	Schema.fromJsonString(Schema.Array(Schema.Struct({ name: Schema.String, value: Schema.String })))
);

export default sync('commission_rules', 'sheet', {
	with: 'file',
	parser: ['xlsx', 'csv'],
	schema: commissionRuleWorkbook,
	read: function* ({ records }, _ctx) {
		const findings: Finding[] = [];
		const rows: Record<string, Json>[] = [];
		for (const record of records) {
			const at = Number(record.$at ?? 0);
			let parameters: readonly { readonly name: string; readonly value: string }[] | undefined;
			if (record.parameters) {
				const parsed = decodeParameters(record.parameters);
				if (Result.isFailure(parsed)) {
					findings.push({
						at,
						field: 'parameters',
						severity: 'refuse',
						message: msg('errors.commission_rule_sheet.parameters', {
							detail: parsed.failure.message
						})
					});
					continue;
				}
				parameters = parsed.success;
			}
			const row: Record<string, Json> = {
				code: record.code || 'default',
				currency: record.currency,
				effective_on: record.effective_on,
				fixed_rate: record.fixed_rate,
				spread_pct: record.spread_pct,
				eligibility_expression: record.eligibility_expression,
				amount_expression: record.amount_expression
			};
			if (record.effective_until != null) row.effective_until = record.effective_until;
			if (record.basis_unit != null && record.basis_unit.trim() !== '')
				row.basis_unit = record.basis_unit;
			if (parameters !== undefined) row.parameters = parameters;
			if (record.paid_by != null) row.paid_by = record.paid_by;
			if (record.active !== undefined) row.active = record.active;
			rows.push(row);
		}
		return { rows, findings };
	},
	write: function* (_input, ctx) {
		const rules = yield* ctx.query.commission_rules({
			name: 'default',
			order_by: { effective_on: 'desc' },
			limit: 10000
		});
		return rules.rows.map((rule) => ({
			code: rule.code,
			currency: rule.currency,
			effective_on: rule.effective_on,
			effective_until: rule.effective_until ?? null,
			basis_unit: rule.basis_unit ?? '',
			fixed_rate: Number(rule.fixed_rate),
			spread_pct: Number(rule.spread_pct),
			eligibility_expression: rule.eligibility_expression,
			amount_expression: rule.amount_expression,
			parameters: JSON.stringify(rule.parameters ?? []),
			paid_by: rule.paid_by,
			active: rule.active
		}));
	}
});
