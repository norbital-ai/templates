type DeliveryStatus = 'pending' | 'en_route' | 'arrived' | 'delivered' | 'partial' | 'failed';
type PodVerificationStatus =
	'pending' | 'verified' | 'off_site' | 'unsigned' | 'quantity_mismatch' | 'duplicate_photo';

type PodReceiptData = {
	readonly locale?: string | undefined;
	readonly timeZone?: string | undefined;
	readonly delivery_number: string;
	readonly do_reference?: string | null;
	readonly tracking_token: string | null;
	readonly consignee_name: string;
	readonly consignee_phone?: string | null;
	readonly address: string;
	readonly cargo_summary?: string | null;
	readonly ordered_qty: string;
	readonly delivered_qty?: string | null;
	readonly status: DeliveryStatus;
	readonly recipient_name?: string | null;
	readonly pod_signed: boolean;
	readonly pod_captured_at?: string | null;
	readonly pod_distance_m?: number | null;
	readonly pod_verification_status: PodVerificationStatus;
	readonly route_number?: string | null;
	readonly vehicle_reg?: string | null;
	readonly driver_name?: string | null;
	readonly notes?: string | null;
};

const STATUS_ZH: Readonly<Record<DeliveryStatus, string>> = {
	pending: '待配送',
	en_route: '配送中',
	arrived: '已到场',
	delivered: '已签收',
	partial: '部分签收',
	failed: '配送失败'
};

const VERIFICATION_ZH: Readonly<Record<PodVerificationStatus, string>> = {
	pending: '待核验',
	verified: '已核验通过',
	off_site: '偏离现场 (>300 m)',
	unsigned: '未签字/缺姓名',
	quantity_mismatch: '数量不符',
	duplicate_photo: '重复照片风险'
};

const DATE_TIME_FORMATTERS = new Map<string, Intl.DateTimeFormat>();

const dateTimeFormat = (locale: string, timeZone: string) => {
	const key = `${locale}|${timeZone}`;
	let cached = DATE_TIME_FORMATTERS.get(key);
	if (cached === undefined) {
		cached = new Intl.DateTimeFormat(locale, {
			dateStyle: 'medium',
			timeStyle: 'short',
			timeZone
		});
		DATE_TIME_FORMATTERS.set(key, cached);
	}
	return cached;
};

function formatTimestamp(raw: string | null | undefined, locale: string, timeZone: string): string {
	if (!raw || raw.trim() === '') return '—';
	const ms = Date.parse(raw);
	if (!Number.isFinite(ms)) return raw;
	return dateTimeFormat(locale, timeZone).format(ms);
}

function escapeHtml(raw: string): string {
	return raw
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;');
}

export function buildPodReceiptHtml(data: PodReceiptData): string {
	const zh = data.locale?.toLowerCase().startsWith('zh') ?? false;
	const fmtLocale = zh ? 'zh-CN' : (data.locale ?? 'en-SG');
	const fmtZone = data.timeZone ?? 'Asia/Singapore';
	const capturedLabel = formatTimestamp(data.pod_captured_at, fmtLocale, fmtZone);
	const row = (label: string, value: string | null | undefined) =>
		`<tr><td style="padding:6px 10px;border:1px solid #d4d4d8;color:#52525b;width:32%;font-weight:600">${escapeHtml(label)}</td><td style="padding:6px 10px;border:1px solid #d4d4d8;color:#18181b">${escapeHtml(value && value.trim() !== '' ? value : '—')}</td></tr>`;

	const badgeBg =
		data.pod_verification_status === 'verified'
			? '#dcfce7;color:#166534'
			: data.pod_verification_status === 'pending'
				? '#f4f4f5;color:#3f3f46'
				: '#fef3c7;color:#92400e';

	const badgeText = zh
		? VERIFICATION_ZH[data.pod_verification_status]
		: data.pod_verification_status.replaceAll('_', ' ');
	const statusText = zh ? STATUS_ZH[data.status] : data.status.replaceAll('_', ' ');

	return `<!doctype html>
<html lang="${zh ? 'zh-CN' : 'en'}">
<head><meta charset="utf-8"><title>${escapeHtml(data.delivery_number)} - ${zh ? '电子签收单 (POD)' : 'POD'}</title></head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei','Segoe UI',sans-serif;margin:0;padding:32px;color:#18181b;font-size:13px;line-height:1.5">
	<div style="display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #18181b;padding-bottom:14px;margin-bottom:20px">
		<div>
			<div style="font-size:20px;font-weight:700;letter-spacing:-0.02em">${zh ? '电子签收单 (POD)' : 'PROOF OF DELIVERY RECEIPT'}</div>
			<div style="color:#52525b;margin-top:2px">${zh ? '配送单号：' : 'Delivery No: '}<strong>${escapeHtml(data.delivery_number)}</strong>${data.do_reference ? ` · ${zh ? '送货单号 (DO)：' : 'DO Ref: '}<strong>${escapeHtml(data.do_reference)}</strong>` : ''}</div>
		</div>
		<div style="text-align:right">
			<span style="display:inline-block;padding:4px 10px;border-radius:4px;font-size:11px;font-weight:700;${zh ? '' : 'text-transform:uppercase;'}background:${badgeBg}">${escapeHtml(badgeText)}</span>
			<div style="color:#71717a;font-size:11px;margin-top:4px">${zh ? '追踪码：' : 'Tracking: '}${escapeHtml(data.tracking_token && data.tracking_token.trim() !== '' ? data.tracking_token : '—')}</div>
		</div>
	</div>

	<h3 style="margin:0 0 8px;font-size:13px;${zh ? '' : 'text-transform:uppercase;letter-spacing:0.04em;'}color:#52525b">${zh ? '收货方与卸货点' : 'Consignee &amp; Drop-off'}</h3>
	<table style="width:100%;border-collapse:collapse;margin-bottom:18px">
		${row(zh ? '收货方' : 'Consignee', data.consignee_name)}
		${row(zh ? '联系电话' : 'Contact Phone', data.consignee_phone)}
		${row(zh ? '配送地址' : 'Delivery Address', data.address)}
		${row(zh ? '货物摘要' : 'Cargo Summary', data.cargo_summary)}
		${row(zh ? '应送 / 实收数量' : 'Ordered / Delivered Qty', `${data.ordered_qty} / ${data.delivered_qty ?? '—'}`)}
	</table>

	<h3 style="margin:0 0 8px;font-size:13px;${zh ? '' : 'text-transform:uppercase;letter-spacing:0.04em;'}color:#52525b">${zh ? '调度与承运信息' : 'Dispatch &amp; Carrier'}</h3>
	<table style="width:100%;border-collapse:collapse;margin-bottom:18px">
		${row(zh ? '所属路线' : 'Route', data.route_number)}
		${row(zh ? '承运车牌' : 'Vehicle Plate', data.vehicle_reg)}
		${row(zh ? '驾驶员' : 'Driver', data.driver_name)}
		${row(zh ? '配送状态' : 'Delivery Status', statusText)}
	</table>

	<h3 style="margin:0 0 8px;font-size:13px;${zh ? '' : 'text-transform:uppercase;letter-spacing:0.04em;'}color:#52525b">${zh ? '签收确认与核验' : 'Recipient Sign-off &amp; Verification'}</h3>
	<table style="width:100%;border-collapse:collapse;margin-bottom:18px">
		${row(zh ? '签收人' : 'Received By', data.recipient_name)}
		${row(zh ? '已签字确认' : 'Signed', data.pod_signed ? (zh ? '是' : 'Yes') : zh ? '否' : 'No')}
		${row(zh ? '签收时间' : 'Captured At', capturedLabel)}
		${row(zh ? '签收 GPS 距离偏差' : 'GPS Distance to Drop-off', data.pod_distance_m != null ? `${data.pod_distance_m} m` : '—')}
		${row(zh ? '备注' : 'Notes', data.notes)}
	</table>
</body>
</html>`;
}
