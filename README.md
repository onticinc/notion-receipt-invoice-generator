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
