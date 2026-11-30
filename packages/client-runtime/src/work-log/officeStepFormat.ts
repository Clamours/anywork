import type { CompactOfficeOperationStep } from "@t3tools/shared/officeToolSummary";
import { mFallback, msg } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";

function legacyQuotedText(summary: string, prefixes: ReadonlyArray<string>): string | undefined {
  for (const prefix of prefixes) {
    if (summary.startsWith(prefix) && summary.endsWith('"') && summary.length > prefix.length + 1) {
      return summary.slice(prefix.length, -1);
    }
  }
  return undefined;
}

function legacyFindReplaceText(summary: string): string | undefined {
  const replacedMatch = /^Replaced "(.+)"(?: \(\d+×\))?$/.exec(summary);
  if (replacedMatch?.[1]) return replacedMatch[1];
  const findMatch = /^Find & replace "(.+)"$/.exec(summary);
  if (findMatch?.[1]) return findMatch[1];
  return undefined;
}

function legacyFormattedStyle(summary: string): string | undefined {
  const match = /^Formatted paragraph \((.+)\)$/.exec(summary);
  return match?.[1];
}

function legacyChartMeta(summary: string): {
  readonly action?: string;
  readonly title?: string;
} {
  const match = /^([a-z_]+) chart(?: "(.+)")?$/i.exec(summary);
  if (!match) return {};
  return {
    ...(match[1] ? { action: match[1].toLowerCase() } : {}),
    ...(match[2] ? { title: match[2] } : {}),
  };
}

/**
 * Localize a structured Office operation target label (such as `Table 1`, `P12`, `Slide 3`,
 * or `Comment c1`) while preserving raw cell/sheet addresses (`Sheet1!A1:B5`) untouched.
 */
export function formatOfficeTargetLabel(
  targetLabel: string,
  resolve: MFunctionType = mFallback,
): string {
  const tableRowMatch = /^Table (\d+) · Row (\d+)$/.exec(targetLabel);
  if (tableRowMatch?.[1] && tableRowMatch[2]) {
    return resolve(
      msg("Table {table} · Row {row}", {
        table: Number(tableRowMatch[1]),
        row: Number(tableRowMatch[2]),
      }),
    );
  }
  const tableMatch = /^Table (\d+)$/.exec(targetLabel);
  if (tableMatch?.[1]) {
    return resolve(msg("Table {index}", { index: Number(tableMatch[1]) }));
  }
  const paragraphMatch = /^(?:P|Paragraph )(\d+)$/.exec(targetLabel);
  if (paragraphMatch?.[1]) {
    return resolve(msg("P{index}", { index: Number(paragraphMatch[1]) }));
  }
  const slideMatch = /^Slide (\d+)$/.exec(targetLabel);
  if (slideMatch?.[1]) {
    return resolve(msg("Slide {index}", { index: Number(slideMatch[1]) }));
  }
  const commentMatch = /^Comment (.+)$/.exec(targetLabel);
  if (commentMatch?.[1]) {
    return resolve(msg("Comment {id}", { id: commentMatch[1] }));
  }
  const blocksMatch = /^Blocks #(\d+)\+$/.exec(targetLabel);
  if (blocksMatch?.[1]) {
    return resolve(msg("Blocks #{index}+", { index: Number(blocksMatch[1]) }));
  }
  return targetLabel;
}

/**
 * Format a compact Office operation step into the active UI locale using structured
 * operation metadata (`op`, `affectedCount`, `textPreview`, `secondaryLabel`) rather than
 * hardcoded English summary prose.
 */
export function formatOfficeOperationStep(
  step: CompactOfficeOperationStep,
  resolve: MFunctionType = mFallback,
): string {
  const count = step.affectedCount;
  const textPreview = step.textPreview;
  const secondary = step.secondaryLabel;

  switch (step.op) {
    case "update_table_cells":
      return count !== undefined
        ? resolve(
            msg("{count, plural, one {Updated {count} cell} other {Updated {count} cells}}", {
              count,
            }),
          )
        : resolve(msg("Updated table cells"));

    case "replace_paragraph": {
      const text = textPreview ?? legacyQuotedText(step.summary, ['Replaced text: "']);
      return text
        ? resolve(msg('Replaced paragraph: "{text}"', { text }))
        : resolve(msg("Replaced paragraph"));
    }

    case "insert_paragraph": {
      const text = textPreview ?? legacyQuotedText(step.summary, ['Inserted paragraph: "']);
      return text
        ? resolve(msg('Inserted paragraph: "{text}"', { text }))
        : resolve(msg("Inserted paragraph"));
    }

    case "delete_paragraph":
      return resolve(msg("Deleted paragraph"));

    case "add_table_rows":
      return count !== undefined
        ? resolve(
            msg("{count, plural, one {Added {count} row} other {Added {count} rows}}", { count }),
          )
        : resolve(msg("Added table rows"));

    case "delete_table_rows":
      return count !== undefined
        ? resolve(
            msg("{count, plural, one {Deleted {count} row} other {Deleted {count} rows}}", {
              count,
            }),
          )
        : resolve(msg("Deleted table rows"));

    case "insert_table":
      return count !== undefined
        ? resolve(msg("Inserted {count}-row table", { count }))
        : resolve(msg("Inserted table"));

    case "find_replace": {
      const text = textPreview ?? legacyFindReplaceText(step.summary);
      if (text && count !== undefined) {
        return resolve(msg('Replaced "{text}" ({count}×)', { text, count }));
      }
      if (text) {
        return resolve(msg('Find and replace "{text}"', { text }));
      }
      return resolve(msg("Find and replace"));
    }

    case "format_paragraph": {
      const style = secondary ?? legacyFormattedStyle(step.summary);
      return style
        ? resolve(msg("Formatted paragraph ({style})", { style }))
        : resolve(msg("Formatted paragraph"));
    }

    case "replace_comment_anchor":
      return resolve(msg("Updated commented range"));

    case "replace_body":
      return resolve(msg("Replaced document body"));

    case "write_range":
      if (count !== undefined) {
        return resolve(
          msg("{count, plural, one {Wrote {count} cell} other {Wrote {count} cells}}", { count }),
        );
      }
      return secondary === "formulas" || step.summary === "Wrote formulas"
        ? resolve(msg("Wrote formulas"))
        : resolve(msg("Wrote range values"));

    case "clear_range":
      return resolve(msg("Cleared range"));

    case "format_range":
      return resolve(msg("Formatted range"));

    case "insert_rows_columns": {
      const isColumns = secondary === "columns" || step.summary.endsWith("columns");
      if (isColumns) {
        return count !== undefined
          ? resolve(
              msg(
                "{count, plural, one {Inserted {count} column} other {Inserted {count} columns}}",
                {
                  count,
                },
              ),
            )
          : resolve(msg("Inserted columns"));
      }
      return count !== undefined
        ? resolve(
            msg("{count, plural, one {Inserted {count} row} other {Inserted {count} rows}}", {
              count,
            }),
          )
        : resolve(msg("Inserted rows"));
    }

    case "delete_rows_columns": {
      const isColumns = secondary === "columns" || step.summary.endsWith("columns");
      if (isColumns) {
        return count !== undefined
          ? resolve(
              msg("{count, plural, one {Deleted {count} column} other {Deleted {count} columns}}", {
                count,
              }),
            )
          : resolve(msg("Deleted columns"));
      }
      return count !== undefined
        ? resolve(
            msg("{count, plural, one {Deleted {count} row} other {Deleted {count} rows}}", {
              count,
            }),
          )
        : resolve(msg("Deleted rows"));
    }

    case "manage_sheet": {
      const action = (secondary ?? step.summary.replace(/^Sheet\s+/i, "")).toLowerCase();
      if (action === "add" || action === "create") return resolve(msg("Added sheet"));
      if (action === "delete" || action === "remove") return resolve(msg("Deleted sheet"));
      if (action === "rename") return resolve(msg("Renamed sheet"));
      if (action === "copy" || action === "duplicate") return resolve(msg("Duplicated sheet"));
      return resolve(msg("Updated sheet"));
    }

    case "manage_chart": {
      const legacy = legacyChartMeta(step.summary);
      const action = (secondary ?? legacy.action ?? "update").toLowerCase();
      const title = textPreview ?? legacy.title;
      if (action === "add" || action === "create") {
        return title
          ? resolve(msg('Added chart "{title}"', { title }))
          : resolve(msg("Added chart"));
      }
      if (action === "delete" || action === "remove") {
        return title
          ? resolve(msg('Deleted chart "{title}"', { title }))
          : resolve(msg("Deleted chart"));
      }
      return title
        ? resolve(msg('Updated chart "{title}"', { title }))
        : resolve(msg("Updated chart"));
    }

    case "update_shape":
      return resolve(msg("Updated shape"));

    case "add_textbox":
      return resolve(msg("Added text box"));

    case "add_shape":
      return resolve(msg("Added shape"));

    case "add_table":
      return resolve(msg("Added table"));

    case "delete_shape":
      return resolve(msg("Deleted shape"));

    case "edit_notes":
      return resolve(msg("Edited speaker notes"));

    case "add_slide":
      return resolve(msg("Added slide"));

    case "duplicate_slide":
      return resolve(msg("Duplicated slide"));

    case "move_slide":
      return resolve(msg("Moved slide"));

    case "delete_slide":
      return resolve(msg("Deleted slide"));

    case "add_comment": {
      const text = textPreview ?? legacyQuotedText(step.summary, ['add comment: "']);
      return text
        ? resolve(msg('Added comment: "{text}"', { text }))
        : resolve(msg("Added comment"));
    }

    case "reply_comment": {
      const text = textPreview ?? legacyQuotedText(step.summary, ['reply comment: "']);
      return text
        ? resolve(msg('Replied to comment: "{text}"', { text }))
        : resolve(msg("Replied to comment"));
    }

    case "resolve_comment":
      return resolve(msg("Resolved comment"));

    case "reopen_comment":
      return resolve(msg("Reopened comment"));

    case "delete_comment":
      return resolve(msg("Deleted comment"));

    case "accept_change":
      return resolve(msg("Accepted tracked change"));

    case "reject_change":
      return resolve(msg("Rejected tracked change"));

    case "accept_all_changes":
      return resolve(msg("Accepted all tracked changes"));

    case "reject_all_changes":
      return resolve(msg("Rejected all tracked changes"));

    case "set_track_changes":
      return resolve(msg("Updated Track Changes mode"));

    case "execute_script":
      return textPreview ?? step.summary;

    default:
      return step.summary;
  }
}
