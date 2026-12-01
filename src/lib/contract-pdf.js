import PDFDocument from 'pdfkit';
import * as defaultConfig from '../../config/contracts.config.js';
import { companySignerLabel, partyLabel } from './contracts.js';

// Renders a contract body (the exact text that was hashed and signed) to a Letter-size PDF in
// the house style of the AYC Google Drive documents, with signature blocks and, once anyone
// has signed, an electronic signature certificate page.

const INK = '#1F2A28';
const MUTED = '#5F6B69';
const TEAL = '#2D5D55';
const MARGIN = 72;

export function formatInZone(iso, timezone) {
  const d = new Date(iso);
  const date = new Intl.DateTimeFormat('en-US', { timeZone: timezone, year: 'numeric', month: 'long', day: 'numeric' }).format(d);
  const time = new Intl.DateTimeFormat('en-US', { timeZone: timezone, hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(d);
  return `${date} at ${time}`;
}

// contract: { number, title, body, sha256, version, kind, legalName, issuedAt, issuedBy,
//             memberSignature, companySignature }   (signatures: { name, title?, userId, username, at })
export function renderContractPdf(contract, { timezone = 'America/Los_Angeles', cfg = defaultConfig } = {}) {
  const doc = new PDFDocument({
    size: 'LETTER',
    margins: { top: MARGIN, bottom: MARGIN, left: MARGIN, right: MARGIN },
    bufferPages: true,
    info: {
      Title: contract.title,
      Author: cfg.company.legalName,
      Subject: contract.number ? `Contract ${contract.number}` : 'Contract preview',
      CreationDate: new Date(contract.companySignature?.at ?? contract.issuedAt ?? Date.now()),
    },
  });
  const chunks = [];
  doc.on('data', (c) => chunks.push(c));
  const done = new Promise((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  const width = doc.page.width - MARGIN * 2;
  const tz = timezone;

  // House header: company name, tagline, rule.
  doc.fillColor(INK).font('Helvetica-Bold').fontSize(22).text(cfg.company.shortName, { align: 'center' });
  doc.moveDown(0.15);
  doc.fillColor(MUTED).font('Helvetica-BoldOblique').fontSize(10.5).text(cfg.company.tagline, { align: 'center' });
  doc.moveDown(0.6);
  const ruleY = doc.y;
  doc.moveTo(MARGIN, ruleY).lineTo(MARGIN + width, ruleY).lineWidth(1).strokeColor(TEAL).stroke();
  doc.moveDown(0.9);

  const body = (size = 10) => doc.fillColor(INK).font('Helvetica').fontSize(size);
  const ensureRoom = (h) => { if (doc.y + h > doc.page.height - MARGIN) doc.addPage(); };

  for (const raw of contract.body.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (line === '[[pagebreak]]') { doc.addPage(); continue; }
    if (line === '[[signatures]]') { signatureBlocks(doc, contract, { width, tz, cfg, ensureRoom }); continue; }
    let m;
    if ((m = line.match(/^# (.*)$/))) {
      doc.fillColor(INK).font('Helvetica-Bold').fontSize(13).text(m[1], { align: 'center' });
      doc.moveDown(0.8);
    } else if ((m = line.match(/^## (.*)$/))) {
      ensureRoom(60);
      doc.moveDown(0.4);
      doc.fillColor(TEAL).font('Helvetica-Bold').fontSize(11).text(m[1].toUpperCase());
      doc.moveDown(0.3);
    } else if ((m = line.match(/^### (.*)$/))) {
      ensureRoom(60);
      doc.moveDown(0.6);
      doc.fillColor(INK).font('Helvetica-Bold').fontSize(11.5).text(m[1], { align: 'center' });
      doc.moveDown(0.5);
    } else if ((m = line.match(/^- (.*)$/))) {
      body().text(`•  ${m[1]}`, MARGIN + 14, doc.y, { width: width - 14, indent: -9, lineGap: 1.5, paragraphGap: 3 });
      doc.x = MARGIN;
    } else if ((m = line.match(/^(\([a-z0-9]{1,3}\))\s+(.*)$/))) {
      body().text(`${m[1]}  ${m[2]}`, MARGIN + 18, doc.y, { width: width - 18, lineGap: 1.5, paragraphGap: 5 });
      doc.x = MARGIN;
    } else if ((m = line.match(/^(\d+\.\d+)\s+(?:\*\*(.+?)\*\*\s*)?(.*)$/))) {
      // "2.1 **No salary.** Consistent with..." -> bold number and heading.
      const [, num, heading, rest] = m;
      doc.fillColor(INK).font('Helvetica-Bold').fontSize(10).text(`${num}  ${heading ? `${heading} ` : ''}`, { continued: true, lineGap: 1.5 });
      doc.font('Helvetica').text(rest, { lineGap: 1.5, paragraphGap: 5 });
    } else {
      body().text(line, { lineGap: 1.5, paragraphGap: 5 });
    }
  }

  if (contract.memberSignature || contract.companySignature) certificatePage(doc, contract, { width, tz, cfg });

  // Footer on every page.
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i += 1) {
    doc.switchToPage(i);
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    const y = doc.page.height - 48;
    const left = [cfg.company.legalName, contract.number ?? 'Preview', `v${contract.version}`].join('  ·  ');
    doc.fillColor(MUTED).font('Helvetica').fontSize(7.5);
    doc.text(left, MARGIN, y, { width, align: 'left', lineBreak: false });
    doc.text(`Page ${i - range.start + 1} of ${range.count}`, MARGIN, y, { width, align: 'right', lineBreak: false });
    doc.text(`Document fingerprint (SHA-256): ${contract.sha256.slice(0, 16)}…`, MARGIN, y + 10, { width, align: 'left', lineBreak: false });
    doc.page.margins.bottom = bottom;
  }
  doc.end();
  return done;
}

function signatureBlocks(doc, contract, { width, tz, cfg, ensureRoom }) {
  ensureRoom(270);
  doc.moveDown(0.8);
  doc.fillColor(INK).font('Helvetica').fontSize(10)
    .text('IN WITNESS WHEREOF, the Parties have signed this Agreement electronically on the dates shown below.', { lineGap: 1.5 });
  doc.moveDown(1);

  const signer = companySignerLabel(contract.kind, cfg);
  const cs = contract.companySignature;
  block(doc, {
    heading: cfg.company.legalName.toUpperCase(),
    sigLabel: 'By',
    sig: cs,
    rows: [
      ['Name', cs?.name ?? signer.name ?? ''],
      ['Title', cs?.title ?? signer.title],
      ['Date', cs ? formatInZone(cs.at, tz) : ''],
    ],
    width, tz,
  });
  doc.moveDown(1.2);
  ensureRoom(130);
  const ms = contract.memberSignature;
  block(doc, {
    heading: partyLabel[contract.kind],
    sigLabel: 'Signature',
    sig: ms,
    rows: [
      ['Name', contract.legalName],
      ['Date', ms ? formatInZone(ms.at, tz) : ''],
    ],
    width, tz,
  });
  doc.x = MARGIN;
}

function block(doc, { heading, sigLabel, sig, rows, width, tz }) {
  const labelW = 62;
  const lineW = Math.min(300, width - labelW);
  doc.fillColor(INK).font('Helvetica-Bold').fontSize(10).text(heading, MARGIN, doc.y);
  doc.moveDown(0.5);

  const sigY = doc.y;
  doc.font('Helvetica').fontSize(10).text(`${sigLabel}:`, MARGIN, sigY + 12, { width: labelW, lineBreak: false });
  if (sig) {
    doc.fillColor(TEAL).font('Times-Italic').fontSize(16).text(`/s/ ${sig.name}`, MARGIN + labelW, sigY + 4, { width: lineW, lineBreak: false });
    doc.fillColor(MUTED).font('Helvetica').fontSize(7)
      .text(`Signed electronically in the company Discord, ${formatInZone(sig.at, tz)}`, MARGIN + labelW, sigY + 30, { width: lineW + 120, lineBreak: false });
  }
  doc.moveTo(MARGIN + labelW, sigY + 25).lineTo(MARGIN + labelW + lineW, sigY + 25).lineWidth(0.6).strokeColor(INK).stroke();
  doc.y = sigY + 42;

  for (const [label, value] of rows) {
    const y = doc.y;
    doc.fillColor(INK).font('Helvetica').fontSize(10).text(`${label}:`, MARGIN, y, { width: labelW, lineBreak: false });
    if (value) {
      doc.text(value, MARGIN + labelW, y, { width: width - labelW });
    } else {
      doc.moveTo(MARGIN + labelW, y + 11).lineTo(MARGIN + labelW + lineW, y + 11).lineWidth(0.6).strokeColor(INK).stroke();
      doc.y = y + 14;
    }
    doc.y = Math.max(doc.y, y + 16);
  }
}

function certificatePage(doc, contract, { width, tz, cfg }) {
  doc.addPage();
  doc.fillColor(INK).font('Helvetica-Bold').fontSize(14).text('Electronic Signature Certificate', { align: 'center' });
  doc.moveDown(0.3);
  doc.fillColor(MUTED).font('Helvetica').fontSize(9)
    .text(`${cfg.company.legalName} contract system (Discord)`, { align: 'center' });
  doc.moveDown(1.2);

  const row = (label, value) => {
    const y = doc.y;
    doc.fillColor(MUTED).font('Helvetica-Bold').fontSize(9).text(label, MARGIN, y, { width: 130 });
    doc.fillColor(INK).font('Helvetica').fontSize(9.5).text(value, MARGIN + 135, y, { width: width - 135 });
    doc.y = Math.max(doc.y, y + 13);
    doc.moveDown(0.25);
  };
  const executed = contract.memberSignature && contract.companySignature;
  row('Agreement', contract.title);
  row('Contract number', contract.number ?? 'Preview');
  row('Template version', contract.version);
  row('Status', executed ? `Fully executed ${formatInZone(contract.companySignature.at, tz)}` : 'Signed by one party; awaiting the other signature');
  if (contract.issuedAt) row('Issued', `${formatInZone(contract.issuedAt, tz)}${contract.issuedBy ? ` by ${contract.issuedBy}` : ''}`);
  row('Document fingerprint', `SHA-256 ${contract.sha256}`);
  doc.moveDown(0.6);

  const signer = (heading, s, consent) => {
    if (!s) return;
    doc.fillColor(TEAL).font('Helvetica-Bold').fontSize(10.5).text(heading, MARGIN, doc.y);
    doc.moveDown(0.4);
    row('Signed as', s.title ? `${s.name}, ${s.title}` : s.name);
    row('Discord account', `${s.username} (ID ${s.userId})`);
    row('Signed at', `${formatInZone(s.at, tz)} (${new Date(s.at).toISOString()})`);
    row('Affirmed', consent);
    doc.moveDown(0.6);
  };
  signer(partyLabel[contract.kind], contract.memberSignature, contract.memberSignature?.consent ?? '');
  signer(`${cfg.company.legalName.toUpperCase()} (COMPANY)`, contract.companySignature, contract.companySignature?.consent ?? '');

  doc.moveDown(0.4);
  doc.fillColor(MUTED).font('Helvetica').fontSize(8.5).text(
    'Each signer was signed in to their own Discord account, opened this agreement in a private thread, typed their full legal name '
    + 'and affirmed the statement shown above. The document fingerprint is a SHA-256 hash of the agreement text; any change to the '
    + 'text produces a different fingerprint. The Company keeps the signed record in its contract system and gives each signer a copy.',
    MARGIN, doc.y, { width, lineGap: 1.5 },
  );
}
