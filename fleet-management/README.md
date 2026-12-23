# Fleet Management

![Fleet Management application](docs/screenshots/application.webp)

Fleet Management is a workspace for teams that run their own delivery vehicles. One **Dispatch Board** shows where every vehicle is, plans the day's routes, follows each delivery to its signature and brings up whatever needs a person. Customers follow their own delivery on a public page.

[![Watch the Fleet Management demo](https://img.youtube.com/vi/JZaYLsmDZBg/maxresdefault.jpg)](https://www.youtube.com/watch?v=JZaYLsmDZBg)

## What it does

### Plan routes for you

Add stops by clicking the map, pasting a list of addresses or importing a sheet. **Plan routes** shares them out across every free vehicle with a qualified driver, keeping the routes short and even. You review the drafts and dispatch them. Nobody orders stops by hand.

Dispatch refuses a vehicle in maintenance or with expired insurance, road tax or inspection, and a driver who is inactive, has an expired licence or lacks the right class.

### Follow the fleet live

Vehicle positions arrive from your GPS gateway and update the map, the routes and the arrival times. Alerts are raised for speeding, entering or leaving a zone, long idling, a sudden drop in fuel, a silent transponder, a late route, and papers or services falling due.

### Prove each delivery

A proof of delivery is checked as it is filed: was it within 300 metres of the address, signed, complete, and with a photo never used before? Anything else raises an alert. Receipts print as PDF. Your customer opens a link with their tracking token and sees the status, arrival time and proof, and nothing about your fleet.

### Keep vehicle records with no extra app

Drivers send a photo or a message by WhatsApp or email: a signed delivery order, an inspection, a fuel receipt, a summons. The workspace files it on the right delivery or vehicle. A critical defect takes the vehicle off the road, and finishing a service sets the next one.

## The apps

| App                   | Page               | What it is for                                                                                    |
| --------------------- | ------------------ | ------------------------------------------------------------------------------------------------- |
| **Fleet Operations**  | **Dispatch Board** | **Live**: routes, deliveries and alerts beside the map. **Plan**: waiting stops and draft routes. |
| **Configuration**     | **Vehicles**       | Each vehicle's papers, service dates, running cost, position, logs, routes and alerts.            |
|                       | **Drivers**        | Licences and a live scorecard: safety, distance, incidents and fuel use.                          |
|                       | **Geofences**      | Circles and polygons on the map, with their own speed and idling limits.                          |
|                       | **Fleet Logs**     | Inspections, maintenance, fuel and incidents, with their cost.                                    |
| **Delivery Tracking** | **Track Delivery** | The public page: one delivery, for whoever holds its token.                                       |

## Who can do what

- **Fleet Administrators** do everything, including drivers, geofences and connections.
- **Fleet Dispatchers** run the Dispatch Board and keep vehicles and logs. They can read drivers and geofences, not change them.
- **Fleet Viewers** see everything and change nothing.
- **Customers** can look up one delivery by its token, and nothing else.

## Good to know

- **You bring the GPS.** Connect a Traccar server or another gateway under **Settings → Connections → Integrations**, or import positions from a sheet. The trackers and their data plans are yours.
- **Google Routes is optional.** Without it, travel times are estimated from distance. With it, routes and arrival times follow traffic.
- **Positions are kept as a trail.** Each vehicle keeps its latest position, and each route a simplified track. Raw pings are not stored.
- **It is not a driver app or an accounts system.** Drivers use WhatsApp, email and their own navigation. Invoicing, payroll and fuel-card billing stay elsewhere.

## Read more

- [Technical documentation](docs/README.md): install, check, test and build.
- [How it works](docs/architecture.md): the records, the main flows and where the code is.
