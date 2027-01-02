# Field Operations operator guide

How to set up the workspace and run each job. [How it works](architecture.md) explains what happens behind each step.

## 1. Prepare people

An administrator opens **Command center → People**, invites each person and picks a team: **Field Operations Controllers**, **Contractor (Controller)** or **Contractor**. Teams are edited in **Settings → Organization → Teams**.

For WhatsApp reports, save each contractor's mobile number in international format. The same number, or their email, links them to imported jobs. When a new contractor joins or updates their email or phone, any pending unassigned jobs matching that contact link automatically.

## 2. Add a site and a job

1. Open **Dispatch → Sites** and choose **New**.
2. Set **Location** by address, map pin, coordinates or device. Add a **Unit number** if there is one. A second site at the same address and unit is refused.
3. Open **Dispatch → Dispatch schedule**, pick the day and add the job. **New site by location** adds a site from the same form.
4. Choose the contractor: pick a member, or switch to **Email or phone** to match by contact.

![New site fields, including location and optional unit](screenshots/new-site.webp)

A job whose contact matches no member is filed without a contractor, and its card says so.

## 3. Import a day's work

On **Dispatch schedule**, choose **Import** and upload a CSV or Excel sheet. Start from the [sample file](../assets/job-assignments-import.template.csv); the [column guide](../assets/job-assignments-import.README.md) explains each column.

![The work-order import sheet](screenshots/dispatch-import.webp)

Valid rows are filed and jobs already filed are skipped. Rows for new sites without coordinates are listed: add the coordinates and import the sheet again.

## 4. Run the day

On **Dispatch schedule**, click a job to see its site on the map, or a site to see its jobs. Choose **Open** from the active toolbar to open the focused record, or **Show all** to clear the filter. **Plan route** orders up to five stops and opens them in Google Maps.

![Planning a route of several sites](screenshots/route.webp)

A contractor is notified of a new job and finds it in **Contractor Workspace → Dispatched jobs**. They open it, choose **Upload photo evidence** (JPEG, PNG or HEIC, up to 5 MB each), fill the summary, charge and reported location, and set **Status** to **Completed**. After that they cannot change the charge unless they set the job back to **Pending**; a controller can.

![Dispatched jobs as a controller sees them; a contractor sees only their own](screenshots/contractor-jobs.webp)

![A job's scope, contractor and progress](screenshots/job-record.webp)

A site's record shows its **Upcoming jobs** and **Activity history**.

![A site and its activity history](screenshots/site-history.webp)

## 5. Review photos and findings

Photos are inspected and jobs are reviewed automatically whenever photos, messages or job details change. Controllers are notified once for each new finding and can triage all open findings from **Dispatch → Findings**. To run a review immediately, choose **Suspicion review** on **Dispatch schedule** or on one job.

1. Open the finding from **Dispatch → Findings**, or open the job's **Suspicion logs** tab.
2. Read **Evidence facts**: what was measured in each photo, and any photo that could not be read. A missing GPS tag is normal for photos sent by WhatsApp.
3. Compare **Similar photos in other assignments**.
4. Choose **Resolve** on an open finding, write your conclusion and save. Resolved findings are locked and cannot be reopened.

To raise a finding manually, open the job's **Suspicion logs** tab and choose **Raise finding**.

## 6. Hand over a site

On **Sites**, select one or more rows and choose **Site handover**, or use the same button on a site's record. Download the files from the run under the table or on the site's **Runs**. Each site produces a JSON file and two headered CSV files, for its jobs and its photos.

![Sites](screenshots/sites.webp)

## 7. Connect the WhatsApp assistant

1. Open **Settings → Connections → Channels** and connect WhatsApp: scan the QR code from **Linked devices** on the phone, or enter the pairing code.
2. For direct messages, open **Settings → Connections → Envoys** and choose **New envoy**. Choose the WhatsApp channel, set **Audience** to private and **Policies** to `field_ops_whatsapp`, and paste the instructions below. In its **Channels** tab, turn **Groups** off.
3. For groups, add a second envoy on the same channel, private too, with the policy `field_ops_whatsapp_group` and the same instructions. In its **Channels** tab, turn **Direct messages** off and select the groups. Never give this policy to an envoy that answers the public: it reads every job that has a contractor.

```text
You answer questions about job assignments on WhatsApp and keep them up to date from what people report. Handle messages in the order they arrived. When a message needs work (a report, a photo, an update), first reply with one short line saying what you are about to do, e.g. "Got it, attaching this to the 12 Sample Avenue job.", then do the work, then confirm briefly, one line per job.

Find the job with one read of sites (where address like the words they name) with its job_assignments layer (order_by scheduled_for). Take the site's job scheduled today, else its nearest pending job. Ask only when two sites or two jobs fit equally, and never invent one. One photo goes to exactly one job.

Then make one job_assignments.update on that job carrying everything the report says:
- status completed only when they say the work is done (otherwise leave status out), and summary if they describe what was done
- photo_evidence.create with one row per photo: photo is the attachment FileRef from the message files, source is {kind: "message", integration: "whatsapp", conversation_id: the message's chat, message_id: its message, attachment_id: the attachment file id, sender_id: its sender, sent_at: its time}
- communication_logs.create with one row per message about this work that has text: message, sent_at, sender and source_message_id (its message)

Photos are filed only through that nested create, never photo_evidence directly: a direct create drops the message source. Confirm only after the update succeeds. You never assign, change or remove a job's contractor and never offer to: if someone asks, reply that a controller assigns contractors in the dispatch app. When you report a job, state only fields you read; read assignee_user_id (and the person it names) before saying who holds the work.
```

The assistant answers members only, in a group too.

| Where            | What it finds and updates                                                                                                                      |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| A direct message | The jobs assigned to the sender. For a controller, every job. An administrator finds only jobs assigned to them, so test it as another member. |
| A group          | Every job that has a contractor, whoever asks. It never tells the charge or a finding, but everyone in the group reads its answers.            |

Add it only to groups of people you trust with that. An envoy that holds only `field_ops_whatsapp` finds no job in a group.
