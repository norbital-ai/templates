// Pure zero-runtime-dep bilingual customer and unlinked-provider scheduling notice templates.
import type { REPEATS } from '../matching/+service.ts';

export type NoticeLocale = 'en' | 'zh';
type Repeat = (typeof REPEATS)[number];

const REPEAT_WORD: { readonly [L in NoticeLocale]: { readonly [R in Repeat]: string } } = {
	en: { once: 'once', weekly: 'weekly', fortnightly: 'fortnightly', monthly: 'monthly' },
	zh: { once: '单次', weekly: '每周', fortnightly: '每两周', monthly: '每月' }
};

export type CustomerNoticeInput =
	| {
			readonly kind: 'booking_confirmed';
			readonly service: string;
			readonly start: string;
			readonly address: string;
			readonly repeat: Repeat;
			readonly count: number;
	  }
	| {
			readonly kind: 'booking_cancelled';
			readonly number: string;
			readonly count: number;
	  }
	| {
			readonly kind: 'appointment_cancelled';
			readonly number: string;
			readonly start: string;
	  }
	| {
			readonly kind: 'provider_updated';
			readonly number: string;
			readonly start: string;
			readonly provider: string | null;
	  }
	| {
			readonly kind: 'appointment_rebooked';
			readonly number: string;
			readonly start: string;
			readonly provider: string;
			readonly sameTime: boolean;
	  }
	| {
			readonly kind: 'provider_inactive_proposal';
			readonly number: string;
			readonly originalStart: string;
			readonly proposedStart: string;
			readonly departingProvider: string;
			readonly proposedProvider: string | null;
	  }
	| {
			readonly kind: 'portal_follow_up';
			readonly number: string;
			readonly name: string;
			readonly start: string;
	  };

export type UnlinkedProviderMessageInput =
	| {
			readonly kind: 'assigned';
			readonly items: readonly {
				readonly number: string;
				readonly start: string;
				readonly address: string;
			}[];
	  }
	| {
			readonly kind: 'shift_prompt';
			readonly number: string;
			readonly start: string;
	  };

export function formatCustomerNoticeText(
	input: CustomerNoticeInput,
	formatAt: (iso: string) => string,
	locale: NoticeLocale = 'en'
): { readonly subject: string; readonly body: string } {
	switch (input.kind) {
		case 'booking_confirmed': {
			const when = formatAt(input.start);
			if (locale === 'zh') {
				const series =
					input.repeat === 'once'
						? ''
						: `（${REPEAT_WORD.zh[input.repeat]}，共安排 ${input.count} 次服务）`;
				return {
					subject: `预约已确认：${input.service}，${when}`,
					body: `您的${input.service}已预约在 ${when}${series}，服务地址：${input.address}。如有变动我们会及时通知您。`
				};
			}
			const series =
				input.repeat === 'once'
					? ''
					: ` (${REPEAT_WORD.en[input.repeat]}, ${input.count} ${input.count === 1 ? 'appointment' : 'appointments'} scheduled ahead)`;
			return {
				subject: `Booking confirmed: ${input.service}, ${when}`,
				body: `Your ${input.service} is booked for ${when}${series} at ${input.address}. We will notify you if anything changes.`
			};
		}
		case 'booking_cancelled': {
			if (locale === 'zh') {
				const detail =
					input.count === 0
						? `您的预约 ${input.number} 已取消。`
						: `您的预约 ${input.number} 及名下 ${input.count} 次未开始的排程已取消。`;
				return { subject: `预约 ${input.number} 已取消`, body: detail };
			}
			const detail =
				input.count === 0
					? `Your booking ${input.number} has been cancelled.`
					: input.count === 1
						? `Your booking ${input.number} and its 1 upcoming appointment have been cancelled.`
						: `Your booking ${input.number} and its ${input.count} upcoming appointments have been cancelled.`;
			return { subject: `Booking ${input.number} cancelled`, body: detail };
		}
		case 'appointment_cancelled': {
			const when = formatAt(input.start);
			if (locale === 'zh')
				return {
					subject: `排程 ${input.number} 已取消`,
					body: `您原定于 ${when} 的服务排程已取消。`
				};
			return {
				subject: `Appointment ${input.number} cancelled`,
				body: `Your appointment on ${when} has been cancelled.`
			};
		}
		case 'provider_updated': {
			const when = formatAt(input.start);
			if (locale === 'zh') {
				const who = input.provider ?? '具备资质的服务人员';
				return {
					subject: `${when} 的服务人员已更新`,
					body: `您指定的服务人员无法承接 ${when} 的排程 ${input.number}，已改为由 ${who} 在同一时间上门服务。如需调整请直接回复本消息。`
				};
			}
			const who = input.provider ?? 'A qualified provider';
			return {
				subject: `Updated provider for your appointment on ${when}`,
				body: `Your requested provider is unavailable for appointment ${input.number} on ${when}. ${who} is scheduled at the same time instead. Reply to this message if you would like to adjust.`
			};
		}
		case 'appointment_rebooked': {
			const when = formatAt(input.start);
			if (locale === 'zh')
				return {
					subject: input.sameTime ? `${when} 的服务人员已更新` : `排程 ${input.number} 已改期`,
					body: `已为您安排 ${input.provider} 于 ${when} 执行排程 ${input.number}。如需调整时间请联系我们。`
				};
			return {
				subject: input.sameTime
					? `Updated provider for your appointment on ${when}`
					: `Appointment ${input.number} rescheduled`,
				body: `${input.provider} is scheduled for appointment ${input.number} on ${when}. Contact us if you need another time.`
			};
		}
		case 'provider_inactive_proposal': {
			const originalWhen = formatAt(input.originalStart);
			const proposedWhen = formatAt(input.proposedStart);
			if (locale === 'zh') {
				const who = input.proposedProvider ?? '替补服务人员';
				return {
					subject: `${originalWhen} 预约的替补方案建议`,
					body: `${input.departingProvider} 将不再提供服务。针对排程 ${input.number}，我们建议改由 ${who} 于 ${proposedWhen} 上门服务。请回复确认或提出其他时间。`
				};
			}
			const who = input.proposedProvider ?? 'a replacement provider';
			return {
				subject: `Proposed update for your appointment on ${originalWhen}`,
				body: `${input.departingProvider} is no longer available. For appointment ${input.number} we propose ${who} on ${proposedWhen}. Reply to confirm or request another time.`
			};
		}
		case 'portal_follow_up': {
			const when = formatAt(input.start);
			if (locale === 'zh')
				return {
					subject: `已收到您的预约申请 ${input.number}`,
					body: `${input.name} 您好，${when} 暂无空闲的服务人员，我们的排程团队将尽快联系您并提供最近可预约时间。`
				};
			return {
				subject: `We received your booking request ${input.number}`,
				body: `Thank you, ${input.name}. No provider is available at ${when}, so our scheduling team will reach out shortly with the nearest open times.`
			};
		}
	}
}

export function formatUnlinkedProviderMessageText(
	input: UnlinkedProviderMessageInput,
	formatAt: (iso: string) => string,
	locale: NoticeLocale = 'en'
): string {
	if (input.kind === 'shift_prompt') {
		const when = formatAt(input.start);
		return locale === 'zh'
			? `您今日的首个预约 ${input.number} 将于 ${when} 开始。请打开“今日行程”确认出勤或申报无法出勤。`
			: `Your first appointment today, ${input.number}, starts at ${when}. Open My Day to confirm your shift or report unavailability.`;
	}
	const lines = input.items.map((a) => `• ${a.number}: ${formatAt(a.start)}, ${a.address}`);
	if (locale === 'zh') return `新指派的预约：\n${lines.join('\n')}`;
	const heading = lines.length === 1 ? 'New appointment assigned:' : 'New appointments assigned:';
	return `${heading}\n${lines.join('\n')}`;
}
