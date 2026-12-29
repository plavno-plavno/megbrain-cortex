import translations from "./demo-en.json";

const labels = new Map(Object.entries(translations));
const fields = new Set(["name", "title", "description", "label", "department", "spaceTitle", "agentTitle", "userName", "ownerName", "departmentName"]);

// Limit the presentation layer to the local stand's catalog and directory.
// Raw agent specs, drafts, credentials, audits and write payloads must round-trip unchanged.
export function isDemoCatalog(path: string[]): boolean {
  if (/^admin\/directory(?:\/runs(?:\/[^/]+)?)?$/.test(path.join("/"))) return true;
  return /^(?:admin\/(?:agents|roles|users|departments|contexts|spaces|connections|databases|tools|settings\/llm)|connections)(?:\/[^/]+)?$/.test(path.join("/"))
    && !path.includes("builder");
}

export function localizeDemoData(body: string): string {
  const data = JSON.parse(body, (key, value) => {
    if (typeof value === "string" && fields.has(key)) return labels.get(value) ?? value;
    // The source ID is also used by governance actions. Give it a separate display label.
    if (value && typeof value === "object" && labels.has(value.sourceId)) {
      value.sourceLabel = labels.get(value.sourceId);
    }
    if (value && typeof value === "object" && labels.has(value.dn)) {
      value.displayDn = labels.get(value.dn);
    }
    return value;
  });
  return JSON.stringify(data);
}
