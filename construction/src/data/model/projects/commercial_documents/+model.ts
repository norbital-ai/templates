import {
	model,
	type Id,
	type PlainDate,
	type QueryRow,
	type WriteCtx
} from '@norbital-ai/fuselage';
import {
	addDecimal,
	formatDecimalPlain,
	subDecimal,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';
import { Effect } from 'effect';
import {
	computeDocumentTotals,
	resolveCatalogLines
} from '../../../../service/commercial_lines/+service.js';
import {
	reconcileThreeWayMatchGroups,
	type MatchChildInput,
	type MatchParentSummary
} from '../../../../service/commercial_match/+service.js';
import { isZeroDecimal, toDecimal, ZERO } from '../../../../service/decimal/+service.js';
import { addCalendarDays } from '../../../../service/dates/+service.js';
import { loadCatalogAndBimForLines } from '../../../../service/commercial_lines/io.js';
import { findProjectScopedRefViolation } from '../../../../service/project_guards/+service.js';

const DERIVED = [
	'tax_amount',
	'total_amount',
	'net_amount',
	'match_status',
	'match_notes'
] as const;

const SIBLING_RECONCILE_CAP = 5000;

const loadSiblingsAndOverflow = Effect.fnUntraced(function* (
	parentIds: readonly Id<'commercial_documents'>[],
	aside: readonly Id<'commercial_documents'>[],
	ctx: Pick<WriteCtx<'commercial_documents'>, 'query'>
) {
	if (parentIds.length === 0) {
		const empty: readonly QueryRow<'commercial_documents', 'matching'>[] = [];
		return {
			siblings: empty,
			overflowByGroup: new Map<string, string>()
		};
	}
	const where = {
		parent_document_id: { in: [...parentIds] },
		status: { ne: 'cancelled' as const },
		...(aside.length > 0 ? { not: { id: { in: [...aside] } } } : {})
	};
	const page = yield* ctx.query.commercial_documents({
		name: 'matching',
		where,
		limit: SIBLING_RECONCILE_CAP
	});

	const overflowByGroup = new Map<string, string>();
	if (page.next !== null) {
		const totals = (yield* ctx.query.commercial_documents({
			name: 'matching',
			where,
			aggregate: { by: ['parent_document_id', 'doc_type'], sum: ['total_amount'] }
		})).rows;
		const loadedSums = new Map<string, ScaledDecimal>();
		for (const sib of page.rows) {
			if (sib.parent_document_id == null) continue;
			const k = `${sib.parent_document_id}:${sib.doc_type}`;
			loadedSums.set(k, addDecimal(loadedSums.get(k) ?? ZERO, toDecimal(sib.total_amount)));
		}
		for (const bucket of totals) {
			if (bucket.key.parent_document_id == null) continue;
			const k = `${bucket.key.parent_document_id}:${bucket.key.doc_type}`;
			const diff = subDecimal(toDecimal(bucket.sum?.total_amount), loadedSums.get(k) ?? ZERO);
			if (!isZeroDecimal(diff)) overflowByGroup.set(k, formatDecimalPlain(diff));
		}
	}
	return { siblings: page.rows, overflowByGroup };
});

export default model('commercial_documents', {
	description: 'models.commercial_documents.description',
	icon: 'lucide:banknote',
	record_label:
		"record.external_reference != null ? record.document_number + ' · ' + record.external_reference : record.document_number",
	fields: {
		document_number: { kind: 'seq', pattern: 'DOC-{yyyy}-{000}', per: ['project_id'] },
		external_reference: { kind: 'text', optional: true },
		doc_type: {
			kind: 'enum',
			values: ['purchase_order', 'delivery_order', 'invoice', 'progress_claim', 'credit_note'],
			default: 'invoice'
		},
		direction: {
			kind: 'enum',
			values: ['inflow', 'outflow'],
			default: 'outflow'
		},
		status: {
			kind: 'state',
			initial: 'draft',
			states: {
				draft: { to: ['issued', 'cancelled'] },
				issued: { to: ['verified', 'certified', 'paid', 'disputed', 'cancelled'] },
				verified: { to: ['certified', 'paid', 'disputed'] },
				certified: { to: ['paid', 'disputed'] },
				paid: { to: [] },
				disputed: { to: ['draft', 'issued', 'verified', 'cancelled'] },
				cancelled: { to: [] }
			}
		},
		currency: { kind: 'currency', default: 'SGD' },
		tax_rate: { kind: 'decimal', scale: 2, default: 9 },
		lines: { kind: 'custom', of: 'priced_lines', optional: true },
		subtotal: { kind: 'money', currency: 'currency', default: 0 },
		tax_amount: { kind: 'money', currency: 'currency', default: 0 },
		total_amount: { kind: 'money', currency: 'currency', default: 0 },
		retention_amount: { kind: 'money', currency: 'currency', default: 0 },
		certified_amount: { kind: 'money', currency: 'currency', optional: true },
		net_amount: { kind: 'money', currency: 'currency', default: 0 },
		issue_date: { kind: 'date', optional: true, default: { var: 'today' } },
		delivery_date: { kind: 'date', optional: true },
		due_date: { kind: 'date', optional: true },
		paid_date: { kind: 'date', optional: true },
		match_status: {
			kind: 'enum',
			values: ['unmatched', 'partial', 'matched', 'variance'],
			default: 'unmatched'
		},
		match_notes: { kind: 'text', optional: true },
		description: { kind: 'text', format: 'markdown', optional: true },
		attachments: { kind: 'file', accept: ['*/*'], max: '20MiB', many: true, optional: true },
		project_id: { kind: 'ref', to: 'projects', inverse: 'commercial_documents', owned: true },
		contract_id: {
			kind: 'ref',
			to: 'contracts',
			inverse: 'commercial_documents',
			optional: true,
			on_delete: 'set_null'
		},
		contact_id: {
			kind: 'ref',
			to: 'contacts',
			inverse: 'commercial_documents',
			optional: true,
			on_delete: 'set_null'
		},
		parent_document_id: {
			kind: 'ref',
			to: 'commercial_documents',
			inverse: 'linked_documents',
			optional: true,
			on_delete: 'set_null'
		},
		source_message_id: {
			kind: 'ref',
			to: 'project_messages',
			inverse: 'commercial_documents',
			optional: true,
			on_delete: 'set_null'
		}
	},
	constraints: {
		valid_tax_rate: { check: { tax_rate: { gte: 0, lte: 100 } } },
		non_negative_subtotal: {
			check: {
				or: [{ doc_type: { eq: 'credit_note' } }, { subtotal: { gte: 0 } }]
			}
		},
		non_negative_retention: { check: { retention_amount: { gte: 0 } } },
		issued_locked: {
			locked: { status: { in: ['issued', 'verified'] } },
			except: [
				'status',
				'certified_amount',
				'net_amount',
				'delivery_date',
				'paid_date',
				'match_status',
				'match_notes',
				'attachments'
			]
		},
		certified_locked: {
			locked: { status: { eq: 'certified' } },
			except: ['status', 'paid_date', 'match_status', 'match_notes', 'attachments']
		},
		settled_locked: {
			locked: { status: { in: ['paid', 'cancelled'] } },
			except: ['match_status', 'match_notes', 'attachments']
		}
	},
	indexes: {
		by_project_type: { on: ['project_id', 'doc_type', 'direction', 'status'] },
		find: { text: ['document_number', 'external_reference', 'description'] }
	},
	queries: {
		default: {
			fields: 'all',
			project_id: { fields: ['project_name', 'project_number'] },
			contract_id: { fields: ['contract_number', 'title'] },
			contact_id: { fields: ['full_name', 'company_name', 'trade_specialty'] },
			parent_document_id: {
				fields: ['document_number', 'external_reference', 'doc_type', 'total_amount']
			},
			source_message_id: { fields: ['subject', 'transport'] }
		},
		/** What a document comes to, as a write that names it reads it; no number, which one made in the same write lacks. */
		totals: { fields: ['project_id', 'status', 'total_amount'] },
		/** What a document is matched by against the others of its order, and the verdict it holds. */
		matching: {
			fields: [
				'parent_document_id',
				'doc_type',
				'status',
				'total_amount',
				'match_status',
				'match_notes'
			]
		},
		/** The priced lines a cashflow ledger adds up. */
		ledger: {
			fields: ['project_id', 'doc_type', 'direction', 'status', 'contract_id', 'subtotal', 'lines']
		}
	},
	create: {
		fields: { exclude: ['status', ...DERIVED] },
		transform: function* (changes, ctx) {
			const contractIds = [
				...new Set(changes.flatMap(({ after }) => (after.contract_id ? [after.contract_id] : [])))
			];
			const parentIds = [
				...new Set(
					changes.flatMap(({ after }) =>
						after.parent_document_id ? [after.parent_document_id] : []
					)
				)
			];
			const contactIds = [
				...new Set(changes.flatMap(({ after }) => (after.contact_id ? [after.contact_id] : [])))
			];
			const none = Effect.succeed({ rows: [] });
			const lookup = yield* Effect.all(
				{
					contacts:
						contactIds.length === 0
							? none
							: ctx.query.contacts({
									name: 'default',
									where: { id: { in: contactIds } },
									limit: contactIds.length + 10,
									as_of: 'write'
								}),
					contracts:
						contractIds.length === 0
							? none
							: ctx.query.contracts({
									name: 'terms',
									where: { id: { in: contractIds } },
									limit: contractIds.length + 10,
									as_of: 'write'
								}),
					parents:
						parentIds.length === 0
							? none
							: ctx.query.commercial_documents({
									name: 'totals',
									where: { id: { in: parentIds } },
									limit: parentIds.length,
									as_of: 'write'
								})
				},
				{ concurrency: 'unbounded' }
			);
			const contractRows = lookup.contracts.rows;
			const parentRows = lookup.parents.rows;

			const contractViolation = findProjectScopedRefViolation(
				changes.map(({ after }, row) => ({
					row,
					selfId: null,
					projectId: after.project_id,
					targetId: after.contract_id
				})),
				'contract_id',
				new Map(contractRows.map((c) => [c.id, c.project_id] as const))
			);
			if (contractViolation) {
				return yield* ctx.refuse('errors.cross_project_ref', {
					field: 'contract_id',
					row: contractViolation.row,
					values: { field: 'contract_id' }
				});
			}

			const parentViolation = findProjectScopedRefViolation(
				changes.map(({ after }, row) => ({
					row,
					selfId: after.id,
					projectId: after.project_id,
					targetId: after.parent_document_id
				})),
				'parent_document_id',
				new Map(parentRows.map((d) => [d.id, d.project_id] as const))
			);
			if (parentViolation) {
				return yield* ctx.refuse(
					parentViolation.kind === 'self'
						? 'errors.self_reference_not_allowed'
						: 'errors.cross_project_ref',
					{
						field: 'parent_document_id',
						row: parentViolation.row,
						values: { field: 'parent_document_id' }
					}
				);
			}

			const { matrixByCode, bimByProject } = yield* loadCatalogAndBimForLines(
				changes.map(({ after }) => ({ project_id: after.project_id, lines: after.lines })),
				ctx
			);
			const partnerTerms = new Map(lookup.contacts.rows.map((c) => [c.id, c.payment_terms_days]));
			const contractTerms = new Map(contractRows.map((c) => [c.id, c.payment_terms_days]));

			const computedRows: {
				readonly set: (typeof changes)[number]['set'];
				readonly id: Id<'commercial_documents'>;
				readonly doc_type:
					'purchase_order' | 'delivery_order' | 'invoice' | 'progress_claim' | 'credit_note';
				readonly parent_document_id: Id<'commercial_documents'> | null;
				readonly totals: ReturnType<typeof computeDocumentTotals>;
				readonly due_date: PlainDate | null;
			}[] = [];

			for (const [row, { set, after }] of changes.entries()) {
				let normalizedLines = after.lines;
				if (after.lines != null && after.lines.length > 0) {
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
					normalizedLines = [...resolved.lines];
				}
				const totals = computeDocumentTotals({
					lines: normalizedLines,
					subtotal: after.subtotal,
					tax_rate: after.tax_rate,
					retention_amount: after.retention_amount,
					certified_amount: after.certified_amount
				});
				const baseDate = after.issue_date ?? ctx.today;
				const terms =
					(after.contract_id ? contractTerms.get(after.contract_id) : undefined) ??
					(after.contact_id ? partnerTerms.get(after.contact_id) : undefined) ??
					null;
				const dueDate =
					after.due_date ?? (terms === null ? null : addCalendarDays(baseDate, terms));
				computedRows.push({
					set,
					id: after.id,
					doc_type: after.doc_type ?? 'invoice',
					parent_document_id: after.parent_document_id ?? null,
					totals,
					due_date: dueDate
				});
			}

			const parentsById = new Map<string, MatchParentSummary>();
			for (const p of parentRows) {
				parentsById.set(p.id, { id: p.id, status: p.status, total_amount: p.total_amount });
			}
			for (const r of computedRows) {
				parentsById.set(r.id, { id: r.id, status: 'draft', total_amount: r.totals.total_amount });
			}

			const { siblings, overflowByGroup } = yield* loadSiblingsAndOverflow(
				parentIds,
				computedRows.map((r) => r.id),
				ctx
			);

			const groupChildren: MatchChildInput[] = [
				...siblings.map((s) => ({
					id: s.id,
					doc_type: s.doc_type,
					status: s.status,
					total_amount: s.total_amount,
					parent_document_id: s.parent_document_id,
					match_status: s.match_status,
					match_notes: s.match_notes
				})),
				...computedRows.map((r) => ({
					id: r.id,
					doc_type: r.doc_type,
					status: 'draft' as const,
					total_amount: r.totals.total_amount,
					parent_document_id: r.parent_document_id
				}))
			];
			const verdicts =
				parentIds.length > 0
					? reconcileThreeWayMatchGroups({
							parentsById,
							children: groupChildren,
							overflowByGroup
						})
					: new Map<
							string,
							{
								readonly match_status: 'unmatched' | 'partial' | 'matched' | 'variance';
								readonly match_notes: string | null;
							}
						>();

			const sets = computedRows.map((r) => {
				const verdict = r.parent_document_id != null ? verdicts.get(r.id) : undefined;
				return {
					...r.set,
					...(r.totals.lines ? { lines: r.totals.lines } : {}),
					subtotal: r.totals.subtotal,
					tax_amount: r.totals.tax_amount,
					total_amount: r.totals.total_amount,
					net_amount: r.totals.net_amount,
					due_date: r.due_date,
					...(verdict
						? { match_status: verdict.match_status, match_notes: verdict.match_notes }
						: {})
				};
			});

			const carriedUpdates = siblings.flatMap((sib) => {
				const next = verdicts.get(sib.id);
				if (
					next === undefined ||
					(next.match_status === sib.match_status &&
						(next.match_notes ?? null) === (sib.match_notes ?? null))
				) {
					return [];
				}
				return [
					{
						target: { id: sib.id, revision: sib.revision },
						set: { match_status: next.match_status, match_notes: next.match_notes }
					}
				];
			});

			return carriedUpdates.length > 0
				? { sets, with: { commercial_documents: { update: carriedUpdates } } }
				: sets;
		}
	},
	update: {
		fields: { exclude: DERIVED },
		transform: function* (changes, ctx) {
			const recomputes = (c: (typeof changes)[number]) =>
				c.changed('lines', 'subtotal', 'tax_rate', 'retention_amount', 'certified_amount');
			const cancelToggled = (c: (typeof changes)[number]) =>
				c.changed('status') && (c.before.status === 'cancelled' || c.after.status === 'cancelled');

			const changedContractIds = [
				...new Set(
					changes.flatMap((c) =>
						c.changed('contract_id') && c.after.contract_id != null ? [c.after.contract_id] : []
					)
				)
			];
			const changedParentIds = [
				...new Set(
					changes.flatMap((c) =>
						c.changed('parent_document_id') && c.after.parent_document_id != null
							? [c.after.parent_document_id]
							: []
					)
				)
			];

			const none = Effect.succeed({ rows: [] });
			const linked = yield* Effect.all(
				{
					contracts:
						changedContractIds.length === 0
							? none
							: ctx.query.contracts({
									name: 'terms',
									where: { id: { in: changedContractIds } },
									limit: changedContractIds.length + 10,
									as_of: 'write'
								}),
					parents:
						changedParentIds.length === 0
							? none
							: ctx.query.commercial_documents({
									name: 'totals',
									where: { id: { in: changedParentIds } },
									limit: changedParentIds.length + 10,
									as_of: 'write'
								})
				},
				{ concurrency: 'unbounded' }
			);
			const contractViolation = findProjectScopedRefViolation(
				changes.map((c, row) => ({
					row,
					selfId: null,
					projectId: c.before.project_id,
					targetId: c.changed('contract_id') ? c.after.contract_id : null
				})),
				'contract_id',
				new Map(linked.contracts.rows.map((r) => [r.id, r.project_id] as const))
			);
			if (contractViolation) {
				return yield* ctx.refuse('errors.cross_project_ref', {
					field: 'contract_id',
					row: contractViolation.row,
					values: { field: 'contract_id' }
				});
			}
			const parentViolation = findProjectScopedRefViolation(
				changes.map((c, row) => ({
					row,
					selfId: c.before.id,
					projectId: c.before.project_id,
					targetId: c.changed('parent_document_id') ? c.after.parent_document_id : null
				})),
				'parent_document_id',
				new Map(linked.parents.rows.map((r) => [r.id, r.project_id] as const))
			);
			if (parentViolation) {
				return yield* ctx.refuse(
					parentViolation.kind === 'self'
						? 'errors.self_reference_not_allowed'
						: 'errors.cross_project_ref',
					{
						field: 'parent_document_id',
						row: parentViolation.row,
						values: { field: 'parent_document_id' }
					}
				);
			}

			const changedWithLines = changes.filter(
				(c) => c.changed('lines') && (c.after.lines ?? []).length > 0
			);
			const { matrixByCode, bimByProject } = yield* loadCatalogAndBimForLines(
				changedWithLines.map((c) => ({ project_id: c.before.project_id, lines: c.after.lines })),
				ctx
			);

			const batchRows: {
				readonly change: (typeof changes)[number];
				readonly totals: ReturnType<typeof computeDocumentTotals> | null;
				readonly postTotal: string;
				readonly affectsMatch: boolean;
			}[] = [];

			for (const [row, c] of changes.entries()) {
				let normalizedLines = c.after.lines;
				if (c.changed('lines') && c.after.lines != null && c.after.lines.length > 0) {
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
					normalizedLines = [...resolved.lines];
				}
				const recompute = recomputes(c);
				const totals = recompute
					? computeDocumentTotals({
							lines: normalizedLines,
							subtotal: c.after.subtotal,
							tax_rate: c.after.tax_rate,
							retention_amount: c.after.retention_amount,
							certified_amount: c.after.certified_amount
						})
					: null;
				const postTotal = totals ? totals.total_amount : c.after.total_amount;
				const affectsMatch =
					recompute || c.changed('parent_document_id', 'doc_type') || cancelToggled(c);
				batchRows.push({ change: c, totals, postTotal, affectsMatch });
			}

			const batchIds = new Set(changes.map((c) => c.before.id));
			const affectedParentSet = new Set<Id<'commercial_documents'>>();
			for (const b of batchRows) {
				if (!b.affectsMatch) continue;
				if (b.change.before.parent_document_id != null) {
					affectedParentSet.add(b.change.before.parent_document_id);
				}
				if (b.change.after.parent_document_id != null) {
					affectedParentSet.add(b.change.after.parent_document_id);
				}
				if (b.totals !== null || cancelToggled(b.change)) {
					affectedParentSet.add(b.change.before.id);
				}
			}
			const affectedParentIds = [...affectedParentSet];
			const externalParentIds = affectedParentIds.filter((id) => !batchIds.has(id));

			const parentsById = new Map<string, MatchParentSummary>();
			for (const b of batchRows) {
				parentsById.set(b.change.before.id, {
					id: b.change.before.id,
					status: b.change.after.status,
					total_amount: b.postTotal
				});
			}
			if (externalParentIds.length > 0) {
				const loadedParents = (yield* ctx.query.commercial_documents({
					name: 'totals',
					where: { id: { in: externalParentIds } },
					limit: externalParentIds.length,
					as_of: 'write'
				})).rows;
				for (const p of loadedParents) {
					parentsById.set(p.id, { id: p.id, status: p.status, total_amount: p.total_amount });
				}
			}

			const { siblings, overflowByGroup } = yield* loadSiblingsAndOverflow(
				affectedParentIds,
				changes.map((c) => c.before.id),
				ctx
			);

			const groupChildren: MatchChildInput[] = [
				...siblings.map((s) => ({
					id: s.id,
					doc_type: s.doc_type,
					status: s.status,
					total_amount: s.total_amount,
					parent_document_id: s.parent_document_id,
					match_status: s.match_status,
					match_notes: s.match_notes
				})),
				...batchRows
					.filter(
						(b) =>
							b.affectsMatch ||
							(b.change.after.parent_document_id != null &&
								affectedParentSet.has(b.change.after.parent_document_id))
					)
					.map((b) => ({
						id: b.change.before.id,
						doc_type: b.change.after.doc_type,
						status: b.change.after.status,
						total_amount: b.postTotal,
						parent_document_id: b.change.after.parent_document_id,
						match_status: b.change.before.match_status,
						match_notes: b.change.before.match_notes
					}))
			];
			const verdicts =
				affectedParentIds.length > 0 || batchRows.some((b) => b.affectsMatch)
					? reconcileThreeWayMatchGroups({
							parentsById,
							children: groupChildren,
							overflowByGroup
						})
					: new Map<
							string,
							{
								readonly match_status: 'unmatched' | 'partial' | 'matched' | 'variance';
								readonly match_notes: string | null;
							}
						>();

			const sets = batchRows.map(({ change: c, totals }) => {
				const verdict = verdicts.get(c.before.id);
				const matchPatch =
					verdict !== undefined
						? { match_status: verdict.match_status, match_notes: verdict.match_notes }
						: {};
				return {
					...c.set,
					...(totals
						? {
								...(totals.lines ? { lines: totals.lines } : {}),
								subtotal: totals.subtotal,
								tax_amount: totals.tax_amount,
								total_amount: totals.total_amount,
								net_amount: totals.net_amount
							}
						: {}),
					...matchPatch,
					...(c.changed('status') && c.after.status === 'paid' && c.after.paid_date == null
						? { paid_date: ctx.today }
						: {})
				};
			});

			const carriedUpdates = siblings.flatMap((sib) => {
				const next = verdicts.get(sib.id);
				if (
					next === undefined ||
					(next.match_status === sib.match_status &&
						(next.match_notes ?? null) === (sib.match_notes ?? null))
				) {
					return [];
				}
				return [
					{
						target: { id: sib.id, revision: sib.revision },
						set: { match_status: next.match_status, match_notes: next.match_notes }
					}
				];
			});

			return carriedUpdates.length > 0
				? { sets, with: { commercial_documents: { update: carriedUpdates } } }
				: sets;
		}
	}
});
