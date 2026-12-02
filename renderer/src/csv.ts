// CSV export, kept free of other imports so test/csv.test.mjs can run it in Node.
import type { Sheet } from "./bridge";

// Excel runs a cell that starts with one of these as a formula. A plain signed
// number such as -12,5 is left as it is.
const FORMULA_START = /^[=+\-@\t\r]/;
const SIGNED_NUMBER = /^[+-]?\d+([.,]\d+)?$/;

function cell(value: unknown): string {
  let text = String(value ?? "");
  if (typeof value === "string" && FORMULA_START.test(text) && !SIGNED_NUMBER.test(text)) {
    text = `'${text}`; // text from a document stays text
  }
  return /[",\r\n;]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(sheet: Sheet): string {
  // BOM so Excel reads UTF-8; semicolons so it splits columns in Finnish locales too.
  return (
    "\ufeff" +
    [sheet.columns, ...sheet.rows].map((row) => row.map(cell).join(";")).join("\r\n") +
    "\r\n"
  );
}
