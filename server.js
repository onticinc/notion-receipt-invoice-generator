import "dotenv/config";
import express from "express";
import path from "path";
import { fileURLToPath } from "url";
import { Client } from "@notionhq/client";
import PDFDocument from "pdfkit";
import fs from "fs";
import os from "os";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const NOTION_API_KEY = process.env.NOTION_API_KEY;
const NOTION_DATABASE_ID = process.env.NOTION_DATABASE_ID;
const NOTION_VERSION = process.env.NOTION_VERSION || "2026-03-11";

if (!NOTION_API_KEY) {
  console.warn("NOTION_API_KEY is not set. Copy .env.example to .env and add your token.");
}
if (!NOTION_DATABASE_ID) {
  console.warn("NOTION_DATABASE_ID is not set.");
}

const notion = new Client({ auth: NOTION_API_KEY, notionVersion: NOTION_VERSION });
const app = express();
app.use(express.json({ limit: "2mb" }));
app.use(express.static(path.join(__dirname, "public")));

const FIELD_NAMES = [
  "Name","Company","Status","Event Type","Event Date","Setup Time","Start Time","End Time",
  "Venue","Place","Event Manager","Event Price","Deposit Ammount","Deposit Paid On","Deposit Type",
  "Final Payment Ammount","Final Payment Date","Final Payment Type","Invoice #","Invoice Sent On","Paid On",
  "Client Name","Client Email","Client Phone #","Client Address",
  "Invoice PDF","Receipt PDF","Expense Total","Total Expenses","Total Staff Fees","Profit Total",
  "Staff 1","Staff 1 Description","Staff 1 Fee","Staff 1 Paid",
  "Staff 2","Staff 2 Description","Staff 2 Fee","Staff 2 Paid",
  "Staff 3","Staff 3 Description","Staff 3 Fee","Staff 3 Paid",
  "Staff 4","Staff 4 Fee","Date Created"
];

function money(v) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(Number(v || 0));
}
function dateText(v) {
  if (!v) return "";
  const d = new Date(v + (String(v).length === 10 ? "T00:00:00" : ""));
  return Number.isNaN(d.getTime()) ? String(v) : d.toLocaleDateString("en-US");
}
function safeName(s) {
  return String(s || "document").replace(/[^a-z0-9_-]+/gi, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 80) || "document";
}
function extractValue(prop) {
  if (!prop) return "";
  switch (prop.type) {
    case "title": return (prop.title || []).map(x => x.plain_text || x.text?.content || "").join("");
    case "rich_text": return (prop.rich_text || []).map(x => x.plain_text || x.text?.content || "").join("");
    case "number": return prop.number ?? "";
    case "email": return prop.email ?? "";
    case "phone_number": return prop.phone_number ?? "";
    case "url": return prop.url ?? "";
    case "date": return prop.date?.start ?? "";
    case "created_time": return prop.created_time ?? "";
    case "last_edited_time": return prop.last_edited_time ?? "";
    case "select": return prop.select?.name ?? "";
    case "multi_select": return (prop.multi_select || []).map(x => x.name).filter(Boolean).join(", ");
    case "status": return prop.status?.name ?? "";
    case "checkbox": return Boolean(prop.checkbox);
    case "people": {
      const people = prop.people || [];
      return people.map(p => p.name || p.id).filter(Boolean);
    }
    case "relation": return (prop.relation || []).map(r => r.id).filter(Boolean);
    case "files": return (prop.files || []).map(f => f.name || f.file?.url || f.external?.url || "").filter(Boolean).join(", ");
    case "place":
      return prop.place?.name || prop.place?.address || prop.rich_text?.map?.(x => x.plain_text || "").join("") || "";
    case "formula":
      if (prop.formula?.type === "string") return prop.formula.string ?? "";
      if (prop.formula?.type === "number") return prop.formula.number ?? "";
      if (prop.formula?.type === "boolean") return prop.formula.boolean ?? "";
      if (prop.formula?.type === "date") return prop.formula.date?.start ?? "";
      return "";
    case "rollup":
      if (prop.rollup?.type === "number") return prop.rollup.number ?? "";
      if (prop.rollup?.type === "date") return prop.rollup.date?.start ?? "";
      if (prop.rollup?.type === "array") {
        return (prop.rollup.array || []).map(extractValue).filter(v => v !== "" && v != null).join(", ");
      }
      return "";
    default: return "";
  }
}
async function resolveRelationTitles(records) {
  const ids = [...new Set(records.flatMap(r => Array.isArray(r.Venue) ? r.Venue : []).filter(Boolean))];
  if (!ids.length) {
    for (const record of records) {
      if (Array.isArray(record.Venue)) record.Venue = "";
    }
    return;
  }
  const titles = new Map();
  await Promise.all(ids.map(async (id) => {
    try {
      const page = await notion.pages.retrieve({ page_id: id });
      const titleProp = Object.values(page.properties || {}).find(p => p.type === "title");
      titles.set(id, extractValue(titleProp) || id);
    } catch {
      titles.set(id, id);
    }
  }));
  for (const record of records) {
    if (Array.isArray(record.Venue)) {
      record.Venue = record.Venue.map(id => titles.get(id) || id).join(", ");
    }
  }
}

async function resolvePeopleNames(records) {
  const ids = [...new Set(records.flatMap(r => {
    const value = r["Event Manager"];
    if (Array.isArray(value)) return value;
    if (typeof value === "string" && value.includes("-") && !value.includes(" ")) return value.split(", ").map(s => s.trim()).filter(Boolean);
    return [];
  }).filter(Boolean))];
  if (!ids.length) return;
  const names = new Map();
  await Promise.all(ids.map(async (id) => {
    try {
      const user = await notion.users.retrieve({ user_id: id });
      names.set(id, user.name || user.person?.email || id);
    } catch {
      names.set(id, id);
    }
  }));
  for (const record of records) {
    const value = record["Event Manager"];
    if (!value) continue;
    const list = Array.isArray(value) ? value : String(value).split(", ").map(s => s.trim()).filter(Boolean);
    if (list.every(id => names.has(id) || /^[0-9a-f-]{36}$/i.test(id))) {
      record["Event Manager"] = list.map(id => names.get(id) || id).join(", ");
    }
  }
}
function pageToRecord(page) {
  const r = { id: page.id, url: page.url, last_edited_time: page.last_edited_time };
  for (const [name, prop] of Object.entries(page.properties || {})) r[name] = extractValue(prop);
  return r;
}
function normalizeNotionId(raw) {
  return String(raw || "").trim().replace(/^collection:\/\//i, "");
}

async function getDatabaseAndDataSource() {
  const configuredId = normalizeNotionId(NOTION_DATABASE_ID);
  if (!configuredId) {
    throw new Error("Missing NOTION_DATABASE_ID in .env");
  }

  // Prefer database ID (resolves its first data source). Also accept a data source ID.
  try {
    const db = await notion.databases.retrieve({ database_id: configuredId });
    const ds = db.data_sources?.[0];
    if (!ds?.id) {
      throw new Error("No data source was found under the configured Notion database. Open the database in Notion and check Manage data sources.");
    }
    return { db, dataSource: await notion.dataSources.retrieve({ data_source_id: ds.id }) };
  } catch (err) {
    if (err?.code !== "object_not_found" && err?.code !== "invalid_request_url") throw err;
  }

  const dataSource = await notion.dataSources.retrieve({ data_source_id: configuredId });
  const parentDbId = dataSource.parent?.database_id;
  const db = parentDbId
    ? await notion.databases.retrieve({ database_id: parentDbId })
    : { id: parentDbId || null, data_sources: [{ id: dataSource.id, name: dataSource.title?.map?.(x => x.plain_text || "").join("") || "" }] };
  return { db, dataSource };
}
function getPropertyType(schema, name) {
  return schema?.properties?.[name]?.type || null;
}

app.get("/api/health", async (req, res) => {
  res.json({ ok: true, configured: Boolean(NOTION_API_KEY && NOTION_DATABASE_ID) });
});

app.get("/api/notion/test", async (req, res) => {
  try {
    if (!NOTION_API_KEY || !NOTION_DATABASE_ID) throw new Error("Missing NOTION_API_KEY or NOTION_DATABASE_ID in .env");
    const { db, dataSource } = await getDatabaseAndDataSource();
    const detected = Object.fromEntries(FIELD_NAMES.map(n => [n, getPropertyType(dataSource, n)]));
    res.json({
      ok: true,
      databaseId: db.id,
      dataSourceId: dataSource.id,
      dataSourceName: dataSource.title?.map?.(x => x.plain_text || "").join("") || db.data_sources?.[0]?.name || "",
      properties: detected
    });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.get("/api/events", async (req, res) => {
  try {
    const { dataSource } = await getDatabaseAndDataSource();
    let all = [], cursor;
    do {
      const response = await notion.dataSources.query({
        data_source_id: dataSource.id,
        page_size: 100,
        ...(cursor ? { start_cursor: cursor } : {})
      });
      all.push(...response.results.filter(p => !p.in_trash && !p.is_archived));
      cursor = response.has_more ? response.next_cursor : null;
    } while (cursor);
    const events = all.map(pageToRecord);
    await resolveRelationTitles(events);
    await resolvePeopleNames(events);
    const schemaFields = Object.keys(dataSource.properties || {});
    const recordFields = events.flatMap(e => Object.keys(e).filter(k => !["id", "url", "last_edited_time"].includes(k)));
    const fields = [...new Set([...FIELD_NAMES, ...schemaFields, ...recordFields])];
    res.json({ ok: true, events, fields, dataSourceId: dataSource.id });
  } catch (e) {
    console.error(e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

async function generatePdf(record, kind, paymentType = "final") {
  const fileName = `${safeName(record["Invoice #"] || "document")}-${kind.toLowerCase()}.pdf`;
  const outDir = path.join(os.tmpdir(), "notion-invoice-receipts");
  fs.mkdirSync(outDir, { recursive: true });
  const filePath = path.join(outDir, fileName);

  const doc = new PDFDocument({ size: "LETTER", margin: 50 });
  const stream = fs.createWriteStream(filePath);
  doc.pipe(stream);

  const businessName = process.env.BUSINESS_NAME || "Your Business Name";
  const balance = Math.max(0, Number(record["Event Price"] || 0) - Number(record["Deposit Ammount"] || 0) - Number(record["Final Payment Ammount"] || 0));
  const deposit = Number(record["Deposit Ammount"] || 0);
  const final = Number(record["Final Payment Ammount"] || 0);
  const total = Number(record["Event Price"] || 0);
  const isReceipt = kind === "RECEIPT";
  const payment = paymentType === "deposit" ? deposit : final;
  const paymentDate = paymentType === "deposit" ? record["Deposit Paid On"] : record["Final Payment Date"];

  doc.fontSize(25).font("Helvetica-Bold").text(isReceipt ? "RECEIPT" : "INVOICE");
  doc.fontSize(11).font("Helvetica").text(businessName);
  [process.env.BUSINESS_ADDRESS, process.env.BUSINESS_PHONE, process.env.BUSINESS_EMAIL, process.env.BUSINESS_WEBSITE]
    .filter(Boolean).forEach(v => doc.text(v));

  doc.fontSize(10).moveUp(1);
  doc.text(`${isReceipt ? "Receipt" : "Invoice"} #: ${record["Invoice #"] || ""}`, 390, 50, { width: 160, align: "right" });
  doc.text(`Date: ${dateText(isReceipt ? paymentDate : (record["Invoice Sent On"] || new Date().toISOString().slice(0,10)))}`, { width: 160, align: "right" });
  doc.moveDown(2);
  doc.moveTo(50, 135).lineTo(562, 135).stroke();

  doc.fontSize(11).font("Helvetica-Bold").text("BILL TO");
  doc.font("Helvetica").text(record["Client Name"] || "");
  if (record.Company) doc.text(record.Company);
  if (record["Client Address"]) doc.text(record["Client Address"]);
  if (record["Client Email"]) doc.text(record["Client Email"]);
  if (record["Client Phone #"]) doc.text(record["Client Phone #"]);

  doc.moveDown();
  doc.font("Helvetica-Bold").text("EVENT DETAILS");
  doc.font("Helvetica").text(`Event: ${record.Name || ""}`);
  doc.text(`Type: ${record["Event Type"] || ""}`);
  doc.text(`Date: ${dateText(record["Event Date"])}`);
  doc.text(`Venue: ${record.Venue || ""}`);
  doc.text(`Time: ${record["Start Time"] || ""} – ${record["End Time"] || ""}`);

  doc.moveDown(1.5);
  const y = doc.y;
  doc.font("Helvetica-Bold").text("DESCRIPTION", 50, y);
  doc.text("AMOUNT", 430, y, { width: 112, align: "right" });
  doc.moveTo(50, y + 18).lineTo(562, y + 18).stroke();

  if (isReceipt) {
    doc.font("Helvetica").text(`${record["Event Type"] || "Event services"} — ${dateText(record["Event Date"])}`, 50, y + 30);
    doc.text(money(payment), 430, y + 30, { width: 112, align: "right" });
  } else {
    doc.font("Helvetica").text(`${record["Event Type"] || "Event services"} — ${dateText(record["Event Date"])}`, 50, y + 30);
    doc.text(money(total), 430, y + 30, { width: 112, align: "right" });
    doc.text("Deposit paid", 50, y + 55);
    doc.text(`-${money(deposit)}`, 430, y + 55, { width: 112, align: "right" });
    doc.text("Final payment paid", 50, y + 80);
    doc.text(`-${money(final)}`, 430, y + 80, { width: 112, align: "right" });
  }

  const ty = y + (isReceipt ? 85 : 125);
  doc.moveTo(330, ty).lineTo(562, ty).stroke();
  if (isReceipt) {
    doc.font("Helvetica-Bold").text("Payment Received", 330, ty + 10);
    doc.text(money(payment), 430, ty + 10, { width: 112, align: "right" });
    doc.font("Helvetica").text("Remaining Balance", 330, ty + 35);
    doc.text(money(balance), 430, ty + 35, { width: 112, align: "right" });
    doc.font("Helvetica").text(`Payment type: ${paymentType === "deposit" ? "Deposit" : "Final Payment"}`, 50, ty + 35);
  } else {
    doc.font("Helvetica-Bold").text("Balance Due", 330, ty + 10);
    doc.text(money(balance), 430, ty + 10, { width: 112, align: "right" });
  }

  doc.moveDown(8);
  doc.fontSize(9).font("Helvetica").fillColor("#555").text(
    isReceipt
      ? `Thank you. This receipt confirms ${money(payment)} received on ${dateText(paymentDate)}.`
      : "Thank you for your business. Payment terms and instructions can be added to the final template.",
    50
  );
  doc.end();

  await new Promise((resolve, reject) => {
    stream.on("finish", resolve);
    stream.on("error", reject);
  });
  return { filePath, fileName };
}

async function uploadPdfToNotion(filePath, fileName) {
  const base = "https://api.notion.com/v1";
  const headers = { Authorization: `Bearer ${NOTION_API_KEY}`, "Notion-Version": NOTION_VERSION };

  const createRes = await fetch(`${base}/file_uploads`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ mode: "single_part", filename: fileName, content_type: "application/pdf" })
  });
  if (!createRes.ok) throw new Error(`Notion file upload creation failed: ${createRes.status} ${await createRes.text()}`);
  const upload = await createRes.json();

  const bytes = fs.readFileSync(filePath);
  const form = new FormData();
  form.append("file", new Blob([bytes], { type: "application/pdf" }), fileName);
  const sendRes = await fetch(upload.upload_url || `${base}/file_uploads/${upload.id}/send`, {
    method: "POST",
    headers,
    body: form
  });
  if (!sendRes.ok) throw new Error(`Notion file upload failed: ${sendRes.status} ${await sendRes.text()}`);

  // Some API responses expose a complete_url; current direct uploads may already be uploaded.
  if (upload.complete_url) {
    const completeRes = await fetch(upload.complete_url, { method: "POST", headers: { ...headers, "Content-Type": "application/json" } });
    if (!completeRes.ok && completeRes.status !== 409) {
      throw new Error(`Notion file upload completion failed: ${completeRes.status} ${await completeRes.text()}`);
    }
  }
  return upload.id;
}

async function attachFileProperty(pageId, propertyName, fileUploadId) {
  const { dataSource } = await getDatabaseAndDataSource();
  const type = getPropertyType(dataSource, propertyName);
  if (type !== "files") {
    throw new Error(`"${propertyName}" is currently a ${type || "missing"} property. Change it to a Notion "Files & media" property before attaching generated PDFs.`);
  }
  await notion.pages.update({
    page_id: pageId,
    properties: {
      [propertyName]: {
        files: [{ type: "file_upload", file_upload: { id: fileUploadId }, name: propertyName === "Invoice PDF" ? "Invoice.pdf" : "Receipt.pdf" }]
      }
    }
  });
}

app.get("/api/pdf/:kind/:pageId", async (req, res) => {
  try {
    const kind = req.params.kind.toUpperCase();
    if (!["INVOICE", "RECEIPT"].includes(kind)) return res.status(400).json({ error: "Invalid document type." });
    const page = await notion.pages.retrieve({ page_id: req.params.pageId });
    const record = pageToRecord(page);
    const { filePath, fileName } = await generatePdf(record, kind, req.query.paymentType === "deposit" ? "deposit" : "final");
    res.download(filePath, fileName, () => { try { fs.unlinkSync(filePath); } catch {} });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

app.post("/api/generate/:kind/:pageId", async (req, res) => {
  try {
    const kind = req.params.kind.toUpperCase();
    if (!["INVOICE", "RECEIPT"].includes(kind)) return res.status(400).json({ error: "Invalid document type." });
    const paymentType = req.body?.paymentType === "deposit" ? "deposit" : "final";
    const page = await notion.pages.retrieve({ page_id: req.params.pageId });
    const record = pageToRecord(page);
    const { filePath, fileName } = await generatePdf(record, kind, paymentType);

    const propertyName = kind === "INVOICE" ? "Invoice PDF" : "Receipt PDF";
    const uploadId = await uploadPdfToNotion(filePath, fileName);
    await attachFileProperty(page.id, propertyName, uploadId);

    const result = { ok: true, fileName, propertyName, uploaded: true, downloadUrl: `/api/pdf/${kind.toLowerCase()}/${page.id}${kind === "RECEIPT" ? `?paymentType=${paymentType}` : ""}` };
    try { fs.unlinkSync(filePath); } catch {}
    res.json(result);
  } catch (e) {
    console.error(e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.listen(PORT, () => console.log(`Invoice app running at http://localhost:${PORT}`));
