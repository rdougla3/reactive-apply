const ENVELOPE_PREFIX = "enc:v1:";
const IV_LENGTH_BYTES = 12;
const GCM_TAG_BITS = 128;
const HKDF_SALT = new TextEncoder().encode("applicant.observalabs.link:hkdf-salt:v1");
const INFO_AES_FIELD = new TextEncoder().encode("applicant:field-aes-256-gcm:v1");
const INFO_BLIND_INDEX = new TextEncoder().encode("applicant:email-blind-index:v1");
const INFO_INTERNAL_SYNC = new TextEncoder().encode("applicant:internal-sync-hmac:v1");
const DEFAULT_MAX_SKEW_MS = 5 * 60 * 1000;

function toBase64Url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) {
		binary += String.fromCodePoint(byte);
	}
	return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function fromBase64Url(encoded: string): Uint8Array<ArrayBuffer> {
	if (!/^[A-Za-z0-9_-]+$/.test(encoded)) {
		throw new Error("Invalid base64url segment in encrypted field");
	}
	const padded = encoded.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - (encoded.length % 4)) % 4);
	const binary = atob(padded);
	const output = new Uint8Array(new ArrayBuffer(binary.length));
	for (let index = 0; index < binary.length; index++) {
		output[index] = binary.codePointAt(index) ?? 0;
	}
	if (toBase64Url(output) !== encoded) {
		throw new Error("Non-canonical base64url encoding in encrypted field");
	}
	return output;
}

function toHex(bytes: Uint8Array): string {
	let hex = "";
	for (const byte of bytes) {
		hex += byte.toString(16).padStart(2, "0");
	}
	return hex;
}

function fromHex(hex: string): Uint8Array<ArrayBuffer> | null {
	if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return null;
	const bytes = new Uint8Array(new ArrayBuffer(hex.length / 2));
	for (let index = 0; index < hex.length; index += 2) {
		bytes[index / 2] = Number.parseInt(hex.slice(index, index + 2), 16);
	}
	return bytes;
}

function assertSecretStrength(masterSecret: string): Uint8Array<ArrayBuffer> {
	const trimmed = masterSecret.trim();
	if (trimmed.length < 32) {
		throw new Error("Master encryption secret must be at least 32 characters");
	}
	const encoded = new TextEncoder().encode(trimmed);
	const buffer = new Uint8Array(new ArrayBuffer(encoded.byteLength));
	buffer.set(encoded);
	return buffer;
}

async function importHkdfMaster(masterSecret: string): Promise<CryptoKey> {
	return await crypto.subtle.importKey("raw", assertSecretStrength(masterSecret), "HKDF", false, [
		"deriveKey",
		"deriveBits",
	]);
}

async function deriveAesGcmKey(masterSecret: string): Promise<CryptoKey> {
	const baseKey = await importHkdfMaster(masterSecret);
	return crypto.subtle.deriveKey(
		{ name: "HKDF", hash: "SHA-256", salt: HKDF_SALT, info: INFO_AES_FIELD },
		baseKey,
		{ name: "AES-GCM", length: 256 },
		false,
		["encrypt", "decrypt"],
	);
}

async function deriveHmacKey(masterSecret: string, info: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
	const baseKey = await importHkdfMaster(masterSecret);
	return crypto.subtle.deriveKey(
		{ name: "HKDF", hash: "SHA-256", salt: HKDF_SALT, info },
		baseKey,
		{ name: "HMAC", hash: "SHA-256", length: 256 },
		false,
		["sign", "verify"],
	);
}

export function isEncryptedField(value: string): boolean {
	return value.startsWith(ENVELOPE_PREFIX);
}

/**
 * Encrypts a string field using AES-256-GCM with an HKDF-derived subkey and mandatory
 * Additional Authenticated Data (`aadContext`, e.g. `"mail_connection:<userId>"`) to
 * prevent cross-row or cross-user ciphertext transplantation.
 */
export async function encryptField(plaintext: string, masterSecret: string, aadContext: string): Promise<string> {
	if (!aadContext.trim()) {
		throw new Error("aadContext is required for authenticated field encryption");
	}
	const key = await deriveAesGcmKey(masterSecret);
	const iv = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(IV_LENGTH_BYTES)));
	const additionalData = new TextEncoder().encode(aadContext);
	const encodedPlaintext = new TextEncoder().encode(plaintext);
	const ciphertext = await crypto.subtle.encrypt(
		{ name: "AES-GCM", iv, additionalData, tagLength: GCM_TAG_BITS },
		key,
		encodedPlaintext,
	);
	return `${ENVELOPE_PREFIX}${toBase64Url(iv)}:${toBase64Url(new Uint8Array(ciphertext))}`;
}

/**
 * Decrypts an `enc:v1:<iv>:<ciphertext+tag>` payload produced by `encryptField`.
 */
export async function decryptField(payload: string, masterSecret: string, aadContext: string): Promise<string> {
	if (!aadContext.trim()) {
		throw new Error("aadContext is required for authenticated field decryption");
	}
	if (!isEncryptedField(payload)) {
		throw new Error("Payload is not a valid enc:v1 field ciphertext");
	}
	const rest = payload.slice(ENVELOPE_PREFIX.length);
	const separator = rest.indexOf(":");
	if (separator <= 0 || rest.indexOf(":", separator + 1) !== -1) {
		throw new Error("Malformed enc:v1 ciphertext envelope");
	}
	const iv = fromBase64Url(rest.slice(0, separator));
	if (iv.byteLength !== IV_LENGTH_BYTES) {
		throw new Error("Invalid AES-GCM IV length");
	}
	const ciphertextAndTag = fromBase64Url(rest.slice(separator + 1));
	if (ciphertextAndTag.byteLength < GCM_TAG_BITS / 8) {
		throw new Error("Truncated AES-GCM authentication tag");
	}
	const key = await deriveAesGcmKey(masterSecret);
	const additionalData = new TextEncoder().encode(aadContext);
	const decrypted = await crypto.subtle.decrypt(
		{ name: "AES-GCM", iv, additionalData, tagLength: GCM_TAG_BITS },
		key,
		ciphertextAndTag,
	);
	return new TextDecoder().decode(decrypted);
}

export async function encryptJsonField<T>(value: T, masterSecret: string, aadContext: string): Promise<string> {
	return await encryptField(JSON.stringify(value), masterSecret, aadContext);
}

export async function decryptJsonField<T>(payload: string, masterSecret: string, aadContext: string): Promise<T> {
	const json = await decryptField(payload, masterSecret, aadContext);
	return JSON.parse(json) as T;
}

/**
 * Computes a domain-separated HMAC-SHA256 blind index over normalized email addresses
 * so accounts can be looked up deterministically without exposing plaintext emails to
 * unindexed scans.
 */
export async function computeEmailBlindIndex(email: string, masterSecret: string): Promise<string> {
	const normalized = email.trim().toLowerCase();
	if (!normalized) {
		throw new Error("Cannot compute blind index for empty email");
	}
	const key = await deriveHmacKey(masterSecret, INFO_BLIND_INDEX);
	const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(normalized));
	return toHex(new Uint8Array(signature));
}

/**
 * Signs an internal daemon <-> Worker request body with timestamp binding (`<tsMs>.<body>`)
 * using an HKDF-separated HMAC-SHA256 key.
 */
export async function signInternalSyncRequest(
	body: string,
	syncSecret: string,
	timestampMs: number = Date.now(),
): Promise<{ timestamp: string; signature: string }> {
	const timestamp = String(Math.trunc(timestampMs));
	const key = await deriveHmacKey(syncSecret, INFO_INTERNAL_SYNC);
	const message = new TextEncoder().encode(`${timestamp}.${body}`);
	const mac = await crypto.subtle.sign("HMAC", key, message);
	return { timestamp, signature: toHex(new Uint8Array(mac)) };
}

/**
 * Verifies an internal daemon <-> Worker HMAC signature in constant time via WebCrypto
 * and enforces a bounded replay window.
 */
export async function verifyInternalSyncRequest(options: {
	body: string;
	timestampHeader: string | null | undefined;
	signatureHeader: string | null | undefined;
	syncSecret: string;
	nowMs?: number;
	maxSkewMs?: number;
}): Promise<boolean> {
	const {
		body,
		timestampHeader,
		signatureHeader,
		syncSecret,
		nowMs = Date.now(),
		maxSkewMs = DEFAULT_MAX_SKEW_MS,
	} = options;
	if (!timestampHeader || !signatureHeader || !/^\d+$/.test(timestampHeader)) return false;
	const timestampMs = Number(timestampHeader);
	if (!Number.isSafeInteger(timestampMs) || Math.abs(nowMs - timestampMs) > maxSkewMs) return false;
	const signatureBytes = fromHex(signatureHeader);
	if (!signatureBytes || signatureBytes.byteLength !== 32) return false;
	const key = await deriveHmacKey(syncSecret, INFO_INTERNAL_SYNC);
	const message = new TextEncoder().encode(`${timestampHeader}.${body}`);
	return crypto.subtle.verify("HMAC", key, signatureBytes, message);
}

/** Version 2 binds discovery requests to method, path, nonce, and a hash of the exact UTF-8 body. */
export async function discoverySyncMessage(method: string, path: string, nonce: string, body: string): Promise<string> {
	const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
	return `v2\n${method.toUpperCase()}\n${path}\n${nonce}\n${toHex(new Uint8Array(hash))}`;
}
