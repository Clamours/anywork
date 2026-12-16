export {
  buildConnectorUpsertFromProposal,
  formatConnectorCommandPreview,
  missingRequiredConnectorSecrets,
  resolveConnectorProposalState,
  type ConnectorProposalCardStatus,
  type ConnectorProposalState,
} from "@t3tools/shared/connectorProposal";

export function parseConnectorArgsLine(raw: string): Array<string> {
  const tokens: Array<string> = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i] ?? "";
    if (quote === '"') {
      if (ch === "\\" && i + 1 < raw.length && (raw[i + 1] === '"' || raw[i + 1] === "\\")) {
        current += raw[i + 1] ?? "";
        i += 1;
      } else if (ch === '"') {
        quote = null;
      } else {
        current += ch;
      }
    } else if (quote === "'") {
      if (ch === "'") quote = null;
      else current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (current.length > 0) tokens.push(current);
  return tokens;
}

export function formatConnectorArgsLine(args: ReadonlyArray<string>): string {
  return args
    .map((arg) =>
      arg.length === 0 || /[\s"'\\]/.test(arg)
        ? `"${arg.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`
        : arg,
    )
    .join(" ");
}

export function parseConnectorKeyValueLines(raw: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIndex = trimmed.indexOf("=");
    const colonIndex = trimmed.indexOf(":");
    const sep = eqIndex !== -1 ? eqIndex : colonIndex;
    if (sep <= 0) continue;
    const key = trimmed.slice(0, sep).trim();
    const value = trimmed.slice(sep + 1).trim();
    if (key) result[key] = value;
  }
  return result;
}

export function formatConnectorKeyValueLines(
  record: Readonly<Record<string, string>> | undefined,
): string {
  if (!record) return "";
  return Object.entries(record)
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
}
