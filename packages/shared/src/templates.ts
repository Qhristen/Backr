/** The stable market key mirrors the Anchor PDA seeds. */
export enum TemplateId {
  COMMITMENT = 250,
}

export const TEMPLATE_CODES: Record<TemplateId, string> = {
  [TemplateId.COMMITMENT]: "COMMITMENT",
};

export const PARAMS_LEN = 16;

export interface MarketSpec {
  marketNonce: number;
  templateId: TemplateId;
  params: Uint8Array;
}

export function emptyParams(): Uint8Array {
  return new Uint8Array(PARAMS_LEN);
}

export function encodeParams(params: Uint8Array): Uint8Array {
  if (params.length !== PARAMS_LEN) throw new Error("Market parameters must be 16 bytes");
  return params;
}

export function decodeParams(bytes: Uint8Array): Uint8Array {
  return encodeParams(bytes);
}

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function fromHex(value: string): Uint8Array {
  if (!/^[a-f0-9]{32}$/i.test(value)) throw new Error("Invalid market parameters");
  return Uint8Array.from(value.match(/../g)!, (byte) => Number.parseInt(byte, 16));
}

export function marketKey(spec: MarketSpec): string {
  if (!Number.isSafeInteger(spec.marketNonce) || spec.marketNonce < 0) throw new Error("Invalid market nonce");
  if (spec.templateId !== TemplateId.COMMITMENT) throw new Error("Unsupported market type");
  return `${spec.marketNonce}-${spec.templateId}-${toHex(encodeParams(spec.params))}`;
}

export function parseMarketKey(key: string): MarketSpec {
  const parts = key.split("-");
  if (parts.length !== 3) throw new Error("Invalid market key");
  const marketNonce = Number(parts[0]);
  const templateId = Number(parts[1]);
  if (!Number.isSafeInteger(marketNonce) || marketNonce < 0 || templateId !== TemplateId.COMMITMENT) throw new Error("Invalid market key");
  return { marketNonce, templateId, params: fromHex(parts[2]!) };
}
