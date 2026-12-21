import { messages } from '@norbital-ai/fuselage';

export default messages({
	'app.configuration.ratings': 'Customer ratings',
	'app.configuration.share_help':
		'Only on active workdays during provider hours in the workspace time zone. Time off pauses sharing.',
	'app.configuration.rating_help':
		'Show the latest eligible visit on the verified customer’s Appointments page.',
	'app.configuration.google_help':
		'Optional Google Business Profile review link. Customers can open it regardless of their score.',
	'models.scheduling_settings.fields.share_location': 'Share GPS during work hours',
	'models.scheduling_settings.fields.rating_prompt': 'Ask for ratings',
	'models.scheduling_settings.fields.rating_prompt.off': 'Off',
	'models.scheduling_settings.fields.rating_prompt.top': 'Top of Appointments',
	'models.scheduling_settings.fields.rating_prompt.history': 'In completed visits',
	'models.scheduling_settings.fields.rating_delay_hours': 'Hours after completion',
	'models.scheduling_settings.fields.google_review_url': 'Google review link',
	'models.appointments.fields.rating': 'Customer rating (1–5)',
	'errors.google_review_url':
		'Enter a Google review link from g.page, maps.app.goo.gl or search.google.com.',
	'errors.rating_unavailable': 'This visit is not open for ratings.',
	'app.portal.rate': 'How was your visit? Choose 1 for poor or 5 for excellent.',
	'app.portal.score': '{score} out of 5',
	'app.portal.rated': 'Thank you. You rated this visit {score} out of 5.',
	'app.portal.submit_rating': 'Submit rating',
	'app.portal.google_review': 'Review on Google',
	'app.provider.location_error':
		'Location unavailable. Enable location access in Settings, then return to My Day.',
	'app.provider.locating': 'Finding your location…',
	'app.provider.sharing_paused': 'Location sharing is paused.',

	// ── Apps & pages ──
	'app.scheduling.title': 'Scheduling',
	'app.scheduling.description':
		'Daily schedule, live map, exception recovery, bookings, and customers.',
	'app.scheduling.tab_schedule': 'Schedule',
	'app.scheduling.tab_bookings': 'Bookings',
	'app.scheduling.tab_customers': 'Customers',
	'app.scheduling.guide_day': 'The day shown',
	'app.scheduling.guide_board': 'Drag an appointment to another provider to reassign it',
	'app.scheduling.guide_new_booking': 'Book an appointment for a customer',
	'app.scheduling.guide_bookings': 'Every booking; open one for its appointments',
	'app.scheduling.guide_customers': 'Open a customer for their bookings and notices',
	'app.scheduling.guide_new_customer': 'Add a customer',
	'app.scheduling.guide_views':
		'The day by provider or as a list, who is on the road, and what needs a decision',

	'app.configuration.title': 'Configuration',
	'app.configuration.description': 'Service catalog, providers, and scheduling rules.',
	'app.configuration.tab_services': 'Services',
	'app.configuration.tab_providers': 'Providers',
	'app.configuration.tab_settings': 'Scheduling rules',
	'app.configuration.guide_services': 'What customers can book',
	'app.configuration.guide_new_service': 'Add a service',
	'app.configuration.guide_new_provider': 'Add a provider',
	'app.configuration.guide_providers': 'Who does the work: skills, hours and time off',
	'app.configuration.guide_rules':
		'Booking window, travel buffers, and the checks before each visit',
	'app.configuration.services_title': 'Services',
	'app.configuration.services_description':
		'Bookable services, required skills, durations, and pricing.',
	'app.configuration.settings_title': 'Scheduling rules',
	'app.configuration.settings_description':
		'Slot intervals, travel buffers, booking horizon, shift checks, and ETA thresholds.',
	'app.configuration.section_booking': 'Booking window and buffers',
	'app.configuration.section_eta': 'Live ETA monitoring',
	'app.configuration.section_shift': 'Pre-shift confirmation',
	'app.configuration.save': 'Save settings',
	'app.configuration.saved': 'Saved. Scheduling checks use the updated rules from their next run.',

	'app.provider.title': 'My Day',
	'app.provider.description':
		'Assigned daily route, shift check-ins, live GPS sharing, and job completion.',
	'app.provider.tab_today': 'Today',
	'app.provider.guide_day': 'The day shown',
	'app.provider.guide_shift': 'Confirm the day, or report that you cannot work it',
	'app.provider.guide_route': 'Your stops in order: directions, then start and complete each one',
	'app.provider.today_title': 'Today',
	'app.provider.today_description':
		'Your scheduled appointments, travel estimates, and shift check-in.',
	'app.provider.greeting': 'Hi, {name}',
	'app.provider.date': 'Schedule date',
	'app.provider.sharing_on': 'Sharing live location with dispatch.',
	'app.provider.not_a_provider': 'Your account is not linked to an active provider profile.',
	'app.provider.away_today':
		'You are marked off today. Operations is arranging replacement coverage for your appointments.',
	'app.provider.declined':
		'Unavailable status recorded. Operations is arranging replacement coverage for today.',
	'app.provider.day_confirmed': 'Shift confirmed for today.',
	'app.provider.confirm_title': 'Confirm your shift',
	'app.provider.confirm_body':
		'Your first appointment starts at {time}. Confirm you are available.',
	'app.provider.confirm_shift': 'Confirm shift',
	'app.provider.decline_shift': 'Report unavailable',
	'app.provider.route_title': 'Daily route',
	'app.provider.route_start': 'Open route in Maps',
	'app.provider.route_description':
		'Appointments in chronological order with estimated drive time between stops.',
	'app.provider.route_empty': 'No appointments scheduled for this date.',
	'app.provider.timeline_drive': '~{minutes} min drive',
	'app.provider.timeline_spare': '{minutes} min buffer',
	'app.provider.minutes_away': '{minutes} min away',
	'app.provider.directions': 'Directions',
	'app.provider.call_customer': 'Call customer',
	'app.provider.start': 'Start appointment',
	'app.provider.complete': 'Complete appointment',
	'app.provider.complete_title': 'Complete appointment',
	'app.provider.notes': 'Completion notes',
	'app.provider.notes_hint': 'Optional notes about the completed job.',
	'app.provider.mark_complete': 'Mark completed',

	'app.portal.title': 'Booking portal',
	'app.portal.description': 'Verify your mobile number to book a service or view appointments.',
	'app.portal.tab_book': 'Book online',
	'app.portal.tab_appointments': 'My appointments',
	'app.portal.step_details': 'Details',
	'app.portal.step_time': 'Time',
	'app.portal.step_done': 'Confirmed',
	'app.portal.verified': 'Verified',
	'app.portal.browse_services': 'Available services',
	'app.portal.open_slots_next': '{count} open times · next on {day}',
	'app.portal.verify_to_book':
		'Verify your mobile number to select an exact time and confirm your booking.',
	'app.portal.verify_to_see': 'Verify your mobile number to view your scheduled appointments.',
	'app.portal.service': 'Service',
	'app.portal.repeat': 'Frequency',
	'app.portal.address': 'Service address',
	'app.portal.name': 'Your name',
	'app.portal.notes': 'Special instructions',
	'app.portal.no_notes': 'None',
	'app.portal.choose_time': 'Check available times',
	'app.portal.no_times': 'No open times are available for this selection.',
	'app.portal.morning': 'Morning',
	'app.portal.afternoon': 'Afternoon',
	'app.portal.evening': 'Evening',
	'app.portal.starts_count': '{count} open',
	'app.portal.your_appointment': 'Selected appointment',
	'app.portal.confirm': 'Confirm booking',
	'app.portal.back': 'Back to details',
	'app.portal.confirming': 'Confirming your booking…',
	'app.portal.booked_title': 'Booking confirmed',
	'app.portal.booked_body': 'Your appointment is scheduled and a confirmation has been sent.',
	'app.portal.follow_up_title': 'Request received',
	'app.portal.follow_up_body':
		'That exact slot just filled. Our scheduling team will contact you with the nearest open times.',
	'app.portal.row_service': 'Service',
	'app.portal.row_when': 'Date & time',
	'app.portal.row_repeat': 'Frequency',
	'app.portal.row_where': 'Address',
	'app.portal.row_provider': 'Provider',
	'app.portal.row_reference': 'Reference',
	'app.portal.add_to_calendar': 'Add to calendar (.ics)',
	'app.portal.my_bookings': 'View my appointments',
	'app.portal.another': 'Book another service',
	'app.portal.appointments_upcoming': 'Upcoming appointments',
	'app.portal.appointments_nothing_upcoming':
		'No upcoming appointments. Use the booking page to schedule one.',
	'app.portal.appointments_on_the_way': 'About {minutes} min away',
	'app.portal.appointments_provider': 'Assigned to {name}',
	'app.portal.appointments_provider_pending': 'Assigning a qualified provider',
	'app.portal.appointments_completed': 'Completed',
	'app.portal.appointments_messages': 'Messages',

	// ── Schedule, bookings, customers, providers pages ──
	'app.schedule.board_title': 'Schedule',
	'app.schedule.board_description':
		'The day by provider, who is on the road, and what needs a decision.',
	'app.schedule.date': 'Schedule date',
	'app.schedule.live_map': 'Live map',
	'app.schedule.new_booking': 'New booking',
	'app.schedule.by_provider': 'By provider',
	'app.schedule.list': 'List',
	'app.schedule.unassigned': 'Unassigned',
	'app.schedule.auto_reassign': 'Recommend replacement',
	'app.schedule.auto_reassign_description':
		'Rank who could take the selected appointments; nothing changes until approved.',
	'app.schedule.accept_proposal': 'Approve replacement',
	'app.schedule.accept_proposal_description':
		'Assign the proposed provider on each selected appointment and tell the customer.',
	'app.schedule.cancel_appointment': 'Cancel appointment',
	'app.schedule.cancel_appointment_description':
		'Cancel the selected appointments and tell their customers.',
	'app.schedule.cancel_appointment_confirm':
		'Cancel and tell the customer? Cancellations inside the free-change window are marked late.',
	'app.schedule.bookings_title': 'Bookings',
	'app.schedule.bookings_description':
		'Active bookings and portal requests requiring scheduling follow-up.',
	'app.schedule.all_bookings': 'All bookings',
	'app.schedule.portal_requests': 'Portal requests',
	'app.schedule.cancel_booking': 'Cancel booking',
	'app.schedule.cancel_booking_description':
		'Cancel the selected bookings with every upcoming appointment.',
	'app.schedule.cancel_booking_confirm':
		'Cancel with every upcoming appointment, and tell the customer?',
	'app.schedule.step_where': 'Customer and service',
	'app.schedule.step_preference': 'Provider assignment',
	'app.schedule.no_preference': 'Auto-assign best match',
	'app.schedule.has_preference': 'Preferred providers',
	'app.schedule.preferred_providers': 'Preferred providers',
	'app.schedule.step_repeat': 'Recurrence',
	'app.booking.choose_again':
		'That time is no longer available. Choose another time. Your other details are still here.',
	'app.schedule.not_free': 'No qualified provider is free in this date window.',
	'app.schedule.book': 'Create booking',
	'app.schedule.needs_attention': 'Needs attention',
	'app.schedule.open_shift_checks': 'Shift checks',
	'app.schedule.all_clear': 'All clear: no appointments need attention right now.',
	'app.schedule.no_open_shift_checks': 'No pending shift confirmations.',
	'app.schedule.mark_shift_confirmed': 'Mark confirmed',
	'app.schedule.mark_shift_confirmed_description':
		'Record that the provider confirmed their day, so the check does not lapse.',
	'app.schedule.convert_request': 'Book requested time',
	'app.schedule.convert_request_description':
		'Book each selected request at the time asked for, where a provider is now free.',
	'app.schedule.book_alternate_time': 'Book another time',
	'app.schedule.dismiss_request': 'Dismiss request',
	'app.schedule.dismiss_request_description': 'Close the selected requests without booking.',
	'app.schedule.dismiss_request_confirm': 'Close without booking? The customer is not told.',
	'app.schedule.under_way': 'Active and starting soon',
	'app.schedule.provider_positions': 'Provider positions',
	'app.schedule.nothing_under_way': 'No appointments in progress or starting within four hours.',
	'app.schedule.open': 'Open',
	'app.schedule.show_all': 'Show all',

	'app.customers.title': 'Customers',
	'app.customers.description':
		'Customer directory, default service addresses, booking history, and notices.',
	'app.customers.tab_profiles': 'Customers',
	'app.customers.upcoming': 'Upcoming',
	'app.customers.past_appointments': 'Past appointments',
	'app.customers.bookings': 'Bookings',
	'app.customers.notices': 'Notices',
	'app.customers.history_summary': '{completed} completed · {cancelled} cancelled',
	'app.customers.history_empty': 'No completed or cancelled appointments yet.',
	'app.customers.erase': 'Erase personal data',
	'app.customers.erase_title': 'Erase this customer’s personal data?',
	'app.customers.erase_body':
		'Their name, number, email, address, location and notes, and the same details on their notices and portal requests, are overwritten and removed from history. Bookings and appointments stay. This cannot be undone.',

	'app.providers.title': 'Providers',
	'app.providers.description':
		'Service providers, skills, working schedules, time off, and assignments.',
	'app.providers.tab_profiles': 'Providers',
	'app.providers.appointments': 'Appointments',
	'app.providers.time_off': 'Time off',
	'app.providers.deactivate': 'Deactivate',
	'app.providers.deactivate_confirm':
		'Mark this provider inactive after today and propose replacements for later appointments?',

	// ── Booking & recovery components ──
	'app.booking.provider': 'Preferred provider',
	'app.booking.add_provider': 'Add preferred provider',
	'app.booking.remove_provider': 'Remove {name}',
	'app.booking.no_preference': 'No preference',
	'app.booking.options': 'Booking options',
	'app.booking.available_start': 'Available start times',
	'app.booking.dates_from': 'Show dates from',
	'app.booking.select_service': 'Choose a service',
	'app.booking.duration': '{minutes} minutes',
	'app.booking.skill_mismatch':
		'This provider is not qualified for the selected service. Choose another provider or service.',
	'app.booking.travel_estimated':
		'Travel times are estimated. Availability is rechecked when you confirm.',

	'app.recovery.title': 'Recovery',
	'app.recovery.absent': '{name} is unavailable for this appointment.',
	'app.recovery.from': 'Search dates from',
	'app.recovery.date_change': 'Changing the time notifies the customer automatically.',
	'app.recovery.recommended': 'Recommended provider',
	'app.recovery.metrics': 'Added drive: {drive} min · Scheduled this week: {hours} h',
	'app.recovery.planning': 'Availability and travel buffers are rechecked before saving.',
	'app.recovery.approve': 'Assign {name}',
	'app.recovery.no_match': 'No qualified provider is available for this time.',
	'app.recovery.refresh': 'Refresh recommendation',
	'app.recovery.other_time': 'Choose another time',
	'app.recovery.report_absence': 'Mark provider unavailable',
	'app.recovery.report_absence_description':
		'Log the provider off for that day and propose replacements for all their appointments.',
	'app.recovery.scope': 'Rebooking updates only this appointment and notifies the customer.',
	'app.recovery.before_start': 'Starts in {time}',
	'app.recovery.overdue': 'Started {time} ago',

	// ── Sections, summaries, shared controls ──
	'section.pricing_duration': 'Duration and pricing',
	'section.availability': 'Working hours',
	'section.account_location': 'Account and location',
	'section.map': 'Map location',
	'section.attention': 'Attention and recovery',
	'section.checks': 'Shift and ETA checks',
	'section.completion': 'Completion',
	'section.delivery': 'Delivery trail',
	'section.where': 'Service location',
	'summary.pinned': 'Pinned',
	'summary.not_set': 'Not set',
	'summary.last_seen': 'Last seen {at}',
	'summary.no_location': 'No GPS fix yet',
	'summary.completed': 'Completed {at}',
	'summary.started': 'Started {at}',
	'summary.not_started': 'Not started',
	'summary.sent': 'Sent {at}',
	'summary.not_sent': 'Not sent',
	'component.customer': 'Customer',
	'component.service': 'Service',
	'component.loading': 'Loading…',
	'component.eta': 'ETA {minutes} min',
	'component.slot_interval_minutes': 'Slot interval (minutes)',
	'component.slot_interval_minutes_help':
		'Spacing between offered booking start times (e.g. 15, 30, or 60 minutes).',
	'component.buffer_minutes': 'Turnaround buffer (minutes)',
	'component.buffer_minutes_help':
		'Arrival and setup buffer added on top of driving time between appointments.',
	'component.booking_horizon_days': 'Booking horizon (days)',
	'component.booking_horizon_days_help':
		'How many days ahead open booking slots are published on the customer portal.',
	'component.eta_limit_minutes': 'ETA alert threshold (minutes)',
	'component.eta_limit_minutes_help':
		'Providers estimated further away than this are flagged for dispatch.',
	'component.eta_check_lead_minutes': 'ETA check lead time (minutes)',
	'component.eta_check_lead_minutes_help':
		'How early before an appointment live GPS ETA monitoring begins.',
	'component.shift_check_lead_minutes': 'Shift check lead time (minutes)',
	'component.shift_check_lead_minutes_help':
		'How early before a provider’s first appointment they are asked to confirm.',
	'component.shift_reply_minutes': 'Shift reply window (minutes)',
	'component.shift_reply_minutes_help':
		'Unanswered shift checks past this window trigger replacement recommendations.',
	'component.free_change_hours': 'Free-change window (hours)',
	'component.free_change_hours_help':
		'Cancellations inside this cutoff are marked late and routine reschedules are blocked.',

	// ── Models & fields ──
	'models.appointments.label': 'Appointments',
	'models.appointments.singular': 'Appointment',
	'models.appointments.fields.number': 'Number',
	'models.appointments.fields.booking': 'Booking',
	'models.appointments.fields.provider': 'Provider',
	'models.appointments.fields.unavailable_provider': 'Unavailable provider',
	'models.appointments.fields.proposed_provider': 'Proposed provider',
	'models.appointments.fields.slot': 'Time slot',
	'models.appointments.fields.address': 'Address',
	'models.appointments.fields.location': 'Coordinates',
	'models.appointments.fields.skill': 'Required skill',
	'models.appointments.fields.status': 'Status',
	'models.appointments.fields.status.scheduled': 'Scheduled',
	'models.appointments.fields.status.in_progress': 'In progress',
	'models.appointments.fields.status.completed': 'Completed',
	'models.appointments.fields.status.cancelled': 'Cancelled',
	'models.appointments.fields.shift_check': 'Shift check',
	'models.appointments.fields.shift_check.not_due': 'Not yet due',
	'models.appointments.fields.shift_check.asked': 'Asked',
	'models.appointments.fields.shift_check.confirmed': 'Confirmed',
	'models.appointments.fields.shift_check.no_response': 'No response',
	'models.appointments.fields.shift_check.declined': 'Declined',
	'models.appointments.fields.shift_asked_at': 'Shift check asked',
	'models.appointments.fields.eta_minutes': 'ETA (minutes)',
	'models.appointments.fields.eta_checked_at': 'ETA checked',
	'models.appointments.fields.attention': 'Attention',
	'models.appointments.fields.attention.none': 'OK',
	'models.appointments.fields.attention.unassigned': 'Unassigned',
	'models.appointments.fields.attention.eta_risk': 'ETA risk',
	'models.appointments.fields.attention.provider_inactive': 'Provider inactive',
	'models.appointments.fields.attention.awaiting_approval': 'Awaiting approval',
	'models.appointments.fields.proposed_slot': 'Proposed time',
	'models.appointments.fields.started_at': 'Started',
	'models.appointments.fields.completed_at': 'Completed',
	'models.appointments.fields.completion_notes': 'Completion notes',
	'models.appointments.fields.late_cancellation': 'Late cancellation',

	'models.availability_requests.label': 'Availability quotes',
	'models.availability_requests.singular': 'Availability quote',
	'models.availability_requests.fields.phone': 'Phone',
	'models.availability_requests.fields.address': 'Address',
	'models.availability_requests.fields.service': 'Service',
	'models.availability_requests.fields.provider': 'Provider',
	'models.availability_requests.fields.repeat': 'Recurrence',
	'models.availability_requests.fields.repeat.once': 'Once',
	'models.availability_requests.fields.repeat.weekly': 'Weekly',
	'models.availability_requests.fields.repeat.fortnightly': 'Fortnightly',
	'models.availability_requests.fields.repeat.monthly': 'Monthly',
	'models.availability_requests.fields.location': 'Location',

	'models.booking_providers.label': 'Preferred providers',
	'models.booking_providers.singular': 'Preferred provider',
	'models.booking_providers.fields.booking': 'Booking',
	'models.booking_providers.fields.provider': 'Provider',
	'models.booking_providers.fields.rank': 'Priority',

	'models.booking_requests.label': 'Portal requests',
	'models.booking_requests.singular': 'Portal request',
	'models.booking_requests.fields.number': 'Number',
	'models.booking_requests.fields.name': 'Customer name',
	'models.booking_requests.fields.phone': 'Phone',
	'models.booking_requests.fields.email': 'Email',
	'models.booking_requests.fields.address': 'Address',
	'models.booking_requests.fields.service': 'Service',
	'models.booking_requests.fields.start': 'Requested time',
	'models.booking_requests.fields.repeat': 'Recurrence',
	'models.booking_requests.fields.repeat.once': 'Once',
	'models.booking_requests.fields.repeat.weekly': 'Weekly',
	'models.booking_requests.fields.repeat.fortnightly': 'Fortnightly',
	'models.booking_requests.fields.repeat.monthly': 'Monthly',
	'models.booking_requests.fields.notes': 'Notes',
	'models.booking_requests.fields.availability': 'Availability quote',
	'models.booking_requests.fields.booking': 'Booking',
	'models.booking_requests.fields.status': 'Status',
	'models.booking_requests.fields.status.received': 'Received',
	'models.booking_requests.fields.status.follow_up': 'Follow up',
	'models.booking_requests.fields.status.booked': 'Booked',
	'models.booking_requests.fields.status.closed': 'Closed',
	'models.booking_requests.fields.outcome': 'Outcome',

	'models.bookings.label': 'Bookings',
	'models.bookings.singular': 'Booking',
	'models.bookings.fields.number': 'Number',
	'models.bookings.fields.customer': 'Customer',
	'models.bookings.fields.service': 'Service',
	'models.bookings.fields.address': 'Address',
	'models.bookings.fields.location': 'Coordinates',
	'models.bookings.fields.preference': 'Preference',
	'models.bookings.fields.preference.any': 'Any provider',
	'models.bookings.fields.preference.preferred': 'Preferred providers',
	'models.bookings.fields.repeat': 'Recurrence',
	'models.bookings.fields.repeat.once': 'Once',
	'models.bookings.fields.repeat.weekly': 'Weekly',
	'models.bookings.fields.repeat.fortnightly': 'Fortnightly',
	'models.bookings.fields.repeat.monthly': 'Monthly',
	'models.bookings.fields.status': 'Status',
	'models.bookings.fields.status.active': 'Active',
	'models.bookings.fields.status.cancelled': 'Cancelled',
	'models.bookings.fields.notes': 'Notes',
	'models.bookings.fields.appointment_count': 'Appointments',

	'models.customer_notices.label': 'Notices',
	'models.customer_notices.singular': 'Notice',
	'models.customer_notices.fields.customer': 'Customer',
	'models.customer_notices.fields.appointment': 'Appointment',
	'models.customer_notices.fields.subject': 'Subject',
	'models.customer_notices.fields.body': 'Message',
	'models.customer_notices.fields.whatsapp_message': 'WhatsApp message',
	'models.customer_notices.fields.whatsapp_error': 'WhatsApp send problem',
	'models.customer_notices.fields.to_address': 'Email recipient',
	'models.customer_notices.fields.delivery': 'Email status',
	'models.customer_notices.fields.delivery.queued': 'Queued',
	'models.customer_notices.fields.delivery.sent': 'Sent',
	'models.customer_notices.fields.delivery.deferred': 'Deferred',
	'models.customer_notices.fields.delivery.delivered': 'Delivered',
	'models.customer_notices.fields.delivery.opened': 'Opened',
	'models.customer_notices.fields.delivery.replied': 'Replied',
	'models.customer_notices.fields.delivery.bounced': 'Bounced',
	'models.customer_notices.fields.delivery.failed': 'Failed',
	'models.customer_notices.fields.delivery_reason': 'Delivery detail',
	'models.customer_notices.fields.sent_at': 'Sent at',
	'models.customer_notices.fields.delivered_at': 'Delivered at',
	'models.customer_notices.fields.delivery_presumed': 'Delivery presumed',
	'models.customer_notices.fields.opened_at': 'Opened at',
	'models.customer_notices.fields.replied_at': 'Replied at',
	'models.customer_notices.fields.reply_excerpt': 'Reply excerpt',
	'models.customer_notices.fields.auto_replied_at': 'Auto-replied at',

	'models.customers.label': 'Customers',
	'models.customers.singular': 'Customer',
	'models.customers.fields.name': 'Name',
	'models.customers.fields.phone': 'Phone',
	'models.customers.fields.email': 'Email',
	'models.customers.fields.address': 'Address',
	'models.customers.fields.location': 'Coordinates',
	'models.customers.fields.notes': 'Notes',

	'models.drive_times.label': 'Drive times',
	'models.drive_times.singular': 'Drive time',
	'models.drive_times.fields.minutes': 'Minutes',

	'models.openings.label': 'Openings',
	'models.openings.singular': 'Opening',
	'models.openings.fields.service': 'Service',
	'models.openings.fields.day': 'Day',

	'models.provider_time_off.label': 'Time off',
	'models.provider_time_off.singular': 'Time off',
	'models.provider_time_off.fields.provider': 'Provider',
	'models.provider_time_off.fields.period': 'Dates',
	'models.provider_time_off.fields.reason': 'Reason',
	'models.provider_time_off.fields.reason.leave': 'Leave',
	'models.provider_time_off.fields.reason.sick': 'Sick',
	'models.provider_time_off.fields.reason.unavailable': 'Unavailable',

	'models.providers.label': 'Providers',
	'models.providers.singular': 'Provider',
	'models.providers.fields.name': 'Name',
	'models.providers.fields.phone': 'Phone',
	'models.providers.fields.email': 'Email',
	'models.providers.fields.user': 'Sign-in user',
	'models.providers.fields.skills': 'Skills',
	'models.providers.fields.home_location': 'Base location',
	'models.providers.fields.work_days': 'Working days',
	'models.providers.fields.work_days.sun': 'Sun',
	'models.providers.fields.work_days.mon': 'Mon',
	'models.providers.fields.work_days.tue': 'Tue',
	'models.providers.fields.work_days.wed': 'Wed',
	'models.providers.fields.work_days.thu': 'Thu',
	'models.providers.fields.work_days.fri': 'Fri',
	'models.providers.fields.work_days.sat': 'Sat',
	'models.providers.fields.day_start': 'Day starts',
	'models.providers.fields.day_end': 'Day ends',
	'models.providers.fields.status': 'Status',
	'models.providers.fields.status.active': 'Active',
	'models.providers.fields.status.inactive': 'Inactive',
	'models.providers.fields.inactive_since': 'Inactive since',
	'models.providers.fields.last_location': 'Last GPS position',
	'models.providers.fields.last_location_at': 'Last seen',

	'models.scheduling_settings.label': 'Scheduling rules',
	'models.scheduling_settings.singular': 'Scheduling rules',
	'models.scheduling_settings.fields.name': 'Name',
	'models.scheduling_settings.fields.slot_interval_minutes': 'Slot interval (minutes)',
	'models.scheduling_settings.fields.buffer_minutes': 'Turnaround buffer (minutes)',
	'models.scheduling_settings.fields.booking_horizon_days': 'Booking horizon (days)',
	'models.scheduling_settings.fields.eta_limit_minutes': 'ETA alert threshold (minutes)',
	'models.scheduling_settings.fields.eta_check_lead_minutes': 'ETA check lead (minutes)',
	'models.scheduling_settings.fields.shift_check_lead_minutes': 'Shift check lead (minutes)',
	'models.scheduling_settings.fields.shift_reply_minutes': 'Shift reply window (minutes)',
	'models.scheduling_settings.fields.free_change_hours': 'Free-change window (hours)',

	'models.services.label': 'Services',
	'models.services.singular': 'Service',
	'models.services.fields.name': 'Name',
	'models.services.fields.category': 'Category',
	'models.services.fields.skill': 'Required skill',
	'models.services.fields.duration_minutes': 'Duration (minutes)',
	'models.services.fields.price': 'Price',
	'models.services.fields.description': 'Description',
	'models.services.fields.active': 'Active',

	// ── Integrations ──

	// ── Errors ──
	'errors.skill_required': 'Enter a required skill tag for this service.',
	'errors.unreadable': 'The selected record does not exist or is not readable.',
	'errors.no_shift': 'This appointment has no active shift to update.',
	'errors.rebook_not_scheduled': 'Only scheduled appointments can be rebooked.',
	'errors.start_in_past': 'Choose a start time in the future.',
	'errors.customer_change_window':
		'Customer time changes require at least {hours} hours notice. Mark the provider unavailable first for recovery.',
	'errors.rebook_unavailable':
		'That provider or time is no longer available. Refresh recommendations or choose another start.',
	'errors.booking_cancelled': 'This booking is already cancelled.',
	'errors.recommend_not_scheduled': 'Only scheduled appointments can receive a recommendation.',
	'errors.appointment_open_ended': 'This appointment has no end time and cannot be scheduled.',
	'errors.appointment_started': 'This appointment has already started. Choose a future time.',
	'errors.no_recommendation': 'This appointment has no replacement proposal to approve.',
	'errors.cancel_not_scheduled': 'Only scheduled appointments can be cancelled.',
	'errors.provider_already_inactive': '{name} is already inactive.',
	'errors.customer_not_created': 'Creating the customer record failed.',
	'errors.customer_missing': 'This customer no longer exists.',
	'errors.customer_erase_too_large': 'This customer has too many records to erase in one go.',
	'errors.preferred_provider_required': 'Select at least one preferred provider.',
	'errors.customer_service_required': 'Select a customer and an active service.',
	'errors.provider_unavailable': 'The selected provider is not active.',
	'errors.provider_lacks_skill': '{name} is not qualified for the selected service.',
	'errors.no_provider_for_occurrence':
		'No eligible provider is free for occurrence {occurrence}. Choose another start time.',
	'errors.booking_not_created': 'Creating the booking record failed.',
	'errors.availability_changed': 'Availability has changed. Check available times again.',
	'errors.own_position': 'You may only update your own GPS position.',
	'errors.own_appointments': 'You may only update your own appointments.',
	'errors.other_number': 'Use the mobile number you verified on this session.',
	'errors.provider.inactive': '{name} is inactive.',
	'errors.provider.skill': '{name} does not hold the skill required for this service.',
	'errors.provider.day': '{name} does not work on that weekday.',
	'errors.provider.hours': 'This slot falls outside {name}’s working hours.',
	'errors.provider.time_off': '{name} is on time off that day.',
	'errors.provider.booked':
		'{name} has another appointment too close to this slot once travel and buffer time are counted.',
	'errors.request_not_follow_up': 'Only portal requests waiting for follow-up can be booked here.',
	'errors.schedule_too_large':
		'Too many appointments to check at once. Change fewer appointments or a shorter period at a time.',

	// ── Connections ──
	'connections.whatsapp.title': 'Dispatch WhatsApp',
	'connections.whatsapp.description':
		'Sends booking confirmations, schedule reminders, and arrival updates over WhatsApp.',
	'connections.email.title': 'Booking Email',
	'connections.email.description':
		'Sends customer booking confirmations and schedule notices from the desk mailbox.',

	// ── Model descriptions ──
	'models.availability_requests.description':
		'The open start times offered to a portal customer, for a booking to take one of.',
	'models.booking_requests.description':
		'A self-service booking request from the customer portal and its outcome.',
	'models.bookings.description':
		'A booking: customer, service, address, provider preference, and recurrence cadence.',
	'models.appointments.description':
		'A scheduled appointment: time slot, location, assigned provider, shift confirmation, and ETA.',
	'models.booking_providers.description':
		'A preferred provider linked to a booking in priority order.',
	'models.customers.description': 'A customer: contact details and default service address.',
	'models.customer_notices.description':
		'A customer notice with WhatsApp send status and email delivery tracking.',
	'models.drive_times.description':
		'Cached Google Routes drive minutes between ~1 km grid cells for scheduling.',
	'models.providers.description':
		'A service provider: skills, working schedule, base point, and live GPS location.',
	'models.provider_time_off.description': 'A date span when a provider cannot accept appointments.',
	'models.scheduling_settings.description':
		'Scheduling rules: slot interval, travel buffer, booking horizon, ETA limits, shift checks, and change cutoff.',
	'models.services.description':
		'A bookable service: category, required skill, duration, and price.',
	'models.openings.description': 'Published open start times for one service on one calendar day.',

	// ── Automation descriptions ──
	'automations.appointments_accept_proposal.description':
		'Approves a recommended replacement provider after rechecking live availability and travel.',
	'automations.appointments_cancel.description':
		'Cancels one or more scheduled appointments; cancellations inside the free-change cutoff are marked late.',
	'automations.appointments_confirm_shift.description':
		'The provider confirms they will work their scheduled appointments for the day.',
	'automations.appointments_decline_shift.description':
		'The provider reports they cannot work their scheduled appointments for the day so dispatch can propose replacements.',
	'automations.appointments_mark_shift_confirmed.description':
		'Records that the assigned provider confirmed their day with operations (by phone, say), so the shift check does not lapse.',
	'automations.appointments_rebook.description':
		'Reassigns or reschedules an appointment to a feasible start and provider; recovery flows can bypass the customer change cutoff.',
	'automations.appointments_recommend.description':
		'Prepares a replacement provider recommendation for dispatcher approval.',
	'automations.appointments_report_unavailable.description':
		'Records that the assigned provider is unavailable for the day and triggers replacement recommendations.',
	'automations.booking_requests_convert.description':
		'Books follow-up portal requests at the time each customer asked for, where a qualified provider is now free. The others stay in follow-up with the reason.',
	'automations.bookings_book.description':
		'Books a service once or recurring with travel-aware provider matching, settling the portal request it answers. Every occurrence must find a qualified provider; otherwise nothing is booked.',
	'automations.bookings_cancel.description':
		'Cancels the booking and every upcoming scheduled appointment, marking appointments inside the free-change cutoff as late cancellations.',
	'automations.check_drives.description':
		'Caches Google Routes drive times for upcoming routes, reassigns unreachable appointments, and rebalances movable appointments.',
	'automations.customers_erase.description':
		'Erases a customer’s personal data on their request (PDPA): their record, their notices, and the portal quotes and requests made under their number. Bookings and appointments keep the anonymised customer.',
	'automations.deliver_notices.description':
		'Sends queued customer notices on WhatsApp and records the message or the failure.',
	'automations.eta_check.description':
		'Checks one appointment’s live GPS ETA and flags ETA risk for operations when late.',
	'automations.eta_watch.description':
		'Checks live GPS ETA as appointments enter the configured lead window or provider locations change.',
	'automations.portal_intake.description':
		'Books each portal request automatically when a provider is free, or routes it to operations for follow-up.',
	'automations.portal_quote.description':
		'Answers a portal customer’s open start times from service skill, provider preference, address travel, and recurrence.',
	'automations.providers_deactivate.description':
		'Marks a provider inactive after their last working day and proposes closest-skill replacement providers for each later scheduled appointment.',
	'automations.publish_openings.description':
		'Publishes available start times for every active service across the configured booking horizon for the public portal.',
	'automations.shift_watch.description':
		'Prompts providers to confirm their day ahead of their first appointment and prepares replacement recommendations if they decline or do not respond.',

	// ── Integration descriptions ──
	'integrations.google_routes.description': 'Google Routes for drive times and traffic.',

	// ── Notifications ──
	'notifications.eta_check.title': 'Check in with {provider} about {number}',
	'notifications.eta_check.no_gps':
		'Their mobile app has not reported a GPS position in the last 15 minutes.',
	'notifications.eta_check.late':
		'Estimated travel time is {eta} minutes. Reassign the appointment if they cannot arrive on time.',
	'notifications.portal_intake.title': 'Portal request {number} needs follow-up',
	'notifications.portal_intake.description': '{reason}',
	'notifications.shift_watch.title': 'Confirm your shift',
	'notifications.shift_watch.description':
		'Your first appointment today, {number}, starts soon. Open My Day to confirm or report unavailability.',
	'notifications.unassigned.title_one': '1 appointment needs a provider',
	'notifications.unassigned.title_other': '{count} appointments need a provider',
	'notifications.unassigned.description': '{appointments}',
	'notifications.recommend.title': 'Approve replacement providers',
	'notifications.recommend.description_one':
		'1 appointment needs your review. Recommendations factor in travel and workload; nothing is assigned until approved.',
	'notifications.recommend.description_other':
		'{count} appointments need your review. Recommendations factor in travel and workload; nothing is assigned until approved.',
	'notifications.optimise.title_one': 'Schedule optimised: 1 reassignment',
	'notifications.optimise.title_other': 'Schedule optimised: {count} reassignments',
	'notifications.optimise.description':
		'Planned driving over the next {days} days is {after} minutes, down from {before}. Every move preserved skills, hours, time off, and travel buffers.',
	'notifications.assigned.title': 'New appointment assigned',
	'notifications.assigned.description':
		'{number}: {start}, {address}. Open My Day to review your schedule.'
});
