# Service Scheduling

![Service Scheduling application](docs/screenshots/application.webp)

Service Scheduling books appointments, staffs them and keeps the day on track, for teams that work at the customer's place: HVAC, plumbing, electrical, cleaning, detailing, maintenance, tutoring and similar services.

Customers book one-off or recurring visits online or through your desk. The workspace finds a provider with the right skill who is working that day and can drive there between other jobs. It then confirms each provider before their first job, watches arrivals by GPS, proposes a replacement when someone drops out, and tells the customer about every change.

## Expected Business Impact

- **No double bookings:** Every booking and reassignment checks skill, working hours, time off and driving time before it is saved.
- **Bookings around the clock:** Customers verify a mobile number, see times that work for their address and book themselves. If a time fills while they choose, the request goes to your desk.
- **Less driving, fairer weeks:** Matching prefers the shortest detour and the lighter week, and keeps improving future routes.
- **Fewer missed visits:** Providers confirm their shift before the first job. Late or silent providers are flagged early, with a ranked replacement ready to approve.
- **One history:** Bookings, changes, messages and completion notes stay on the customer and the appointment.

## Roles & Access

| Role                   | Apps                              | Can do                                                                                                                        | Cannot do                                                                                                 |
| ---------------------- | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| **Operations**         | Scheduling, Configuration, My Day | Maintain services, providers, customers and rules; book, move, reassign and cancel; approve replacements; watch the live map. | Change the time of an appointment inside the free-change window, unless it has lost its provider.         |
| **Providers**          | My Day                            | See their own route, confirm or decline a shift, share their position while working, start and complete appointments.         | See another provider's schedule, or change anyone else's shift or position.                               |
| **Verified customers** | Booking portal                    | Check times for their address, book, follow their appointments and messages, and rate a completed visit.                      | See another customer's bookings or a provider's calendar. Changing or cancelling goes through operations. |
| **Public visitors**    | Booking portal                    | Browse services, prices and open times.                                                                                       | See who the providers or customers are.                                                                   |

## Apps & Functionality

### Scheduling

| Page          | What you do there                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Schedule**  | Run the day, in four tabs. **Schedule** switches between a provider board (drag an appointment to another provider or out of **Unassigned**) and a table view. **Live map** shows appointments under way or starting within four hours beside their providers. **Needs attention** lists appointments with no provider, at risk of arriving late or waiting for approval. **Shift checks** lists providers who have not confirmed. |
| **Bookings**  | **All bookings** holds one-off and recurring bookings. **Portal requests** holds those nobody could take, with the reason: book the requested time, book another, or dismiss. A new booking shows open times for the whole series and takes up to five preferred providers in order.                                                                                                                                               |
| **Customers** | Find a customer and see their upcoming and past appointments, bookings and notices.                                                                                                                                                                                                                                                                                                                                                |

Open a scheduled appointment's **Recovery** tab to assign a ranked replacement, choose another time or mark the provider unavailable.

When a customer asks you to erase their personal data (PDPA), open their record and choose **Erase personal data**. Their name, number, email, address, location and notes, and the same personal details on their bookings, appointments, notices, portal requests and quotes, are overwritten and removed from history. Non-personal operational records stay.

### Configuration

| Page                 | What you do there                                                                                                                                                                                                         |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Services**         | Set what customers can book: name, category, required skill, duration (15 minutes to 12 hours), price and description.                                                                                                    |
| **Providers**        | Set each provider's skills, working days and hours, base location, time off and user account. **Deactivate** retires a provider after a chosen last day (default today) and proposes replacements for later appointments. |
| **Scheduling rules** | Set booking intervals, turnaround buffer, booking horizon, free-change window, arrival alerts, shift checks, location sharing and customer ratings.                                                                       |

**Share GPS during work hours** can be turned off. While on, a provider's position is shared only in their working hours and never on time off. The phone keeps its own location permission, and **My Day** stays usable even when GPS is declined or unavailable.

**Customer ratings** are off until you choose where to ask: the top of **My appointments** or the completed visits. A customer rates their latest visit once, from 1 to 5, after the delay you set. An optional Google review link is shown whatever the score.

### My Day

Providers see the day's stops in order with driving times and spare minutes, confirm or decline the shift, open directions, call the customer, and start and complete each appointment with notes.

### Booking portal

Stands alone or sits inside your website.

| Page                | What customers do there                                                                                                                                                                          |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Book online**     | Browse services, verify a mobile number, give an address and optional email, choose how often and an optional qualified provider, pick a time and confirm. They can add the visit to a calendar. |
| **My appointments** | See upcoming visits with the provider's name and arrival estimate, completed visits and messages.                                                                                                |

## Automations & Connections

- **Open times:** Published to the portal without naming providers, and refreshed as schedules change.
- **Portal booking:** A quote lasts 15 minutes. A request is booked at once when a provider is free; otherwise operations and the customer are told.
- **Routes:** Driving times are refreshed as routes change. An appointment that can no longer be reached is reassigned, and flexible ones outside the free-change window are rearranged to cut driving.
- **Shift checks:** Each provider is asked in the app and on the channels they have switched on, or on WhatsApp when they have no account. A decline, or no reply in time, records the day off and proposes replacements.
- **Arrivals:** A late estimate, or a position older than 15 minutes, alerts operations.
- **Notices:** Customers hear about confirmations, changes and cancellations on WhatsApp and email, with delivery recorded.

Connect accounts in **Settings → Connections**: **WhatsApp**, **Email** and, optionally, **Google Routes** for real driving times. Without Google Routes, distances are estimated.

## Scope & Boundaries

The workspace does not:

- **Take payment.** A service's price is for display. Invoicing and late-cancellation fees belong in your billing system.
- **Run payroll or HR.** Working hours and time off are kept only to schedule.
- **Manage stock or job costs.**

## Documentation

- [Technical documentation](docs/README.md): set up, run and test the template.
- [Architecture](docs/architecture.md): records, matching, background checks, access and where the code is.
