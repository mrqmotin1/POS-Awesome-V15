/**
 * Offline QZ Tray request signing on this terminal.
 *
 * QZ Tray only prints silently when each request is signed with the key that matches
 * the installed certificate. Online the server signs (posawesome.api.qz.sign_message);
 * offline it cannot be reached and QZ falls back to its "Allow / Block" prompt.
 *
 * A manager enables offline signing once per terminal while online: the server hands
 * over the signing key (get_offline_signing_key), it is imported as a NON-extractable
 * WebCrypto key and stored in IndexedDB. Page code can sign with it but cannot read
 * the key back out. The DER bytes are dropped right after the import.
 */

declare const frappe: any;

const DB_NAME = "posa_qz_offline_signer";
const STORE_NAME = "keys";
const KEY_ID = "qz_signing_key";
const ALGORITHM = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-512" } as const;

let cachedKey: CryptoKey | null | undefined;

function subtle(): SubtleCrypto {
	const api = globalThis.crypto?.subtle;
	if (!api) {
		throw new Error(
			"Offline QZ signing needs a secure (https) connection to this POS site.",
		);
	}
	return api;
}

function openDb(): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		if (typeof indexedDB === "undefined") {
			reject(new Error("IndexedDB is not available in this browser."));
			return;
		}
		const request = indexedDB.open(DB_NAME, 1);
		request.onupgradeneeded = () => {
			if (!request.result.objectStoreNames.contains(STORE_NAME)) {
				request.result.createObjectStore(STORE_NAME);
			}
		};
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}

async function withStore<T>(
	mode: IDBTransactionMode,
	run: (store: IDBObjectStore) => IDBRequest,
): Promise<T> {
	const db = await openDb();
	try {
		return await new Promise<T>((resolve, reject) => {
			const tx = db.transaction(STORE_NAME, mode);
			const request = run(tx.objectStore(STORE_NAME));
			tx.oncomplete = () => resolve(request.result as T);
			tx.onerror = () => reject(tx.error || request.error);
			tx.onabort = () => reject(tx.error || request.error);
		});
	} finally {
		db.close();
	}
}

function base64ToBytes(value: string): Uint8Array<ArrayBuffer> {
	const binary = atob(value.replace(/\s+/g, ""));
	const bytes = new Uint8Array(new ArrayBuffer(binary.length));
	for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

function bytesToBase64(buffer: ArrayBuffer): string {
	let binary = "";
	for (const byte of new Uint8Array(buffer)) binary += String.fromCharCode(byte);
	return btoa(binary);
}

/** Import a base64 PKCS#8 DER key as non-extractable and store it for offline use. */
export async function storeOfflineSigningKey(pkcs8Base64: string): Promise<void> {
	if (!pkcs8Base64) {
		throw new Error("No QZ signing key is configured on the server.");
	}
	const der = base64ToBytes(pkcs8Base64);
	try {
		const key = await subtle().importKey("pkcs8", der, ALGORITHM, false, ["sign"]);
		await withStore("readwrite", (store) => store.put(key, KEY_ID));
		cachedKey = key;
	} finally {
		der.fill(0);
	}
}

/**
 * Online: fetch the signing key and keep it on this terminal. The POS calls this on every
 * load for silent-print profiles (so a regenerated key replaces the old one); managers can
 * also trigger it from the QZ Tray dialog.
 */
export async function enableOfflineSigning(posProfile?: string | null): Promise<void> {
	const response = await frappe.call({
		method: "posawesome.posawesome.api.qz.get_offline_signing_key",
		args: posProfile ? { pos_profile: posProfile } : {},
		silent: true,
	});
	const pkcs8Base64 = response?.message ?? response;
	await storeOfflineSigningKey(typeof pkcs8Base64 === "string" ? pkcs8Base64 : "");
}

export async function disableOfflineSigning(): Promise<void> {
	cachedKey = null;
	await withStore("readwrite", (store) => store.delete(KEY_ID));
}

async function loadKey(): Promise<CryptoKey | null> {
	if (cachedKey !== undefined) return cachedKey;
	try {
		const key = await withStore<CryptoKey | undefined>("readonly", (store) => store.get(KEY_ID));
		cachedKey = key || null;
	} catch (error) {
		console.warn("Unable to read the offline QZ signing key", error);
		cachedKey = null;
	}
	return cachedKey;
}

export async function hasOfflineSigningKey(): Promise<boolean> {
	return Boolean(await loadKey());
}

/** Base64 RSA-PKCS1v15-SHA512 signature of `message`, same as the server's sign_message. */
export async function signOffline(message: string): Promise<string | null> {
	const key = await loadKey();
	if (!key) return null;
	const signature = await subtle().sign(
		ALGORITHM.name,
		key,
		new TextEncoder().encode(message || ""),
	);
	return bytesToBase64(signature);
}

/** Test hook: forget the in-memory key so the next call re-reads IndexedDB. */
export function resetOfflineSignerCache() {
	cachedKey = undefined;
}
