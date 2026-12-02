import assert from "node:assert/strict";
import test from "node:test";
import { toCsv } from "../renderer/src/csv.ts";

const rows = (csv) => csv.replace(/^\ufeff/, "").trimEnd().split("\r\n");

test("text that Excel would run as a formula stays text, numbers stay numbers", () => {
  const csv = toCsv({
    name: "R",
    columns: ["File", "Note", "Total"],
    rows: [
      ["a.pdf", '=HYPERLINK("x")', -12.5],
      ["b.pdf", "@SUM(A1)", "-7"],
      ["c.pdf", "+358 40 123", "1,5"],
      ["d.pdf", "plain; with semicolon", null],
    ],
  });
  assert.deepEqual(rows(csv), [
    "File;Note;Total",
    `a.pdf;"'=HYPERLINK(""x"")";-12.5`,
    "b.pdf;'@SUM(A1);-7",
    `c.pdf;'+358 40 123;"1,5"`,
    `d.pdf;"plain; with semicolon";`,
  ]);
  assert.ok(csv.startsWith("\ufeff"));
});
