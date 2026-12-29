// Direct-import formal verification of `./+service.ts` (`releaseMove`, `releaseStatus`, `orderCreditAssessment`, helpers).
// Proves multi-step DO credit-release approval hash integrity (block -> approve -> tamper -> bypass vs release).
import type { Id } from '@norbital-ai/fuselage/pure';
import {
	amountByFid,
	approvedHashByFid,
	formatBillNumbers,
	isAdvanceSettlement,
	missingCreditReleaseLinks,
	orderCreditAssessment,
	raiseToFit,
	releaseMove,
	releaseStatus,
	sortCreditDeliveries,
	sumDeliveryAmounts,
	type OpenRelease
} from './+service.ts';

type OpenKind = 'none' | 'blocked' | 'approved_h1' | 'approved_h2';
type DocHash = 'h1' | 'h2';
type DocPhase = 'unaudited_blocked' | 'unaudited_clear' | 'audited' | 'void';

let openKind: OpenKind = 'none';
let docHash: DocHash = 'h1';
let docPhase: DocPhase = 'unaudited_blocked';
let lastMove: 'none' | 'block' | 'clear' | 'release' | 'bypass' | 'withdraw' = 'none';

const currentOpen = (): OpenRelease | null =>
	openKind === 'none'
		? null
		: openKind === 'blocked'
			? { state: 'blocked' }
			: { state: 'approved', approved_content_hash: openKind === 'approved_h1' ? 'h1' : 'h2' };

export function evaluateRelease(nextPhase: DocPhase, nextHash: DocHash, isAgreed: boolean) {
	docPhase = nextPhase;
	docHash = nextHash;
	const now =
		nextPhase === 'void'
			? ({ kind: 'void' } as const)
			: nextPhase === 'audited'
				? ({ kind: 'audited', content_hash: nextHash } as const)
				: ({
						kind: 'unaudited',
						content_hash: nextHash,
						blocked: nextPhase === 'unaudited_blocked',
						agreed: isAgreed
					} as const);
	const move = releaseMove(currentOpen(), now);
	lastMove = move;
	if (move === 'block') openKind = 'blocked';
	else if (move === 'clear' || move === 'release' || move === 'bypass' || move === 'withdraw') {
		openKind = 'none';
	}
}

export function approveCurrentBlock() {
	if (openKind === 'blocked') {
		openKind = docHash === 'h1' ? 'approved_h1' : 'approved_h2';
	}
}

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

/** Audited DOs release iff an open approval matches the exact content hash; tampered hashes always bypass. */
export function releaseMoveProtectsApprovalIntegrity() {
	if (docPhase === 'audited' && lastMove === 'release' && openKind !== 'none') return false;
	const probe = releaseMove(
		{ state: 'approved', approved_content_hash: 'h1' },
		{ kind: 'audited', content_hash: docHash }
	);
	if (probe !== (docHash === 'h1' ? 'release' : 'bypass')) return false;

	const status = releaseStatus({
		source_status: 'blocked',
		approval_status: openKind === 'approved_h1' || openKind === 'approved_h2' ? 'approved' : 'none'
	});
	if ((openKind === 'approved_h1' || openKind === 'approved_h2') && status !== 'approved')
		return false;

	const hashes = approvedHashByFid([{ fid: 'f1', hash: docHash }]);
	const amounts = amountByFid([
		{ fid: 'f1', amount: '40.00' },
		{ fid: 'f2', amount: '60.00' }
	]);
	const sum = sumDeliveryAmounts([amounts.get('f1'), amounts.get('f2')]);
	const raised = raiseToFit({ credit_limit: '100.00', credit_used: '50.00' }, ['40.00', '60.00']);
	const warn = orderCreditAssessment(
		{ currency: 'CNY', credit_limit: '100.00', credit_used: '80.00', credit_hold: false },
		'CNY',
		docHash === 'h1' ? '30.00' : '10.00'
	);
	const sorted = sortCreditDeliveries([
		{ fid: '2', bill_number: 'DO-2', bill_on: '2026-06-16' },
		{ fid: '1', bill_number: 'DO-1', bill_on: '2026-06-15' }
	]);
	const rId = testId<'credit_releases'>('cr1');
	const o1Id = testId<'orders'>('o1');
	const o2Id = testId<'orders'>('o2');
	const links = missingCreditReleaseLinks(
		[
			{
				id: rId,
				deliveries: [
					{
						fid: '1',
						bill_number: 'DO-1',
						bill_on: null,
						order: o1Id,
						order_number: 'SO-1',
						delivery: null,
						block_reasons: ['over_limit'],
						content_hash: docHash,
						status: 'blocked',
						released_by: null,
						released_at: null
					},
					{
						fid: '2',
						bill_number: 'DO-2',
						bill_on: null,
						order: o2Id,
						order_number: 'SO-2',
						delivery: null,
						block_reasons: ['over_limit'],
						content_hash: docHash,
						status: 'blocked',
						released_by: null,
						released_at: null
					},
					{
						fid: '3',
						bill_number: 'DO-3',
						bill_on: null,
						order: o2Id,
						order_number: 'SO-2',
						delivery: null,
						block_reasons: ['over_limit'],
						content_hash: docHash,
						status: 'blocked',
						released_by: null,
						released_at: null
					}
				]
			}
		],
		[{ release: rId, order: o1Id }]
	);
	return (
		hashes.get('f1') === docHash &&
		sum === '100.00' &&
		raised.raise_to === '150.00' &&
		(warn !== null) === (docHash === 'h1') &&
		sorted[0]?.fid === '1' &&
		formatBillNumbers(sorted, 1) === 'DO-1 (+1)' &&
		isAdvanceSettlement('款到发货') &&
		!isAdvanceSettlement('月结30天') &&
		links.length === 1 &&
		links[0]?.order === o2Id
	);
}
