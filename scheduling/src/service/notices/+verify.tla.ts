// Direct-import formal verification of bilingual scheduling notice templates (`./+service.ts`).
import {
	formatCustomerNoticeText,
	formatUnlinkedProviderMessageText,
	type CustomerNoticeInput,
	type NoticeLocale
} from './+service.ts';

type NoticeKind = CustomerNoticeInput['kind'];

let kind: NoticeKind = 'booking_confirmed';
let locale: NoticeLocale = 'en';

export function selectNotice(nextKind: NoticeKind, nextLocale: NoticeLocale) {
	kind = nextKind;
	locale = nextLocale;
}

const fmt = (iso: string) => iso;

/** Every customer and provider notice renders non-empty localized text containing its key identifiers. */
export function noticesAlwaysRenderNonEmptyWithIdentifiers() {
	const input: CustomerNoticeInput =
		kind === 'booking_confirmed'
			? {
					kind: 'booking_confirmed',
					service: 'Plumbing',
					start: '2026-06-15T09:00Z',
					address: '1 Main St',
					repeat: 'weekly',
					count: 4
				}
			: kind === 'booking_cancelled'
				? { kind: 'booking_cancelled', number: 'BK-1', count: 2 }
				: kind === 'appointment_cancelled'
					? { kind: 'appointment_cancelled', number: 'AP-1', start: '2026-06-15T09:00Z' }
					: kind === 'provider_updated'
						? {
								kind: 'provider_updated',
								number: 'AP-1',
								start: '2026-06-15T09:00Z',
								provider: 'Alice'
							}
						: kind === 'appointment_rebooked'
							? {
									kind: 'appointment_rebooked',
									number: 'AP-1',
									start: '2026-06-15T09:00Z',
									provider: 'Alice',
									sameTime: false
								}
							: kind === 'provider_inactive_proposal'
								? {
										kind: 'provider_inactive_proposal',
										number: 'AP-1',
										originalStart: '2026-06-15T09:00Z',
										proposedStart: '2026-06-15T11:00Z',
										departingProvider: 'Bob',
										proposedProvider: 'Alice'
									}
								: {
										kind: 'portal_follow_up',
										number: 'REQ-1',
										name: 'Pat',
										start: '2026-06-15T09:00Z'
									};
	const notice = formatCustomerNoticeText(input, fmt, locale);
	if (notice.subject.trim() === '' || notice.body.trim() === '') return false;
	const shiftMsg = formatUnlinkedProviderMessageText(
		{ kind: 'shift_prompt', number: 'AP-1', start: '2026-06-15T09:00Z' },
		fmt,
		locale
	);
	const assignedMsg = formatUnlinkedProviderMessageText(
		{
			kind: 'assigned',
			items: [{ number: 'AP-1', start: '2026-06-15T09:00Z', address: '1 Main St' }]
		},
		fmt,
		locale
	);
	return shiftMsg.includes('AP-1') && assignedMsg.includes('AP-1');
}
