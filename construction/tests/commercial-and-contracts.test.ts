import { PlainDate, type Cursor, type Page } from '@norbital-ai/fuselage';
import { Effect, Schema } from 'effect';
import { fileURLToPath } from 'node:url';
import { committed, expect, it, TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import {
	computeCatalogCashflowBreakdown,
	computeProjectCarbon,
	computeProjectCommercial
} from '../src/lib/commercial/analytics.js';
import {
	computeDocumentTotals,
	computeLinesTotals,
	evaluateThreeWayMatch
} from '../src/lib/commercial/lines.js';
import {
	adhocLedgerCosts,
	adhocTotalsRead,
	billsRead,
	contractLinesRead,
	documentLinesRead,
	negativeCreditsRead,
	projectCashflow
} from '../src/data/model/projects/cashflow.js';
import { everyRow } from '../src/lib/every-row.js';
import { fixtureId, recordOf } from './test-runtime.js';

const root = fileURLToPath(new URL('..', import.meta.url));

const ClaimCallOutput = Schema.Struct({
	document_id: Schema.String,
	document_number: Schema.String,
	currency: Schema.String,
	gross_work_done: Schema.String,
	upstream_variations: Schema.String,
	retention_held: Schema.String,
	previous_certified: Schema.String,
	net_claimable: Schema.String
});

it('computes exact BigDecimal lines, 3-way match, commercial valuation, and retention cap', () => {
	const lines = computeLinesTotals(
		[
			{
				code: 'L1',
				description: 'Roofing standing seam',
				unit: 'm2',
				qty: '100',
				unit_rate: '185.00'
			},
			{ code: 'L2', description: 'Flashing & membrane', unit: 'ls', qty: '1', unit_rate: '1500.00' }
		],
		'9'
	);
	expect(lines.subtotal).toBe('20000.00');
	expect(lines.tax_amount).toBe('1800.00');
	expect(lines.total_amount).toBe('21800.00');

	const docTotals = computeDocumentTotals({
		lines: [
			{
				code: 'ELEC-SWB',
				description: 'Switchboard batch',
				unit: 'ea',
				qty: '2',
				unit_rate: '10000.00'
			}
		],
		subtotal: '0',
		tax_rate: '9',
		retention_amount: '2000.00',
		certified_amount: null
	});
	expect(docTotals.subtotal).toBe('20000.00');
	expect(docTotals.total_amount).toBe('21800.00');
	expect(docTotals.net_amount).toBe('19800.00');

	expect(
		evaluateThreeWayMatch({
			doc_type: 'invoice',
			total_amount: '10000.00',
			parent: { kind: 'linked', total: '21800.00', sibling_total: '0' }
		}).match_status
	).toBe('partial');
	expect(
		evaluateThreeWayMatch({
			doc_type: 'invoice',
			total_amount: '11800.00',
			parent: { kind: 'linked', total: '21800.00', sibling_total: '10000.00' }
		}).match_status
	).toBe('matched');
	expect(
		evaluateThreeWayMatch({
			doc_type: 'invoice',
			total_amount: '12000.00',
			parent: { kind: 'linked', total: '21800.00', sibling_total: '10000.00' }
		}).match_status
	).toBe('variance');

	const commercial = computeProjectCommercial({
		contracts: [
			{ direction: 'upstream', contract_type: 'main_contract', value: '2000000.00' },
			{ direction: 'upstream', contract_type: 'variation_order', value: '200000.00' },
			{ direction: 'downstream', contract_type: 'subcontract', value: '1500000.00' }
		],
		client: { retention_rate: '10', retention_cap_rate: '5', tax_rate: '9' },
		progress: { total: '160', tasks: 2 },
		claimedNetOfTax: { certified: ['600000.00'], pending: [] }
	});
	expect(commercial.revised_contract_sum).toBe('2200000.00');
	expect(commercial.committed_downstream).toBe('1500000.00');
	expect(commercial.retention_held).toBe('110000.00');
	expect(commercial.net_claimable_now).toBe('1050000.00');

	const ledger = computeCatalogCashflowBreakdown({
		bim_assets: [
			{
				matrix_code: 'ROOF-DECK',
				classification: 'Metal Roof Deck',
				unit: 'm2',
				amount: '200000.00',
				status: 'matched'
			}
		],
		adhoc_costs: [
			{
				status: 'incurred',
				catalog_code: 'GEN-CRANE',
				catalog_name: 'Tower Crane Hire',
				title: 'Crane',
				unit: 'month',
				amount: '30000.00'
			}
		],
		contracts: [
			{
				direction: 'downstream',
				status: 'active',
				lines: [
					{
						source: 'bim_asset',
						code: 'ROOF-DECK',
						description: 'Metal Roof Deck',
						unit: 'm2',
						qty: '1000',
						unit_rate: '180.00',
						amount: '180000.00'
					}
				]
			}
		],
		documents: [
			{
				doc_type: 'invoice',
				direction: 'outflow',
				status: 'paid',
				lines: [
					{
						source: 'bim_asset',
						code: 'ROOF-DECK',
						description: 'Metal Roof Deck',
						unit: 'm2',
						qty: '500',
						unit_rate: '180.00',
						amount: '90000.00'
					}
				]
			}
		]
	});
	expect(ledger.total_estimated_budget).toBe('230000.00');
	expect(ledger.total_adhoc_costs).toBe('30000.00');
	expect(ledger.total_po_committed).toBe('210000.00');
	expect(ledger.total_paid_outflow).toBe('120000.00');
	expect(ledger.rows.find((r) => r.code === 'ROOF-DECK')?.budget_variance).toBe('20000.00');
});

it('totals embodied carbon by item from model lines and live ad-hoc costs', () => {
	const item = {
		code: 'X-1',
		name: 'Slab',
		discipline: 'structural',
		unit: 'm3',
		carbon_factor: '300'
	};
	const line = {
		classification: 'Slab',
		discipline: 'structural',
		unit: 'm3',
		status: 'matched' as const
	};
	const carbon = computeProjectCarbon({
		bim_assets: [
			{ ...line, matrix_code: 'X-1', priced_qty: '2', carbon_factor: '300', carbon: '600' },
			{
				...line,
				matrix_code: null,
				priced_qty: '5',
				carbon_factor: '0',
				carbon: '0',
				status: 'unmatched'
			}
		],
		adhoc_costs: [
			{ status: 'approved', qty: '1.5', item },
			{ status: 'cancelled', qty: '10', item },
			{ status: 'draft', qty: '1', item: { ...item, code: 'Y-1', carbon_factor: '0' } }
		]
	});
	expect(carbon).toEqual({
		rows: [
			{
				code: 'X-1',
				name: 'Slab',
				source: 'bim_asset',
				discipline: 'structural',
				unit: 'm3',
				quantity: '3.5',
				carbon_factor: '300',
				carbon: '1050'
			}
		],
		model: '600',
		other: '450',
		total: '1050',
		uncounted: 2
	});
});

it('bills in the catalogue ledger only what is issued and not disputed', () => {
	const invoice = (status: 'draft' | 'issued' | 'paid' | 'disputed') => ({
		doc_type: 'invoice' as const,
		direction: 'outflow' as const,
		status,
		lines: [
			{
				code: 'ROOF-DECK',
				description: 'Metal Roof Deck',
				unit: 'm2',
				qty: '1',
				unit_rate: '100.00',
				amount: '100.00'
			}
		]
	});
	const ledger = computeCatalogCashflowBreakdown({
		bim_assets: [],
		adhoc_costs: [],
		contracts: [],
		documents: [invoice('draft'), invoice('issued'), invoice('paid'), invoice('disputed')]
	});
	expect(ledger.total_invoiced_outflow).toBe('200.00');
	expect(ledger.total_paid_outflow).toBe('100.00');
});

/** Drives `everyRow` as a page does: it learns of each page only from the one before. */
const readEvery = <Row, E, R>(page: (after: Cursor | null) => Effect.Effect<Page<Row>, E, R>) =>
	Effect.gen(function* () {
		const answers = new Map<Cursor | null, Page<Row>>();
		const asked: (Cursor | null)[] = [];
		const read = everyRow((after) => {
			asked.push(after);
			return {
				get current() {
					return answers.get(after);
				},
				error: undefined
			};
		});
		while (read.current === undefined) {
			const after = asked.at(-1) ?? null;
			answers.set(after, yield* page(after));
		}
		return { rows: read.current, pages: answers.size };
	});

it.layer(TestWorkspace.layer({ root, now: '2026-06-15T06:00:00.000Z' }))(
	'commercial, contracts, 3-way match, and invariants',
	(it) => {
		it.effect(
			'the finance ledger totals every contract, document and ad-hoc cost, past one page of each',
			() =>
				Effect.gen(function* () {
					const t = yield* TestWorkspace;
					const admin = yield* t.as(t.admin);
					const project = committed(
						yield* admin.create.projects([
							{ project_name: 'Quay block', project_role: 'main_contractor', currency: 'SGD' }
						])
					).of('projects').id;
					const item = committed(
						yield* admin.create.item_matrix([
							{
								code: 'GEN-HOIST',
								name: 'Hoist Hire',
								category: 'additional_cost',
								discipline: 'preliminaries',
								trade_specialty: 'general',
								unit: 'month',
								quantity_basis: 'lump_sum',
								currency: 'SGD',
								unit_rate: '2.00',
								waste_factor_pct: '0.0',
								active: true
							}
						])
					).of('item_matrix').id;
					const each = Array.from({ length: 205 }, (_, index) => index);

					const contracts = committed(
						yield* admin.create.contracts(
							each.map((n) => ({
								project_id: project,
								title: `Package ${n}`,
								direction: 'downstream' as const,
								contract_value: '3.00'
							}))
						)
					);
					yield* admin.update.contracts(
						each.map((n) => ({
							target: recordOf(contracts.records, 'contracts', n),
							set: { status: 'active' as const }
						}))
					);
					const invoices = committed(
						yield* admin.create.commercial_documents(
							each.map(() => ({
								project_id: project,
								doc_type: 'invoice' as const,
								direction: 'outflow' as const,
								subtotal: '10.00',
								tax_rate: '0'
							}))
						)
					);
					yield* admin.update.commercial_documents(
						each.map((n) => ({
							target: recordOf(invoices.records, 'commercial_documents', n),
							set: { status: 'issued' as const }
						}))
					);
					const costs = committed(
						yield* admin.create.adhoc_costs(
							each.map((n) => ({
								project_id: project,
								catalog_item_id: item,
								title: `Hoist ${n}`,
								qty: '1',
								unit_rate: '2.00'
							}))
						)
					);
					yield* admin.update.adhoc_costs(
						each.map((n) => ({
							target: recordOf(costs.records, 'adhoc_costs', n),
							set: { status: 'approved' as const }
						}))
					);

					const contractLines = yield* readEvery((after) =>
						admin.query.contracts(contractLinesRead(project, after))
					);
					const documentLines = yield* readEvery((after) =>
						admin.query.commercial_documents(documentLinesRead(project, after))
					);
					expect(contractLines.pages).toBeGreaterThan(1);
					expect(documentLines.pages).toBeGreaterThan(1);
					const adhoc = yield* admin.query.adhoc_costs(adhocTotalsRead(project));
					const ledger = computeCatalogCashflowBreakdown({
						bim_assets: [],
						adhoc_costs: adhocLedgerCosts(adhoc.rows, 'Unnamed'),
						contracts: contractLines.rows,
						documents: documentLines.rows
					});
					expect(ledger).toMatchObject({
						total_invoiced_outflow: '2050.00',
						total_adhoc_costs: '410.00',
						total_po_committed: '1025.00'
					});
				})
		);

		it.effect(
			'the cash chart and the projected figure count the same documents: issued, not disputed',
			() =>
				Effect.gen(function* () {
					const t = yield* TestWorkspace;
					const admin = yield* t.as(t.admin);
					const created = yield* admin.create.projects([
						{ project_name: 'Harbour block', project_role: 'main_contractor', currency: 'SGD' }
					]);
					const project = committed(created).of('projects').id;
					const document = (
						doc_type: 'invoice' | 'progress_claim' | 'credit_note' | 'purchase_order',
						direction: 'inflow' | 'outflow',
						subtotal: string,
						due: string
					) => ({
						project_id: project,
						doc_type,
						direction,
						subtotal,
						tax_rate: '0',
						due_date: PlainDate.unsafe(due)
					});
					const documents = [
						[
							document('progress_claim', 'inflow', '5000.00', '2026-06-30'),
							['issued', 'certified']
						],
						[document('invoice', 'outflow', '1000.00', '2026-06-30'), ['issued']],
						[document('credit_note', 'outflow', '200.00', '2026-07-31'), ['issued']],
						[document('invoice', 'outflow', '70.00', '2026-06-30'), []],
						[document('progress_claim', 'inflow', '80.00', '2026-08-31'), []],
						[document('invoice', 'outflow', '30.00', '2026-06-30'), ['issued', 'disputed']],
						[document('invoice', 'outflow', '40.00', '2026-06-30'), ['cancelled']],
						[document('purchase_order', 'outflow', '900.00', '2026-06-30'), ['issued']]
					] as const;
					for (const [values, statuses] of documents) {
						const draft = yield* admin.create.commercial_documents([values]);
						let target = committed(draft).of('commercial_documents');
						for (const status of statuses) {
							const moved = yield* admin.update.commercial_documents([{ target, set: { status } }]);
							target = committed(moved).of('commercial_documents');
						}
					}
					const bills = yield* admin.query.commercial_documents(billsRead(project));
					const credits = yield* admin.query.commercial_documents(negativeCreditsRead(project));
					expect(projectCashflow(bills.rows, credits.rows, '2026-06-15')).toEqual({
						net: '4200.00',
						months: [
							{ month: '2026-06', inflow: '5000.00', outflow: '1000.00' },
							{ month: '2026-07', inflow: '0.00', outflow: '-200.00' }
						]
					});
				})
		);

		it.effect(
			'enforces contract review locks, PO/DO/Invoice 3-way matching, progress claim persistence, and non-admin RBAC policies',
			() =>
				Effect.gen(function* () {
					const t = yield* TestWorkspace;
					const viewer = yield* t.as(t.member(['construction_read']));
					const deliveryUser = t.member([
						'construction_read',
						'construction_delivery',
						'construction_connections'
					]);
					const delivery = yield* t.as(deliveryUser);
					const qsUser = t.member([
						'construction_read',
						'construction_commercial',
						'construction_connections'
					]);
					const qs = yield* t.as(qsUser);

					const viewerProjectDenied = yield* viewer.create
						.projects([
							{
								project_name: 'Denied Project',
								project_number: 'DEN-001',
								project_role: 'subcontractor',
								currency: 'SGD'
							}
						])
						.pipe(Effect.flip);
					expect(viewerProjectDenied._tag).toBe('ActRefused');
					expect(
						(yield* viewer.query.projects({
							name: 'row',
							where: { project_number: { eq: 'DEN-001' } },
							limit: 10
						})).rows
					).toHaveLength(0);

					const createdProject = yield* delivery.create.projects([
						{
							project_name: 'Synthetic Logistics Hub',
							project_number: 'SLH-001',
							project_role: 'subcontractor',
							currency: 'SGD',
							zones: [{ code: 'Z-ROOF', name: 'Roof Deck', elevation_m: 18, grid_axis: 'A-F' }]
						}
					]);
					const projectId = committed(createdProject).of('projects').id;

					const claimWithoutContract = yield* qs
						.run('generate_payment_claim', { project_id: projectId }, ClaimCallOutput)
						.pipe(Effect.flip);
					expect(claimWithoutContract._tag).toBe('ActRefused');

					const deliveryContractDenied = yield* delivery.create
						.contracts([
							{
								project_id: projectId,
								title: 'Unauthorized Contract',
								direction: 'upstream',
								contract_type: 'subcontract',
								currency: 'SGD'
							}
						])
						.pipe(Effect.flip);
					expect(deliveryContractDenied._tag).toBe('ActRefused');
					expect(
						(yield* viewer.query.contracts({
							name: 'default',
							where: { project_id: { eq: projectId } },
							limit: 10
						})).rows
					).toHaveLength(0);

					const catalogCreate = yield* qs.create.item_matrix([
						{
							code: 'ROOF-DECK',
							name: 'Metal Roof Deck',
							category: 'bim_asset',
							discipline: 'architecture',
							trade_specialty: 'roofing',
							ifc_classes: ['IFCROOF'],
							unit: 'm2',
							quantity_basis: 'area',
							currency: 'SGD',
							unit_rate: '200.00',
							waste_factor_pct: '0.0',
							active: true
						},
						{
							code: 'WP-MEMB',
							name: 'Membrane Rolls',
							category: 'bim_asset',
							discipline: 'architecture',
							trade_specialty: 'waterproofing',
							ifc_classes: ['IFCROOF'],
							unit: 'ea',
							quantity_basis: 'count',
							currency: 'SGD',
							unit_rate: '1000.00',
							waste_factor_pct: '0.0',
							active: true
						},
						{
							code: 'GEN-CRANE',
							name: 'Tower Crane Hire',
							category: 'additional_cost',
							discipline: 'preliminaries',
							trade_specialty: 'general',
							unit: 'month',
							quantity_basis: 'lump_sum',
							currency: 'SGD',
							unit_rate: '12000.00',
							waste_factor_pct: '0.0',
							active: true
						}
					]);
					if (catalogCreate.kind !== 'committed') throw new Error('Catalog create failed');
					const bimCatalogId = recordOf(catalogCreate.records, 'item_matrix', 0).id;
					const adhocCatalogId = recordOf(catalogCreate.records, 'item_matrix', 2).id;

					const uncatalogedContract = yield* qs.create
						.contracts([
							{
								project_id: projectId,
								title: 'Uncataloged Free-Text Contract',
								direction: 'upstream',
								contract_type: 'subcontract',
								currency: 'SGD',
								lines: [
									{
										code: 'FREE-TEXT-999',
										description: 'Random uncataloged item',
										unit: 'ls',
										qty: '1',
										unit_rate: '5000.00',
										amount: '5000.00'
									}
								]
							}
						])
						.pipe(Effect.flip);
					expect(uncatalogedContract._tag).toBe('ActRefused');

					const contactCreate = yield* qs.create.contacts([
						{
							full_name: 'Alex Ong',
							company_name: 'Synthetic Roofing Pte Ltd',
							role: 'subcontractor',
							trade_specialty: 'roofing',
							phone: '+65 8111 2222',
							email: 'alex@syntheticroofing.test',
							payment_terms_days: 45
						}
					]);
					const contactId = committed(contactCreate).of('contacts').id;

					const contractsCreate = yield* qs.create.contracts([
						{
							project_id: projectId,
							title: 'Upstream Roofing Package',
							direction: 'upstream',
							contract_type: 'subcontract',
							trade_specialty: 'roofing',
							currency: 'SGD',
							lines: [
								{
									code: 'ROOF-DECK',
									description: 'Metal Roof Deck',
									unit: 'm2',
									qty: '1000',
									unit_rate: '200.00',
									amount: '200000.00'
								}
							]
						},
						{
							project_id: projectId,
							title: 'Downstream Waterproofing Supply',
							direction: 'downstream',
							contract_type: 'supply_agreement',
							trade_specialty: 'waterproofing',
							contact_id: contactId,
							currency: 'SGD',
							lines: [
								{
									code: 'WP-MEMB',
									description: 'Membrane Rolls',
									unit: 'ea',
									qty: '50',
									unit_rate: '1000.00',
									amount: '50000.00'
								}
							]
						}
					]);
					if (contractsCreate.kind !== 'committed') throw new Error('Contracts create failed');
					const upstreamCtr = recordOf(contractsCreate.records, 'contracts', 0);
					const downstreamCtr = recordOf(contractsCreate.records, 'contracts', 1);

					const overrideAttempt = yield* qs.update
						.contracts([{ target: upstreamCtr, set: { contract_value: '999999.00' } }])
						.pipe(Effect.flip);
					expect(overrideAttempt._tag).toBe('ActRefused');
					const afterOverride = (yield* viewer.query.contracts({
						name: 'default',
						where: { id: { eq: upstreamCtr.id } },
						limit: 1
					})).rows[0];
					expect(afterOverride?.['contract_value']).toBe('200000.00');

					const toReview = yield* qs.update.contracts([
						{ target: upstreamCtr, set: { status: 'under_review' } }
					]);
					const reviewedRef = committed(toReview).of('contracts');

					const backToDraft = yield* qs.update.contracts([
						{ target: reviewedRef, set: { status: 'draft' } }
					]);
					const draftRef = committed(backToDraft).of('contracts');

					const activated = yield* qs.update.contracts([
						{ target: draftRef, set: { status: 'active' } }
					]);
					const activeRef = committed(activated).of('contracts');

					const storedCtr = (yield* viewer.query.contracts({
						name: 'default',
						where: { id: { eq: activeRef.id } },
						limit: 1
					})).rows[0];
					expect(storedCtr?.['signed_date']).toBe('2026-06-15');

					const lockedEdit = yield* qs.update
						.contracts([{ target: activeRef, set: { tax_rate: '12.00' } }])
						.pipe(Effect.flip);
					expect(lockedEdit._tag).toBe('ActRefused');
					const afterLockedEdit = (yield* viewer.query.contracts({
						name: 'default',
						where: { id: { eq: activeRef.id } },
						limit: 1
					})).rows[0];
					expect(afterLockedEdit?.['tax_rate']).toBe('9');

					const poCreate = yield* qs.create.commercial_documents([
						{
							project_id: projectId,
							doc_type: 'purchase_order',
							direction: 'outflow',
							external_reference: 'PO-SYN-001',
							contract_id: downstreamCtr.id,
							contact_id: contactId,
							currency: 'SGD',
							tax_rate: '9.00',
							lines: [
								{
									code: 'WP-MEMB',
									description: 'Membrane Rolls',
									unit: 'ea',
									qty: '50',
									unit_rate: '1000.00',
									amount: '50000.00'
								}
							]
						}
					]);
					const poRef = committed(poCreate).of('commercial_documents');

					const doAndInv = yield* qs.create.commercial_documents([
						{
							project_id: projectId,
							doc_type: 'delivery_order',
							direction: 'outflow',
							external_reference: 'DO-SYN-001',
							contract_id: downstreamCtr.id,
							contact_id: contactId,
							parent_document_id: poRef.id,
							currency: 'SGD',
							tax_rate: '9.00',
							subtotal: '50000.00',
							delivery_date: PlainDate.make('2026-06-14')
						},
						{
							project_id: projectId,
							doc_type: 'invoice',
							direction: 'outflow',
							external_reference: 'INV-SYN-001',
							contract_id: downstreamCtr.id,
							contact_id: contactId,
							parent_document_id: poRef.id,
							currency: 'SGD',
							tax_rate: '9.00',
							subtotal: '50000.00'
						}
					]);
					if (doAndInv.kind !== 'committed') throw new Error('DO/Inv create failed');
					const doRef = recordOf(doAndInv.records, 'commercial_documents', 0);
					const invRef = recordOf(doAndInv.records, 'commercial_documents', 1);

					const matched = (yield* viewer.query.commercial_documents({
						name: 'default',
						where: { id: { in: [doRef.id, invRef.id] } },
						limit: 10
					})).rows;
					expect(matched.every((r) => r['match_status'] === 'matched')).toBe(true);
					expect(matched.every((r) => r['total_amount'] === '54500.00')).toBe(true);

					const partnerInvoice = yield* qs.create.commercial_documents([
						{
							project_id: projectId,
							doc_type: 'invoice',
							direction: 'outflow',
							contact_id: contactId,
							currency: 'SGD',
							subtotal: '1000.00',
							issue_date: PlainDate.make('2026-06-01')
						}
					]);
					if (partnerInvoice.kind !== 'committed') throw new Error('Partner invoice failed');
					expect(
						(yield* viewer.query.commercial_documents({
							name: 'default',
							where: { id: { eq: committed(partnerInvoice).of('commercial_documents').id } },
							limit: 1
						})).rows[0]?.['due_date']
					).toBe('2026-07-16');

					const unlinkedDo = yield* qs.update.commercial_documents([
						{ target: doRef, set: { parent_document_id: null } }
					]);
					if (unlinkedDo.kind !== 'committed') throw new Error('Unlink DO failed');
					const doAfterUnlink = (yield* viewer.query.commercial_documents({
						name: 'default',
						where: { id: { eq: doRef.id } },
						limit: 1
					})).rows[0];
					expect(doAfterUnlink?.['match_status']).toBe('unmatched');
					expect(doAfterUnlink?.['match_notes']).toBeNull();

					const issuedInv = yield* qs.update.commercial_documents([
						{ target: invRef, set: { status: 'issued' } }
					]);
					const issuedRef = committed(issuedInv).of('commercial_documents');
					const lockedInvEdit = yield* qs.update
						.commercial_documents([{ target: issuedRef, set: { subtotal: '99999.00' } }])
						.pipe(Effect.flip);
					expect(lockedInvEdit._tag).toBe('ActRefused');
					const persistedInv = (yield* viewer.query.commercial_documents({
						name: 'default',
						where: { id: { eq: issuedRef.id } },
						limit: 1
					})).rows[0];
					expect(persistedInv?.['subtotal']).toBe('50000.00');
					expect(persistedInv?.['status']).toBe('issued');

					const admin = yield* t.as(t.admin);
					const taskCreate = yield* delivery.create.tasks([
						{
							project_id: projectId,
							task_code: 'WBS-R1',
							title: 'Install metal roof deck',
							zone: 'Z-ROOF',
							trade_specialty: 'roofing',
							progress_pct: '50.0'
						}
					]);
					const taskRef = committed(taskCreate).of('tasks');
					const taskAct = yield* delivery.create.activities([
						{
							about: { model: 'tasks', id: taskRef.id },
							title: 'Roof deck fixing check',
							description: 'Deck fixings checked.'
						}
					]);
					expect(taskAct.kind).toBe('committed');
					const posted = (yield* viewer.query.activities({
						name: 'default',
						where: { about: { tasks: { eq: taskRef.id } } },
						limit: 1
					})).rows[0];
					expect(posted?.author?.id).toBe(deliveryUser.id);
					expect(posted?.project_id?.id).toBe(projectId);
					const viewerDenied = yield* viewer.create
						.activities([
							{
								about: { model: 'tasks', id: taskRef.id },
								title: 'Viewer note',
								description: 'Looks good.'
							}
						])
						.pipe(Effect.flip);
					expect(viewerDenied._tag).toBe('ActRefused');
					const qsProjectAct = yield* qs.create.activities([
						{
							about: { model: 'projects', id: projectId },
							title: 'Valuation walkdown',
							description: 'Verified roofing progress for monthly claim.'
						}
					]);
					expect(qsProjectAct.kind).toBe('committed');
					expect(
						(yield* viewer.query.activities({
							name: 'default',
							where: { project_id: { eq: projectId } },
							limit: 10
						})).rows
					).toHaveLength(2);

					const movedTask = yield* delivery.update.tasks([
						{ target: taskRef, set: { status: 'in_progress' } }
					]);
					expect(movedTask.kind).toBe('committed');

					const ownConn = yield* delivery.create.sys_integration([
						{
							integration: 'personal_whatsapp',
							name: 'My WhatsApp',
							owner: fixtureId('sys_user', deliveryUser.id),
							classifier: { enabled: true, guidance: 'Focus on site progress and variations.' }
						}
					]);
					expect(ownConn.kind).toBe('committed');
					const ownConnRef = committed(ownConn).of('sys_integration');

					const sharedConnDenied = yield* delivery.create
						.sys_integration([{ integration: 'personal_whatsapp', name: 'Shared WA', owner: null }])
						.pipe(Effect.flip);
					expect(sharedConnDenied._tag).toBe('ActRefused');
					const otherOwnerConnDenied = yield* delivery.create
						.sys_integration([
							{
								integration: 'personal_whatsapp',
								name: 'Other WA',
								owner: fixtureId('sys_user', qsUser.id)
							}
						])
						.pipe(Effect.flip);
					expect(otherOwnerConnDenied._tag).toBe('ActRefused');
					const nonPersonalConnDenied = yield* delivery.create
						.sys_integration([
							{
								integration: 'autodesk_acc',
								name: 'Personal ACC',
								owner: fixtureId('sys_user', deliveryUser.id)
							}
						])
						.pipe(Effect.flip);
					expect(nonPersonalConnDenied._tag).toBe('ActRefused');

					const storedConns = (yield* admin.query.sys_integration({ name: 'default', limit: 20 }))
						.rows;
					expect(storedConns.map((r) => r['name'])).toEqual(['My WhatsApp']);

					const ownConnUpdate = yield* delivery.update.sys_integration([
						{
							target: ownConnRef,
							set: {
								name: 'Site WhatsApp Personal',
								classifier: { enabled: true, guidance: 'Capture all site chats.' }
							}
						}
					]);
					const updatedConnRef = committed(ownConnUpdate).of('sys_integration');

					const otherConnUpdateDenied = yield* qs.update
						.sys_integration([
							{
								target: updatedConnRef,
								set: { name: 'Hijacked', classifier: { enabled: false } }
							}
						])
						.pipe(Effect.flip);
					expect(otherConnUpdateDenied._tag).toBe('ActRefused');
					const otherConnDeleteDenied = yield* qs.delete
						.sys_integration([{ target: updatedConnRef }])
						.pipe(Effect.flip);
					expect(otherConnDeleteDenied._tag).toBe('ActRefused');
					const persistedConn = (yield* admin.query.sys_integration({
						name: 'default',
						where: { id: { eq: updatedConnRef.id } },
						limit: 1
					})).rows[0];
					expect(persistedConn?.['name']).toBe('Site WhatsApp Personal');
					expect(persistedConn?.['classifier']).toEqual({
						enabled: true,
						guidance: 'Capture all site chats.'
					});

					const ownConnDelete = yield* delivery.delete.sys_integration([
						{ target: updatedConnRef }
					]);
					expect(ownConnDelete.kind).toBe('committed');
					expect(
						(yield* admin.query.sys_integration({ name: 'default', limit: 10 })).rows
					).toHaveLength(0);

					const viewerClaimDenied = yield* viewer
						.run('generate_payment_claim', { project_id: projectId }, ClaimCallOutput)
						.pipe(Effect.flip);
					expect(viewerClaimDenied._tag).toBe('ActRefused');

					const claim = yield* qs.run(
						'generate_payment_claim',
						{ project_id: projectId },
						ClaimCallOutput
					);
					expect(claim.gross_work_done).toBe('100000.00');
					expect(claim.retention_held).toBe('10000.00');
					expect(claim.net_claimable).toBe('90000.00');

					const persistedClaim = (yield* viewer.query.commercial_documents({
						name: 'default',
						where: { id: { eq: fixtureId('commercial_documents', claim.document_id) } },
						limit: 1
					})).rows[0];
					expect(persistedClaim?.['doc_type']).toBe('progress_claim');
					expect(persistedClaim?.['direction']).toBe('inflow');
					expect(persistedClaim?.['status']).toBe('draft');
					expect(persistedClaim?.['subtotal']).toBe('90000.00');
					expect(persistedClaim?.['net_amount']).toBe('98100.00');

					const deliveryAdhocDenied = yield* delivery.create
						.adhoc_costs([
							{
								project_id: projectId,
								catalog_item_id: adhocCatalogId,
								title: 'Unauthorized Prelim',
								qty: '1',
								unit_rate: '5000.00'
							}
						])
						.pipe(Effect.flip);
					expect(deliveryAdhocDenied._tag).toBe('ActRefused');

					const wrongCatalogAdhoc = yield* qs.create
						.adhoc_costs([
							{
								project_id: projectId,
								catalog_item_id: bimCatalogId,
								title: 'Wrong Category Adhoc',
								qty: '1',
								unit_rate: '5000.00'
							}
						])
						.pipe(Effect.flip);
					expect(wrongCatalogAdhoc._tag).toBe('ActRefused');
					expect(
						(yield* viewer.query.adhoc_costs({
							name: 'row',
							where: { project_id: { eq: projectId } },
							limit: 10
						})).rows
					).toHaveLength(0);

					const adhocCreate = yield* qs.create.adhoc_costs([
						{
							project_id: projectId,
							catalog_item_id: adhocCatalogId,
							title: 'Tower Crane Hire',
							qty: '2.5',
							unit_rate: '12000.00'
						}
					]);
					const adhocRef = committed(adhocCreate).of('adhoc_costs');

					const adhocApproved = yield* qs.update.adhoc_costs([
						{ target: adhocRef, set: { status: 'approved' } }
					]);
					const adhocIncurred = yield* qs.update.adhoc_costs([
						{ target: committed(adhocApproved).of('adhoc_costs'), set: { status: 'incurred' } }
					]);
					const incurredRef = committed(adhocIncurred).of('adhoc_costs');

					const lockedAdhocEdit = yield* qs.update
						.adhoc_costs([{ target: incurredRef, set: { unit_rate: '99999.00' } }])
						.pipe(Effect.flip);
					expect(lockedAdhocEdit._tag).toBe('ActRefused');

					const persistedAdhoc = (yield* viewer.query.adhoc_costs({
						name: 'row',
						where: { id: { eq: incurredRef.id } },
						limit: 1
					})).rows[0];
					expect(persistedAdhoc?.['catalog_item_id']).toBe(adhocCatalogId);
					expect(persistedAdhoc?.['unit']).toBe('month');
					expect(persistedAdhoc?.['currency']).toBe('SGD');
					expect(persistedAdhoc?.['amount']).toBe('30000.00');
					expect(persistedAdhoc?.['incurred_date']).toBe('2026-06-15');
					expect(persistedAdhoc?.['status']).toBe('incurred');
				})
		);

		it.effect(
			'multi-claim progression strips GST from prior certified claims, uses leaf-task progress, and rejects ambiguous contracts',
			() =>
				Effect.gen(function* () {
					const t = yield* TestWorkspace;
					const delivery = yield* t.as(t.member(['construction_read', 'construction_delivery']));
					const qs = yield* t.as(t.member(['construction_read', 'construction_commercial']));

					const project = committed(
						yield* delivery.create.projects([
							{
								project_name: 'GST Conservation Tower',
								project_number: 'GCT-100',
								project_role: 'main_contractor',
								currency: 'SGD'
							}
						])
					).of('projects').id;

					const main1 = committed(
						yield* qs.create.contracts([
							{
								project_id: project,
								title: 'Main Building Contract',
								direction: 'upstream',
								contract_type: 'main_contract',
								currency: 'SGD',
								contract_value: '1000000.00',
								tax_rate: '9',
								retention_rate: '10',
								retention_cap_rate: '5'
							}
						])
					).of('contracts');
					yield* qs.update.contracts([{ target: main1, set: { status: 'active' } }]);

					const createdTasks = yield* delivery.create.tasks([
						{
							project_id: project,
							task_code: 'WBS-1',
							wbs_path: '1',
							title: 'Summary Structure',
							progress_pct: '100'
						},
						{
							project_id: project,
							task_code: 'WBS-1.1',
							wbs_path: '1.1',
							title: 'Leaf Piling',
							progress_pct: '40'
						},
						{
							project_id: project,
							task_code: 'WBS-1.2',
							wbs_path: '1.2',
							title: 'Leaf Pilecaps',
							progress_pct: '60'
						}
					]);
					if (createdTasks.kind !== 'committed') throw new Error('Tasks create failed');
					const leaf1 = recordOf(createdTasks.records, 'tasks', 1);

					const claim1 = yield* qs.run(
						'generate_payment_claim',
						{ project_id: project },
						ClaimCallOutput
					);
					expect(claim1.gross_work_done).toBe('500000.00');
					expect(claim1.retention_held).toBe('50000.00');
					expect(claim1.net_claimable).toBe('450000.00');

					const claim1Id = fixtureId('commercial_documents', claim1.document_id);
					const c1Row = (yield* qs.query.commercial_documents({
						name: 'default',
						where: { id: { eq: claim1Id } },
						limit: 1
					})).rows[0];
					if (!c1Row) throw new Error('Expected persisted Claim #1');
					expect(c1Row['total_amount']).toBe('490500.00');
					const c1Issued = committed(
						yield* qs.update.commercial_documents([
							{ target: { id: claim1Id, revision: c1Row.revision }, set: { status: 'issued' } }
						])
					).of('commercial_documents');
					yield* qs.update.commercial_documents([
						{
							target: c1Issued,
							set: { status: 'certified', certified_amount: '490500.00' }
						}
					]);

					yield* delivery.update.tasks([{ target: leaf1, set: { progress_pct: '80' } }]);
					const claim2 = yield* qs.run(
						'generate_payment_claim',
						{ project_id: project },
						ClaimCallOutput
					);
					expect(claim2.gross_work_done).toBe('700000.00');
					expect(claim2.previous_certified).toBe('450000.00');
					expect(claim2.net_claimable).toBe('200000.00');

					const main2 = committed(
						yield* qs.create.contracts([
							{
								project_id: project,
								title: 'Second Main Contract',
								direction: 'upstream',
								contract_type: 'main_contract',
								currency: 'SGD',
								contract_value: '500000.00',
								tax_rate: '0',
								retention_rate: '10',
								retention_cap_rate: '5'
							}
						])
					).of('contracts');
					yield* qs.update.contracts([{ target: main2, set: { status: 'active' } }]);

					const ambiguous = yield* qs
						.run('generate_payment_claim', { project_id: project }, ClaimCallOutput)
						.pipe(Effect.flip);
					expect(ambiguous._tag).toBe('ActRefused');

					const targeted = yield* qs.run(
						'generate_payment_claim',
						{ project_id: project, contract_id: main2.id },
						ClaimCallOutput
					);
					expect(targeted.gross_work_done).toBe('350000.00');
				})
		);

		it.effect(
			'3-way match converges across sibling create, cancel, batch update, parent PO edit, and parent PO cancel',
			() =>
				Effect.gen(function* () {
					const t = yield* TestWorkspace;
					const qs = yield* t.as(t.member(['construction_read', 'construction_commercial']));
					const delivery = yield* t.as(t.member(['construction_read', 'construction_delivery']));

					const project = committed(
						yield* delivery.create.projects([
							{
								project_name: 'Match Convergence Yard',
								project_number: 'MCY-100',
								project_role: 'main_contractor',
								currency: 'SGD'
							}
						])
					).of('projects').id;

					const readMatch = (id: ReturnType<typeof fixtureId<'commercial_documents'>>) =>
						qs.query
							.commercial_documents({ name: 'default', where: { id: { eq: id } }, limit: 1 })
							.pipe(
								Effect.flatMap((r) => {
									const row = r.rows[0];
									return row
										? Effect.succeed(row)
										: Effect.die(new Error('Missing commercial document'));
								})
							);

					const po = committed(
						yield* qs.create.commercial_documents([
							{
								project_id: project,
								doc_type: 'purchase_order',
								direction: 'outflow',
								currency: 'SGD',
								tax_rate: '0',
								subtotal: '1000.00'
							}
						])
					).of('commercial_documents');

					const inv1 = committed(
						yield* qs.create.commercial_documents([
							{
								project_id: project,
								doc_type: 'invoice',
								direction: 'outflow',
								parent_document_id: po.id,
								currency: 'SGD',
								tax_rate: '0',
								subtotal: '400.00'
							}
						])
					).of('commercial_documents');
					expect((yield* readMatch(inv1.id)).match_status).toBe('partial');

					const inv2 = committed(
						yield* qs.create.commercial_documents([
							{
								project_id: project,
								doc_type: 'invoice',
								direction: 'outflow',
								parent_document_id: po.id,
								currency: 'SGD',
								tax_rate: '0',
								subtotal: '600.00'
							}
						])
					).of('commercial_documents');
					expect((yield* readMatch(inv1.id)).match_status).toBe('matched');
					expect((yield* readMatch(inv2.id)).match_status).toBe('matched');

					yield* qs.update.commercial_documents([{ target: inv2, set: { status: 'cancelled' } }]);
					expect((yield* readMatch(inv1.id)).match_status).toBe('partial');
					expect((yield* readMatch(inv2.id)).match_status).toBe('unmatched');

					const inv3 = committed(
						yield* qs.create.commercial_documents([
							{
								project_id: project,
								doc_type: 'invoice',
								direction: 'outflow',
								parent_document_id: po.id,
								currency: 'SGD',
								tax_rate: '0',
								subtotal: '300.00'
							}
						])
					).of('commercial_documents');
					const inv1Cur = yield* readMatch(inv1.id);
					const inv3Cur = yield* readMatch(inv3.id);
					yield* qs.update.commercial_documents([
						{ target: { id: inv1.id, revision: inv1Cur.revision }, set: { subtotal: '600.00' } },
						{ target: { id: inv3.id, revision: inv3Cur.revision }, set: { subtotal: '500.00' } }
					]);
					expect((yield* readMatch(inv1.id)).match_status).toBe('variance');
					expect((yield* readMatch(inv3.id)).match_status).toBe('variance');

					const poCur = yield* readMatch(po.id);
					const poUpdated = committed(
						yield* qs.update.commercial_documents([
							{ target: { id: po.id, revision: poCur.revision }, set: { subtotal: '1100.00' } }
						])
					).of('commercial_documents');
					expect((yield* readMatch(inv1.id)).match_status).toBe('matched');
					expect((yield* readMatch(inv3.id)).match_status).toBe('matched');

					yield* qs.update.commercial_documents([
						{ target: poUpdated, set: { status: 'cancelled' } }
					]);
					expect((yield* readMatch(inv1.id)).match_status).toBe('unmatched');
					expect((yield* readMatch(inv3.id)).match_status).toBe('unmatched');
				})
		);

		it.effect(
			'enforces cross-project ref isolation, self-ref bans, contract lines clearing, and config/catalog/rule invariants',
			() =>
				Effect.gen(function* () {
					const t = yield* TestWorkspace;
					const admin = yield* t.as(t.admin);
					const delivery = yield* t.as(t.member(['construction_read', 'construction_delivery']));
					const qs = yield* t.as(t.member(['construction_read', 'construction_commercial']));

					const projects = yield* delivery.create.projects([
						{ project_name: 'Proj Alpha', project_number: 'INV-A', currency: 'SGD' },
						{ project_name: 'Proj Beta', project_number: 'INV-B', currency: 'SGD' }
					]);
					if (projects.kind !== 'committed') throw new Error('Projects create failed');
					const projA = recordOf(projects.records, 'projects', 0).id;
					const projB = recordOf(projects.records, 'projects', 1).id;

					const ctrA = committed(
						yield* qs.create.contracts([
							{
								project_id: projA,
								title: 'Contract A',
								direction: 'downstream',
								contract_type: 'subcontract',
								currency: 'SGD',
								lines: [
									{
										code: 'ROOF-DECK',
										description: 'Metal Roof Deck',
										unit: 'm2',
										qty: '10',
										unit_rate: '200.00',
										amount: '2000.00'
									}
								]
							}
						])
					).of('contracts');

					const clearedCtr = committed(
						yield* qs.update.contracts([{ target: ctrA, set: { lines: [] } }])
					).of('contracts');
					const afterClear = (yield* qs.query.contracts({
						name: 'default',
						where: { id: { eq: clearedCtr.id } },
						limit: 1
					})).rows[0];
					expect(afterClear?.['contract_value']).toBe('0.00');

					const crossParentCtr = yield* qs.create
						.contracts([
							{
								project_id: projB,
								title: 'Cross-project VO',
								direction: 'downstream',
								contract_type: 'variation_order',
								parent_contract_id: ctrA.id,
								currency: 'SGD'
							}
						])
						.pipe(Effect.flip);
					expect(crossParentCtr._tag).toBe('ActRefused');

					const selfCtr = yield* qs.update
						.contracts([{ target: clearedCtr, set: { parent_contract_id: clearedCtr.id } }])
						.pipe(Effect.flip);
					expect(selfCtr._tag).toBe('ActRefused');

					const crossDocCtr = yield* qs.create
						.commercial_documents([
							{
								project_id: projB,
								doc_type: 'invoice',
								direction: 'outflow',
								contract_id: ctrA.id,
								currency: 'SGD',
								subtotal: '100.00'
							}
						])
						.pipe(Effect.flip);
					expect(crossDocCtr._tag).toBe('ActRefused');

					const crossTaskCtr = yield* delivery.create
						.tasks([
							{
								project_id: projB,
								title: 'Cross-project task',
								contract_id: ctrA.id
							}
						])
						.pipe(Effect.flip);
					expect(crossTaskCtr._tag).toBe('ActRefused');

					const poA = committed(
						yield* qs.create.commercial_documents([
							{
								project_id: projA,
								doc_type: 'purchase_order',
								direction: 'outflow',
								currency: 'SGD',
								subtotal: '500.00'
							}
						])
					).of('commercial_documents');
					const crossParentDoc = yield* qs.create
						.commercial_documents([
							{
								project_id: projB,
								doc_type: 'invoice',
								direction: 'outflow',
								parent_document_id: poA.id,
								currency: 'SGD',
								subtotal: '100.00'
							}
						])
						.pipe(Effect.flip);
					expect(crossParentDoc._tag).toBe('ActRefused');

					const selfParentDoc = yield* qs.update
						.commercial_documents([{ target: poA, set: { parent_document_id: poA.id } }])
						.pipe(Effect.flip);
					expect(selfParentDoc._tag).toBe('ActRefused');

					for (const childModel of [
						'contracts',
						'commercial_documents',
						'tasks',
						'adhoc_costs',
						'cost_estimates',
						'project_files',
						'sustainability_logs'
					] as const) {
						const updateFields = t.manifest.exposures[childModel]?.update?.columns[childModel];
						expect(updateFields).toBeDefined();
						expect(updateFields?.includes('project_id')).toBe(false);
					}
					const adhocCreateFields =
						t.manifest.exposures['adhoc_costs']?.create?.columns['adhoc_costs'];
					expect(adhocCreateFields?.includes('unit')).toBe(false);
					expect(adhocCreateFields?.includes('currency')).toBe(false);

					const badSop = yield* admin.create
						.sop_rules([
							{
								code: 'BAD-RULE-1',
								name: 'Bad Scope Rule',
								authority: 'bca',
								severity: 'error',
								scope: 'element',
								metric: 'unassigned_storey_pct',
								operator: 'lte',
								threshold_num: '5'
							}
						])
						.pipe(Effect.flip);
					expect(badSop._tag).toBe('ActRefused');

					const badDerived = yield* qs.create
						.item_matrix([
							{
								code: 'DER-SELF',
								name: 'Self Derived',
								category: 'bim_asset',
								discipline: 'structural',
								unit: 'kg',
								quantity_basis: 'derived',
								derived_from: 'DER-SELF',
								ratio: '100',
								currency: 'SGD',
								unit_rate: '2.00'
							}
						])
						.pipe(Effect.flip);
					expect(badDerived._tag).toBe('ActRefused');

					const badStandIn = yield* qs.create
						.item_matrix([
							{
								code: 'STAND-BAD',
								name: 'Broken Stand-in',
								category: 'bim_asset',
								discipline: 'mep',
								unit: 'ea',
								quantity_basis: 'count',
								stands_in_for: 'DOES-NOT-EXIST',
								currency: 'SGD',
								unit_rate: '50.00'
							}
						])
						.pipe(Effect.flip);
					expect(badStandIn._tag).toBe('ActRefused');

					const badSettings = yield* admin.create
						.bim_settings([
							{
								code: 'bad-settings',
								name: 'Bad Settings',
								duplicate_center_tol_m: '-0.1',
								size_bands_mm: [0, 50]
							}
						])
						.pipe(Effect.flip);
					expect(badSettings._tag).toBe('ActRefused');
				})
		);
	}
);
