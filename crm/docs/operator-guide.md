# CRM operator guide

How to set up the CRM and run the jobs that need more than one click. [How the CRM works](architecture.md) explains what happens behind each step.

## Set up, once

Do these in order. Only the first two are needed to start.

| Step                              | Where                                                                           | Who           | What it turns on                                                                                                                                             |
| --------------------------------- | ------------------------------------------------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1. Add clients and their contacts | **CRM → Leads & clients**                                                       | Sales         | Messages and meetings are matched by a contact's email, phone, or Telegram, Slack or Discord handle                                                          |
| 2. Add your templates             | **Configuration → Templates**, and **Company signatory** there                  | Administrator | Agreements, outreach emails and research prompts. For an agreement that commits the client, such as a SOW, turn on **Creates a work commitment when signed** |
| 3. Describe what you sell         | **Configuration → Products**, and **Seller & research focus** there             | Sales         | Research on new leads, judged against your products                                                                                                          |
| 4. Connect shared accounts        | **Settings → Integrations → Connections**                                       | Administrator | Filing from the shared inbox and chats, sending agreements and replies, and reminders by message                                                             |
| 5. Connect your own accounts      | **My connections**                                                              | Each person   | Filing from your WhatsApp and email, and your Google Calendar                                                                                                |
| 6. Set up outreach                | **Configuration → Sequences**, and **Outreach** there; Apollo under Connections | Sales         | Potential projects and Apollo cohorts. Apollo needs a master API key and the sending mailbox's `email_account_id`                                            |

For each mailbox or chat, set:

- **Import start:** from now, since a chosen date, or all available history. An earlier start later brings in older messages. Messages already filed stay filed.
- **Auto-process messages:** off keeps messages in the connection's history without filing them.
- **Guidance:** what to keep and what to ignore. A job's own **Capture rules** win over it.

A connection that says **Not available on this host** needs a provider set up by whoever runs your Norbital host.

## Check the messages

Filed messages appear on the company's and job's **Activities**. To see what could not be filed, open **CRM → Tasks → Messages** and set the **Classification** filter to **Awaiting classification**. Those are tried again every five minutes. Select one or several and choose **File to job** to file them yourself. To move a filed conversation, open it on the timeline and choose **Reassign job**.

If many messages from one client wait, the sender is usually missing from the client's contacts, or two open jobs look alike. Add the contact, or write capture rules on the jobs. Both send the affected messages through again.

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

## Send and sign an agreement

1. Open **Documents** on the company (company agreements such as an NDA) or on the job (a SOW).
2. Fill what the preview lists as missing, on the company, the contact, the job or **Company signatory**. Mark the contact who signs.
3. **View PDF** to check it, then **Send**. It goes from the shared mailbox, and you get a copy.
4. When it comes back signed, choose **Upload signed copy**. A commitment agreement makes the company a client.

**Details changed since signing** means a value or the template changed after the copy was signed. Upload a new signed copy if you sign again.

## When something does not work

| What you see                      | What to do                                                                                                  |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| A connected account files nothing | Check **Auto-process messages** and **Import start** on the connection, and its **Activity** tab for errors |
| A WhatsApp code expired           | Choose **Get a new code**, then scan it from **Linked devices** on the phone                                |
| A calendar event is not on a job  | Save a guest's email on a contact of the client. With several active jobs, choose the job on the activity   |
| A calendar edit was undone        | Google's copy had changed first. Make the edit again on the new version                                     |
| A transcription failed            | Choose **Retry transcription**. If it says transcription is not available, your host has none set up        |
| **Send** is refused               | A required value is missing, the signer has no email address, or no shared mailbox is connected             |
| A new lead has no research        | Add a product, a seller focus or a research template, then choose **Research unresearched**                 |
