# CRM operator guide

How to set up the CRM and run the jobs that need more than one click. [How the CRM works](architecture.md) explains what happens behind each step.

## Set up, once

Do these in order. Only the first is needed to start.

| Step                              | Where                                                                                    | Who           | What it turns on                                                                                                                                                                                                                                                                       |
| --------------------------------- | ---------------------------------------------------------------------------------------- | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Add clients and their contacts | **CRM → Leads & clients**                                                                | Sales         | Messages and meetings are matched by a contact's email, phone, or Telegram, Slack or Discord handle                                                                                                                                                                                    |
| 2. Link your Google Docs          | **Documents** on the company or the job                                                  | Sales         | The documents open inside the record, and a section after each recorded meeting in the ones that take meeting notes                                                                                                                                                                    |
| 3. Describe what you sell         | **Configuration → Products** and **Configuration → Settings**                            | Sales         | Research on new leads judged against your products                                                                                                                                                                                                                                     |
| 4. Connect shared accounts        | **Settings → Connections → Channels**                                                    | Administrator | Filing from the shared inbox and chats, and sending replies                                                                                                                                                                                                                            |
| 5. Connect your own accounts      | **My connections**                                                                       | Each person   | Filing from your WhatsApp and email, and your Google Calendar                                                                                                                                                                                                                          |
| 6. Set up outreach                | **Configuration → Sequences** and **Configuration → Settings**; Apollo under Connections | Sales         | What a first email should say, potential projects and Apollo cohorts. Apollo needs a master API key and the sending mailbox's `email_account_id`                                                                                                                                       |
| 7. Connect Google Docs tools      | **Settings → Connections → MCP servers**                                                 | Administrator | Norbius writing in your Google Docs. For the section after each meeting, add `meeting_document_writer` to the connection's **Allowed policies** and set its read and update tools to **Allow**. Without them you still edit the document yourself, and the minutes stay on the meeting |

For each mailbox or chat, set:

- **Import start:** from now, since a chosen date, or all available history. An earlier start later brings in older messages. Messages already filed stay filed.
- **Auto-process messages:** off keeps messages in the connection's history without filing them.
- **Guidance:** what to keep and what to ignore. A job's own **Capture rules** win over it.

A connection that says **Not available on this host** needs a provider set up by whoever runs your Norbital host.

## Check the messages

Filed messages appear on the company's and job's **Activities**. To see what could not be filed, open **CRM → Tasks → Messages**. The tab counts the messages waiting for you, and **Reason** says why. Select one or several and choose **File to job** to file them yourself. To move a filed conversation, open it on the timeline and choose **Reassign job**.

If many messages from one client wait, the sender is usually missing from the client's contacts, or two open jobs look alike. Add the contact, add the job, or write capture rules on the jobs. Each sends the affected messages through again.

## Record a meeting

1. On a company, contact or job, open **Activities → New activity → Recording**. Choose **Scheduled meeting** to put it in your Google Calendar first.
2. Choose **Record meeting**, or **Upload audio** for files up to 20 MiB each. A recording survives a closed page: open **New activity** again to resume or save it.
3. Open the activity when its transcript is ready and pick who each speaker is.
4. Choose **Refresh minutes** to rewrite the minutes with the real names. Follow-up work is under **Action items**.

**Voice identification** names speakers for you in later meetings. After you tag a speaker, ask for their consent and choose **Save voice to … profile**. Remove a profile on the contact record. The voice analysis runs in your browser, so it needs at least a second of clear speech and access to the public hosts that serve the model.

## Work the leads

1. **Leads & clients → Import leads** takes an Excel or CSV file. With Apollo connected, its saved contacts arrive every hour.
2. New leads are researched once. **Research unresearched** runs those still waiting, and **Re-research** on a company refreshes one.
3. On a company, keep, discard and rank its **Potential projects**. Only kept ones go into outreach.
4. Select companies and choose **Add to cohort**. The sheet shows who joins, and who cannot because they have no contact or are already in an active cohort.
5. Open the cohort and choose **Launch**, which sends through Apollo. **Sync from Apollo** brings back replies, bounces and unsubscribes. Mark the cohort **Done** to release its leads.
6. Move a promising lead to **Qualified**. It then always has a follow-up, spaced by its follow-up interval.

## Work in a client's Google Doc

1. Copy the document's link from Google Docs. It starts with `https://docs.google.com/document/d/`. A company or a job can hold several.
2. Open **Documents** on the company or the job, choose **New document**, name it and paste the link. A file goes there too.
3. Open a row to read and edit the document in place. The arrow beside it opens it in Google Docs. On a phone or a tablet the row offers **Open in Google Docs** and **Preview here** instead. You see what the Google account signed in to this browser may see.
4. After a recorded meeting, look for its dated section. It goes into every Google Doc with **Add meeting notes to this Google Doc** on: the job's, or the company's when the job has none. The first one you link has it on. **Refresh minutes** brings the section up to date.

When a lead signs or says yes, move the company's **Stage** to **Client**. Only an administrator can move it back.

## When something does not work

| What you see                                   | What to do                                                                                                                                                                                                                      |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A connected account files nothing              | Check **Auto-process messages** and **Import start** on the connection, and its **Activity** tab for errors                                                                                                                     |
| A WhatsApp code expired                        | Choose **Get a new code**, then scan it from **Linked devices** on the phone                                                                                                                                                    |
| A calendar event is not on a job               | Save a guest's email on a contact of the client. With several active jobs, choose the job on the activity                                                                                                                       |
| A calendar edit was undone                     | Google's copy had changed first. Make the edit again on the new version                                                                                                                                                         |
| A transcription failed                         | Choose **Retry transcription**. If it says transcription is not available, your host has none set up                                                                                                                            |
| **Send** is refused                            | The contact has no email address, or no shared mailbox is connected                                                                                                                                                             |
| A document asks you to sign in, or stays blank | Choose the arrow beside it and sign in there. If the browser blocks third-party cookies, allow them for `docs.google.com`                                                                                                       |
| **Google Doc not updated**                     | Norbius has no Google Docs connection it can use by itself. Ask an administrator to add one, or to add `meeting_document_writer` to the **Allowed policies** of the one you have (step 7). Or copy the minutes from the meeting |
| A follow-up **Add … to … by hand**             | Norbius could not read or change the document. The follow-up says why: usually the connected Google account may not edit it                                                                                                     |
| A new lead has no research                     | Choose **Research unresearched**. If it fails again, the company shows why                                                                                                                                                      |
