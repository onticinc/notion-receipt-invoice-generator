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
const NOTION_CLIENT_DATABASE_ID = process.env.NOTION_CLIENT_DATABASE_ID;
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
  "Name","Company","Client Name","Client Email","Client Phone #","Client Address",
  "Event Date","Setup Time","Start Time","End Time","Event Type","Venue",
  "Event Price","Deposit Type","Deposit Ammount","Final Payment Ammount","Deposit Paid On","Final Payment Date","Deposit Payment Method","Final Payment Method",
  "Invoice #","Invoice Sent On","Paid On","Invoice PDF","Receipt PDF","Status"
];

function money(v) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(Number(v || 0));
}
function dateText(v) {
  if (!v) return "";
  const d = new Date(v + (String(v).length === 10 ? "T00:00:00" : ""));
  return Number.isNaN(d.getTime()) ? String(v) : d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
}
function safeName(s) {
  return String(s || "document").replace(/[^a-z0-9_-]+/gi, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 80) || "document";
}
function pdfFileName(kind, record, downloadPageId = null, records = []) {
  const source = downloadPageId ? (records.find(r => r.id === downloadPageId) || record) : record;
  const datePart = safeName(source["Event Date"] || new Date().toISOString().slice(0, 10));
  return `event-${kind.toLowerCase()}-${datePart}.pdf`;
}
function sortByEventDate(records) {
  return [...records].sort((a, b) => new Date(a["Event Date"] || 0) - new Date(b["Event Date"] || 0));
}
function eventDescription(r) {
  const name = r.Name || "Event services";
  const date = dateText(r["Event Date"]);
  return date ? `${name} — ${date}` : name;
}
function businessNameForRecords(records, primary = null) {
  const source = primary || records.find(r => r.Company) || records[0];
  return String(source?.Company || process.env.BUSINESS_NAME || "Your Business Name").trim();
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
    case "select": return prop.select?.name ?? "";
    case "multi_select": return (prop.multi_select || []).map(x => x.name).filter(Boolean).join(", ");
    case "status": return prop.status?.name ?? "";
    case "checkbox": return Boolean(prop.checkbox);
    case "relation": return (prop.relation || []).map(r => r.id).filter(Boolean);
    case "files": return (prop.files || []).map(f => f.name || f.file?.url || f.external?.url || "").join(", ");
    case "formula":
      if (prop.formula?.type === "string") return prop.formula.string ?? "";
      if (prop.formula?.type === "number") return prop.formula.number ?? "";
      if (prop.formula?.type === "boolean") return prop.formula.boolean ?? "";
      if (prop.formula?.type === "date") return prop.formula.date?.start ?? "";
      return "";
    default: return "";
  }
}
function pageToRecord(page) {
  const r = { id: page.id, url: page.url, last_edited_time: page.last_edited_time };
  for (const [name, prop] of Object.entries(page.properties || {})) r[name] = extractValue(prop);
  return r;
}

function billingFromClientPage(page) {
  const props = page.properties || {};
  const titleProp = Object.values(props).find(p => p.type === "title");
  const name = extractValue(titleProp);
  const addressNames = ["Address", "Client Address", "Billing Address", "Mailing Address"];
  let address = "";
  for (const key of addressNames) {
    if (props[key]) {
      address = extractValue(props[key]);
      if (address) break;
    }
  }
  if (!address) {
    const match = Object.entries(props).find(([key, prop]) => prop.type === "rich_text" && /address/i.test(key));
    if (match) address = extractValue(match[1]);
  }
  return { name, address };
}

function titleFromLinkedPage(page) {
  const titleProp = Object.values(page.properties || {}).find(p => p.type === "title");
  return extractValue(titleProp);
}

async function resolveLinkedRecords(records) {
  const clientIds = [...new Set(records.flatMap(r => (Array.isArray(r.Client) ? r.Client : [])).filter(Boolean))];
  const venueIds = [...new Set(records.flatMap(r => (Array.isArray(r.Venue) ? r.Venue : [])).filter(Boolean))];

  const clients = new Map();
  await Promise.all(clientIds.map(async (id) => {
    try {
      const page = await notion.pages.retrieve({ page_id: id });
      clients.set(id, billingFromClientPage(page));
    } catch {
      clients.set(id, { name: "", address: "" });
    }
  }));

  const venues = new Map();
  await Promise.all(venueIds.map(async (id) => {
    try {
      const page = await notion.pages.retrieve({ page_id: id });
      venues.set(id, titleFromLinkedPage(page));
    } catch {
      venues.set(id, id);
    }
  }));

  for (const record of records) {
    const clientId = Array.isArray(record.Client) ? record.Client[0] : null;
    if (clientId && clients.has(clientId)) {
      const client = clients.get(clientId);
      if (client.name) record["Client Name"] = client.name;
      if (client.address) record["Client Address"] = client.address;
    }
    const venueId = Array.isArray(record.Venue) ? record.Venue[0] : null;
    if (venueId && venues.has(venueId)) record.Venue = venues.get(venueId);
  }
  return records;
}
function normalizeNotionId(raw) {
  return String(raw || "").trim().replace(/^collection:\/\//i, "");
}

async function getDatabaseAndDataSource() {
  const configuredId = normalizeNotionId(NOTION_DATABASE_ID);
  if (!configuredId) throw new Error("Missing NOTION_DATABASE_ID in .env");

  // Accept either a database ID or a data source ID in NOTION_DATABASE_ID.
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

function makePropertyValue(type, value) {
  if (type === "title") return { title: [{ type: "text", text: { content: String(value) } }] };
  if (type === "rich_text") return { rich_text: [{ type: "text", text: { content: String(value) } }] };
  if (type === "number") return { number: Number(value) };
  if (type === "select") return { select: { name: String(value) } };
  if (type === "status") return { status: { name: String(value) } };
  throw new Error(`The property type "${type}" cannot be assigned by this app.`);
}
function buildPageProperties(schema, data) {
  const out = {};
  for (const [name,value] of Object.entries(data||{})) {
    if (value === "" || value === null || value === undefined) continue;
    const type = getPropertyType(schema,name);
    if (!type) continue;
    if (type === "date") out[name]={date:{start:String(value)}};
    else if (type === "email") out[name]={email:String(value)};
    else if (type === "phone_number") out[name]={phone_number:String(value)};
    else if (["title","rich_text","number","select","status"].includes(type)) out[name]=makePropertyValue(type,value);
  }
  return out;
}
async function updateInvoiceNumber(pageId, invoiceNumber) {
  const { dataSource } = await getDatabaseAndDataSource();
  const type = getPropertyType(dataSource, "Invoice #");
  if (!type) throw new Error('The "Invoice #" property was not found in the Notion database.');
  await notion.pages.update({ page_id: pageId, properties: { "Invoice #": makePropertyValue(type, invoiceNumber) } });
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

async function getVenueDataSource() {
  const id=process.env.NOTION_VENUE_DATABASE_ID;
  if(!id) throw new Error("NOTION_VENUE_DATABASE_ID is not configured in .env yet.");
  const db=await notion.databases.retrieve({database_id:id});
  const ds=db.data_sources?.[0];
  if(!ds?.id) throw new Error("No data source found for the Venue database.");
  return notion.dataSources.retrieve({data_source_id:ds.id});
}
app.get("/api/venues", async (req,res)=>{
  try{
    const ds=await getVenueDataSource(); let all=[],cursor;
    do{
      const q=await notion.dataSources.query({data_source_id:ds.id,page_size:100,...(cursor?{start_cursor:cursor}:{})});
      all.push(...q.results.filter(p=>!p.in_trash&&!p.is_archived)); cursor=q.has_more?q.next_cursor:null;
    }while(cursor);
    const title=Object.entries(ds.properties||{}).find(([,p])=>p.type==="title")?.[0];
    res.json({ok:true,venues:all.map(p=>({id:p.id,name:title?extractValue(p.properties[title]):"Untitled Venue"}))});
  }catch(e){res.status(500).json({ok:false,error:e.message})}
});
app.post("/api/venues", async(req,res)=>{
  try{
    const name=String(req.body?.name||"").trim(); if(!name) throw new Error("Venue name is required.");
    const ds=await getVenueDataSource();
    const title=Object.entries(ds.properties||{}).find(([,p])=>p.type==="title")?.[0];
    if(!title) throw new Error("Venue database has no title property.");
    const p=await notion.pages.create({parent:{data_source_id:ds.id},properties:{[title]:{title:[{type:"text",text:{content:name}}]}}});
    res.json({ok:true,venue:{id:p.id,name}});
  }catch(e){res.status(500).json({ok:false,error:e.message})}
});
app.post("/api/events", async(req,res)=>{
  try{
    const {dataSource}=await getDatabaseAndDataSource();
    const props=buildPageProperties(dataSource,req.body?.properties||{});
    if(req.body?.venueId && getPropertyType(dataSource,"Venue")==="relation")
      props["Venue"]={relation:[{id:req.body.venueId}]};
    const p=await notion.pages.create({parent:{data_source_id:dataSource.id},properties:props});
    res.json({ok:true,event:pageToRecord(p)});
  }catch(e){console.error(e);res.status(500).json({ok:false,error:e.message})}
});

app.get("/api/event/:pageId", async (req,res)=>{
  try{
    const p=await notion.pages.retrieve({page_id:req.params.pageId});
    const [event]=await resolveLinkedRecords([pageToRecord(p)]);
    res.json({ok:true,event,url:p.url});
  }
  catch(e){res.status(500).json({ok:false,error:e.message})}
});
app.get("/api/event/:pageId/pdf/:kind", async (req,res)=>{
  try{
    const p=await notion.pages.retrieve({page_id:req.params.pageId});
    const e=pageToRecord(p), kind=String(req.params.kind||"invoice").toUpperCase();
    const PDFDocument=require("pdfkit"); const doc=new PDFDocument({margin:50}); const chunks=[];
    doc.on("data",c=>chunks.push(c)); doc.on("end",()=>{const name=pdfFileName(kind,e);res.setHeader("Content-Type","application/pdf");res.setHeader("Content-Disposition",`attachment; filename="${name}"`);res.send(Buffer.concat(chunks))});
    doc.fontSize(22).text(kind==="RECEIPT"?"RECEIPT":"INVOICE").moveDown();
    [["Event",e.Name],["Client",e["Client Name"]],["Company",e.Company],["Email",e["Client Email"]],["Phone",e["Client Phone #"]],["Address",e["Client Address"]],["Event Date",dateText(e["Event Date"])],["Venue",e.Venue],["Event Type",e["Event Type"]],["Event Price",e["Event Price"]],["Deposit",e["Deposit Ammount"]],["Final Payment",e["Final Payment Ammount"]],["Deposit Payment Method",e["Deposit Payment Method"]],["Final Payment Method",e["Final Payment Method"]],["Invoice #",e["Invoice #"]],["Status",e.Status]].forEach(([k,v])=>{if(v!==undefined&&v!=="")doc.fontSize(10).text(`${k}: ${v}`)});
    doc.end();
  }catch(e){res.status(500).json({ok:false,error:e.message})}
});
app.get("/api/invoices", async (req,res)=>{try{const x=await getDatabaseAndDataSource();const q=await notion.dataSources.query({data_source_id:x.dataSource.id,page_size:100});res.json({ok:true,items:q.results.map(pageToRecord).filter(e=>e["Invoice #"])})}catch(e){res.status(500).json({ok:false,error:e.message})}});
app.get("/api/receipts", async (req,res)=>{try{const x=await getDatabaseAndDataSource();const q=await notion.dataSources.query({data_source_id:x.dataSource.id,page_size:100});res.json({ok:true,items:q.results.map(pageToRecord).filter(e=>e["Receipt PDF"]||e["Paid On"])})}catch(e){res.status(500).json({ok:false,error:e.message})}});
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
    res.json({ ok: true, events: await resolveLinkedRecords(all.map(pageToRecord)), dataSourceId: dataSource.id });
  } catch (e) {
    console.error(e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

async function generatePdf(record, kind, paymentType = "final", groupRecords = null, downloadPageId = null) {
  let records = Array.isArray(groupRecords) && groupRecords.length ? groupRecords : [record];
  records = sortByEventDate(records);
  record = records[0];
  const fileName = pdfFileName(kind, record, downloadPageId, records);
  const outDir = path.join(os.tmpdir(), "notion-invoice-receipts");
  fs.mkdirSync(outDir, { recursive: true });
  const filePath = path.join(outDir, fileName);

  const doc = new PDFDocument({ size: "LETTER", margin: 50 });
  const stream = fs.createWriteStream(filePath);
  doc.pipe(stream);

  const primary = downloadPageId ? (records.find(r => r.id === downloadPageId) || record) : record;
  const businessName = businessNameForRecords(records, primary);
  const deposit = records.reduce((sum,r)=>sum+Number(r["Deposit Ammount"]||0),0);
  const final = records.reduce((sum,r)=>sum+Number(r["Final Payment Ammount"]||0),0);
  const total = records.reduce((sum,r)=>sum+Number(r["Event Price"]||0),0);
  const balance = Math.max(0,total-deposit-final);
  const isReceipt = kind === "RECEIPT";
  const payment = paymentType === "deposit" ? deposit : final;
  const paymentDate = paymentType === "deposit" ? record["Deposit Paid On"] : record["Final Payment Date"];
  const pageBottom = () => doc.page.height - doc.page.margins.bottom;
  const ensureY = (y, needed = 30) => {
    if (y + needed > pageBottom()) {
      doc.addPage();
      return doc.page.margins.top;
    }
    return y;
  };

  doc.fontSize(25).font("Helvetica-Bold").text(isReceipt ? "RECEIPT" : "INVOICE", 50, 50);
  doc.fontSize(11).font("Helvetica").text(businessName);
  [process.env.BUSINESS_ADDRESS, process.env.BUSINESS_WEBSITE]
    .filter(Boolean).forEach(v => doc.text(v));
  const leftHeaderBottom = doc.y;

  doc.fontSize(10).font("Helvetica");
  doc.text(`${isReceipt ? "Receipt" : "Invoice"} #: ${record["Invoice #"] || ""}`, 390, 50, { width: 160, align: "right" });
  doc.text(`Date: ${dateText(isReceipt ? paymentDate : (record["Invoice Sent On"] || new Date().toISOString().slice(0,10)))}`, { width: 160, align: "right" });
  const rightHeaderBottom = doc.y;

  doc.x = 50;
  doc.y = Math.max(leftHeaderBottom, rightHeaderBottom) + 18;

  doc.fontSize(11).font("Helvetica-Bold").text("BILL TO", 50);
  const billTo = records.find(r => r["Client Name"] || r["Client Address"]) || record;
  doc.font("Helvetica").text(billTo["Client Name"] || "", 50);
  if (billTo["Client Address"]) doc.text(billTo["Client Address"], 50);

  const billToLineY = doc.y + 14;
  doc.moveTo(50, billToLineY).lineTo(562, billToLineY).stroke();

  let y = ensureY(billToLineY + 24, 50);
  doc.font("Helvetica-Bold").text("DESCRIPTION", 50, y);
  doc.text("AMOUNT", 430, y, { width:112, align:"right" });
  doc.moveTo(50, y+18).lineTo(562, y+18).stroke();
  let rowY = y + 30;

  if (isReceipt) {
    rowY = ensureY(rowY);
    doc.font("Helvetica").text(records.length>1 ? `Payment for ${records.length} events` : eventDescription(record),50,rowY,{ width: 360 });
    doc.text(money(payment),430,rowY,{width:112,align:"right"});
    rowY+=25;
  } else {
    records.forEach(r=>{
      rowY = ensureY(rowY);
      doc.font("Helvetica").text(eventDescription(r),50,rowY,{ width: 360 });
      doc.text(money(Number(r["Event Price"]||0)),430,rowY,{width:112,align:"right"});
      rowY+=25;
    });
    rowY = ensureY(rowY);
    doc.text("Deposit paid",50,rowY); doc.text(`-${money(deposit)}`,430,rowY,{width:112,align:"right"}); rowY+=25;
  }

  let ty = ensureY(rowY + 10, 60);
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

  doc.x = 50;
  doc.y = ty + 70;
  doc.fontSize(9).font("Helvetica").fillColor("#555").text(
    isReceipt
      ? `Thank you. This receipt confirms ${money(payment)} received on ${dateText(paymentDate)}.`
      : "Thank you for your business.",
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


app.post("/api/assign-receipt", async (req, res) => {
  try {
    const pageIds = Array.isArray(req.body?.pageIds) ? req.body.pageIds : [];
    const receiptNumber = String(req.body?.receiptNumber || "").trim();
    if (!pageIds.length) return res.status(400).json({ ok: false, error: "Select at least one event." });
    if (!receiptNumber) return res.status(400).json({ ok: false, error: "Enter a receipt number." });

    const { dataSource } = await getDatabaseAndDataSource();
    const receiptType = getPropertyType(dataSource, "Receipt #");

    if (!receiptType) {
      // Receipt # was not part of the original schema. The UI can still
      // generate a combined receipt by using the existing Invoice # group.
      return res.json({
        ok: true,
        receiptNumber,
        assigned: pageIds.length,
        receiptPropertyExists: false,
        message: 'No "Receipt #" property exists. Combined receipts will use the existing "Invoice #" grouping.'
      });
    }

    for (const pageId of pageIds) {
      await notion.pages.update({
        page_id: pageId,
        properties: { "Receipt #": makePropertyValue(receiptType, receiptNumber) }
      });
    }
    res.json({ ok: true, receiptNumber, assigned: pageIds.length, receiptPropertyExists: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.post("/api/assign-invoice", async (req, res) => {
  try {
    const pageIds = Array.isArray(req.body?.pageIds) ? req.body.pageIds : [];
    const invoiceNumber = String(req.body?.invoiceNumber || "").trim();
    if (!pageIds.length) return res.status(400).json({ ok:false, error:"Select at least one event." });
    if (!invoiceNumber) return res.status(400).json({ ok:false, error:"Enter an invoice number." });
    for (const pageId of pageIds) await updateInvoiceNumber(pageId, invoiceNumber);
    res.json({ ok:true, invoiceNumber, assigned:pageIds.length });
  } catch(e) { console.error(e); res.status(500).json({ok:false,error:e.message}); }
});

app.get("/api/pdf/:kind/:pageId", async (req, res) => {
  try {
    const kind=req.params.kind.toUpperCase();
    if (!["INVOICE","RECEIPT"].includes(kind)) return res.status(400).json({error:"Invalid document type."});
    const page=await notion.pages.retrieve({page_id:req.params.pageId});
    let group=[pageToRecord(page)];
    if(group[0]["Invoice #"]) {
      const {dataSource}=await getDatabaseAndDataSource();
      const type=getPropertyType(dataSource,"Invoice #");
      const filter=type==="title"?{property:"Invoice #",title:{equals:String(group[0]["Invoice #"])}}:type==="number"?{property:"Invoice #",number:{equals:Number(group[0]["Invoice #"])}}:type==="select"?{property:"Invoice #",select:{equals:String(group[0]["Invoice #"])}}:type==="status"?{property:"Invoice #",status:{equals:String(group[0]["Invoice #"])}}:{property:"Invoice #",rich_text:{equals:String(group[0]["Invoice #"])}};
      const q=await notion.dataSources.query({data_source_id:dataSource.id,page_size:100,filter});
      group=q.results.filter(p=>!p.in_trash&&!p.is_archived).map(pageToRecord);
      if(!group.length) group=[pageToRecord(page)];
    }
    group=await resolveLinkedRecords(group);
    const record=group.find(r=>r.id===req.params.pageId)||group[0];
    const {filePath,fileName}=await generatePdf(record,kind,req.query.paymentType==="deposit"?"deposit":"final",group,req.params.pageId);
    res.download(filePath,fileName,()=>{try{fs.unlinkSync(filePath)}catch{}});
  } catch(e){console.error(e);res.status(500).json({error:e.message});}
});

app.post("/api/generate/:kind/:pageId", async (req, res) => {
  try {
    const kind = req.params.kind.toUpperCase();
    if (!["INVOICE", "RECEIPT"].includes(kind)) return res.status(400).json({ error: "Invalid document type." });
    const paymentType = req.body?.paymentType === "deposit" ? "deposit" : "final";
    const page = await notion.pages.retrieve({ page_id: req.params.pageId });
    const [record] = await resolveLinkedRecords([pageToRecord(page)]);
    const { filePath, fileName } = await generatePdf(record, kind, paymentType, null, req.params.pageId);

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

function startServer(preferredPort = PORT, maxAttempts = 20) {
  let port = preferredPort;
  const tryListen = () => {
    const server = app.listen(port, () => {
      if (port !== preferredPort) {
        console.log(`Port ${preferredPort} is in use. Using port ${port} instead.`);
      }
      console.log(`Invoice app running at http://localhost:${port}`);
    });
    server.on("error", (err) => {
      if (err.code === "EADDRINUSE" && port < preferredPort + maxAttempts - 1) {
        port += 1;
        tryListen();
        return;
      }
      console.error(err);
      process.exit(1);
    });
  };
  tryListen();
}

startServer();
