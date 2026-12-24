import { messages } from '@norbital-ai/fuselage';
export default messages({
	'annual.my': 'My tax statements',
	'annual.empty': 'Your statements will appear here once HR issues them.',
	'annual.loading': 'Loading statements…',
	'annual.version': 'Version',
	'annual.title': 'Annual tax reporting',
	'annual.preview': 'Review payroll',
	'annual.refresh': 'Refresh',
	'annual.details': 'Detailed report',
	'annual.employer': 'Employer filing',
	'annual.employee': 'Employee copies',
	'annual.receipt': 'Filing receipt',
	'annual.generate': 'Generate package',
	'annual.amend': 'Create revision',
	'annual.confirm': 'Confirm filing',
	'annual.download': 'Download archive',
	'annual.year': 'Income year',
	'annual.people': 'Employees',
	'annual.pay': 'Pay and benefits',
	'annual.tax': 'Tax withheld',
	'annual.slips': 'Paid payslips',
	'annual.skip': 'Separate reporting',
	'annual.ready': 'Ready for HR review',
	'annual.issues': 'Checks to resolve',
	'annual.template': 'Additional details',
	'annual.import': 'Import details',
	'annual.ack': 'I checked all payroll groups, benefits, exclusions and prior payments.',
	'annual.pending': 'Working…',
	'annual.upload': 'Select approved PDFs',
	'annual.distribute': 'Issue privately',
	'annual.hint':
		'Use the employee number as the PDF filename. Verify every match below. Only the linked employee will receive that copy in self-service.',
	'annual.number': 'Acknowledgement reference',
	'annual.date': 'Filed on',
	'annual.add': 'Attach receipt',
	'annual.recorded': 'Receipt recorded',
	'annual.issued': 'Issued to self-service',
	'annual.review':
		'Review each employee and correct payroll at source. Use Additional details for amounts or dates outside payroll.',
	'annual.unchanged': 'These inputs already match the latest archive.',
	'annual.changed':
		'The figures or details differ from the latest archive. Review them before creating a revision.',
	'annual.history': 'Version history',
	'annual.saved': 'Package archived. No filing or distribution has taken place.',
	'annual.restricted':
		'This group is part of a combined return. An authorised reviewer must open the main employer with access to both groups.',
	'annual.complete':
		'This confirms a filing made outside HRMS. The acknowledgement will be locked.',
	'annual.recheck': 'Payroll changed. Refresh and review the figures again.',
	'annual.scope': 'Combined employer',
	'annual.more': 'Show all',
	'annual.less': 'Show fewer',
	'annual.approve': 'I verified these PDFs and their recipients.',
	'annual.unfiled': 'Awaiting receipt',
	'annual.confirmIssue':
		'Each approved PDF becomes visible to its recipient. An issued copy cannot be recalled.',
	'annual.unauthorised':
		'Check the PDF names and the recipient list. Each file must match one eligible employee.',
	'annual.onfile': 'View receipt',

	'models.tax_filing.description': 'An archived annual return and its filing receipt.',
	'models.tax_certificate.description': 'One issued employee tax statement.',
	'errors.tax_scope':
		'Check the tax year, version, employee and employer access. Reload the return before retrying.',
	'errors.tax_receipt':
		'Attach the acknowledgement, enter its reference and use the actual filing date.',

	'app.payroll.confirm_request': 'Submit run {number} for {period} for approval to close it?',
	'app.payroll.close': 'Close run',
	'app.payroll.request_close': 'Request approval to close',
	'app.payroll.confirm_close': 'Close run {number} for {period}?',
	'app.payroll.close_effect':
		'Check the payslips and the payment first. Once closed, these payslips count as paid. Whatever is corrected later is paid, or taken back, by the next run.',
	'app.payroll.reopen': 'Reopen run',
	'app.payroll.request_reopen': 'Request approval to reopen',
	'app.payroll.confirm_reopen': 'Reopen run {number} for {period}?',
	'app.payroll.confirm_request_reopen':
		'Submit run {number} for {period} for approval to reopen it?',
	'app.payroll.reopen_effect':
		'Only reopen a run that was not paid out, or whose payment was taken back. Its payslips stop counting as paid and are hidden from employees, the leave it posted and the open tasks it raised are taken back, and it is worked out again. You can then close it again or delete it.',
	'app.payroll.preparing':
		'The payslips are being worked out. The run can be closed once they are done.',
	'app.payroll.stuck': 'The payslips cannot be worked out: {reason}',
	'app.payroll.failed':
		'The payslips could not be worked out. Ask an administrator to look at the failed run.',
	'person.start_terms_hint':
		'Enter normal hours and days, engagement, pay group and rate. Set up pay groups under Entities → Pay groups.',
	'models.obligation.fields.due_on': 'Due on',
	'models.payroll_run.syncs.export.context.authority_payment_on': 'Intended authority payment date',
	'models.payroll_run.syncs.export.context.authority_advice_code': 'Authority advice code',
	'models.entity.fields.code': 'Company code',
	'models.claim_catalog_entry.fields.quantity': 'Amount claimed',
	'models.claim_catalog_entry.fields.catalog_code': 'Claim type',
	'models.leave_catalog_entry.fields.catalog_code': 'Leave type',
	'models.adhoc_catalog_entry.fields.catalog_code': 'Payment type',
	'models.loan_catalog_entry.fields.catalog_code': 'Loan type',
	'models.work_event.fields.catalog_code': 'Event type',
	'roster.not_scheduled': 'No work scheduled',
	'roster.attendance_missing': 'No attendance',
	'app.payroll.configured_description':
		'Work out payroll for a pay period, review the payslips and close the run once it is paid.',
	'app.claims.title': 'Claims',
	'app.events.empty_scope':
		'No legal entity is available. Open HR Controller → Entities to add one or ask an administrator for access.',
	'app.hr_controller.entities_description': 'Legal entities this workspace operates.',
	'app.hr_controller.entities_title': 'Entities',

	'app.hr_employee.confirm_details': 'Confirm my details',
	'app.hr_employee.confirm_details_title': 'Confirm your details for {year}',
	'app.hr_employee.confirm_details_description':
		'Save any changes before confirming. Contact HR to update family or contract details.',

	'app.hr_employee.my_profile': 'My profile',

	'app.payroll.empty_runs':
		'No legal entity is available. Open HR Controller → Entities to add one or ask an administrator for access.',
	'app.payroll.period': 'Period',
	'app.payroll.first_half': 'first half',
	'app.payroll.second_half': 'second half',
	'app.payroll.runs_description':
		'Review each run’s payslips, check the totals, export the files and close it.',
	'app.payroll.runs_title': 'Payroll runs',
	'app.payroll.adhoc_items': 'Items to pay',
	'app.payroll.adhoc_people': 'People',
	'app.payroll.off_cycle_pays':
		'The run pays them what their closed months still owe, and the items picked below.',
	'app.payroll.export_listing': 'Export salary listing',
	'app.payroll.export_listing_description': 'One workbook, a sheet for each selected run',
	'app.payroll.export_overtime': 'Export overtime report',
	'app.payroll.export_overtime_description':
		'Overtime pay by catalogue item following attendance cutoff',
	'app.payroll.employer_contributions': 'Employer contributions',
	'app.payroll.gross_pay': 'Gross pay',
	'app.payroll.total_deductions': 'Total deductions',
	'app.payroll.net_pay': 'Net pay',
	'app.payroll.total_employer_contributions': 'Total employer contributions',
	'app.payroll.pay_date': 'Pay date {date}',
	'app.payroll.off_cycle': 'Off-cycle',
	'app.payroll.adjustments_for_earlier_periods': 'Adjustments for earlier periods',
	'app.payroll.adjustments_help':
		'A record of a closed month was corrected. That payslip stands; this one carries the difference.',
	'app.payroll.line.proration': 'Salary proration',
	'app.payroll.line.proration_hint':
		'Unworked days before joining, after leaving, or absent days deducted from monthly basic pay.',
	'app.payroll.line.npl': 'No-pay leave',
	'app.payroll.line.undertime': 'Undertime',
	'app.payroll.line.undertime_hint':
		'Proportional deduction for unworked minutes within rostered shifts, floored to the currency minor unit.',
	'app.payroll.line.exit_encashment': 'Exit encashment',
	'app.payroll.line.leave_encashment': 'Leave encashment',
	'app.payroll.line.overtaken_leave': 'Over-taken leave recovery',
	'app.payroll.line.refund': 'Refund',
	'app.payroll.line.back_pay_for': 'Back pay ({period})',
	'app.payroll.line.recovery_carried': 'Recovery carried forward',
	'app.payroll.line.recovery_carried_hint':
		'Deductions exceeded pay this period. Net pay stops at zero and the remaining balance carries to the next run.',
	'app.payroll.unit.day_one': '{count} day',
	'app.payroll.unit.day_other': '{count} days',
	'app.payroll.unit.hour_one': '{count} hour',
	'app.payroll.unit.hour_other': '{count} hours',
	'app.payroll.no_open_cycle':
		'No new pay period is open for this group. The next one appears when it starts.',
	'app.payroll.create_run': 'Create run',
	'app.people.chart_description': 'Monthly leavers and joiners against average headcount.',
	'app.people.chart_hire_rate': 'Hire rate (%)',
	'app.people.chart_title': 'Turnover and hiring',
	'app.people.chart_turnover_rate': 'Turnover rate (%)',
	'app.people.current': 'Current',
	'app.people.empty_overview':
		'No legal entity is available. Open HR Controller → Entities to add one or ask an administrator for access.',
	'app.people.empty_profiles':
		'No legal entity is available. Open HR Controller → Entities to add one or ask an administrator for access.',
	'app.people.empty_trend':
		'No legal entity is available. Open HR Controller → Entities to add one or ask an administrator for access.',
	'app.people.profiles_title': 'Employee profile',
	'app.people.tab_profiles': 'Employee profile',
	'app.people.turnover_12m': '12-month average turnover',
	'app.people.stints_cut':
		'This company has more stints in the last twelve months than one read holds.',
	'app.people.workforce': 'Workforce',
	'app.people.workforce_description':
		'Current status is derived from effective employment contracts, not a duplicated employee flag.',
	'app.settings.choose_jurisdiction_empty': 'Choose a jurisdiction.',
	'app.settings.header_description':
		'Effective versions of payroll rules and catalogues. Each legal entity manages its own holiday calendar.',
	'app.settings.header_title': 'Settings',
	'app.settings.general': 'General',
	'app.settings.lookup': 'Lookup',
	'app.settings.change_log': 'Change log',
	'app.settings.open_points': 'Open points',
	'app.settings.holidays': 'Holidays',
	'app.settings.jurisdiction': 'Jurisdiction',
	'app.settings.version_in_force': 'In force',

	'component.references_effective_from': 'In force from {date}',

	'component.legal_entity': 'Legal entity',
	'component.legal_entities_cut':
		'This workspace has more than {count} legal entities; the picker lists the first {count} by name.',
	'component.loading': 'Loading…',
	'component.loading_profile': 'Loading your profile',

	'person.tab_general': 'Profile',
	'person.tab_contract': 'Contract',
	'person.tab_entries': 'Entries',
	'person.tab_family': 'Family',
	'person.section_contact': 'Identity and contact',
	'person.section_particulars': 'Particulars',
	'person.section_documents': 'Documents',
	'person.particulars_confirmed': 'Details confirmed on {date}',
	'person.hire': 'Hire',
	'person.rehire': 'Rehire',
	'person.joined': 'Joined',
	'person.not_employed_today': 'Not employed today',
	'person.company': 'Company',
	'person.first_day': 'First day',
	'person.service_started_on': 'Service credited from',
	'person.move_first_day': 'Move first day',
	'person.move_first_day_help': 'The first terms and statutory parameters move with the first day.',
	'person.save': 'Save',
	'person.delete_dependant': 'Delete dependant',
	'person.delete_dependant_title': 'Delete this dependant?',
	'person.delete_dependant_body':
		'Paid periods that counted this dependant are worked out again by the next payroll run.',
	'person.delete_stint': 'Delete employment',
	'person.delete_stint_title': 'Delete this employment?',
	'person.delete_stint_body':
		'Its terms and statutory parameters go with it. An employment with a payslip or an entry cannot be deleted.',
	'person.delete_stint_undoes_transfer':
		'Its terms and statutory parameters go with it, and the transfer that started it is undone: the employment before it is open again. An employment with a payslip or an entry cannot be deleted.',
	'models.entity_change.label': 'Company changes',
	'models.entity_change.singular': 'Company change',
	'models.entity_change.fields.clears': 'Taken away from this date',
	'models.entity_change.help.effective_from':
		'The day these values start to apply. A date after today is not yet in force.',
	'models.entity_change.help.clears':
		'Names of the fields above that stop applying from this date. An empty field means unchanged.',
	'dated.title': 'Dated facts',
	'dated.from': 'From',
	'dated.fact_on': '{fact} from {date}',
	'dated.twice': '{fact} is set by two changes on one day. Move one of them.',
	'dated.changes': 'Changes over time',
	'dated.current': 'Current',
	'dated.first': 'First recorded',
	'dated.add_change': 'Add change',
	'dated.remove_change': 'Remove this change',
	'dated.back': 'Use {fact} as it stood from {date}',
	'dated.take_away_title': 'Take these facts away?',
	'dated.take_away_body':
		'These are emptied, so each stops standing from its day: {facts}. Give them a value, or bring the earlier value back, if that is not meant.',
	'dated.take_away': 'Take away',
	'dated.hint':
		'What stands from the day picked. A value changed under a day stands from that day; an emptied value takes the fact away from it.',
	'entity.tab_holidays': 'Holidays',
	'entity.tab_pay_groups': 'Pay groups',
	'entity.hr_controllers_title': 'Assigned HR controllers',
	'entity.hr_controllers_hint':
		'Users in the Entity HR Controller team assigned here can view and manage only the entities they are assigned to (employees, salaries, payslips, leave, claims, and payroll runs). Multiple users may be assigned.',
	'entity.hr_controllers_empty': 'No entity-scoped HR controllers assigned.',
	'entity.hr_controllers_add': 'Add HR controller…',
	'entity.hr_controllers_remove': 'Remove {name}',
	'models.entity_hr_controller.label': 'Assigned HR controllers',
	'models.entity_hr_controller.singular': 'Assigned HR controller',
	'models.entity_hr_controller.fields.entity_id': 'Entity',
	'models.entity_hr_controller.fields.user_id': 'HR controller',
	'entity.confidential_badge': 'CONFIDENTIAL',
	'entity.confidential_locked_hint':
		'HR managers, assigned entity HR staff and administrators have access. L1 managers have read-only access.',
	'models.entity.fields.confidential': 'Confidential entity',
	'models.entity.help.confidential':
		'Restrict access to HR managers, explicitly assigned entity HR, administrators and read-only L1 managers.',
	'errors.obligation_company':
		'The employee and employment must belong to the company on this task.',
	'errors.entity_not_assigned': 'You do not have access to this entity.',
	'errors.entity_confidential_no_controller':
		'Remove existing HR assignments before making this company confidential. Reassign only authorised HR staff afterwards.',
	'app.payroll.pay_group': 'Pay group',
	'models.jurisdiction.label': 'Jurisdictions',
	'models.jurisdiction.singular': 'Jurisdiction',
	'models.jurisdiction_change.label': 'Changes of law',
	'models.jurisdiction_change.singular': 'Change of law',
	'models.jurisdiction_change.fields.effective_from': 'In force from',
	'models.jurisdiction_change.fields.law': 'What changes',
	'models.pay_group.label': 'Pay groups',
	'models.pay_group.singular': 'Pay group',
	'contract.transfer': 'Transfer',
	'contract.terminate': 'End contract / Offboard',
	'contract.change_help':
		'Choose the month it applies from, the company and the terms there. This employment ends the day before, and the next starts on those terms.',
	'contract.target_entity': 'Target entity',
	'contract.final_pay_due': 'Final pay due on',
	'contract.encash_leave': 'Pay out the leave that is left',
	'contract.leave_not_encashed':
		'Leave left is not paid out. Leave taken beyond what was earned is still taken back.',
	'contract.exit_ground': 'Exit ground',
	'contract.exit_ground_help':
		'The statutory ground for ending the employment. It decides severance eligibility and exit duties; reason carries the narrative.',
	'contract.encash_leave_help':
		'At an exit, leave left on a row with a payout is paid out on the last payslip. Switch it off and it is not; leave taken beyond what the last day earned is taken back either way.',
	'contract.final_pay_due_help':
		'The actual contractual date the final settlement becomes payable. This differs from the maximum statutory deadline and the run’s actual payment date.',
	'contract.reason_help': 'Why the employment ended.',
	'contract.other_law_exit':
		'This company is under another law: the employment here ends as an exit under the old law the day before, and a new one starts there. Say on what ground it ends; its exit duties and final pay follow.',
	'contract.transferred': 'Transferred',
	'contract.transferred_help':
		'Transferred: the next employment continues this one, with service unbroken.',
	'contract.leave_carry_preview': 'Leave: {days} days carry with the person.',
	'contract.leave_settle_preview':
		'Leave: {days} days settle in the old jurisdiction before the new contract starts.',
	'contract.leave_encash_preview': 'Leave: {days} days left are paid out on the last payslip.',
	'contract.loan_preview':
		'Loan balance: {amount}; transfers to the target catalogue when available, otherwise settles from final pay.',
	'contract.loan_carry_preview': 'Loan balance: {amount}; carries with the person.',
	'contract.settle_loan': 'Settle from final pay instead of transferring',
	'contract.loan_recovery': 'Loan recovery from final pay',
	'contract.loan_outstanding': 'Outstanding {amount}: taken in full from final pay.',
	'contract.recovery_notice':
		'What final pay cannot cover is carried forward on the last payslip, and HR gets a task to recover it outside payroll.',
	'contract.allowances': 'Allowances',
	'contract.termination_help':
		'Set the last working day and the ground the employment ends on. This is an exit: encashable leave is paid in the final payroll, and a later rehire does not undo it.',
	'contract.last_working_day': 'Last working day',
	'contract.reason': 'Reason',
	'contract.takes_effect': 'Takes effect from',
	'contract.last_day_invalid': 'Choose a last day on or after the first day.',

	'roster.plan_projected': 'Projected',
	'roster.left_on': 'Left on {date}',
	'roster.leaving_on': 'Leaving on {date}',
	'roster.plan_recorded': 'Planned',
	'component.error': 'The request could not be completed. Try again.',
	'component.tab_overview': 'Overview',
	'component.work_day_actual': 'Actual',
	'calendar.published': 'Publication date',
	'calendar.publish': 'Publish',
	'calendar.publish_description':
		'Publishes the selected days: rosters, leave and payroll count them from now. Days already published stay as they are.',
	'face.preparing_model': 'Preparing face recognition…',
	'face.preparing_model_percent': 'Preparing face recognition… {percent}%',
	'face.starting_model': 'Starting face recognition…',
	'face.model_failed': 'Face recognition could not start',
	'face.guide_follow': 'Turn your head slowly toward the dot',
	'face.guide_turn_more': 'Turn a little further toward the dot',
	'face.capture_incomplete': 'No clear photo was captured. Capture again.',
	'face.done_title': 'Face enrolled',
	'face.saved_pending': 'Saved. HR approves it before the kiosk uses it.',
	'face.save_failed': 'Enrollment not saved',
	'kiosk.station_unavailable': 'This legal entity cannot be read here. Ask HR to check its setup.',
	'kiosk.too_many_faces':
		'This company has more enrolled faces than one kiosk can load. Ask HR to help.',
	'person.photo': 'Photo',
	'face.close': 'Close',
	'face.engine_unavailable':
		'{models} did not load. Check the internet connection, then try again.',
	'face.empty_title': 'No face enrolled',
	'face.enroll': 'Enroll face',
	'face.enrolling': 'Enrolling…',
	'face.guide_straight': 'Look straight at the camera',
	'face.recapture': 'Capture again',
	'face.saved': 'Face enrollment saved. This person can now clock in at the kiosk.',
	'face.guide_position': 'Position your face inside the circle and look straight ahead',
	'face.ring_progress': '{count} of {total} angles captured',
	'face.blocker_no_face': 'Place your face inside the circle',
	'face.blocker_multiple_faces': 'Only one person in frame',
	'face.blocker_center': 'Center your face inside the circle',
	'face.blocker_too_far': 'Move closer to the camera',
	'face.blocker_too_close': 'Move slightly further back',
	'face.blocker_level_head': 'Keep your head level',
	'face.blocker_blurry': 'Hold steady — image is blurry',
	'face.blocker_too_dark': 'Too dark — face a brighter light source',
	'face.blocker_too_bright': 'Too bright — avoid direct glare or backlight',
	'face.blocker_uneven_lighting': 'Uneven lighting — turn toward even light',
	'face.blocker_eyes_occluded': 'Keep both eyes clearly visible',
	'face.blocker_live_face': 'Live face required — avoid photos or screens',
	'face.blocker_too_fast': 'Move your head more slowly',
	'face.blocker_person_changed': 'Stay in frame — keep the same person centered',
	'face.blocker_tilt_less': 'Turn slightly less — keep your face visible',

	'kiosk.back_to_clock': 'Back to clock',
	'kiosk.brand_norbital': 'Norbital',
	'kiosk.brand_norbius': 'Norbius',
	'kiosk.camera': 'Attendance camera',
	'kiosk.camera_help': 'Allow this page to use the camera, then try again.',
	'kiosk.camera_unavailable': 'Camera unavailable',
	'kiosk.choose_entity_before_punch':
		'Choose the legal entity for this attendance record before scanning or entering a punch.',
	'kiosk.employee_number': 'Employee number',
	'kiosk.engine_unavailable_detail':
		'{models} did not load. Check the internet connection and try again, or use Manual entry.',
	'kiosk.entity': 'Entity',
	'kiosk.identity_confirmed': 'Hello, {name}',
	'kiosk.live_face_required': 'Live face required',
	'kiosk.manual_description':
		'Use this when a face cannot be read. The server stamps the time, and its log names this kiosk for every entry.',
	'kiosk.manual_entry': 'Manual entry',
	'kiosk.manual_recorded': '{action} at {time}.',
	'kiosk.manual_refused': 'Attendance not changed: {reason}',
	'kiosk.move_closer': 'Move closer and face the camera',
	'kiosk.no_active_contract_in_entity':
		'No active employment contract was found in the selected legal entity.',
	'kiosk.no_face': 'No face detected',
	'kiosk.no_people_match': 'No employees match this search.',
	'kiosk.organization_fallback': 'Your organization',
	'kiosk.read_failed': 'Face could not be read',
	'kiosk.ready': 'Ready',
	'kiosk.record_punch': 'Record punch',
	'kiosk.recorded_in': 'Checked in',
	'kiosk.recorded_out': 'Checked out',
	'kiosk.recording_detail': 'Keep facing the camera while the entry is saved.',
	'kiosk.retry': 'Try again',
	'kiosk.search_employee': 'Employee',
	'kiosk.search_employee_placeholder': 'Search by name',
	'kiosk.title': 'Attendance kiosk',
	'kiosk.too_soon': 'Please wait',
	'kiosk.too_soon_detail': 'Try again in {seconds} seconds.',
	'kiosk.tools': 'Kiosk tools',
	'kiosk.refused': 'Not recorded',
	'kiosk.unknown_hint': 'No approved profile matches this face. Please ask HR.',
	'kiosk.unknown_person': 'Identity unknown',
	'kiosk.voice_off': 'Turn voice guidance off',
	'kiosk.voice_on': 'Turn voice guidance on',
	'kiosk.waiting_for_face_hint': 'Place your face inside the circle.',
	'kiosk.setup_title': 'Kiosk setup',
	'kiosk.setup_heading': 'Configure attendance kiosk',
	'kiosk.setup_description':
		'Choose the legal entity for this device. Settings are saved in the page URL so reloads and bookmarks stay locked to this entity.',
	'kiosk.search_entity_placeholder': 'Search legal entity…',
	'kiosk.no_entities_found': 'No legal entities available for this kiosk.',
	'kiosk.station_options': 'Station options',
	'kiosk.option_voice': 'Voice prompts',
	'kiosk.option_manual': 'Allow manual entry',
	'kiosk.persistent_url_label': 'Persistent station URL',
	'kiosk.launch_kiosk': 'Launch kiosk',
	'kiosk.station_settings': 'Station settings',
	'kiosk.company_hrms': '{name} HRMS',
	'kiosk.powered_by': 'Powered by',
	'kiosk.record_attendance': 'Record attendance',
	'kiosk.back_to_start': 'Back',
	'kiosk.done': 'Done',
	'kiosk.opening_camera': 'Opening camera…',
	'kiosk.hold_steady_capture': 'Hold steady while verifying your face.',
	'kiosk.verifying_progress': 'Verifying face… {percent}%',
	'kiosk.move_slightly': 'Turn or nod slightly to confirm live face',
	'kiosk.matched_shift': 'Shift',
	'kiosk.schedule_source': 'Matched via',
	'kiosk.source_roster': 'Roster entry',
	'kiosk.source_shift_pattern': 'Shift pattern',
	'kiosk.not_scheduled_title': 'Not scheduled today',
	'kiosk.not_scheduled_rest': 'You are not scheduled to work today (rest or off day).',
	'kiosk.not_scheduled_rest_named': 'You are not scheduled to work today ({shift}).',
	'kiosk.not_scheduled_holiday': 'You are not scheduled to work today (public holiday).',
	'kiosk.not_scheduled_holiday_named':
		'You are not scheduled to work today (public holiday: {name}).',
	'kiosk.not_scheduled_leave': 'You are not scheduled to work today (approved full-day leave).',
	'kiosk.ambiguous_hint':
		'Face match was too close to confirm reliably. Please retry in clearer lighting or use manual entry.',

	'app.hr_employee.calendar_incomplete':
		'This calendar exceeds the read limit. Ask HR to review the schedule.',
	'claim.left': '{amount} left',
	'ui.table.searchIn': 'Search records',
	'v2.search_records_hint': 'Searches record names and references',
	'leave.dates': 'Dates',
	'leave.dates_half': '{dates} (half day)',
	'leave.dates_one': '{dates} (1 day)',
	'leave.dates_count': '{dates} ({count} days)',
	'offboarding.pending': 'Submitted for approval.',
	'roster.outside_employment': 'Outside employment',
	'roster.board_scroll_name': 'Roster board',
	'roster.planned_overtime': 'Planned overtime (hours)',
	'roster.actual_progress': 'Completion of planned work',
	'roster.completion_details': '{percent}% of plan completed: {credited} credited out of {target}.',
	'roster.progress_open': 'Open',
	'roster.layer_awol': 'AWOL: reviewed, nothing worked on a work day',
	'roster.layer_clocked_open': 'Clocked in {first}, not yet out',
	'roster.layer_clock_out_missing':
		'Clocked in {first} with no clock-out: payroll counts a clock only once it is closed',
	'roster.clock_out_missing': 'No clock-out',
	'roster.layer_clocked_window': 'Clocked {first} to {last} · {hours} hr',
	'roster.leave': 'On leave',
	'roster.download_workbook': 'Download workbook',
	'settings_form.calendar': 'Currency and calendar',
	'settings_form.employee_schema': 'Employee statutory parameters',
	'settings_form.entity_schema': 'Entity statutory parameters',
	'settings_lookup.pay_basis': 'Pay basis',
	'settings_lookup.minimum_pay': 'Minimum pay',
	'settings_lookup.working_time': 'Working time',
	'settings_lookup.tax': 'Tax',
	'settings_lookup.coverage': 'Who is covered',
	'settings_lookup.exit': 'Retirement and termination',
	'settings_lookup.leave': 'Leave and holidays',
	'settings_lookup.contributions': 'Contributions',
	'settings_lookup.other': 'Other',
	'roster.delete_day': 'Delete day',
	'roster.delete_day_title': 'Delete this roster day?',
	'roster.delete_day_body':
		'The shift pattern plans this day again: a deleted day is not a day off.',
	'roster.delete_day_held': 'This asks for approval: the day stays as it is until it is approved.',
	'roster.no_company': 'No company available for attendance',
	'roster.no_company_hint':
		'An HR controller can add a company under HR Controller → Entities. Once a company is available to you, return here to record or import attendance.',
	'roster.person': 'Person',
	'roster.public_holiday': 'Public holiday',
	'roster.public_holiday_mark': 'PH',
	'roster.projected_schedule': 'Projected schedule',
	'roster.projected_none': 'No shift pattern on this date',
	'roster.interval_range': 'Time range',
	'roster.interval_break': 'Break (min)',
	'roster.interval_add': 'Add interval',
	'roster.interval_remove': 'Remove interval',
	'roster.interval_open': 'Open',
	'roster.intervals_none': 'No intervals recorded',
	'roster.findings': 'Warnings',
	'roster.consent_section': 'Statutory exception consent',
	'roster.consent_none': 'None',
	'roster.consent_recorded': 'Recorded',
	'app.adhoc.title': 'Ad hoc',
	'component.cancel': 'Cancel',
	'app.hr_controller.title': 'HR Controller',
	'app.hr_controller.description':
		'Everything the HR team runs for one legal entity: people, leave, loans, pay requests and payroll runs.',
	'app.events.title': 'Events',
	'app.entries.title': 'Payroll entries',
	'app.entries.description':
		'Leave, claims, ad hoc payments and loans for the selected legal entity.',
	'app.work_events.records': 'Recorded events',
	'app.work_events.description':
		'Dated real-world events affecting work: heat periods, natural disasters, epidemics and suspensions.',
	'app.work_events.title': 'Work events',
	'app.events.description': 'Payroll entries, workplace cases and work events.',
	'app.cases.title': 'Workplace cases',
	'app.cases.description':
		'Requests, incidents and changes a jurisdiction duty answers, with their deadlines.',
	'app.people.title': 'People',
	'app.people.description':
		"Workforce health and each person's employment contracts, terms and statutory registrations.",
	'app.leave.title': 'Leave',
	'app.loans.title': 'Loans',
	'app.work.title': 'Work',
	'app.work.description':
		'Each company’s monthly roster: shifts, planned overtime and clocked attendance, with workbook import.',
	'guide.company': 'Choose the company',
	'guide.waiting': 'What waits on you: requests, runs to pay, tasks and law changes',
	'guide.waiting_list': 'Open a row to decide or finish it',
	'guide.companies': 'Open a company for its pay groups, shifts and holidays',
	'guide.new_company': 'Add a company',
	'guide.people_views': 'Everyone employed here, or the workforce overview',
	'guide.people': 'Open a person for their contract, entries and balances',
	'guide.new_person': 'Add a person',
	'guide.entry_kinds': 'Leave, claims, ad hoc payments and loans',
	'guide.entries': 'Open an entry to check or correct it',
	'guide.new_entry': 'Record an entry',
	'guide.import_entries': 'Import entries from a workbook',
	'guide.cases': 'Open a workplace case to follow it up',
	'guide.new_case': 'Record a workplace case',
	'guide.work_events': 'Events that affected work',
	'guide.new_work_event': 'Record a work event',
	'guide.runs': 'Open a payroll run to check its payslips and close it',
	'guide.new_run': 'Create a payroll run',
	'guide.run_files': 'Export the salary listing, overtime report or bank file',
	'guide.tasks': 'Open a task to see what to do and complete it',
	'guide.new_task': 'Add a task',
	'guide.jurisdiction': 'Choose the country',
	'guide.law_day': 'Choose the day to read the law on',
	'guide.law_sections': 'The law: settings, tables, catalogue, rules and change log',

	'guide.my_face': 'Enrol your face for the attendance kiosk',
	'guide.work_company': 'Choose the company for attendance',
	'guide.work_month': 'Choose the attendance month',
	'guide.work_day': 'Record attendance in an available employee/day cell',
	'guide.work_workbook': 'Download attendance workbook',
	'guide.work_import': 'Import attendance spreadsheet',
	'app.adhoc.description': 'One-off payments and deductions, with the payroll run that paid each.',
	'app.claims.description':
		'Expenses people are claiming back, with the payroll run that paid each.',
	'app.kiosk.title': 'Attendance Kiosk',
	'app.kiosk.description': 'Face-recognition time clock for the shop floor.',
	'app.hr_employee.title': 'Employee Self-Service',
	'app.hr_employee.unlinked': 'Ask HR to link your employee profile to this account.',
	'app.hr_employee.description': 'Review your personal details, bank account and documents.',
	'models.entity.label': 'Legal entities',
	'models.entity.singular': 'Legal entity',
	'models.entity.fields.settings_code': 'Country payroll rules',
	'models.employee_profile.label': 'Employment profiles',
	'models.employee_profile.singular': 'Employment profile',
	'models.employee_profile.fields.number': 'Default employee number',
	'models.employee_profile.fields.particulars_confirmed_on': 'Details confirmed on',
	'models.employee_profile.fields.face_enrollment_status': 'Face enrollment',
	'models.employee_profile.fields.face_consent_at': 'Face consent given',
	'models.employee_profile.fields.face_enrolled_at': 'Face enrolled',
	'models.employee_profile.fields.true_as_of': 'True as of',
	'models.employee_profile.help.true_as_of':
		'These facts hold from this day. Correcting one works out every month since again.',
	'models.employment.label': 'Employments',
	'models.employment.singular': 'Employment',
	'models.employment.fields.employee_number': 'Employee number',
	'models.employment.fields.effective_range': 'First and last day',
	'models.employment.fields.ending': 'How it ended',
	'models.employment.fields.ending.kind': 'Ended by',
	'models.employment.fields.ending.kind.exit': 'Exit',
	'models.employment.fields.ending.kind.transfer': 'Transfer',
	'models.employment.fields.ending.ground': 'Exit ground',
	'models.employment.fields.ending.ground.RETRENCHMENT': 'Retrenchment',
	'models.employment.fields.ending.ground.RETIREMENT': 'Retirement',
	'models.employment.fields.ending.ground.RESIGNATION': 'Resignation',
	'models.employment.fields.ending.ground.DISMISSAL': 'Dismissal',
	'models.employment.fields.ending.ground.MISCONDUCT_DISMISSAL': 'Misconduct dismissal',
	'models.employment.fields.ending.ground.END_OF_CONTRACT': 'End of contract',
	'models.employment.fields.ending.ground.MUTUAL': 'Mutual',
	'models.employment.fields.ending.ground.DEATH': 'Death',
	'models.employment.fields.ending.ground.UNILATERAL': 'Unilateral',
	'models.employment.fields.ending.ground.BREACH_BY_EMPLOYER': 'Breach by employer',
	'models.employment.fields.ending.encash_leave': 'Pay out the leave that is left',
	'models.employment.fields.ending.final_pay_due_on': 'Final pay due on',
	'models.employment.fields.ending.reason': 'Reason',
	'models.employment.fields.ending.loans_to': 'Loans opened again on',
	'models.employment.fields.ending.to': 'Continued by',
	'models.holiday.label': 'Holidays',
	'models.holiday.singular': 'Holiday',
	'models.holiday.fields.given_to.ONLY_IF_OFF_ON_REPLACED_DATE': 'Only if off on the replaced date',
	'models.holiday.fields.published_at': 'Published',
	'models.holiday.fields.employee_id': 'Only for',
	'models.entity_change.fields.pay_methods': 'Employer pay methods',
	'app.settings.changes': 'Changes',
	'settings_form.conversions': 'Conversions',
	'settings_form.ledger': 'Ledger',
	'settings_form.work_regions': 'Work regions',
	'law_changes.delete': 'Delete change',
	'law_changes.delete_title': 'Delete this change of law?',
	'law_changes.delete_body':
		'The law reads as if this change was never made, and every closed month it reached is worked out again in the next run.',
	'law_changes.whole': 'Initial baseline',
	'law_changes.baseline_status': 'Baseline',
	'law_changes.applied': 'Applied',
	'law_changes.upcoming': 'Not yet in force',
	'law_changes.not_confirmed': 'Not confirmed',
	'law_changes.research': 'research finding, {status}',
	'law_changes.removed': 'removed',
	'law_changes.added': 'added',
	'law_changes.changed': 'changed',
	'law_changes.open_record': 'Edit change',
	'law_changes.open_finding': 'Open finding',
	'law_changes.empty_diff': 'No field changes.',
	'law_save.title': 'A new change, or a correction?',
	'law_save.always': 'Correct the changes that set these values',
	'law_save.from_date': 'A new change, from its date of effect',
	'law_save.date': 'Date of effect',
	'law_row.new': 'New',
	'law_row.remove_from': 'Remove from this date',
	'law_row.remove_always': 'Remove: it never applied',
	'law_row.as_of_today':
		'As it stands today, read from the change log. To change it, add a change with its date of effect, or correct the changes that set it.',
	'law_row.correcting': 'A correction is written on the changes that set these values:',
	'law_row.add_change': 'Add a change',
	'law_row.correct': 'Correct',
	'law_row.save_change': 'Save change',
	'law_row.save_correction': 'Save correction',
	'scheduled.research': 'Research now',
	'scheduled.research_missed': 'Last research failed: {families}',
	'models.payroll_run.label': 'Payroll runs',
	'models.payroll_run.singular': 'Payroll run',
	'models.payroll_run.fields.kind.ON_CYCLE': 'On-cycle',
	'models.payroll_run.fields.kind.OFF_CYCLE': 'Off-cycle',
	'models.payroll_run.fields.pay_date': 'Pay date',
	'models.payslip.label': 'Payslips',
	'models.payslip.singular': 'Payslip',
	'models.roster_entry.label': 'Person-days',
	'models.roster_entry.singular': 'Person-day',
	'models.roster_entry.fields.shift_definition_id': 'Planned shift',
	'models.roster_entry.fields.open_clock': 'Open clock',
	'models.roster_entry.help.shift_definition_id':
		'Optional override of the shift projected by the employee’s shift pattern for this day.',
	'models.roster_entry.help.overtime_as_time_off':
		"The worker takes this day's planned overtime as time off: no overtime pay, and its hours are owed as time off.",
	'app.dashboard.title': 'Dashboard',
	'app.dashboard.description':
		'What waits on you: requests to approve, and for this company the runs to pay, open tasks and proposed law changes.',
	'app.dashboard.approvals': 'To approve',
	'app.dashboard.approval_record': 'Request',
	'app.dashboard.approval_kind': 'Kind',
	'app.dashboard.approval_by': 'Requested by',
	'app.dashboard.approval_at': 'Requested',
	'app.dashboard.runs': 'Runs to pay',
	'app.dashboard.duties': 'Open tasks',
	'app.dashboard.law': 'Law changes to confirm',
	'app.obligations.title': 'Obligations',
	'app.obligations.description':
		'Track due duties, assessed authority payments and employer benefit payments with their actual evidence.',
	'models.obligation.label': 'Tasks',
	'models.obligation.singular': 'Task',
	'models.obligation.fields.state.FULFILLED': 'Completed',
	'models.contract_terms.fields.engagement.PAYEE': 'Payee (not employed)',
	'models.workplace_case_catalog_entry.label': 'Workplace cases',
	'models.workplace_case_catalog_entry.singular': 'Workplace case',
	'models.shift_definition.label': 'Shift definitions',
	'models.shift_definition.singular': 'Shift definition',
	'models.shift_pattern.label': 'Shift patterns',
	'models.shift_pattern.singular': 'Shift pattern',
	'models.adhoc_catalog_entry.label': 'Ad hoc payments',
	'models.adhoc_catalog_entry.singular': 'Ad hoc payment',
	'models.loan_catalog_entry.label': 'Loans',
	'models.loan_catalog_entry.singular': 'Loan',
	'models.loan_catalog_entry_repayment.label': 'Loan repayments',
	'models.loan_catalog_entry_repayment.singular': 'Loan repayment',
	'models.loan_catalog_entry_repayment.fields.loan_id': 'Loan',
	'models.loan_catalog_entry_repayment.fields.kind': 'Kind',
	'models.loan_catalog_entry_repayment.fields.kind.INSTALMENT': 'Instalment',
	'models.loan_catalog_entry_repayment.fields.kind.FINAL_SETTLEMENT': 'Final settlement',
	'loan.repayments': 'Repayments',
	'loan.recalculate': 'Generate repayments',
	'loan.regenerate': 'Regenerate repayments',
	'loan.month_overlap': 'Only one repayment is allowed per loan in each month.',
	'loan.generate_title': 'Regenerate repayments?',
	'loan.generate_body':
		'Open repayments are replaced with an even monthly schedule. Repayments already included in payroll stay as they are.',
	'loan.must_equal_principal': 'Repayments must add up to the principal.',
	'loan.sealed_exceeds': 'Instalments already paid exceed the principal.',
	'loan.no_months': 'The repayment period has no month left to schedule.',
	'loan.invalid_dates': 'Every repayment date must fall within the repayment period.',
	'loan.repayment_amount': 'Amount',
	'loan.column_date': 'Month',
	'loan.add_repayment': 'Add repayment',
	'loan.add_repayment_hint': 'Add one repayment row for a month the schedule leaves open.',
	'loan.schedule_hint':
		'Generate the unpaid monthly repayments from the principal and period; repayments already in payroll stay.',
	'loan.no_repayments': 'No repayments yet.',
	'loan.remove_repayment': 'Remove repayment',
	'loan.amount_invalid': 'Repayment amounts must be positive and use the currency’s minor units.',
	'loan.principal_required': 'Enter the principal actually lent.',
	'loan.period_required': 'Choose the first and last repayment months.',
	'entry.included_in_payroll': 'Included in payroll',
	'models.leave_catalog_entry.label': 'Leave entries',
	'models.leave_catalog_entry.singular': 'Leave entry',
	'models.claim_catalog_entry.label': 'Claims',
	'models.claim_catalog_entry.singular': 'Claim',
	'references.title': 'Instrument',
	'references.locator': 'Article or section',
	'references.url': 'Link to the official text',
	'references.quote': 'Quoted wording',
	'references.effective_from': 'In force from',
	'references.details': 'Reference details',
	'references.open_official_text': 'Open the official text',
	'models.obligation.fields.title': 'Task',
	'models.obligation.fields.state': 'Status',
	'models.obligation.fields.fulfilled_on': 'Completed on',
	'models.workplace_case_catalog_entry.fields.scheduled_on': 'Scheduled event date',
	'models.workplace_case_catalog_entry.fields.entity_id': 'Legal entity',
	'v2.on_cycle': 'On-cycle payroll',
	'v2.off_cycle': 'Off-cycle payroll',
	'v2.settings_help':
		'Manage effective legal versions, rates, benefits, statutory schemes and source-event rules.',
	'v2.payslips': 'Payslips',
	'payslip.card_basic': 'Basic',
	'payslip.card_gross': 'Gross',
	'payslip.card_net': 'Net',
	'v2.create_run': 'Create payroll',
	'v2.leave_requests': 'Leave entries',
	'v2.leave_help':
		'Dated leave sessions. An entry draws on its window once saved, and deleting it gives the days back.',
	'v2.loans_help':
		'Record disbursements and allocated repayments against their original loan. Rehires retain the person’s outstanding principal.',
	'v2.no_rosters': 'No employees with a contract in force for this entity.',
	'v2.work_help':
		'Plan and validate the whole affected month. Actual attendance remains evidenced in dated revisions.',
	'v2.balances': 'Balances',
	'balance.adjust': 'Adjust balance',
	'balance.adjust_help':
		'Adds to or takes from one leave row’s days or one claim row’s limit, in the window that holds the date. An adjustment cannot be edited or deleted: correct a mistake with an opposite one.',
	'balance.date': 'Date',
	'balance.row': 'Leave or claim row',
	'balance.days': 'Days, in half days (negative takes away)',
	'balance.hours': 'Hours (negative takes away)',
	'balance.money': 'Amount (negative takes away)',
	'balance.note': 'Cause',
	'balance.adjusted': 'Balance adjusted',
	'balance.item': 'Item',
	'balance.window': 'Window',
	'balance.entitled': 'Entitled or limit',
	'balance.carried': 'Carried',
	'balance.used': 'Used or paid',
	'balance.left': 'Left',
	'balance.overview': 'Balance overview',
	'balance.overview_help':
		'What is left today: each leave and claim row in the window in force. Hover an item for its rule.',
	'balance.none': 'Nothing owed',
	'balance.none_help':
		'Leave of the law in force that gives this person nothing today, and what would change it. Hover an item for its rule.',
	'balance.why': 'Why',
	'balance.why.gender_missing': 'Gender is not recorded on the profile',
	'balance.why.marital_status_missing': 'Marital status is not recorded under Statutory parameters',
	'balance.why.for': 'For {value} employees only',
	'balance.why.engagement': 'For part-time employees only',
	'balance.why.full_time': 'For full-time employees only',
	'balance.why.adjustment': 'Holds only what an adjustment on the Ledger tab adds',
	'balance.why.employer': 'For state-owned employers only',
	'balance.why.child': 'Opens when a child with a date of birth is recorded under Family',
	'balance.why.event': 'Opens when one of these events is recorded on the contract: {kinds}',
	'balance.why.child_or_event':
		'Opens when a child with a date of birth is recorded under Family, or one of these events on the contract: {kinds}',
	'balance.why.lapsed': 'Lapsed: it had to be taken by {date}',
	'balance.why.service': 'From {date}, when the service it asks for is reached',
	'balance.why.rule': 'Its rule gives this person nothing today',
	'balance.why.failed': 'Could not be worked out: {message}',
	'balance.history': 'Earlier windows',
	'balance.unit': 'Unit',
	'balance.unit.DAY': 'days',
	'balance.unit.HOUR': 'hours',
	'balance.unit.MONEY': 'amount',
	'balance.paid': 'Paid this tax year',
	'balance.paid_help':
		'Statutory contributions and pay totals the payslips paid. They are amounts paid, not balances left.',
	'balance.paid_amount': 'Paid',
	'balance.ledger_help':
		'Every row that moved this balance, newest first. New adds HR’s manual adjustment.',
	'balance.ledger': 'Ledger',
	'balance.window.Y': 'Year from',
	'balance.window.M': 'Month',
	'balance.window.S': 'Service year from',
	'balance.window.B': 'Block from',
	'balance.window.L': 'Since',
	'balance.window.E': 'Event on',
	'balance.source.manual': 'HR adjustment',
	'balance.source.entitlement': 'Entitlement sync',
	'balance.source.retention': 'Old window closed',
	'balance.source.payroll_run': 'Payroll run',
	'balance.source.leave_catalog_entry': 'Leave entry',
	'balance.source.claim_catalog_entry': 'Claim',
	'balance.source.adhoc_catalog_entry': 'Ad hoc entry',
	'balance.leave': 'Leave',
	'balance.claim': 'Claims',
	'v2.profile': 'Profile',
	'v2.face_status': 'Face enrolment status',
	'v2.update_face': 'Update face',
	'v2.approve_face': 'Approve enrolment',
	'v2.reject_face': 'Reject enrolment',
	'v2.suspend_face': 'Suspend face access',
	'v2.reinstate_face': 'Reinstate face access',
	// refusal keys, field help and captions, kept out of the models
	'errors.jurisdiction_paid_keeps':
		'Companies under this law have closed runs, and their payslips are amounts in its currency. The currency stays.',
	'errors.workplace_case_missing_inputs': 'This case needs {inputs}.',
	'models.workplace_case_catalog_entry.help.severity':
		'The injury or loss classification. Non-injury cases such as harassment or data mishandling use N/A.',
	'models.workplace_case_catalog_entry.fields.evidence_file': 'Document',
	'errors.leave_entry_needs_day': 'A leave entry needs at least one day.',
	'errors.statutory_source_person_activates': 'A person activates a source research proposes.',
	'models.employee_balance.fields.kept_from': 'Leave counted from',
	'models.employee_balance.help.kept_from':
		'The leave year holding this day is worked out whole. A leave year that ended before it gives nothing by itself: enter what was left of it as an adjustment dated in it, and that carries.',
	'errors.employee_balance_ledger_only':
		'Only the ledger moves a balance, an admin included. Key an entry, or a manual adjustment on the employee profile.',
	'errors.contract_terms_clears': 'Only an agreed term can be taken away.',
	'errors.contract_terms_required':
		'Choose an engagement and enter normal hours per day, hours per week and days per week.',
	'models.contract_terms.label': 'Contract terms',
	'models.contract_terms.singular': 'Change of contract terms',
	'models.contract_terms.fields.clears': 'Taken away from this date',
	'models.contract_terms.help.effective_from':
		'The day these terms start to apply: the first of a month, or the stint’s first day. A date after today is not yet in force.',
	'models.contract_terms.help.clears':
		'Names of the terms above that stop applying from this date. An empty field means unchanged.',
	'models.statutory_parameters.label': 'Statutory parameters',
	'models.statutory_parameters.singular': 'Change of statutory parameters',
	'models.statutory_parameters.fields.parameters': 'Jurisdiction parameters',
	'models.statutory_parameters.fields.clears': 'Taken away from this date',
	'models.statutory_parameters.help.effective_from':
		'The day these parameters start to apply: the first of a month, or the stint’s first day. A date after today is not yet in force.',
	'models.statutory_parameters.help.clears':
		'Names of the fields above that stop applying from this date. An empty field means unchanged.',
	'models.dependant.label': 'Dependants',
	'models.dependant.singular': 'Dependant',
	'models.employee_profile.help.date_of_birth':
		'A particular that never changes: correcting it works out every closed month of the person again.',
	'errors.statutory_finding_starts_proposed': 'A statutory finding starts as proposed.',
	'errors.statutory_finding_missing':
		'Something of this finding is still missing. Clear “Missing” once it is published, then confirm.',
	'errors.statutory_finding_close_reason': 'Say in the notes why this open point is closed.',
	'errors.statutory_finding_person_verifies': 'A person verifies a statutory finding.',
	'errors.statutory_finding_structural':
		'A structural finding needs the template extended; data cannot carry it.',
	'errors.statutory_finding_official_source':
		'Confirming a finding needs an official https source.',
	'errors.statutory_finding_quote': 'Confirming a finding needs its quoted source.',
	'errors.statutory_finding_changes_drafted': 'Confirming a finding needs its changes drafted.',
	'errors.shift_pattern_one_shape': 'A shift pattern is either a weekday map or a cycle, not both.',
	'models.shift_pattern.help.pattern.week_start':
		'The weekday the statutory week opens on. The contract period owns the dates.',
	'models.shift_pattern.help.pattern.cycle':
		'A repeating rotation longer than a week. Its first day is the pattern effective start; use days for a weekly pattern.',
	'errors.pay_group_paid_schedule':
		'This group has closed runs, and its frequency names their periods. Make a new group for the new frequency, and move people to it from the first of a month.',
	'errors.pay_group_no_pay_day':
		'Every weekday of {group} is non-working, so its pay day has no working day to move to. Leave a working weekday, or pay on the day itself.',
	'models.pay_group.fields.true_as_of': 'True as of',
	'models.pay_group.help.true_as_of':
		'These facts hold from this day. Correcting one works out every month since again.',
	'models.pay_group.help.name':
		'What HR calls this payroll, such as Monthly staff or Semi-monthly.',
	'models.pay_group.help.payment_schedule.pay_days':
		'The day each cycle part pays, in order; the last entry repeats. A day past the month end pays on the last day.',
	'errors.entity_code_blank':
		'An entered company code must contain a nonblank business identifier. Enter the code, or leave the field empty.',
	'errors.entity_jurisdiction_linked':
		'This company has changes or contracts linked to its jurisdiction. Create a separate company for a different jurisdiction.',
	'models.entity.help.code':
		'The company’s stable business code for imports and cross-references. This is separate from its immutable record ID, name, jurisdiction and dated registration numbers.',
	'models.entity.help.representative_name':
		'The responsible person the law names for filing and registration duties.',
	'models.entity_change.help.pay_methods':
		"The employer's own pay methods. Each applies only where it pays at least the law; otherwise the law stands.",
	'models.entity_change.fields.pay_methods.overtime_hour_basis': 'Overtime hour rate',
	'models.entity_change.help.pay_methods.overtime_hour_basis':
		"What one overtime hour is priced on. Statutory: the hour rate the law works out. Contract weekly: the monthly wage × 12 ÷ (52 × the contract's weekly hours). It changes the overtime lines of a payslip.",
	'models.entity_change.fields.pay_methods.rest_day_hourly_multiplier': 'Rest-day hour multiple',
	'models.entity_change.help.pay_methods.rest_day_hourly_multiplier':
		'Every hour worked on a rest day pays this multiple of the hour rate. Leave empty to pay what the law pays. It changes the rest-day work lines of a payslip.',
	'models.entity_change.fields.pay_methods.night_differential_basis': 'Night premium hours',
	'models.entity_change.help.pay_methods.night_differential_basis':
		'Which hours earn the night premium. Worked: the hours worked inside the night window. Clock span: every clocked hour in the window, unpaid breaks and overtime included, at the ordinary hour rate. Whole night: a worked night shift earns eight full hours of premium at the day’s rate. It changes the night premium line of a payslip. Only the Philippines’ rows read it; it changes nothing in other countries.',
	'models.entity_change.fields.pay_methods.contribution_split':
		'Contributions over two runs a month',
	'models.entity_change.help.pay_methods.contribution_split':
		'How a month’s contributions fall on the two payslips of a twice-monthly group. Even: half on each. First run: the whole month on the first payslip, on an estimate, and the second settles the month’s actual wages. Only the Philippines’ rows read it; it changes nothing in other countries.',
	'models.entity_change.fields.pay_methods.health_billing': 'Health insurance billing',
	'models.entity_change.help.pay_methods.health_billing':
		'Which payslip charges a month’s health insurance. Current: each month’s own payslip. Arrears: the next month’s, so the month someone joins charges nothing and their last payslip charges two months. Over an employment the same contributions are paid. Only Indonesia’s BPJS Kesehatan rows read it; it changes nothing in other countries.',
	'models.entity_change.fields.pay_methods.benefit_exclusion': 'Benefits over their tax-free limit',
	'models.entity_change.help.pay_methods.benefit_exclusion':
		'How a benefit paid past its own tax-free limit is taxed. Pooled: the excess joins the yearly exclusion for bonuses and benefits. Excess taxed: it is taxed on the payslip of the month it is paid. The year’s last payslip settles either way, so only the month the tax is withheld changes. Only the Philippines’ rows read it; it changes nothing in other countries.',
	'models.entity_change.fields.pay_methods.paid_leave': 'Leave the company pays',
	'models.entity_change.help.pay_methods.paid_leave':
		'Leave codes the company pays in full by its own policy where the law leaves them unpaid, such as emergency leave. No statute requires it; it only ever pays more than the law. It changes the leave and no-pay lines of a payslip.',
	'models.entity_change.help.statutory_parameters':
		"The entity data the jurisdiction's entity statutory parameters declares.",
	'models.entity.fields.true_as_of': 'True as of',
	'models.entity.help.true_as_of':
		'These facts hold from this day. Correcting one works out every month since again.',
	'models.entity.help.time_zone':
		"The zone this entity's payroll windows and rostered days are counted in. Left empty on a new entity, it is its jurisdiction's.",
	'models.entity.fields.late_notice_minutes': 'Late notice after (minutes)',
	'models.entity.help.late_notice_minutes':
		'A clock-in or missing attendance this many minutes or more after the start of a rostered shift reminds the employee and notifies the people below, once per day. Leave it empty to send none.',
	'models.entity.fields.late_notice_policies': 'Notify about late or missing attendance',
	'models.entity.help.late_notice_policies':
		'Everyone holding one of these access policies gets the late clock-in and missing-attendance flags.',
	'models.roster_entry.help.consent':
		'The signed per-day consent for night work and overtime while raising a child under 12 months. Pregnancy never takes consent.',
	'errors.ledger_entry_names_its_movement':
		'A ledger row names its source, period, measure and amount.',
	'errors.ledger_entry_posting_only':
		"Only posting, sync and HR's manual adjustments write the ledger, an admin included.",
	'models.ledger_entry.help.account': 'Catalogue family key, for example leave or claim.',
	'models.ledger_entry.help.code': 'Account code inside the family, for example ANNUAL_LEAVE.',
	'models.ledger_entry.help.period':
		'The window the value belongs to, for example MY.S.2026-03-05.',
	'models.ledger_entry.help.measure': 'What is held in that window.',
	'models.ledger_entry.help.source':
		'What caused this movement. Plain text, so a movement outlives what caused it.',
	'models.ledger_entry.help.note': "The cause of HR's manual adjustment.",
	'errors.employee_profile_invitation_links':
		'Only an accepted invitation links a profile to a login. Create the profile without a login; it is linked when the person accepts their invitation.',
	'errors.payroll_run_choose_group': 'Choose the pay group this run pays.',
	'errors.payroll_run_group_other_company': 'The pay group belongs to another company.',
	'errors.payroll_run_not_a_cycle': '{period} is not a pay cycle of {group}.',
	'errors.payroll_run_cycle_not_started':
		'{period} begins on {from}: it can be closed once it has begun.',
	'errors.employment_no_law':
		'No law is in force for this company: confirm its jurisdiction’s law first.',
	'errors.payroll_run_later_ran':
		'{later} is closed, so {period} can no longer have a run. Its changes are paid by the next run.',
	'errors.payroll_run_pay_prior_first': '{prior} is not closed yet. Close it before {period}.',
	'errors.payroll_run_waiting':
		'A run for the same people ({period}) is waiting for approval. Try again once that is decided.',
	'errors.payroll_run_close_or_reopen': 'Close runs or reopen them, not both at once.',
	'errors.payroll_run_reopen_later_first':
		'The payroll run for {period} was closed after this one. Reopen that run first.',
	'errors.payroll_run_reopen_task_done':
		'“{task}” is already marked as done, so this run stays closed. Correct the record instead: the next run pays, or takes back, the difference.',
	'errors.payroll_run_reopen_task_waived':
		'“{task}” was waived for this run. Reopen that task first, then the run.',
	'errors.payroll_run_worked_out_again':
		'Another run for the same people closed since this one was worked out. It is being worked out again: check it and close it then.',
	'errors.payroll_run_cycle_paid':
		'The run for {period} already covers {from} to {to} for {group}. Run the first cycle after it.',
	'errors.payroll_run_no_law': 'No {code} law is in force on {date}.',
	'errors.payroll_run_choose_pays':
		'Choose what this run pays: entries that are approved and not paid yet, or people whose closed months are to be put right.',
	'errors.adhoc_entry_paid_by': 'A closed run shows what it paid. That cannot be changed by hand.',
	'errors.payroll_run_on_cycle_only':
		'“{item}” is paid on the on-cycle run only. Take it off this run.',
	'errors.payroll_run_not_in_group':
		'Someone in this run is not paid by this pay group in its period: they are in another group, or were not employed. Run it for their own pay group, on the period of their last day.',
	'errors.payroll_run_carry_takes_back':
		'This run would take money back from someone it pays too little. Leave it to their next on-cycle run, or recover it from them directly.',
	'errors.payroll_run_moved_company':
		'Someone in this run moved between companies this month. Pay this on the on-cycle run.',
	'errors.payroll_run_validation_failed': '{detail}',
	'errors.obligation_recovery_run_missing':
		'No closed payroll run for {period} raised this recovery task.',
	'errors.obligation_recovery_already_carried':
		'A later payroll run already took back what {period} left, so it cannot also be recovered outside payroll.',
	'models.contract_terms.help.engagement':
		'The contracted role. PAYEE is paid without employment (a commission agent), outside the headcount and separations.',
	'models.employment.help.effective_range':
		'The first and last day of this stint with the company, open while employed. A rehire, and a move to another company, is a new stint; ending it records how it ended.',
	'models.employment.help.service_started_on':
		'Only for service credited from elsewhere. Service is otherwise worked out from the stints under this jurisdiction: the current unbroken one, or every one, rehires included, where the profile counts every stint.',
	'models.contract_terms.help.signed_on': 'The actual date this employment agreement was signed.',
	'models.contract_terms.help.probation_period':
		'The original agreed probation dates. Salary amendments retain these dates; they do not start another probation.',
	'models.contract_terms.help.normal_hours_per_day':
		'The ordinary hours of one working day. Every overtime, leave and statutory hour reads it.',
	'models.contract_terms.help.normal_hours_per_week': 'The ordinary hours of one working week.',
	'models.contract_terms.help.normal_days_per_week': 'The ordinary working days of one week.',
	'models.contract_terms.help.employer_bears_income_tax':
		'The agreement makes the employer bear the employee’s income tax. The jurisdiction formula determines any required gross-up.',
	'models.contract_terms.help.employee_borne_tax_items':
		'Where the employer bears the income tax: the agreed allowances whose tax the employee still pays, at their own rate.',
	'models.contract_terms.fields.dock_undertime': 'Deduct undertime minutes',
	'models.contract_terms.help.dock_undertime':
		'Deducts exact unworked shift minutes (late arrival or early departure) from paid basic at the proportional minute rate, floored to the minor unit. Changing this works out closed months again in the next run.',
	'models.contract_terms.fields.cumulative_service': 'Count every stint',
	'models.contract_terms.help.cumulative_service':
		'Service counts every stint at the employer, rehires included. Off, only the current unbroken stint counts: the statutory continuous service.',
	'models.contract_terms.help.work_region':
		'The worksite region key the jurisdiction minimum-wage tables use, where it differs from the employer region.',
	'models.contract_terms.help.worksite':
		'The establishment or site the person works at, where the law applies thresholds by site.',
	'models.contract_terms.help.annual_leave_carry_limit_days':
		'An agreed contractual limit for carrying annual leave into the next leave year.',
	'models.contract_terms.help.allowances':
		'The agreed allowances, keyed by the catalog code; the catalog row carries how each behaves.',
	'models.employment.help.events':
		'Dated statutory events in this stint: illness, bereavement, marriage, work injury, confinement and similar. A child is a dependant; termination is the stint’s last day and reason.',
	'models.dependant.fields.effective_range': 'True as of',
	'models.dependant.help.effective_range':
		'These facts hold from this day. Correcting one works out every month since again. Give a last day when it ends. When only an income or a disability changed, end this row and add one from that day.',
	'models.employment.help.ending':
		'How the stint ended, recorded with its last day: an exit with its answers, or a transfer to the stint that continues it. Nothing is worked out from dates or from other stints.',
	'models.statutory_parameters.help.parameters':
		"The employee data the jurisdiction's employee statutory parameters declares. A change that sets it replaces it whole.",
	'errors.contract_terms_rate_positive':
		'Add a rate, choose a unit and enter an amount greater than zero.',
	'errors.contract_terms_hours_per_day':
		'The normal hours a day must be within the jurisdiction’s contract limits.',
	'errors.contract_terms_hours_per_week':
		'The normal hours a week must be within the jurisdiction’s contract limits.',
	'errors.contract_terms_days_allowed':
		'The normal days a week must be one the jurisdiction allows.',
	'errors.contract_terms_days_per_week':
		'The normal days a week must be within the jurisdiction’s contract limits.',
	'errors.contract_terms_choose_pay_group':
		'Choose a pay group. If the list is empty, create one under Entities → Pay groups.',
	'errors.contract_terms_pay_group_other_company': 'The pay group belongs to another company.',
	'errors.contract_terms_shift_pattern_other_company':
		'The shift pattern belongs to another company.',
	'errors.contract_terms_shift_overlong':
		"Shift {code} lasts {lasts}h, longer than the contract's {hours} normal hours per day.",
	'errors.contract_terms_work_category':
		"Choose one of the jurisdiction's statutory work categories.",
	'errors.contract_terms_work_region': "Choose one of the jurisdiction's declared work regions.",
	'errors.employment_change_date':
		'A change to terms or statutory parameters is dated the first of a month, or the stint’s first day, and lies inside the stint. A stint’s first terms start on its first day: move them with it.',
	'errors.dependant_born_ahead':
		'A date of birth is not after today. For a child not yet born, give the expected date.',
	'errors.employment_service_after_start':
		'Service begins on or before the stint starts; it never starts after the stint that records it.',
	'errors.employment_last_day_needs_ending':
		'A last day needs how the employment ended: terminate it, or transfer it to the employment that continues it.',
	'errors.employment_exit_needs_ground':
		'An exit names its ground: choose why the employment ended.',
	'errors.employment_ending_needs_last_day':
		'An employment with no last day has not ended: set its last day, or clear how it ended.',
	'errors.employment_ending_names_next':
		'An employment that ends in another names the same person’s later employment. A transfer stays under one law: a move to a company under another law is recorded as an exit.',
	'errors.employee_own_profile_documents': 'Update particulars and documents on your own profile.',
	'errors.particulars_confirmed_by_another':
		'Only the person can confirm their own details, in Employee Self-Service.',
	'errors.particulars_confirmed_other_day': 'Details are confirmed on the day: use today’s date.',
	'errors.employee_own_claim_submit': 'Submit a claim for your own employment.',
	'errors.employee_own_claim_update': 'Update your own claim.',
	'errors.employee_own_leave_request': 'Request leave on your own employment.',
	'errors.employee_own_leave_update': 'Update leave on your own employment.',
	'errors.no_approver': 'No team can decide this request. Ask an administrator to check the teams.',
	'errors.no_manager':
		'You have no manager in your company to decide this request: no team above yours has a member there. Ask an administrator to set your team’s parent in Settings, or ask HR to key it.',
	'errors.roster_day_priced': 'Payroll for this day is closed. Ask HR to correct it.',
	'errors.kiosk_face_enrollment_undo':
		'A kiosk enrols or refreshes a face; it never undoes an approval.',
	'models.payroll_run.syncs.ocbc_fast.schema.fields.line': 'Record',
	'models.payroll_run.syncs.metro_bank.schema.fields.line': 'Record',
	'models.claim_catalog_entry.syncs.sheet.schema.fields.employee_number': 'Employee number',
	'models.adhoc_catalog_entry.syncs.sheet.schema.fields.employee_number': 'Employee number',
	'models.leave_catalog_entry.syncs.sheet.schema.fields.employee_number': 'Employee number',
	'models.leave_catalog_entry.syncs.sheet.schema.fields.from': 'From',
	'models.leave_catalog_entry.syncs.sheet.schema.fields.from_part': 'From part',
	'models.leave_catalog_entry.syncs.sheet.schema.fields.to': 'To',
	'models.leave_catalog_entry.syncs.sheet.schema.fields.to_part': 'To part',
	'models.leave_catalog_entry.syncs.sheet.schema.fields.days': 'Days',
	'models.loan_catalog_entry.syncs.loans.schema.fields.employee_number': 'Employee number',
	'models.loan_catalog_entry.syncs.loans.schema.fields.quantity': 'Principal',
	'models.loan_catalog_entry.syncs.loans.schema.fields.repayment_from': 'Repayment from',
	'models.loan_catalog_entry.syncs.loans.schema.fields.repayment_to': 'Repayment to',
	'models.loan_catalog_entry.syncs.repayments.schema.fields.employee_number': 'Employee number',
	'models.loan_catalog_entry.syncs.repayments.schema.fields.loan_code': 'Loan code',
	'models.loan_catalog_entry.syncs.repayments.schema.fields.loan_id': 'Loan id',
	'models.loan_catalog_entry.syncs.repayments.schema.fields.amount': 'Amount',
	'models.loan_catalog_entry.syncs.repayments.schema.fields.paid_on': 'Paid on',
	'models.workplace_case_catalog_entry.syncs.sheet.schema.fields.employee_number':
		'Employee number',
	'models.holiday.syncs.sheet.schema.fields.company': 'Company',
	'models.roster_entry.syncs.plan.schema.fields.employee_number': 'Employee number',
	'models.roster_entry.syncs.plan.schema.fields.work_date': 'Date',
	'models.roster_entry.syncs.plan.schema.fields.shift_code': 'Shift',
	'models.roster_entry.syncs.plan.schema.fields.planned_ot_start': 'Planned OT start',
	'models.roster_entry.syncs.plan.schema.fields.planned_ot_end': 'Planned OT end',
	'models.roster_entry.syncs.plan.schema.fields.ot_as_time_off': 'OT as time off',
	'models.roster_entry.syncs.plan.schema.fields.consent_night_work': 'Consent to night work',
	'models.roster_entry.syncs.plan.schema.fields.consent_overtime': 'Consent to overtime',
	'models.roster_entry.syncs.plan.schema.fields.consent_reference': 'Consent reference',
	'models.roster_entry.syncs.work_entries.schema.fields.employee_number': 'Employee number',
	'models.roster_entry.syncs.work_entries.schema.fields.work_date': 'Date',
	'models.roster_entry.syncs.work_entries.schema.fields.clock_in': 'Clock in',
	'models.roster_entry.syncs.work_entries.schema.fields.clock_out': 'Clock out',
	'models.claim_catalog_entry.fields.incurred_on': 'Incurred on',
	'models.adhoc_catalog_entry.fields.description': 'Description',
	'models.adhoc_catalog_entry.fields.quantity': 'Quantity',
	'models.adhoc_catalog_entry.fields.incurred_on': 'Incurred on',
	'models.workplace_case_catalog_entry.fields.kind': 'Kind',
	'models.workplace_case_catalog_entry.fields.severity': 'Severity',
	'models.workplace_case_catalog_entry.fields.opened_on': 'Opened on',
	'models.workplace_case_catalog_entry.fields.closed_on': 'Closed on',
	'models.workplace_case_catalog_entry.fields.inputs': 'Inputs',
	'models.holiday.fields.date': 'Date',
	'models.holiday.fields.name': 'Name',
	'models.holiday.fields.kind': 'Kind',
	'models.holiday.fields.replaces': 'Replaces',
	'errors.payroll_refused': '{message}',
	'errors.deduction_cap_exceeded':
		'This takes {month}’s deductions to {total}, past the statutory cap of {percent}% of the month’s agreed wages ({limit}). Spread it over more months or lower it.',
	'models.entity_change.fields.pay_methods.overtime_hour_basis.STATUTORY': 'Statutory',
	'models.entity_change.fields.pay_methods.overtime_hour_basis.CONTRACT_WEEKLY':
		'Contract weekly hours',
	'models.entity_change.fields.pay_methods.night_differential_basis.WORKED': 'Hours worked',
	'models.entity_change.fields.pay_methods.night_differential_basis.CLOCK_SPAN': 'Clocked span',
	'models.entity_change.fields.pay_methods.night_differential_basis.WHOLE_NIGHT': 'Whole night',
	'models.entity_change.fields.pay_methods.contribution_split.EVEN': 'Even',
	'models.entity_change.fields.pay_methods.contribution_split.FIRST_RUN': 'First run',
	'models.entity_change.fields.pay_methods.health_billing.CURRENT': 'Current month',
	'models.entity_change.fields.pay_methods.health_billing.ARREARS': 'In arrears',
	'models.entity_change.fields.pay_methods.benefit_exclusion.POOLED': 'Pooled',
	'models.entity_change.fields.pay_methods.benefit_exclusion.EXCESS_TAXED': 'Excess taxed',
	'models.employment.fields.events.kind': 'Event',
	'models.employment.fields.events.on': 'On',
	'models.employment.fields.events.opened_on': 'Leave from',
	'models.employment.fields.events.ended_on': 'Ended on',
	'models.employment.fields.events.allocated_days': 'Allocated days',
	'models.law.fields.direction.ADD': 'Adds',
	'models.law.fields.direction.DEDUCT': 'Deducts',
	'models.law.fields.assessed.EARNED': 'Month earned',
	'models.law.fields.assessed.PAID': 'Month paid',
	'models.law.fields.kind.CONTRIBUTION': 'Contribution',
	'models.law.fields.kind.TAX': 'Tax',
	'models.law.fields.balance_window.MONTH': 'Month',
	'models.law.fields.balance_window.YEAR': 'Year',
	'models.law.help.eligibility': 'Who the row applies to.',
	'models.law.help.conversion': 'How the entry or the agreed amount becomes money.',
	'models.law.help.paid_share':
		'The share of a normal day a day of this leave pays: empty is full pay, 0 is no pay, 0.5 is half pay.',
	'models.law.help.payout': 'What a day paid out pays. Its presence makes the row cashable.',
	'law_family.jurisdiction': 'General and lookup',
	'law_family.subtotal': 'Subtotals',
	'law_family.allowance_catalog': 'Allowances',
	'law_family.overtime_catalog': 'Overtime and work',
	'law_family.statutory_contribution_catalog': 'Statutory contributions',
	'law_family.leave_catalog': 'Leave',
	'law_family.claim_catalog': 'Claims',
	'law_family.adhoc_catalog': 'Ad hoc',
	'law_family.loan_catalog': 'Loans',
	'law_family.work_event_catalog': 'Work events',
	'law_family.workplace_case_catalog': 'Workplace cases',
	'law_family.registered_rule': 'Registered rules',
	'law_family.registered_effect': 'Registered behaviour',
	'law_family_about.subtotal':
		'The one chain every payslip follows, top to bottom. Each subtotal is the one before it plus the lines posted to it, and can read every earlier value.',
	'law_family_about.allowance_catalog':
		'Recurring contractual additions. Each row states who is eligible, how the amount is calculated (a prorated amount reads the share of the period paid) and whether it counts toward the ordinary rate.',
	'law_family_about.overtime_catalog':
		'Work-pattern pricing. Each row states eligibility, the paid multiplier or amount and whether the line adds or deducts.',
	'law_family_about.statutory_contribution_catalog':
		'Statutory schemes and their employee and employer amounts, dependencies and balance windows. The engine posts each scheme once per period.',
	'law_family_about.leave_catalog':
		'Leave and absence rules. Each row states eligibility, what the leave is worth (empty: a normal paid day; 0: no pay) and the subtotal that receives the difference.',
	'law_family_about.claim_catalog':
		'Employee claims and reimbursements. Each row states eligibility and what the claim reimburses.',
	'law_family_about.adhoc_catalog':
		'One-off payments and deductions. Each row states eligibility, the amount, whether an off-cycle run may pay it and whether the line adds or deducts.',
	'law_family_about.loan_catalog':
		'Loan and salary-advance types. Each row states who may be given the loan (checked when the loan is recorded) and the subtotal its repayments are deducted at.',
	'law_family_about.workplace_case_catalog':
		'Workplace cases such as accidents, harassment or data breaches. Each row declares the events and the lookup that drives the case workflow.',
	'law_family_about.work_event_catalog':
		'Event types such as a heat period, hurricane or epidemic. A work event names this row by its code; the row itself is the type, with no separate category enum.',
	'law_row.section.definition': 'Definition',
	'law_row.section.rule': 'Rule',
	'law_row.section.posting': 'Posting',
	'law_row.section.configuration': 'Configuration',
	'law_row.section.reads': 'Reads',
	'law_row.section.effect': 'Effect',
	'law_row.hint.configuration': 'Lookup values and source references used by the rule.',
	'law_row.hint.allowance_catalog.definition':
		'The catalog row: its identity and the agreement it prices.',
	'law_row.hint.allowance_catalog.rule':
		'Who is eligible, how much is paid, and the economic date of the ledger line.',
	'law_row.hint.allowance_catalog.posting': 'Where the amount lands and whether it is rated.',
	'law_row.hint.overtime_catalog.definition':
		'The catalog row: its identity and the work pattern it prices.',
	'law_row.hint.overtime_catalog.rule':
		'Eligibility, the paid multiplier and the economic date of the ledger line.',
	'law_row.hint.overtime_catalog.posting': 'The subtotal and direction of the priced hours.',
	'law_row.hint.statutory_contribution_catalog.definition': 'The scheme and its identity.',
	'law_row.hint.statutory_contribution_catalog.rule':
		'Eligibility and the employee and employer amounts.',
	'law_row.hint.statutory_contribution_catalog.posting':
		'The subtotals, scheme kind and balance window.',
	'law_row.hint.leave_catalog.definition': 'The leave type, its identity and how it is paid.',
	'law_row.hint.leave_catalog.rule':
		'Eligibility, the share of a normal day a slot pays and what a cashed-out entry pays.',
	'law_row.hint.leave_catalog.posting': 'The subtotal that receives a payout.',
	'law_row.hint.claim_catalog.definition': 'The claim type, its identity and the entry it prices.',
	'law_row.hint.claim_catalog.rule':
		'Eligibility and the claim conversion; the entry owns the economic date.',
	'law_row.hint.claim_catalog.posting': 'The subtotal that receives the reimbursement.',
	'law_row.hint.adhoc_catalog.definition': 'The one-off payment or deduction and its identity.',
	'law_row.hint.adhoc_catalog.rule':
		'Eligibility, conversion and off-cycle eligibility; the entry owns the economic date.',
	'law_row.hint.adhoc_catalog.posting': 'The subtotal, direction and party of the posting.',
	'law_row.hint.loan_catalog.definition': 'The loan or salary-advance type and its identity.',
	'law_row.hint.loan_catalog.rule':
		'Who may be given this loan. Checked when a loan is recorded; a loan it refuses is not saved.',
	'law_row.hint.loan_catalog.posting': 'The subtotal that receives advances and repayments.',
	'law_row.hint.work_event_catalog.definition': 'The event type and its identity.',
	'law_row.hint.work_event_catalog.posting':
		'The subtotal that receives a priced event, where one exists.',
	'law_row.hint.workplace_case_catalog.definition': 'The case type, its identity and what it does.',
	'law_row.hint.workplace_case_catalog.configuration':
		'Events, lookup values and source references used by the workflow.',
	'law_row.hint.workplace_case_catalog.posting':
		'The subtotal that receives a priced case outcome, where one exists.',
	'law_row.hint.registered_rule.reads':
		'The rows this rule loads before it runs. Each root is the same filter builder the tables use.',
	'law_row.hint.registered_rule.rule': 'The condition and validation the rule runs.',
	'law_row.hint.registered_effect.reads':
		'The rows this effect loads before it runs, shown with the same filter builder as the tables.',
	'law_row.hint.registered_effect.effect': 'The condition and the rows the effect writes.',
	'app.settings.catalog': 'Catalog',
	'models.pay_group.fields.payment_schedule': 'Schedule',
	'models.pay_group.fields.payment_schedule.frequency': 'Frequency',
	'models.pay_group.fields.payment_schedule.frequency.MONTHLY': 'Monthly',
	'models.pay_group.fields.payment_schedule.frequency.SEMI_MONTHLY': 'Twice a month',
	'models.pay_group.fields.payment_schedule.frequency.TEN_DAY': 'Every ten days',
	'models.pay_group.fields.payment_schedule.frequency.INTEGER_MONTHS': 'Every few months',
	'models.pay_group.fields.payment_schedule.frequency.WEEKLY': 'Weekly',
	'models.pay_group.fields.payment_schedule.frequency.BIWEEKLY': 'Every two weeks',
	'models.pay_group.fields.payment_schedule.frequency.DAILY': 'Daily',
	'models.pay_group.fields.payment_schedule.pay_days': 'Pay days',
	'models.pay_group.fields.payment_schedule.pay_cutoff_day': 'Cut-off day',
	'models.pay_group.fields.payment_schedule.weekday': 'Pay weekday',
	'models.pay_group.fields.payment_schedule.month_interval': 'Months between pay days',
	'models.pay_group.fields.payment_schedule.anchor_date': 'First cycle starts on',
	'models.pay_group.fields.payment_schedule.business_day': 'When the pay day is not a business day',
	'models.pay_group.fields.payment_schedule.business_day.NONE': 'Pay on that day',
	'models.pay_group.fields.payment_schedule.business_day.PREVIOUS':
		'Pay on the business day before',
	'models.pay_group.fields.payment_schedule.business_day.NEXT': 'Pay on the business day after',
	'models.pay_group.fields.payment_schedule.non_working_weekdays': 'Non-working weekdays',
	'models.pay_group.fields.payment_schedule.short_month': 'When the month has no such day',
	'models.pay_group.fields.payment_schedule.short_month.LAST_DAY': 'Last day of the month',
	'models.pay_group.fields.payment_schedule.short_month.REFUSE': 'Refuse',
	'pay_group.pays_on': 'pays on day {days}',
	'pay_group.cutoff': 'cut-off day {day}',
	'entity.tab_shifts': 'Shifts',
	'entity.tab_shift_patterns': 'Shift patterns',
	'errors.import_employee_unknown': 'No employee of this company has the number {number}.',
	'errors.import_employee_not_employed': '{number} is not employed on {day}.',
	'errors.import_employee_ambiguous':
		'The number {number} names more than one employment on {day}.',
	'errors.import_row_repeats': 'Repeats row {earlier}.',
	'errors.import_row_recorded': 'Already recorded.',
	'errors.import_amount_zero': 'Enter an amount above zero.',
	'errors.import_leave_day': '"{day}" is not a date, alone or followed by AM or PM.',
	'errors.import_leave_long': '{from} to {to} is longer than a year.',
	'errors.import_leave_no_day':
		'Names no day of leave: enter a from date, or a days list such as 2026-03-05 AM; 2026-03-06.',
	'errors.import_loan_unknown': 'The loan code or id names none of {number}’s loans.',
	'errors.import_loan_ambiguous':
		'{number} has more than one loan of this code; enter its loan id.',
	'errors.import_case_inputs': 'Write the inputs as a JSON object, or as plain words.',
	'errors.import_case_closes_early': 'The case closes before it opens.',
	'errors.import_company_unknown': 'No company is named {company}.',
	'errors.import_shift_unknown': '{code} is not a shift code in effect on {day}.',
	'errors.import_consent_reference': 'Enter the signed consent reference.',
	'errors.import_time_unpaired': 'A start time needs its end time, and an end its start.',
	'errors.import_time_unreadable':
		'"{value}" is not a time (HH:MM) or a date and time (YYYY-MM-DD HH:MM).',
	'errors.import_time_order': 'The end time is not after the start.',
	'errors.import_clock_overlap': 'The clock in is before the clock out of {day}.',
	'component.model': 'Model',
	'component.row_limit': 'Row limit',
	'component.fields_comma': 'Fields (comma separated)',
	'component.add_model_read': 'Add a model to read',
	'component.reads_variable_ctx': 'A variable names a ctx.… fact.',
	'component.no_reads': 'No reads.',
	'component.open': 'Open',
	'component.paid': 'Paid',
	'component.add_allowance': 'Add allowance',
	'component.add_event': 'Add event',
	'component.remove_event': 'Remove event',
	'component.select_leave_type': 'Select leave type',
	'component.leave_type': 'Leave type',
	'component.half_day_hint':
		'Tap a half-day to select or deselect it. Filled buttons are selected; dimmed days are unavailable.',
	'component.days_left': '{count} d left',
	'component.days_counted': '{count} days',
	'paid_period.check': 'Check the pay dates before saving',
	'paid_period.unknown':
		'Some closed months could not be checked. Review payroll before continuing. The next payroll run carries the difference a change makes to a closed month.',
	'paid_period.proceed': 'Save anyway',
	'paid_period.title': 'This month is closed',
	'paid_period.note':
		'The closed payslip does not change. The next payroll run works the month out again and carries the difference.',
	'paid_period.confirm': 'Save correction',
	'component.employment': 'Employment',
	'obligation.what_to_do': 'What to do',
	'obligation.details': 'Details',
	'obligation.done': 'Mark as done',
	'obligation.done_confirm': 'Mark as done?',
	'obligation.done_final': 'A done task is locked and can’t be reopened.',
	'obligation.legal_basis': 'Legal basis',
	'obligation.open_run': 'Open payroll run {number} · {period}',
	'models.obligation.fields.cases': 'Cases to review',
	'obligation.case_number': 'Case {number}',
	'obligation.employee': 'Employee',
	'obligation.guidance.annual_particulars':
		'Check active employees in People for missing logins or invalid work addresses. Ask the administrator to verify the account link and email. Once linked, employees can confirm their details in Employee Self-Service.',
	'obligation.guidance.contract_renewal':
		'Review the fixed-term contract before it expires. Add a new contract terms row to renew or convert to permanent, or record the employee’s exit date on their employment.',
	'obligation.guidance.recovery':
		'An earlier-period payroll correction left an amount owed after the employee’s final payslip ended at zero. Recover the balance outside payroll (for example by demand letter), attach proof, and mark this task Completed so no future run attempts recovery again.',
	'obligation.guidance.sync_failure':
		'An entitlement or ledger rule could not evaluate for this record. Check the employee’s contract terms, statutory parameters, or the law rule under Settings, then save again to re-sync.',
	'kiosk.organization_initials_fallback': 'HR',
	'component.remove_item': 'Remove {item}',
	'component.slot_am': 'AM',
	'component.slot_pm': 'PM',
	'component.slot_aria': '{date} {part}',
	'component.days_taken': '{count} of {available} days selected, {left} left',
	'errors.invitation_incomplete':
		'The invitation check could not read all matching accounts. Review the affected staff invitations.',
	'errors.payroll_run_choose_period': 'Choose the pay cycle this run pays.',
	'notifications.invitation_review.title': 'Check the account link for {name}',
	'notifications.invitation_review.description':
		'The accepted invitation could not be matched to one employee. Verify the login and correct any conflicting contact details before retrying.',
	'notifications.annual_particulars.title': 'Confirm your personal details for {year}',
	'notifications.annual_particulars.description':
		'Open your profile, check your details, save any changes and confirm. Contact HR for changes to family or contract details.',
	'notifications.annual_particulars.action': 'Check my details',
	'notifications.contract_renewal.title':
		'Contract renewal review: {name} ({empNo}, ends {endDate})',
	'notifications.contract_renewal.description':
		'Signed contract ({engagement}) ends on {endDate}. Renew on the Contract tab or record the last working day to end the contract.',
	'notifications.late_clock_in.title': '{person} clocked in {minutes} minutes late',
	'notifications.late_clock_in.description': '{number}, the shift of {date}.',
	'notifications.late_reminder.title': 'Attendance reminder: {minutes} minutes past shift start',
	'notifications.late_reminder.description':
		'No attendance recorded for your {date} shift. Please clock in or notify HR.',
	'notifications.late_absent.title': '{person} has not clocked in ({minutes} minutes late)',
	'notifications.late_absent.description':
		'{number}, no attendance recorded for the shift of {date}.',
	'models.employee_profile.description':
		'One system identity for a person: name, contact details, documents, login, face enrolment and the particulars that never change (date of birth, identity number, gender, bank). What changes by date belongs to their stints.',
	'models.dependant.description':
		'One member of a person’s family, true from its first day to its last. Every count or flag a scheme reads (dependants, a spouse’s income, births) is worked out from these rows, and a child’s birth is a leave event.',
	'models.employee_balance.description':
		'One balance row per employee profile. Accounts are keyed by catalogue family (leave, claim, statutory contribution, …), then by account code, so the map is data rather than fixed columns.',
	'models.ledger_entry.description':
		'One immutable movement of an employee balance: an amount added to or deducted from one account key.',
	'models.employment.description':
		'One stint of a person with one company: its first and last day, how it ended and the dated life events. What was agreed and what the law is told change by date, on its terms and statutory parameters. A rehire, and a move to another company, is a new stint.',
	'models.contract_terms.description':
		'One dated change to what was agreed with a person in a stint: from its date, the terms it holds are now these. A term left empty is unchanged; one named in clears is taken away. A change is dated the first of a month, or the stint’s first day, and may be edited, moved or deleted.',
	'models.statutory_parameters.description':
		'One dated change to what the law is told about a person in a stint: from its date, the parameters it holds are now these. One left empty is unchanged; one named in clears is taken away. A change is dated the first of a month, or the stint’s first day, and may be edited, moved or deleted.',
	'models.entity.description':
		'One company. Its own fields are true as of one day and never change by date, so an edit is a correction; what changes from a date is an entity_change row.',
	'models.entity_change.description':
		'One dated change to a company: from its date, the fields it holds are now these. A field left empty is unchanged; one named in clears is taken away. A change may be edited, moved or deleted.',
	'models.entity_hr_controller.description':
		'Assigns an HR controller user to a legal entity. Users holding the entity_hr_controller policy can read and operate only on the entities they are assigned to; an entity may have multiple assigned HR controllers.',
	'models.holiday.description':
		'One observed public holiday of one legal entity on one day. Published individually. A published day corrected in a closed month is worked out again for everyone it reaches. Imported from a spreadsheet or entered by hand.',
	'models.pay_group.description':
		'One payroll of a company: the people paid together on one schedule. A company with staff paid monthly and staff paid twice a month has two. Every contract names its group, and a payroll run is for one group.',
	'models.shift_pattern.description':
		'Employer-scoped source data, validated before acceptance. An edit is a correction and works out closed months again; a change from a day is a new pattern.',
	'models.shift_definition.description':
		'Employer-scoped source data, validated before acceptance. An edit is a correction and works out closed months again; a change from a day is a new shift.',
	'models.adhoc_catalog_entry.description': 'One ad-hoc payment or deduction for an employment.',
	'models.claim_catalog_entry.description': 'One claim against an employment.',
	'models.leave_catalog_entry.description':
		'One leave request: dated half-day slots for an employment.',
	'models.leave_catalog_entry_day.description':
		'One leave slot: a dated half-day. It is corrected where it stands; if its month is closed, the next run pays the difference.',
	'models.loan_catalog_entry.description': 'One employee loan advance and its repayment period.',
	'models.loan_catalog_entry_repayment.description': 'One repayment against a loan entry.',
	'models.workplace_case_catalog_entry.description':
		'Employer-scoped source data for one declared case variant, validated before acceptance.',
	'models.jurisdiction.fields.true_as_of': 'True as of',
	'models.jurisdiction.help.true_as_of':
		'These facts hold from this day. Correcting one works out every month since again.',
	'models.jurisdiction.description':
		'One body of law a company answers to: its code, currency, time zone and tax year. What the law says on a day is its dated changes, applied oldest first.',
	'models.jurisdiction_change.description':
		'One dated change to a law. The first holds the whole law; each later one holds only what changed from its date, and a value set to null is taken away. A change may be edited, moved or deleted.',
	'models.obligation.description': 'A free-form task or reminder raised by an event.',
	'models.payroll_run.description':
		'One payment of wages to a pay group. A draft is only a calculation: it follows every change and may be deleted. Closed, it is what was paid; the next run pays or takes back what changed since. The last one closed may be reopened while no task its closing raised is done, and is then a draft again.',
	'models.payslip.description':
		'What one run pays one person: the totals, and the lines they come from.',
	'models.roster_entry.description':
		'One roster day: its planned overtime, whether that overtime is taken as time off, and actual worked intervals. It is priced under the contract version in force on its date.',
	'models.statutory_finding.description':
		'One legal instrument research found for a jurisdiction: how it fits the configuration, its sources and its review. Its changes of law are dated patches, in force only while the finding is confirmed: confirming or rejecting it decides them together. One that names what is missing is a memo: a law known of that still lacks a date, a figure or a text, which the weekly research asks for.',
	'models.statutory_source.description':
		'One official place research reads for a jurisdiction, for one catalogue family or for all of it. It outlives versions: research proposes new and moved sources, a person activates them, and each run stamps what it checked.',
	'models.work_event.description':
		'One dated real-world event affecting work: a heat period, natural disaster, epidemic or other condition. It may be entity-wide or attached to one employment, and catalog rules read its type and dates.',
	'automations.payroll_day.description':
		'Goes through a company’s open runs again as its day turns.',
	'automations.annual_particulars_notice.description':
		'On 1 January at 09:00 local time, remind active employees who have not confirmed their details this year to review them in Employee Self-Service.',
	'automations.contract_renewal.description':
		'Raise renewal obligations and notify HR when an open stint has a fixed-term contract ending within 60 days with no exit or renewal recorded.',
	'automations.invitation_profile.description':
		'Provision one employee profile for a user who accepted a staff invitation, and link it to them.',
	'automations.late_notice.description':
		'Notify configured policies on late clock-in, and remind employees and flag HR when no attendance is recorded past the late threshold for today’s shift.',
	'automations.ledger.description': 'Sync entitlements to the ledger; safe to run at any time.',
	'automations.payroll_calculation.description':
		'Work out every draft run, and keep it right until it is closed: whatever pay is worked out from changes, the people it can reach are gone through again.',
	'automations.payroll_closed.description':
		'After a run is closed or reopened, look again at the leave of the people in it, and delete the tasks a reopening took back; safe to run again.',
	'automations.registered_effects.description':
		'Apply the law’s registered effects of leave entries, claim entries and new profiles; safe to run again.',
	'automations.statutory_filing.description':
		'Files what one research agent found: proposed findings and their sources, or the dated changes it drafted for a finding. One at a time; a change is not in force until a person confirms its finding.',
	'automations.statutory_research.description':
		'Every Saturday, one research agent per family (the settings, each catalogue, the registered rules and effects) of every jurisdiction the workspace holds, whether or not a company uses it, all at once, searches official sources for an instrument that changes a value the law holds; one agent per family a finding touches drafts its dated changes from the official pages it cites. Their answers are filed as proposed findings, not in force until a person confirms one.',
	'automations.kiosk_punch.description':
		'Record one punch at an attendance kiosk: the server stamps the time, finds the work day in the company’s time zone and opens or closes the shift.',
	'automations.tax_figures.description':
		'Work out and store each open annual filing task’s tax figures from closed payslips; safe to run again.',
	'automations.leave_days.description':
		'What a leave request takes and whether it fits, asked by the leave form before it saves.'
});
