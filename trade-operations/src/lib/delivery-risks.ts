// What may not go out or come in on its day, and why: one row for each order line, or product, that something is wrong
// with. It is read from the projection alone and never stored.
import type { Id } from '@norbital-ai/fuselage';
import type { Answer, Flag, OpenLine } from './projection.js';
import type { ProductStock, Unplaced } from './stock-availability.js';

/** The kinds of risk, the most urgent first. */
const riskKinds = ['shortage', 'overdue_sale', 'overdue_purchase', 'details'] as const;
export type Reason =
	/** The goods will not be there on its day. */
	| { readonly kind: 'shortage'; readonly answer: Extract<Answer, { readonly kind: 'short' }> }
	/** Its date has passed and goods are still to move. */
	| { readonly kind: 'overdue_sale' | 'overdue_purchase' }
	/** It cannot be counted properly until this is put right. */
	| {
			readonly kind: 'details';
			readonly missing: Exclude<Flag, 'held'> | 'no_date' | 'unknown_product' | 'unreadable';
	  };

type Counted = Pick<ProductStock, 'product' | 'code' | 'projection'> & { readonly $id: string };
export type Risk<P extends Counted> = {
	readonly $id: string;
	readonly name: string;
	readonly orderId: Id<'orders'> | null;
	readonly ownerId: Id<'sys_user'> | null;
	readonly productName: string;
	/** `null` for a row that could not be placed in any product's list. */
	readonly product: P | null;
	/** `null` for a product as a whole, and for a row that could not be placed. */
	readonly line: OpenLine | null;
	/** Everything wrong with it, the most urgent first. */
	readonly reasons: readonly [Reason, ...Reason[]];
};

export function risksOf<P extends Counted>(supply: {
	readonly products: readonly P[];
	readonly unplaced: readonly Unplaced[];
}): readonly Risk<P>[] {
	const ofLine = (
		product: P,
		line: OpenLine,
		[first, ...rest]: readonly Reason[]
	): readonly Risk<P>[] =>
		first === undefined
			? []
			: [
					{
						$id: line.lineId,
						// other people's lines are named where they are shown, by how many they are
						...(line.kind === 'order'
							? {
									name: [line.orderNumber, line.batchLabel].filter(Boolean).join(' '),
									orderId: line.orderId,
									ownerId: line.ownerId
								}
							: { name: '', orderId: null, ownerId: null }),
						productName: product.product,
						product,
						line,
						reasons: [first, ...rest]
					}
				];
	const risks = [
		...supply.products.flatMap((product) => {
			const { deliveries, uncounted, stocked, known } = product.projection;
			return [
				...deliveries.flatMap(({ line, answer, flags }) =>
					ofLine(product, line, [
						...(answer.kind === 'short' ? [{ kind: 'shortage', answer } as const] : []),
						...flags.flatMap((missing) =>
							missing === 'held' ? [] : [{ kind: 'details', missing } as const]
						)
					])
				),
				...uncounted.flatMap(({ line, why }) =>
					ofLine(product, line, [
						why === 'no_date'
							? { kind: 'details', missing: why }
							: { kind: line.direction === 'sales' ? 'overdue_sale' : 'overdue_purchase' }
					])
				),
				...(stocked && !known
					? [
							{
								$id: product.$id,
								name: product.code,
								orderId: null,
								ownerId: null,
								productName: product.product,
								product,
								line: null,
								reasons: [{ kind: 'details', missing: 'unreadable' }]
							} as const
						]
					: [])
			];
		}),
		...supply.unplaced.map(
			({ reference, product }) =>
				({
					$id: `${reference}:${product}`,
					name: reference,
					orderId: null,
					ownerId: null,
					productName: product,
					product: null,
					line: null,
					reasons: [{ kind: 'details', missing: 'unknown_product' }]
				}) as const
		)
	];
	const urgency = ({ reasons: [{ kind }] }: Risk<P>) => riskKinds.indexOf(kind);
	const date = ({ line }: Risk<P>) => line?.date ?? '';
	// what is still to come starts with the soonest, what is overdue with the latest to become so
	return risks.sort(
		(a, b) =>
			urgency(a) - urgency(b) ||
			(a.reasons[0].kind === 'shortage'
				? date(a).localeCompare(date(b))
				: date(b).localeCompare(date(a))) ||
			a.name.localeCompare(b.name)
	);
}
