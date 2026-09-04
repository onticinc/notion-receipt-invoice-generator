# Notion Invoice & Receipt Generator

A local-first invoice/receipt app that reads event records from Notion, generates PDFs, and can attach the PDFs back to the Notion record.

## Security

The Notion secret is read only by the Node/Express server from `.env`. It is never sent to the browser and `.env` is ignored by Git.

**Never commit `.env` or paste the Notion access token into GitHub.**

## Setup

1. Install Node.js 20+.
2. Copy `.env.example` to `.env`.
3. Put your Notion integration secret in `NOTION_API_KEY`.
4. Keep the provided database ID in `NOTION_DATABASE_ID`, unless you later change databases.
5. Make sure your Notion connection has access to the database and has Read content + Update content capabilities.
6. Run:

```bash
npm install
npm start
```

7. Open http://localhost:3000

## How the Notion connection works

The server retrieves the database and automatically resolves its first data source. It then queries that data source for rows. This is compatible with Notion's current database/data-source API model.

The app maps the following Notion properties:

- Name
- Company
- Client Name
- Client Email
- Client Phone #
- Client Address
- Event Date
- Setup Time
- Start Time
- End Time
- Event Type
- Venue
- Event Price
- Deposit Ammount
- Final Payment Ammount
- Deposit Paid On
- Final Payment Date
- Invoice #
- Invoice Sent On
- Paid On
- Invoice PDF
- Receipt PDF
- Status

The two PDF properties should ideally be Notion **Files & media** properties so the generated PDFs can be uploaded and attached directly to the row.

## First test

Use the app's "Test Notion Connection" button. It reports the resolved data source and the detected property types. Then use "Refresh Events".

## PDF write-back

For a Files & media property, the server:
1. Generates the PDF.
2. Creates a Notion file upload.
3. Sends the PDF to Notion.
4. Updates the page's file property with the uploaded file.

The current Notion API supports file uploads up to 20 MB with the single-part flow used here. Typical invoice PDFs are far below that limit.

If `Invoice PDF` or `Receipt PDF` is a URL/text property instead, the app will generate the PDF locally but will not pretend it can store a private local URL in Notion. Change those properties to Files & media, or later add a public object-storage URL workflow.

## GitHub

Before publishing:
- Commit `.env.example`
- Do not commit `.env`
- Do not put the Notion token in frontend JavaScript
- Use a server/runtime with encrypted environment variables when deploying the backend
- GitHub Pages can host the frontend, but the Notion API token must remain on a server-side runtime

## Current scope

This is the integration-ready v1. It focuses on getting the actual Notion data flowing through the existing invoice/receipt design. Business branding, payment terms, logo, email sending, and production hosting can be added after the live Notion data is confirmed.


## Multiple events on one invoice

Select multiple event rows and click **Assign Selected to Invoice**. Enter one invoice number. The app writes that invoice number to each selected Notion record. When an Invoice PDF is generated, the app automatically groups all events with the same invoice number into one invoice and sums their event prices, deposits, final payments, and balance. Each event is shown as a separate line item.


## Multiple events on one receipt

Receipts support the same grouping concept as invoices. Select multiple events and use **Assign Selected to Receipt**.

If the Notion database has a `Receipt #` property, the app assigns that receipt number to each selected record and groups receipts by `Receipt #`.

The original field list does not include `Receipt #`, so the app gracefully falls back to the existing `Invoice #`. This means all events assigned to one invoice can also be printed as one combined receipt.

Combined receipts sum the deposit and final-payment amounts across all grouped event records and show the total payment received plus the remaining balance.


## Event intake, deposits, and payment methods

The intake form supports a default 50% deposit, 25% deposit, custom amount, or no deposit. It also records separate Deposit Payment Method and Final Payment Method values (Venmo, PayPal, Check, Cash, Credit Card, Bank Transfer / ACH, or Other).

Venue is handled as a relation to a separate Notion Venue database. Set `NOTION_VENUE_DATABASE_ID` in `.env` to enable venue search and the **Add New Venue** action. The form creates the venue in that database and automatically selects it for the new event.


## v6 — Dashboard + Events + Invoices + Receipts + Intake

Restores dedicated Invoice and Receipt sections while retaining the Dashboard, Events list, Event Detail page, separate New Event intake form, venue creation, deposit types, and payment methods. Event detail pages include invoice/receipt generation actions.
