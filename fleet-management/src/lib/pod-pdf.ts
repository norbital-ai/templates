import type { PageContext } from '@norbital-ai/fuselage/page';
import { Effect } from 'effect';

export type PodReceiptData = {
	readonly delivery_number: string;
	readonly do_reference?: string | null;
	readonly tracking_token: string;
	readonly consignee_name: string;
	readonly consignee_phone?: string | null;
	readonly address: string;
	readonly cargo_summary?: string | null;
	readonly ordered_qty: string;
	readonly delivered_qty?: string | null;
	readonly status: string;
	readonly recipient_name?: string | null;
	readonly pod_signed: boolean;
	readonly pod_captured_at?: string | null;
	readonly pod_distance_m?: number | null;
	readonly pod_verification_status: string;
	readonly route_number?: string | null;
	readonly vehicle_reg?: string | null;
	readonly driver_name?: string | null;
	readonly notes?: string | null;
};

function escapeHtml(raw: string): string {
	return raw
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;');
}

/** Builds clean printable A4 HTML for a signed Delivery Order / Proof of Delivery receipt. */
export function buildPodReceiptHtml(data: PodReceiptData): string {
	const row = (label: string, value: string | null | undefined) =>
		`<tr><td style="padding:6px 10px;border:1px solid #d4d4d8;color:#52525b;width:32%;font-weight:600">${escapeHtml(label)}</td><td style="padding:6px 10px;border:1px solid #d4d4d8;color:#18181b">${escapeHtml(value && value.trim() !== '' ? value : '—')}</td></tr>`;

	const badgeBg =
		data.pod_verification_status === 'verified'
			? '#dcfce7;color:#166534'
			: data.pod_verification_status === 'pending'
				? '#f4f4f5;color:#3f3f46'
				: '#fef3c7;color:#92400e';

	return `<!doctype html>
<html>
<head><meta charset="utf-8"><title>${escapeHtml(data.delivery_number)} — POD</title></head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;margin:0;padding:32px;color:#18181b;font-size:13px;line-height:1.5">
	<div style="display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #18181b;padding-bottom:14px;margin-bottom:20px">
		<div>
			<div style="font-size:20px;font-weight:700;letter-spacing:-0.02em">PROOF OF DELIVERY RECEIPT</div>
			<div style="color:#52525b;margin-top:2px">Delivery No: <strong>${escapeHtml(data.delivery_number)}</strong>${data.do_reference ? ` · DO Ref: <strong>${escapeHtml(data.do_reference)}</strong>` : ''}</div>
		</div>
		<div style="text-align:right">
			<span style="display:inline-block;padding:4px 10px;border-radius:4px;font-size:11px;font-weight:700;text-transform:uppercase;background:${badgeBg}">${escapeHtml(data.pod_verification_status.replaceAll('_', ' '))}</span>
			<div style="color:#71717a;font-size:11px;margin-top:4px">Tracking: ${escapeHtml(data.tracking_token)}</div>
		</div>
	</div>

	<h3 style="margin:0 0 8px;font-size:13px;text-transform:uppercase;letter-spacing:0.04em;color:#52525b">Consignee &amp; Drop-off</h3>
	<table style="width:100%;border-collapse:collapse;margin-bottom:18px">
		${row('Consignee', data.consignee_name)}
		${row('Contact Phone', data.consignee_phone)}
		${row('Delivery Address', data.address)}
		${row('Cargo Summary', data.cargo_summary)}
		${row('Ordered / Delivered Qty', `${data.ordered_qty} / ${data.delivered_qty ?? '—'}`)}
	</table>

	<h3 style="margin:0 0 8px;font-size:13px;text-transform:uppercase;letter-spacing:0.04em;color:#52525b">Dispatch &amp; Carrier</h3>
	<table style="width:100%;border-collapse:collapse;margin-bottom:18px">
		${row('Route', data.route_number)}
		${row('Vehicle Plate', data.vehicle_reg)}
		${row('Driver', data.driver_name)}
		${row('Delivery Status', data.status.replaceAll('_', ' '))}
	</table>

	<h3 style="margin:0 0 8px;font-size:13px;text-transform:uppercase;letter-spacing:0.04em;color:#52525b">Recipient Sign-off &amp; Verification</h3>
	<table style="width:100%;border-collapse:collapse;margin-bottom:18px">
		${row('Received By', data.recipient_name)}
		${row('Signed', data.pod_signed ? 'Yes' : 'No')}
		${row('Captured At (UTC)', data.pod_captured_at)}
		${row('GPS Distance to Drop-off', data.pod_distance_m != null ? `${data.pod_distance_m} m` : '—')}
		${row('Notes', data.notes)}
	</table>
</body>
</html>`;
}

/** Renders an A4 PDF byte buffer for a Proof of Delivery receipt via Fuselage's native `preview_pdf`. */
export const renderPodReceiptPdf = (ctx: PageContext, data: PodReceiptData) =>
	ctx
		.preview_pdf({ html: buildPodReceiptHtml(data) }, { page: 'A4' })
		.pipe(Effect.map((bytes) => new Uint8Array(bytes)));
