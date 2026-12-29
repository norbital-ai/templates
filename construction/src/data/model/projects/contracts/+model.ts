import { model } from '@norbital-ai/fuselage';
import {
	computeLinesTotals,
	resolveCatalogLines
} from '../../../../service/commercial_lines/+service.js';
import { moneyStr, toDecimal } from '../../../../service/decimal/+service.js';
import { TRADE_SPECIALTIES } from '../../../../service/trades/+service.js';
import { loadCatalogAndBimForLines } from '../../../../service/commercial_lines/io.js';
import { findProjectScopedRefViolation } from '../../../../service/project_guards/+service.js';

export default model('contracts', {
	description: 'models.contracts.description',
	icon: 'lucide:file-signature',
	record_label:
		"record.contract_number != null ? record.contract_number + ' · ' + record.title : record.title",
	fields: {
		contract_number: { kind: 'seq', pattern: 'CTR-{yyyy}-{000}', per: ['project_id'] },
		title: { kind: 'text' },
		direction: {
			kind: 'enum',
			values: ['upstream', 'downstream'],
			default: 'downstream'
		},
		contract_type: {
			kind: 'enum',
			values: [
				'main_contract',
				'subcontract',
				'supply_agreement',
				'consultancy',
				'variation_order'
			],
			default: 'subcontract'
		},
		trade_specialty: {
			kind: 'enum',
			values: [...TRADE_SPECIALTIES],
			default: 'general'
		},
		status: {
			kind: 'state',
			initial: 'draft',
			states: {
				draft: { to: ['under_review', 'active', 'rejected'] },
				under_review: { to: ['active', 'draft', 'rejected'] },
				active: { to: ['completed', 'terminated'] },
				completed: { to: [] },
				terminated: { to: [] },
				rejected: { to: ['draft'] }
			}
		},
		currency: { kind: 'currency', default: 'SGD' },
		tax_rate: { kind: 'decimal', scale: 2, default: 9 },
		lines: { kind: 'custom', of: 'priced_lines', optional: true },
		contract_value: { kind: 'money', currency: 'currency', default: 0 },
		retention_rate: { kind: 'decimal', scale: 2, default: 10 },
		retention_cap_rate: { kind: 'decimal', scale: 2, default: 5 },
		payment_terms_days: { kind: 'int', min: 0, max: 180, default: 30 },
		contract_period: { kind: 'period', of: 'date', optional: true },
		dlp_months: { kind: 'int', min: 0, max: 60, default: 12 },
		bond_amount: { kind: 'money', currency: 'currency', optional: true },
		insurance_expiry: { kind: 'date', optional: true },
		schedule_impact_days: { kind: 'int', default: 0 },
		signed_date: { kind: 'date', optional: true },
		bim_pin: { kind: 'custom', of: 'bim_pin', optional: true },
		scope_notes: { kind: 'text', format: 'markdown', optional: true },
		attachments: { kind: 'file', accept: ['*/*'], max: '20MiB', many: true, optional: true },
		project_id: { kind: 'ref', to: 'projects', inverse: 'contracts', owned: true },
		contact_id: {
			kind: 'ref',
			to: 'contacts',
			inverse: 'contracts',
			optional: true,
			on_delete: 'set_null'
		},
		parent_contract_id: {
			kind: 'ref',
			to: 'contracts',
			inverse: 'variations',
			optional: true,
			on_delete: 'set_null'
		},
		source_message_id: {
			kind: 'ref',
			to: 'project_messages',
			inverse: 'contracts',
			optional: true,
			on_delete: 'set_null'
		}
	},
	constraints: {
		valid_tax_rate: { check: { tax_rate: { gte: 0, lte: 100 } } },
		valid_retention_rate: { check: { retention_rate: { gte: 0, lte: 100 } } },
		valid_retention_cap: { check: { retention_cap_rate: { gte: 0, lte: 100 } } },
		review_locked: {
			locked: { status: { eq: 'under_review' } },
			except: ['status', 'signed_date', 'attachments', 'scope_notes']
		},
		active_locked: {
			locked: { status: { eq: 'active' } },
			except: ['status', 'insurance_expiry', 'attachments', 'scope_notes']
		},
		settled_locked: {
			locked: { status: { in: ['completed', 'terminated'] } },
			except: ['attachments']
		}
	},
	indexes: {
		by_project_direction: { on: ['project_id', 'direction', 'status'] },
		find: { text: ['contract_number', 'title', 'scope_notes'] }
	},
	queries: {
		default: {
			fields: 'all',
			project_id: { fields: ['project_name', 'project_number'] },
			contact_id: { fields: ['full_name', 'company_name', 'trade_specialty'] },
			parent_contract_id: { fields: ['contract_number', 'title'] },
			source_message_id: { fields: ['subject', 'transport'] }
		},
		/** Who a contract is with and its terms, without its lines, notes and files. */
		register: {
			fields: [
				'project_id',
				'contact_id',
				'contract_number',
				'title',
				'direction',
				'contract_type',
				'status',
				'trade_specialty',
				'retention_rate',
				'retention_cap_rate',
				'tax_rate'
			]
		},
		/** Who holds a contract on a project, as a message's sender is placed. */
		parties: { fields: ['project_id', 'contact_id', 'status'] },
		/** What a message is matched to a contract by. */
		filing: {
			fields: ['project_id', 'contract_number', 'title', 'direction', 'trade_specialty', 'status']
		},
		/** What a write that names a contract takes from it; no number, which a contract made in the same write lacks. */
		terms: { fields: ['project_id', 'payment_terms_days'] },
		/** The priced lines a cashflow ledger adds up. */
		ledger: { fields: ['project_id', 'direction', 'status', 'contract_value', 'lines'] }
	},
	create: {
		fields: { exclude: ['status'] },
		transform: function* (changes, ctx) {
			const parentIds = [
				...new Set(
					changes.flatMap(({ after }) =>
						after.parent_contract_id ? [after.parent_contract_id] : []
					)
				)
			];
			if (parentIds.length > 0) {
				const parents = (yield* ctx.query.contracts({
					name: 'terms',
					where: { id: { in: parentIds } },
					limit: parentIds.length + 10,
					as_of: 'write'
				})).rows;
				const violation = findProjectScopedRefViolation(
					changes.map(({ after }, row) => ({
						row,
						selfId: after.id,
						projectId: after.project_id,
						targetId: after.parent_contract_id
					})),
					'parent_contract_id',
					new Map(parents.map((p) => [p.id, p.project_id] as const))
				);
				if (violation) {
					return yield* ctx.refuse(
						violation.kind === 'self'
							? 'errors.self_reference_not_allowed'
							: 'errors.cross_project_ref',
						{
							field: 'parent_contract_id',
							row: violation.row,
							values: { field: 'parent_contract_id' }
						}
					);
				}
			}

			const { matrixByCode, bimByProject } = yield* loadCatalogAndBimForLines(
				changes.map(({ after }) => ({ project_id: after.project_id, lines: after.lines })),
				ctx
			);

			const out = [];
			for (const [row, { set, after }] of changes.entries()) {
				if (after.lines && after.lines.length > 0) {
					const resolved = resolveCatalogLines({
						lines: after.lines,
						matrixByCode,
						bimBuckets: bimByProject.get(after.project_id)
					});
					if (!resolved.ok) {
						return yield* ctx.refuse('errors.line_requires_catalog', {
							field: 'lines',
							row,
							values: { code: resolved.missingCode }
						});
					}
					const computed = computeLinesTotals(resolved.lines, '0');
					out.push({ ...set, lines: computed.lines, contract_value: computed.subtotal });
				} else {
					out.push({ ...set, contract_value: moneyStr(toDecimal(after.contract_value)) });
				}
			}
			return out;
		}
	},
	update: {
		fields: 'all',
		transform: function* (changes, ctx) {
			const parentIds = [
				...new Set(
					changes.flatMap((c) =>
						c.changed('parent_contract_id') && c.after.parent_contract_id != null
							? [c.after.parent_contract_id]
							: []
					)
				)
			];
			if (parentIds.length > 0) {
				const parents = (yield* ctx.query.contracts({
					name: 'terms',
					where: { id: { in: parentIds } },
					limit: parentIds.length + 10,
					as_of: 'write'
				})).rows;
				const violation = findProjectScopedRefViolation(
					changes.map((c, row) => ({
						row,
						selfId: c.before.id,
						projectId: c.before.project_id,
						targetId: c.changed('parent_contract_id') ? c.after.parent_contract_id : null
					})),
					'parent_contract_id',
					new Map(parents.map((p) => [p.id, p.project_id] as const))
				);
				if (violation) {
					return yield* ctx.refuse(
						violation.kind === 'self'
							? 'errors.self_reference_not_allowed'
							: 'errors.cross_project_ref',
						{
							field: 'parent_contract_id',
							row: violation.row,
							values: { field: 'parent_contract_id' }
						}
					);
				}
			}

			const changedWithLines = changes.filter(
				(c) => c.changed('lines') && (c.after.lines ?? []).length > 0
			);
			const { matrixByCode, bimByProject } = yield* loadCatalogAndBimForLines(
				changedWithLines.map((c) => ({ project_id: c.before.project_id, lines: c.after.lines })),
				ctx
			);

			const out = [];
			for (const [row, c] of changes.entries()) {
				if (
					c.changed('contract_value') &&
					!c.changed('lines') &&
					c.after.lines != null &&
					c.after.lines.length > 0 &&
					c.before.status === 'draft'
				) {
					return yield* ctx.refuse('errors.contract_value_managed_by_lines', {
						field: 'contract_value',
						row
					});
				}
				let linesPatch: {
					readonly lines?: typeof c.after.lines;
					readonly contract_value?: string;
				} = {};
				if (c.changed('lines')) {
					if (c.after.lines && c.after.lines.length > 0) {
						const resolved = resolveCatalogLines({
							lines: c.after.lines,
							matrixByCode,
							bimBuckets: bimByProject.get(c.before.project_id)
						});
						if (!resolved.ok) {
							return yield* ctx.refuse('errors.line_requires_catalog', {
								field: 'lines',
								row,
								values: { code: resolved.missingCode }
							});
						}
						const computed = computeLinesTotals(resolved.lines, '0');
						linesPatch = { lines: computed.lines, contract_value: computed.subtotal };
					} else {
						linesPatch = {
							lines: null,
							contract_value: c.changed('contract_value')
								? moneyStr(toDecimal(c.after.contract_value))
								: '0.00'
						};
					}
				}
				out.push({
					...c.set,
					...linesPatch,
					...(c.changed('status') && c.after.status === 'active' && c.after.signed_date == null
						? { signed_date: ctx.today }
						: {})
				});
			}
			return out;
		}
	}
});
