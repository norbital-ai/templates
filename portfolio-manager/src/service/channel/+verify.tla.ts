// Direct-import formal verification of production Portfolio Manager delivery channel resolution (`./+service.ts`).
// Proves every resolution arm matches deployment/connection state and never selects an undeployed or disconnected channel.
import { resolveDeliveryChannel, summarizeDeliveryResolution } from './+service.ts';

type Sel = 'none' | 'c1' | 'missing';

let c1Deployed = false;
let c1Connected = false;
let c2Ready = false;
let selected: Sel = 'none';

export function configureChannels(d1: boolean, conn1: boolean, ready2: boolean, sel: Sel) {
	c1Deployed = d1;
	c1Connected = conn1;
	c2Ready = ready2;
	selected = sel;
}

/** Delivery resolution never marks an undeployed or disconnected channel as ready or auto-selected. */
export function channelResolutionSound() {
	const envoys = [{ id: 'e1', name: 'Desk' }] as const;
	const bindings = [
		...(c1Deployed ? [{ envoy: 'e1', integration: 'c1' }] : []),
		...(c2Ready ? [{ envoy: 'e1', integration: 'c2' }] : [])
	];
	const integrations = [
		{
			id: 'c1',
			name: 'WhatsApp',
			integration: 'whatsapp' as const,
			state: c1Connected ? ('connected' as const) : ('unpaired' as const)
		},
		...(c2Ready
			? [
					{
						id: 'c2',
						name: 'Telegram',
						integration: 'telegram' as const,
						state: 'connected' as const
					}
				]
			: [])
	];

	const { resolution } = resolveDeliveryChannel({
		envoys,
		bindings,
		integrations,
		selectedId: selected === 'none' ? null : selected
	});

	const plan = summarizeDeliveryResolution(resolution, 2);
	const emptyPlan = summarizeDeliveryResolution(resolution, 0);
	if (emptyPlan.logLine !== null || emptyPlan.warning !== null) return false;
	const expectsVia = resolution.kind === 'selected_ready' || resolution.kind === 'auto_single';
	if ((plan.via.length === 1) !== expectsVia) return false;
	if (expectsVia && plan.warning !== null) return false;
	if (resolution.kind === 'no_envoy' && plan.warning !== null) return false;
	if (!expectsVia && resolution.kind !== 'no_envoy' && plan.warning === null) return false;

	if (selected === 'missing')
		return resolution.kind === 'selected_unpaired' && resolution.channel === null;
	if (selected === 'c1') {
		if (!c1Deployed) return resolution.kind === 'selected_not_deployed';
		if (!c1Connected) return resolution.kind === 'selected_unpaired';
		return (
			resolution.kind === 'selected_ready' &&
			resolution.channel.deployed &&
			resolution.channel.connected
		);
	}
	const readyCount = (c1Deployed && c1Connected ? 1 : 0) + (c2Ready ? 1 : 0);
	if (readyCount === 1)
		return (
			resolution.kind === 'auto_single' &&
			resolution.channel.deployed &&
			resolution.channel.connected
		);
	if (readyCount > 1)
		return resolution.kind === 'multiple_connected' && resolution.count === readyCount;
	if (c1Deployed) return resolution.kind === 'unpaired_envoy';
	return resolution.kind === 'no_envoy';
}
