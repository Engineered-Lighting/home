// The room needs receipt timing only. Select those fields explicitly at the browser boundary.
export function publicRadarReceipts(value) {
  if (value?.schema === "den-radar-receipts-1" && value.state === "unavailable" && value.epoch === null
      && value.cursor === null && value.server_unix_s === null && Array.isArray(value.receipts) && !value.receipts.length) {
    return {schema:value.schema,state:"unavailable",epoch:null,cursor:null,server_unix_s:null,receipts:[]};
  }
  if (value?.schema !== "den-radar-receipts-1" || !["ready", "off", "unavailable"].includes(value.state)
      || !Number.isFinite(value.server_unix_s) || !Number.isSafeInteger(value.cursor) || value.cursor < 0
      || !Array.isArray(value.receipts) || value.receipts.length > 64) return null;
  const { schema, state, epoch, cursor, server_unix_s } = value;
  if (state === "ready" || epoch !== null) {
    if (typeof epoch !== "string" || !/^[0-9a-f]{32}$/.test(epoch)) return null;
  }
  if (state !== "ready" && value.receipts.length) return null;
  const receipts = [];
  let last = -1;
  for (const item of value.receipts) {
    if (!Number.isSafeInteger(item?.seq) || item.seq <= last || item.seq > cursor || !Number.isFinite(item.received_unix_s)) return null;
    receipts.push({ seq: item.seq, received_unix_s: item.received_unix_s });
    last = item.seq;
  }
  return { schema, state, epoch, cursor, server_unix_s, receipts };
}

export async function readRadarResponse(response) {
  const maximum = 32768;
  if (response.statusCode !== 200 || response.headers["content-type"]?.split(";")[0].trim() !== "application/json"
      || response.headers["content-encoding"] && response.headers["content-encoding"] !== "identity"
      || Number(response.headers["content-length"]) > maximum) return null;
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response) {
    bytes += chunk.length;
    if (bytes > maximum) return null;
    chunks.push(chunk);
  }
  return publicRadarReceipts(JSON.parse(Buffer.concat(chunks, bytes).toString("utf8")));
}
