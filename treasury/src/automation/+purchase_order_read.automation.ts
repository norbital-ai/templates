import { automation, teams_holding, type ActInput, type Id } from '@norbital-ai/fuselage';
import { Effect, Result } from 'effect';
import { CITE, PRINTED, blank, documentSource } from '../lib/documents.js';

const key = (value: string | null | undefined) =>
	(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

const READ = {
	kind: 'object',
	fields: {
		po_number: { kind: 'text', optional: true },
		po_date: { kind: 'date', optional: true },
		supplier: { kind: 'text', optional: true },
		currency: { kind: 'currency', optional: true },
		salesperson: { kind: 'text', optional: true },
		ship_to_country: { kind: 'text', optional: true },
		remarks: { kind: 'text', optional: true },
		items: {
			kind: 'object',
			many: true,
			optional: true,
			fields: {
				item: { kind: 'text' },
				quantity: { kind: 'decimal', scale: 3 },
				amount: { kind: 'decimal', scale: 2 }
			}
		},
		printed: PRINTED
	}
} as const;

/**
 * Fills a purchase order from its newest PO document, scheduled when one is filed or replaced: number, date, the
 * supplier (matched to the list by name or alias), salesperson (who requested it), ship-to country, the remarks word
 * for word into notes and, while the order has no items yet, its currency and item lines. Only empty fields are
 * filled; a number another order already has is left for the purchaser. The document keeps where each value is printed,
 * or why it could not be read. It never picks the bank or ticks Pay by LC.
 * Started by hand, it reads only orders its starter may change: Treasury, Finance and administrators any, a purchaser
 * their own until its first invoice is recorded.
 */
export default automation({
	description: 'Fill a purchase order from its PO document; the purchaser checks it.',
	input: { po: { kind: 'ref', to: 'purchase_order', many: true } },
	policies: ['purchase_orders'],
	run: function* ({ po }, ctx) {
		const { purchase_order, po_document } = yield* ctx.query({
			purchase_order: {
				where: { id: { in: po } },
				fields: [
					'revision',
					'po_number',
					'po_date',
					'supplier',
					'salesperson',
					'currency',
					'ship_to_country',
					'notes',
					'created_by',
					'invoice_count'
				],
				lines: { fields: ['item'] }
			},
			po_document: {
				where: { po: { in: po }, kind: { eq: 'purchase_order' } },
				fields: ['revision', 'po', 'file', 'read_status'],
				order_by: { created_at: 'desc' }
			}
		});
		// a person's start reaches only the orders they may change themselves, as purchasing's policy has it
		if (ctx.trigger.kind === 'person') {
			const actor = ctx.trigger.actor;
			const member = actor.kind === 'envoy' ? actor.linked : actor;
			if (member?.kind !== 'member') return yield* ctx.refuse('errors.po_owner');
			if (!member.admin) {
				const keepers = new Set(
					(yield* Effect.all([teams_holding(ctx, 'treasury'), teams_holding(ctx, 'finance')], {
						concurrency: 'unbounded'
					})).flat()
				);
				if (!member.teams.some((team) => keepers.has(team))) {
					const away = purchase_order.rows.findIndex((o) => o.created_by !== member.id);
					if (away >= 0) return yield* ctx.refuse('errors.po_owner', { row: away });
					const invoiced = purchase_order.rows.findIndex((o) => o.invoice_count > 0);
					if (invoiced >= 0) return yield* ctx.refuse('errors.po_invoiced', { row: invoiced });
				}
			}
		}
		const readings = [];
		const read_documents: Extract<ActInput<'po_document.update'>, readonly unknown[]>[number][] =
			[];
		const failures = [];
		const newest = purchase_order.rows.flatMap((order) => {
			const document = po_document.rows.find((d) => d.po === order.id);
			return document === undefined ? [] : [{ order, document }];
		});
		const failed = newest.filter(({ document }) => document.read_status === 'failed');
		// one being read again says so
		const waiting =
			failed.length === 0
				? []
				: (yield* ctx.act({
						'po_document.update': failed.map(({ document }) => ({
							target: document,
							set: { read_status: 'uploaded' as const }
						}))
					})).records;
		for (const { order, document } of newest) {
			const target = {
				id: document.id,
				revision: waiting.find((one) => one.id === document.id)?.revision ?? document.revision
			};
			const parsed = yield* Effect.gen(function* () {
				const source = yield* documentSource(document.file, 'purchase_order_read', ctx);
				return yield* ctx.ai.sys_2.infer({
					mode: 'multi',
					label: 'purchase order',
					system:
						'You read a purchase order the company raised on a supplier. Copy what is printed; never guess or calculate, and never return bank account numbers.',
					prompt: `Extract the PO number, PO date, the supplier the order is raised on, the currency, the person it is requested by (salesperson), the ship-to country, the remarks word for word, and every item line with its quantity in kg and its amount. ${CITE} Use the attached page images for scanned text.\n\n${source.text}`,
					files: source.files,
					output: READ
				});
			}).pipe(Effect.result);
			if (Result.isFailure(parsed)) {
				read_documents.push({
					target,
					set: { read_status: 'failed', read_note: null }
				});
				failures.push(parsed.failure);
				continue;
			}
			const { printed, ...read } = parsed.success;
			read_documents.push({
				target,
				set: { read_status: 'checked', read_note: null, printed: printed ?? null }
			});
			readings.push({ order, read });
		}
		if (read_documents.length === 0) return;
		// the supplier list matched by name or alias in one keyset scan: the first partner holding each wanted key
		const wanted = new Set(
			readings.flatMap(({ order, read }) =>
				order.supplier === null && key(read.supplier) !== '' ? [key(read.supplier)] : []
			)
		);
		const none: Readonly<Record<string, Id<'business_partner'>>> = {};
		const partners =
			wanted.size === 0
				? none
				: yield* ctx.query(
						{ business_partner: { fields: ['name', 'aliases'], limit: 1000 } },
						function* (rows, { acc }) {
							const found = { ...acc };
							for (const p of rows)
								for (const n of [p.name, ...(p.aliases ?? [])])
									if (wanted.has(key(n)) && found[key(n)] === undefined) found[key(n)] = p.id;
							return found;
						},
						{ initial: none }
					);
		const candidatePoNumbers = [
			...new Set(
				readings.flatMap(({ order, read }) =>
					order.po_number !== null || read.po_number == null ? [] : [read.po_number]
				)
			)
		];
		const takenNumbers = new Set(
			candidatePoNumbers.length === 0
				? []
				: (yield* ctx.query({
						purchase_order: {
							where: { po_number: { in: candidatePoNumbers } },
							fields: ['po_number'],
							limit: candidatePoNumbers.length
						}
					})).purchase_order.rows.flatMap((row) => (row.po_number === null ? [] : [row.po_number]))
		);
		const updates = readings.map(({ order, read }) => {
			const canClaim =
				order.po_number === null && read.po_number != null && !takenNumbers.has(read.po_number);
			if (canClaim && read.po_number != null) takenNumbers.add(read.po_number);
			const first = order.lines.length === 0;
			return {
				target: order,
				set: {
					po_number: canClaim ? blank(order.po_number, read.po_number) : order.po_number,
					po_date: blank(order.po_date, read.po_date),
					supplier: order.supplier ?? partners[key(read.supplier)] ?? null,
					salesperson: blank(order.salesperson, read.salesperson),
					ship_to_country: blank(order.ship_to_country, read.ship_to_country),
					notes: blank(order.notes, read.remarks),
					...(first && read.currency != null ? { currency: read.currency } : {}),
					...(first && (read.items ?? []).length > 0 ? { lines: { create: read.items ?? [] } } : {})
				}
			};
		});
		yield* ctx.act({
			'po_document.update': read_documents,
			...(updates.length === 0 ? {} : { 'purchase_order.update': updates })
		});
		if (failures[0] !== undefined) return yield* Effect.fail(failures[0]);
	}
});
