import type { AskReport } from "@/lib/api/drawing-readings";

const cell = (value: string): string => value.replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ");

/** The report as Markdown, for Copy and Download: headings, paragraphs, tables, and the pages its figures come from. */
export function reportToMarkdown(report: AskReport): string {
  const out: string[] = [`# ${report.title}`];
  for (const section of report.sections) {
    if (section.heading) out.push(`\n## ${section.heading}`);
    for (const paragraph of section.paragraphs) out.push(`\n${paragraph}`);
    if (section.table) {
      const { columns, rows } = section.table;
      out.push("", `| ${columns.map(cell).join(" | ")} |`, `| ${columns.map(() => "---").join(" | ")} |`);
      for (const row of rows) out.push(`| ${columns.map((_, i) => cell(row[i] ?? "")).join(" | ")} |`);
    }
  }
  if (report.sources.length > 0) out.push("\n## Sources", ...report.sources.map(source => `- [${source.title}](${source.url})`));
  return `${out.join("\n")}\n`;
}

/** A file name for the download: the title, kept to letters, digits and hyphens. */
export function reportFileName(report: AskReport): string {
  const stem = report.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return `${stem || "report"}.md`;
}
